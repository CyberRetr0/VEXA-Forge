<p align="center"><img src="app/public/icon.svg" alt="" width="120"></p>

<h1 align="center">VEXA Forge</h1>

<p align="center"><b>Your own AI coder, picture maker and video maker, running on your PC.</b></p>

![Home screen](docs/home.jpg)

Point it at a project folder, say what you want in normal words, and walk away. It starts fresh sessions by itself until the work is done, it gets stuck, or it needs you.

## What it does

- **Codes on its own.** Runs session after session with a memory kept in plain files, runs your tests after each one, and saves a git checkpoint you can undo. Undo keeps a copy of what it removes.
- **Improves your prompt.** The wand button turns a rough idea into a detailed task. You read and edit it before sending.
- **Takes pictures in chat.** Paste, drop or attach screenshots (needs a model that can see).
- **Studio.** Make pictures, change your own pictures, and make short videos.
- **Live GPU dashboard.** Memory, load, temperature and power for every card.
- **Models.** Download from Ollama or Hugging Face, with a check of what fits your GPU, a speed test, and a clear message when a model is too big. Load one ahead of time, and choose how long it stays in graphics memory.
- **Hand the work over.** One button packs what was asked, what is done and what comes next into `HANDOFF.md`; another copies the whole chat.
- **Stays out of the way.** Queue messages while it works, get notified when it finishes, free the GPU for gaming with one click.

![Studio](docs/studio.jpg)

## You need

| | |
|---|---|
| Windows 10 or 11 | |
| NVIDIA GPU | 12 GB or more is comfortable. Two cards are used together. |
| [Ollama](https://ollama.com/download) | runs the models |
| [Kilo Code](https://marketplace.visualstudio.com/items?itemName=kilocode.Kilo-Code) extension for VS Code | the coding agent VEXA Forge drives |
| [Node.js](https://nodejs.org) 20+ | only if you run from source |

## Start

Installer: download the `.exe` from [Releases](https://github.com/CyberRetr0/VEXA-Forge/releases/latest) and run it. It is not code-signed, so Windows may say "unknown publisher": press **More info**, then **Run anyway**.

From source:

```bash
git clone https://github.com/CyberRetr0/VEXA-Forge
cd VEXA-Forge
node app/server.js
```

The home screen tells you what is still missing. Then:

1. **Add folder**, pick a project.
2. Open **Models** and download one. For coding, `qwen3-coder:30b` (24 GB of GPU memory) or `qwen3:14b` (12 to 16 GB) are good starts.
3. Type the task and press Enter.

## Pictures and video (optional)

1. Unpack the [ComfyUI portable build for NVIDIA](https://github.com/Comfy-Org/ComfyUI/releases) into `ImageGen` in your user folder, so that `ImageGen\ComfyUI_windows_portable` exists. (Or set `COMFY_DIR`.)
2. Put an SDXL `.safetensors` model in `ComfyUI\models\checkpoints`.
3. For video, add the Wan 2.2 5B files from [Comfy-Org](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged):
   - `diffusion_models\wan2.2_ti2v_5B_fp16.safetensors`
   - `vae\wan2.2_vae.safetensors`
   - `text_encoders\umt5_xxl_fp8_e4m3fn_scaled.safetensors`

## Privacy and safety

- The server listens on `127.0.0.1` only and refuses requests from other websites.
- With local models nothing leaves your PC. If you add a cloud provider, your project files and conversation go to that service, and the app asks first.
- **The AI can edit files and run commands in the project you give it, without asking each time.** Use a git repository or keep a backup. By default it cannot read `.env` files, work outside the project folder with its file tools, or run `git push`. These are guard rails, not a sandbox: a command it runs can still reach the rest of your PC. Your own rules for commands and outside folders in `kilo.jsonc` come first.
- Image models have no built-in content filter here. You are responsible for what you make, and for following each model's licence and your local law.

## Develop

No dependencies, no build step: plain Node.js, HTML, CSS and JavaScript.

```bash
node --test "app/test/*.test.js"
```

Installer (needs Rust and Node): `cd tauri`, `npm install`, `powershell -File prepare.ps1`, `npx tauri build`.

## Licence

MIT. See [LICENSE](LICENSE). The model files you download have their own licences.
