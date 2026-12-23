
import express from "express";
import path from "path";
import os from "os";
import fs from "fs";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { promisify } from "util";
import { spawn } from "child_process";
import multer from "multer";
import ffmpegPath from "ffmpeg-static";
import { pipeline } from "stream/promises";
import { Readable } from "stream";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API = "https://app2.vaideo.org/api/v1";
const TEMP_ROOT = path.join(os.tmpdir(), "shopee-ia-videos");

fs.mkdirSync(TEMP_ROOT, { recursive: true });

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const jobs = new Map();

async function vaideo(endpoint, options = {}) {
  const key = process.env.VAIDEO_API_KEY;
  if (!key) throw new Error("Configure VAIDEO_API_KEY no Render.");

  const response = await fetch(API + endpoint, {
    ...options,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
      data?.message ||
      `Vaideo retornou HTTP ${response.status}`
    );
  }

  return data;
}

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => {
    callback(null, TEMP_ROOT);
  },
  filename: (_req, file, callback) => {
    const ext = {
      "image/jpeg": ".jpg",
      "image/png": ".png",
      "image/webp": ".webp"
    }[file.mimetype];

    callback(null, crypto.randomUUID() + ext);
  }
});

const upload = multer({
  storage,
  limits: {
    files: 5,
    fileSize: 5 * 1024 * 1024
  },
  fileFilter: (_req, file, callback) => {
    const permitidos = ["image/jpeg", "image/png", "image/webp"];
    if (!permitidos.includes(file.mimetype)) {
      return callback(new Error("Use fotos JPG, PNG ou WEBP."));
    }
    callback(null, true);
  }
});

function apagarArquivos(paths) {
  for (const file of paths || []) {
    try {
      if (file && fs.existsSync(file)) fs.unlinkSync(file);
    } catch {}
  }
}

function executarFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const processo = spawn(ffmpegPath, args);
    let erro = "";

    processo.stderr.on("data", parte => {
      erro += parte.toString();
      if (erro.length > 12000) erro = erro.slice(-12000);
    });

    processo.on("error", reject);

    processo.on("close", codigo => {
      if (codigo === 0) return resolve();
      reject(new Error("Erro ao montar o vídeo: " + erro.slice(-2500)));
    });
  });
}

async function baixarVideo(url, destino) {
  if (!url || !/^https:\/\//i.test(url)) {
    throw new Error("A Vaideo não forneceu um endereço HTTPS válido para o vídeo.");
  }

  const resposta = await fetch(url);

  if (!resposta.ok || !resposta.body) {
    throw new Error("Não foi possível baixar o vídeo original da Vaideo.");
  }

  const tamanho = Number(resposta.headers.get("content-length") || 0);
  if (tamanho > 200 * 1024 * 1024) {
    throw new Error("O vídeo original ultrapassou o limite de 200 MB.");
  }

  await pipeline(
    Readable.fromWeb(resposta.body),
    fs.createWriteStream(destino)
  );
}

async function montarVideoComFotos(job, videoOriginal) {
  const duracao = job.duration;
  const fotos = job.photos;
  const saida = path.join(job.folder, "video-final.mp4");
  const intervalo = duracao / fotos.length;

  const args = ["-y"];

  for (const foto of fotos) {
    args.push(
      "-loop", "1",
      "-framerate", "30",
      "-t", String(intervalo),
      "-i", foto
    );
  }

  args.push("-i", videoOriginal);

  const filtros = fotos.map((_, i) =>
    `[${i}:v]scale=1080:1920:force_original_aspect_ratio=increase,` +
    `crop=1080:1920,setsar=1,fps=30,format=yuv420p,` +
    `trim=duration=${intervalo},setpts=PTS-STARTPTS[v${i}]`
  );

  const entradas = fotos.map((_, i) => `[v${i}]`).join("");
  filtros.push(
    `${entradas}concat=n=${fotos.length}:v=1:a=0[vfinal]`
  );

  args.push(
    "-filter_complex", filtros.join(";"),
    "-map", "[vfinal]",
    "-map", `${fotos.length}:a?`,
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "23",
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-b:a", "192k",
    "-t", String(duracao),
    "-movflags", "+faststart",
    saida
  );

  await executarFFmpeg(args);
  return saida;
}

app.get("/api/account", async (_req, res) => {
  try {
    res.json(await vaideo("/account"));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/voices", async (req, res) => {
  try {
    const language = encodeURIComponent(req.query.language || "pt");
    res.json(await vaideo(`/voices?language=${language}`));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/videos", upload.array("fotos", 5), async (req, res) => {
  const fotosRecebidas = (req.files || []).map(file => file.path);

  try {
    const {
      prompt,
      duration_sec = 30,
      voice,
      style,
      ai_images = false,
      subtitles = true
    } = req.body || {};

    if (!prompt || prompt.length < 5 || prompt.length > 4000) {
      apagarArquivos(fotosRecebidas);
      return res.status(400).json({
        error: "Informe uma descrição entre 5 e 4.000 caracteres."
      });
    }

    const duration = Number(duration_sec);

    if (!Number.isFinite(duration) || duration < 6 || duration > 300) {
      apagarArquivos(fotosRecebidas);
      return res.status(400).json({
        error: "A duração deve estar entre 6 e 300 segundos."
      });
    }

    const body = {
      prompt,
      duration_sec: duration,
      aspect_ratio: "9:16",
      language: "pt",
      ai_images: String(ai_images) === "true",
      subtitles: String(subtitles) !== "false"
    };

    if (voice && voice !== "none") body.voice = voice;
    if (style) body.style = style;

    const result = await vaideo("/videos", {
      method: "POST",
      headers: {
        "Idempotency-Key": crypto.randomUUID()
      },
      body: JSON.stringify(body)
    });

    const id = result.id || result.video_id;

    if (!id) {
      apagarArquivos(fotosRecebidas);
      throw new Error("A Vaideo não retornou o identificador do vídeo.");
    }

    if (fotosRecebidas.length) {
      const folder = path.join(TEMP_ROOT, String(id).replace(/[^a-zA-Z0-9_-]/g, "_"));
      fs.mkdirSync(folder, { recursive: true });

      const fotosMovidas = [];

      for (const foto of fotosRecebidas) {
        const destino = path.join(folder, path.basename(foto));
        fs.renameSync(foto, destino);
        fotosMovidas.push(destino);
      }

      jobs.set(String(id), {
        photos: fotosMovidas,
        folder,
        duration,
        finalPath: null,
        processing: false,
        error: null
      });
    }

    res.json(result);
  } catch (e) {
    apagarArquivos(fotosRecebidas);
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/videos/:id", async (req, res) => {
  const id = req.params.id;

  try {
    const data = await vaideo(`/videos/${encodeURIComponent(id)}`);
    const job = jobs.get(String(id));
    const status = String(data.status || "").toLowerCase();

    if (status === "failed" && job) {
      apagarArquivos(job.photos);
      jobs.delete(String(id));
    }

    if (status === "completed" && job && !job.finalPath) {
      if (job.processing) {
        return res.json({
          ...data,
          status: "processing",
          message: "Montando o vídeo com suas fotos..."
        });
      }

      job.processing = true;

      try {
        const url = data.video_url || data.url;

        if (!url) {
          throw new Error("A Vaideo concluiu, mas não informou o endereço do vídeo.");
        }

        const original = path.join(job.folder, "video-original.mp4");

        await baixarVideo(url, original);
        job.finalPath = await montarVideoComFotos(job, original);

        apagarArquivos(job.photos);
        apagarArquivos([original]);

        job.photos = [];
      } catch (erro) {
        job.error = erro.message;
        job.processing = false;
        throw erro;
      }
    }

    if (status === "completed" && job && job.finalPath) {
      return res.json({
        ...data,
        status: "completed",
        video_url: `/api/final/${encodeURIComponent(id)}`
      });
    }

    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/final/:id", (req, res) => {
  const job = jobs.get(String(req.params.id));

  if (!job || !job.finalPath || !fs.existsSync(job.finalPath)) {
    return res.status(404).send("Vídeo final ainda não está disponível.");
  }

  res.type("mp4");
  res.sendFile(job.finalPath);
});

app.get("/api/videos/:id/download", async (req, res) => {
  try {
    const key = process.env.VAIDEO_API_KEY;
    if (!key) throw new Error("Configure VAIDEO_API_KEY no Render.");

    const response = await fetch(
      `${API}/videos/${encodeURIComponent(req.params.id)}/download`,
      {
        headers: { Authorization: `Bearer ${key}` },
        redirect: "manual"
      }
    );

    const location = response.headers.get("location");

    if (response.status >= 300 && response.status < 400 && location) {
      return res.redirect(302, location);
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return res.status(response.status).json({
        error: data?.message || "Não foi possível baixar o vídeo."
      });
    }

    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    const mensagem = err.code === "LIMIT_FILE_SIZE"
      ? "Cada foto pode ter no máximo 5 MB."
      : "Envie no máximo 5 fotos.";
    return res.status(400).json({ error: mensagem });
  }

  res.status(400).json({ error: err.message || "Não foi possível receber as fotos." });
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Shopee IA Vídeos rodando na porta ${port}`);
});
