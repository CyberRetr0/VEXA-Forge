// Picture and video generation: a thin client for a local ComfyUI, started on demand.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const C = require('./core');
const E = require('./engine');

const DIR = process.env.COMFY_DIR || path.join(os.homedir(), 'ImageGen', 'ComfyUI_windows_portable');
const URL_ = 'http://127.0.0.1:8188';
const PY = path.join(DIR, 'python_embeded', 'python.exe');
const OUT = path.join(DIR, 'ComfyUI', 'output');
const MODELS = path.join(DIR, 'ComfyUI', 'models');
const VIDEO = { unet: 'wan2.2_ti2v_5B_fp16.safetensors', clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', vae: 'wan2.2_vae.safetensors' };
const SIZES = { square: [1024, 1024], wide: [1344, 768], tall: [768, 1344] };
const VSIZES = { square: [704, 704], wide: [1024, 576], tall: [576, 1024] };
const NAME = /^(video\/)?[\w\- ]+(\.[\w\- ]+)*\.(png|mp4)$/;

const get = async (p) => (await fetch(URL_ + p, { signal: AbortSignal.timeout(4000) })).json();
const up = () => get('/system_stats').then(() => true, () => false);
const list = (dir) => { try { return fs.readdirSync(dir); } catch (e) { return []; } };

function info() {
  const files = ['', 'video/'].flatMap((sub) => list(path.join(OUT, sub)).filter((f) => /\.(png|mp4)$/.test(f)).map((f) => ({ f: sub + f, at: fs.statSync(path.join(OUT, sub, f)).mtimeMs })))
    .sort((a, b) => b.at - a.at).slice(0, 30).map((x) => x.f);
  const has = (d, f) => fs.existsSync(path.join(MODELS, d, f));
  return {
    installed: fs.existsSync(PY), models: list(path.join(MODELS, 'checkpoints')).filter((f) => f.endsWith('.safetensors')), files,
    video: has('diffusion_models', VIDEO.unet) && has('text_encoders', VIDEO.clip) && has('vae', VIDEO.vae),
  };
}

let starting = null;
function ensure() {
  if (!starting) starting = (async () => {
    if (await up()) return true;
    const args = ['-s', path.join('ComfyUI', 'main.py'), '--windows-standalone-build', '--listen', '127.0.0.1', '--port', '8188', '--disable-auto-launch'];
    const gpus = (await C.hardware()).gpus;   // use the smallest card, so the big one stays with the chat model
    if (gpus.length > 1) args.push('--cuda-device', String(gpus.reduce((best, g, i) => g.totalMB < gpus[best].totalMB ? i : best, 0)));
    spawn(PY, args, { cwd: DIR, env: Object.assign({}, process.env, { CUDA_DEVICE_ORDER: 'PCI_BUS_ID' }), detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
    for (let i = 0; i < 120; i++) { await new Promise((r) => setTimeout(r, 1000)); if (await up()) return true; }
    return false;
  })().finally(() => { starting = null; });
  return starting;
}

// hand an uploaded picture (data URL) to ComfyUI and return the name it stored it under
async function upload(dataUrl) {
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Use a PNG, JPG or WEBP picture.');
  const form = new FormData();
  form.append('image', new Blob([Buffer.from(m[2], 'base64')], { type: 'image/' + m[1] }), 'forge_' + Date.now() + '.' + m[1].replace('jpeg', 'jpg'));
  const j = await (await fetch(URL_ + '/upload/image', { method: 'POST', body: form })).json();
  return j.name;
}

const node = (class_type, inputs) => ({ class_type, inputs });
const seed = () => Math.floor(Math.random() * 1e15);

// new picture, or (with a start picture) a changed version of it
function imageFlow({ model, text, negative, size, start, strength }) {
  const [width, height] = SIZES[size] || SIZES.square;
  const wf = {
    ckpt: node('CheckpointLoaderSimple', { ckpt_name: model }),
    pos: node('CLIPTextEncode', { text, clip: ['ckpt', 1] }),
    neg: node('CLIPTextEncode', { text: negative, clip: ['ckpt', 1] }),
    latent: node('EmptyLatentImage', { width, height, batch_size: 1 }),
    sample: node('KSampler', { seed: seed(), steps: 25, cfg: 5, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 1, model: ['ckpt', 0], positive: ['pos', 0], negative: ['neg', 0], latent_image: ['latent', 0] }),
    decode: node('VAEDecode', { samples: ['sample', 0], vae: ['ckpt', 2] }),
    save: node('SaveImage', { filename_prefix: 'forge', images: ['decode', 0] }),
  };
  if (start) {
    wf.load = node('LoadImage', { image: start });
    wf.scaled = node('ImageScaleToTotalPixels', { image: ['load', 0], upscale_method: 'lanczos', megapixels: 1, resolution_steps: 8 });
    wf.latent = node('VAEEncode', { pixels: ['scaled', 0], vae: ['ckpt', 2] });
    wf.sample.inputs.denoise = Math.min(0.95, Math.max(0.2, Number(strength) || 0.6));
  }
  return wf;
}

// short clip from a description, optionally starting from a picture
function videoFlow({ text, negative, size, seconds, start }) {
  const [width, height] = VSIZES[size] || VSIZES.wide;
  const length = Math.min(5, Math.max(1, Number(seconds) || 3)) * 24 + 1;
  const wf = {
    unet: node('UNETLoader', { unet_name: VIDEO.unet, weight_dtype: 'default' }),
    clip: node('CLIPLoader', { clip_name: VIDEO.clip, type: 'wan' }),
    vae: node('VAELoader', { vae_name: VIDEO.vae }),
    shift: node('ModelSamplingSD3', { model: ['unet', 0], shift: 8 }),
    pos: node('CLIPTextEncode', { text, clip: ['clip', 0] }),
    neg: node('CLIPTextEncode', { text: negative, clip: ['clip', 0] }),
    latent: node('Wan22ImageToVideoLatent', { vae: ['vae', 0], width, height, length, batch_size: 1 }),
    sample: node('KSampler', { seed: seed(), steps: 20, cfg: 5, sampler_name: 'uni_pc', scheduler: 'simple', denoise: 1, model: ['shift', 0], positive: ['pos', 0], negative: ['neg', 0], latent_image: ['latent', 0] }),
    decode: node('VAEDecodeTiled', { samples: ['sample', 0], vae: ['vae', 0], tile_size: 256, overlap: 64, temporal_size: 64, temporal_overlap: 8 }),
    video: node('CreateVideo', { images: ['decode', 0], fps: 24 }),
    save: node('SaveVideo', { video: ['video', 0], filename_prefix: 'video/forge', format: 'auto', codec: 'auto' }),
  };
  if (start) { wf.load = node('LoadImage', { image: start }); wf.latent.inputs.start_image = ['load', 0]; }
  return wf;
}

async function generate(b) {
  const text = String(b.prompt || '').trim().slice(0, 2000);
  if (!text) return { ok: false, error: 'Describe what you want first.' };
  const i = info(), video = b.kind === 'video';
  if (!i.installed) return { ok: false, error: 'ComfyUI is not installed in ' + DIR };
  if (video ? !i.video : !i.models.length) return { ok: false, error: video ? 'The video model is not downloaded yet.' : 'No image model in ComfyUI/models/checkpoints.' };
  if (b.kind === 'edit' && !b.image) return { ok: false, error: 'Add the picture you want to change.' };
  // an idle chat model still holds GPU memory; unload it so this fits
  if (!E.isBusy()) for (const m of C.getOllama().models) await fetch(C.OLLAMA + '/api/generate', { method: 'POST', body: JSON.stringify({ model: m.name, keep_alive: 0 }) }).catch(() => {});
  if (!(await ensure())) return { ok: false, error: 'ComfyUI did not start.' };
  const o = { text, negative: String(b.negative || 'blurry, low quality, deformed').slice(0, 1000), size: b.size, seconds: b.seconds, strength: b.strength, model: i.models.includes(b.model) ? b.model : i.models[0] };
  if (b.image) o.start = await upload(b.image);
  const j = await (await fetch(URL_ + '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: video ? videoFlow(o) : imageFlow(o) }) })).json();
  return j.prompt_id ? { ok: true, id: j.prompt_id } : { ok: false, error: JSON.stringify(j.node_errors && Object.keys(j.node_errors).length ? j.node_errors : j.error || j).slice(0, 400) };
}

// ComfyUI keeps models in RAM (10 GB and more); give it back after a quiet spell
const free = () => fetch(URL_ + '/free', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5000) }).catch(() => {});
let freeTimer = null;
function freeLater() {
  clearTimeout(freeTimer);
  freeTimer = setTimeout(free, 180000);
  freeTimer.unref();
}

async function status(id) {
  if (!/^[\w-]+$/.test(id)) return { done: true, error: 'bad id' };
  try {
    const h = (await get('/history/' + id))[id];
    if (!h) return { done: false };
    freeLater();
    const files = Object.values(h.outputs || {}).flatMap((o) => (o.images || []).filter((x) => x.type === 'output').map((x) => (x.subfolder ? x.subfolder.replace(/\\/g, '/') + '/' : '') + x.filename));
    return files.length ? { done: true, files } : { done: true, error: 'It failed. The GPU may be full: stop running chats and try again.' };
  } catch (e) { return { done: true, error: 'ComfyUI stopped answering.' }; }
}

function file(name) {
  if (!NAME.test(name)) return null;
  try { return fs.readFileSync(path.join(OUT, name)); } catch (e) { return null; }
}

module.exports = { free, info, generate, status, file, NAME, imageFlow, videoFlow };
