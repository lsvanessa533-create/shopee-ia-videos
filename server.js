import express from "express";
import path from "path";
import { fileURLToPath } from "url";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use(express.json({limit:"1mb"}));
app.use(express.static(path.join(__dirname,"public")));

const API = "https://api.vivideo.ai/v1";
function apiKey(req) {
  return process.env.VIVIDEO_API_KEY;
}
async function vivideo(pathname, options={}) {
  const key = process.env.VIVIDEO_API_KEY;
  if (!key) throw new Error("Configure VIVIDEO_API_KEY no servidor antes de usar.");
  const response = await fetch(API + pathname, {
    ...options,
    headers: {
      "Authorization": `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(()=>({}));
  if (!response.ok) {
    const message = data?.error?.message || data?.message || `Vivideo retornou HTTP ${response.status}`;
    const error = new Error(message); error.status=response.status; throw error;
  }
  return data;
}
app.get("/api/account", async (_req,res)=>{
  try { res.json(await vivideo("/me")); }
  catch(e){res.status(e.status||500).json({error:e.message});}
});
app.get("/api/voices", async (_req,res)=>{
  try { res.json(await vivideo("/voices")); }
  catch(e){res.status(e.status||500).json({error:e.message});}
});
app.get("/api/models", async (_req,res)=>{
  try { res.json(await vivideo("/models")); }
  catch(e){res.status(e.status||500).json({error:e.message});}
});
app.post("/api/videos", async (req,res)=>{
  try {
    const {prompt, mode="auto", duration_seconds=15, voice_id, model, image_url} = req.body || {};
    if (!prompt || prompt.length>5000) return res.status(400).json({error:"Informe um prompt de até 5.000 caracteres."});
    const body = {mode, prompt, duration_seconds:Number(duration_seconds)};
    if (mode==="auto" && voice_id) body.voice_id=voice_id;
    if (mode==="manual") {
      if (model) body.model=model;
      body.aspect_ratio="9:16";
      body.resolution="720p";
      if (image_url) body.image_url=image_url;
    }
    const result = await vivideo("/videos", {
      method:"POST",
      headers:{"Idempotency-Key":crypto.randomUUID()},
      body:JSON.stringify(body)
    });
    res.json(result);
  } catch(e){res.status(e.status||500).json({error:e.message});}
});
app.get("/api/videos/:id", async (req,res)=>{
  try { res.json(await vivideo("/videos/"+encodeURIComponent(req.params.id))); }
  catch(e){res.status(e.status||500).json({error:e.message});}
});
app.get("*", (_req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
const port=process.env.PORT||3000;
app.listen(port,()=>console.log(`Shopee IA Vídeos rodando na porta ${port}`));
