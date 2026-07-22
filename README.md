# 🗣️ VoiceVerse — Multilingual AI Translator

A universal, browser-based translator that handles **speech, text, images, audio, video, and documents** (PDF/Word) and speaks the translation aloud in 35+ languages — including Urdu, Arabic, Chinese, and Hindi.

**🌐 Live:** https://voice.s4s.tehzeeb.to.frosty-cerf.88-99-136-37.plesk.page/

---

## ✨ Features

| Input | How it works |
|---|---|
| 🎤 **Live speech** | Push-to-talk mic (10 s auto-stop) → Groq Whisper transcription |
| ⌨️ **Typed text** | Instant translation |
| 🖼️ **Image** | In-browser OCR (Tesseract.js) reads signs, menus, documents |
| 🎙️ **Audio / 🎬 Video** | Decoded + auto-chunked → Groq Whisper transcription |
| 📄 **PDF / Word / Text** | Text extracted in-browser (pdf.js / mammoth.js) |

Every result is **translated** (Google Translate, ~0.6 s, with LLM fallback + cache) and **spoken aloud** — cloud TTS covers languages browsers can't voice natively (Urdu, Arabic, Chinese…). RTL rendering is automatic for right-to-left scripts.

## 🧱 Architecture

```
voice/
├── frontend/                 # Static UI (vanilla JS, no build step)
│   ├── index.html  style.css  app.js  config.js
├── plesk/                    # Production PHP backend (same-origin, no CORS)
│   └── api/
│       ├── translate.php     # Google Translate → LLM fallback → on-disk cache
│       ├── stt.php           # Speech-to-text via Groq Whisper
│       ├── tts.php           # Cloud TTS proxy (Google, 100+ langs)
│       ├── languages.php
│       ├── config.example.php  # ← copy to config.php (gitignored)
│       └── .user.ini         # PHP upload limits
├── backend/                  # OPTIONAL Python FastAPI version (local dev / Render)
└── netlify.toml, render.yaml # Deploy configs
```

**Why client-side extraction?** Image OCR, audio decode, and document parsing all run in the browser (Tesseract.js, pdf.js, mammoth.js, transformers.js) — no server-side binaries or API keys required for those steps. The PHP backend is a thin proxy for the keyed services (Groq STT, Google Translate/TTS) and the LLM fallback.

## 🔑 Keys / credentials

Copy the template and add your keys (the real `config.php` is gitignored):

```bash
cp plesk/api/config.example.php plesk/api/config.php
```

- **Groq** (free) — speech-to-text: https://console.groq.com/keys
- **LLM** (optional) — translation fallback: any OpenAI-compatible endpoint
- Google Translate / TTS use the free public endpoints (no key)

## 🚀 Run

### Production (PHP on any host, e.g. Plesk)
1. Upload `frontend/*` to the web root, and `plesk/api/*` to `api/`.
2. Create `api/config.php` from the example with your Groq key.
3. Copy `plesk/config.js` over `frontend/config.js` (points to the PHP endpoints).
4. Open the site in **Chrome or Edge** (broadest codec support).

### Local Python backend (optional, for development)
```powershell
cd backend
pip install -r requirements.txt
copy .env.example .env       # add your LLM key
uvicorn main:app --reload --port 8000
```
Then open `frontend/index.html`.

## 🧩 Engine fallback chain (robustness)

- **STT:** native Web Speech API → Groq cloud → in-browser Whisper (transformers.js)
- **Translate:** cache → Google Translate → LLM
- **TTS:** native voice (if present) → cloud Google TTS
- **Image:** Tesseract.js (30+ languages)
- **Documents:** pdf.js / mammoth.js / plain-text read

A **Diagnostics panel** in the UI logs every step, so failures are transparent.

## 🛠️ Tech

JavaScript (vanilla), PHP, Groq Whisper, Google Translate, OpenAI-compatible LLM, Tesseract.js, pdf.js, mammoth.js, transformers.js.

## 📝 Notes

- Scanned/image-only PDFs have no embedded text — upload a photo of them instead (OCR path).
- First use of OCR/Whisper downloads a language/model once, then it's cached by the browser.
- See `.gitignore` — `config.php`, `.env`, and the `cache/` dir are never committed.
