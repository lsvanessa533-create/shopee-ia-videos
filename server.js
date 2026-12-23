
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import crypto from "crypto";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const API = "https://app2.vaideo.org/api/v1";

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

app.post("/api/videos", async (req, res) => {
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
      return res.status(400).json({
        error: "Informe uma descrição entre 5 e 4.000 caracteres."
      });
    }

    const duration = Number(duration_sec);

    if (!Number.isFinite(duration) || duration < 6 || duration > 300) {
      return res.status(400).json({
        error: "A duração deve estar entre 6 e 300 segundos."
      });
    }

    const body = {
      prompt,
      duration_sec: duration,
      aspect_ratio: "9:16",
      language: "pt",
      ai_images: Boolean(ai_images),
      subtitles: Boolean(subtitles)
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

    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/videos/:id", async (req, res) => {
  try {
    res.json(
      await vaideo(`/videos/${encodeURIComponent(req.params.id)}`)
    );
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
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

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Shopee IA Vídeos rodando na porta ${port}`);
});
