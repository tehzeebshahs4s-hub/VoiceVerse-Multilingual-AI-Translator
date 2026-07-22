"use strict";

// ---- Endpoint resolution (supports local Python backend OR same-origin PHP) ----
// Override via window.API_ENDPOINTS in config.js (e.g. for the Plesk PHP backend).
const EP = window.API_ENDPOINTS || {};
const LANGUAGES_URL = EP.languages || (window.BACKEND_URL + "/languages");
const TRANSLATE_URL = EP.translate || (window.BACKEND_URL + "/translate");
const STT_URL = EP.stt || null; // cloud STT endpoint (undefined on local dev)
const TTS_URL = EP.tts || null; // cloud TTS endpoint (fallback when no native voice)

// ---- Language name -> BCP-47 speech code mapping (for STT/TTS) ----
const LANG_CODES = {
  English: "en-US", Spanish: "es-ES", French: "fr-FR", German: "de-DE",
  Italian: "it-IT", Portuguese: "pt-PT", Russian: "ru-RU", Chinese: "zh-CN",
  Japanese: "ja-JP", Korean: "ko-KR", Arabic: "ar-SA", Hindi: "hi-IN",
  Urdu: "ur-PK", Bengali: "bn-IN", Turkish: "tr-TR", Dutch: "nl-NL",
  Greek: "el-GR", Swedish: "sv-SE", Polish: "pl-PL", Vietnamese: "vi-VN",
  Thai: "th-TH", Indonesian: "id-ID", Malay: "ms-MY", Filipino: "fil-PH",
  Hebrew: "he-IL", Persian: "fa-IR", Punjabi: "pa-IN", Marathi: "mr-IN",
  Tamil: "ta-IN", Telugu: "te-IN", Czech: "cs-CZ", Romanian: "ro-RO",
  Hungarian: "hu-HU", Ukrainian: "uk-UA",
};
const codeFor = (name) => LANG_CODES[name] || "en-US";

// ---- DOM ----
const sourceLang = document.getElementById("sourceLang");
const targetLang = document.getElementById("targetLang");
const swapBtn = document.getElementById("swapBtn");
const conversation = document.getElementById("conversation");
const textInput = document.getElementById("textInput");
const sendBtn = document.getElementById("sendBtn");
const micBtn = document.getElementById("micBtn");
const uploadBtn = document.getElementById("uploadBtn");
const fileInput = document.getElementById("fileInput");
const statusEl = document.getElementById("status");

// ---- State ----
let lastTranslated = "";

// ---- STT engine selection ----
// Two engines: native Web Speech API (fast, desktop Chrome/Edge) or in-browser
// Whisper via transformers.js (universal: mobile, Firefox, Safari). No API key.
const NativeSpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const HAS_NATIVE_STT = !!NativeSpeechRecognition;

let sttState = "idle"; // idle | loading | listening | transcribing
let nativeRecognition = null;
let whisperPipeline = null;
let whisperLoading = null;
let mediaRecorder = null;
let mediaChunks = [];
let mediaStream = null;

const WHISPER_CDN = "https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2/+esm";
const WHISPER_MODEL = "Xenova/whisper-tiny";
const WASM_CDN = "https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2/dist/";

const whisperLangOf = (name) => (LANG_CODES[name] || "en-US").split("-")[0];

function setSttState(state, statusMsg = "", isError = false) {
  sttState = state;
  if (state === "listening") micBtn.classList.add("listening");
  else micBtn.classList.remove("listening");
  if (statusMsg !== null) setStatus(statusMsg, isError);
}

// Voice input uses a unified push-to-talk flow on every browser (MediaRecorder
// -> cloud Groq STT -> in-browser Whisper fallback). It is consistent and works
// on mobile/Firefox/Safari as well as desktop Chrome/Edge.

function dbg(msg) {
  const el = document.getElementById("debugLog");
  if (el) {
    const line = document.createElement("div");
    line.textContent = new Date().toLocaleTimeString() + " — " + msg;
    el.appendChild(line);
    el.scrollTop = el.scrollHeight;
  }
  console.log("[voice]", msg);
}

// Load Whisper lazily on first use (downloads ~40MB model, with progress)
async function loadWhisper() {
  if (whisperPipeline) return whisperPipeline;
  if (whisperLoading) return whisperLoading;
  whisperLoading = (async () => {
    setSttState("loading", "Loading speech engine…");
    let mod;
    try {
      mod = await import(WHISPER_CDN);
    } catch (e) {
      throw new Error("Could not load speech engine (check your connection): " + (e.message || e));
    }
    const { pipeline, env } = mod;
    env.allowLocalModels = false;
    // Pin ONNX runtime WASM files to the matching version on the CDN
    if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
      env.backends.onnx.wasm.wasmPaths = WASM_CDN;
    }
    try {
      whisperPipeline = await pipeline("automatic-speech-recognition", WHISPER_MODEL, {
        progress_callback: (p) => {
          if (p.status === "progress" && p.progress != null) {
            setStatus("Loading speech model… " + Math.round(p.progress) + "%");
          } else if (p.status === "ready") {
            setStatus("Ready…");
          }
        },
      });
    } catch (e) {
      whisperLoading = null;
      throw new Error("Could not initialize speech model (model download may be blocked): " + (e.message || e));
    }
    return whisperPipeline;
  })();
  return whisperLoading;
}

async function startRecording() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("This browser does not expose a microphone. Use Chrome/Edge, or type your message below.");
  }
  let stream;
  try {
    // Keep constraints minimal for maximum device compatibility
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    // Probe what devices the browser can actually see
    let diag = "";
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const mics = devs.filter((d) => d.kind === "audioinput");
      diag = mics.length + " mic(s) visible to browser";
    } catch {
      diag = "device list unavailable";
    }
    let tip = "";
    if (e.name === "NotFoundError" || e.name === "OverconstrainedError")
      tip = "No microphone found. Use a device with a built-in/connected mic.";
    else if (e.name === "NotAllowedError" || e.name === "SecurityError")
      tip = "Mic blocked — click the 🔒 in the address bar and Allow the microphone, then reload.";
    else if (e.name === "NotReadableError")
      tip = "Mic is busy in another app — close it and retry.";
    throw new Error((tip || (e.name + ": " + e.message)) + " [" + diag + "]");
  }
  mediaStream = stream;
  mediaChunks = [];
  const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
  mediaRecorder = new MediaRecorder(mediaStream, mime ? { mimeType: mime } : undefined);
  mediaRecorder.ondataavailable = (e) => { if (e.data.size) mediaChunks.push(e.data); };
  mediaRecorder.start();
}

function stopRecording() {
  return new Promise((resolve) => {
    if (!mediaRecorder) return resolve(new Blob());
    mediaRecorder.onstop = () => {
      const blob = new Blob(mediaChunks, { type: mediaRecorder.mimeType || "audio/webm" });
      if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop());
      mediaRecorder = null;
      resolve(blob);
    };
    mediaRecorder.stop();
  });
}

async function decodeAudio16k(blob) {
  const arrayBuf = await blob.arrayBuffer();
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx({ sampleRate: 16000 });
  try {
    const decoded = await ctx.decodeAudioData(arrayBuf);
    return decoded.getChannelData(0);
  } catch (e) {
    throw new Error("Could not decode recording (" + (e.name || e.message || e) + ")");
  } finally {
    await ctx.close();
  }
}

async function transcribeWithWhisper(blob, langName) {
  const pipe = await loadWhisper();
  const audio = await decodeAudio16k(blob);
  const options = { task: "transcribe" };
  if (sourceLang.value !== "Auto") options.language = whisperLangOf(langName);
  const output = await pipe(audio, options);
  return (output && output.text ? output.text : "").trim();
}

// Cloud STT (Groq Whisper) — fast & accurate; used when configured.
async function transcribeWithCloud(blob, langName) {
  if (!STT_URL) throw new Error("cloud stt disabled");
  const fd = new FormData();
  fd.append("file", blob, "voice.webm");
  if (sourceLang.value !== "Auto") fd.append("language", whisperLangOf(langName));
  const r = await fetch(STT_URL, { method: "POST", body: fd });
  if (!r.ok) {
    const d = await r.json().catch(() => ({}));
    throw new Error(d.detail || ("HTTP " + r.status));
  }
  const d = await r.json();
  return (d.text || "").trim();
}

// Transcribe with cloud first; fall back to in-browser Whisper if unavailable.
async function transcribeAudio(blob, langName) {
  try {
    dbg("Sending audio to cloud STT…");
    const text = await transcribeWithCloud(blob, langName);
    if (text) return text;
  } catch (e) {
    dbg("Cloud STT unavailable (" + (e.message || e) + ") — trying on-device model…");
    setStatus("Cloud STT unavailable — using on-device model…");
  }
  return await transcribeWithWhisper(blob, langName);
}

// ---- File upload (audio/video) -> transcribe -> translate ----
// We use the browser's native decoded sample rate and label the WAV correctly,
// and size chunks by bytes so they stay under Groq's 25 MB cap at any rate.
const MAX_WAV_BYTES = 20 * 1024 * 1024; // ~20 MB per chunk (under Groq 25 MB)

// Encode a Float32Array PCM to a 16-bit mono WAV Blob.
function encodeWav(float32, sampleRate) {
  const buf = new ArrayBuffer(44 + float32.length * 2);
  const v = new DataView(buf);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, "RIFF"); v.setUint32(4, 36 + float32.length * 2, true); ws(8, "WAVE");
  ws(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ws(36, "data"); v.setUint32(40, float32.length * 2, true);
  let off = 44;
  for (let i = 0; i < float32.length; i++) {
    let s = Math.max(-1, Math.min(1, float32[i]));
    s = s < 0 ? s * 0x8000 : s * 0x7fff;
    v.setInt16(off, s, true); off += 2;
  }
  return new Blob([buf], { type: "audio/wav" });
}

// Transcribe one chunk with simple retry on rate-limit.
async function sttChunkWithRetry(wavBlob, langName) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await transcribeWithCloud(wavBlob, langName);
    } catch (e) {
      const msg = (e.message || "") + "";
      const retry = attempt < 2 && /429|rate|limit|timeout/i.test(msg);
      if (!retry) throw e;
      dbg("Chunk STT throttled (" + msg + ") — retrying…");
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  return "";
}

// ---- Image OCR (Tesseract.js, in-browser, no key) ----
const TESSERACT_CDN = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const TESS_LANGS = {
  English: "eng", Spanish: "spa", French: "fra", German: "deu", Italian: "ita",
  Portuguese: "por", Russian: "rus", Chinese: "chi_sim", Japanese: "jpn", Korean: "kor",
  Arabic: "ara", Hindi: "hin", Urdu: "urd", Bengali: "ben", Turkish: "tur", Dutch: "nld",
  Greek: "ell", Swedish: "swe", Polish: "pol", Vietnamese: "vie", Thai: "tha",
  Indonesian: "ind", Hebrew: "heb", Persian: "fas", Punjabi: "pan", Tamil: "tam",
  Telugu: "tel", Czech: "ces", Romanian: "ron", Hungarian: "hun", Ukrainian: "ukr",
};
let _tessLoading = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (_tessLoading) return _tessLoading;
  _tessLoading = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = TESSERACT_CDN;
    s.onload = () => resolve(window.Tesseract);
    s.onerror = () => { _tessLoading = null; reject(new Error("Could not load OCR engine")); };
    document.head.appendChild(s);
  });
  return _tessLoading;
}
async function ocrImage(file, langName) {
  const Tesseract = await loadTesseract();
  const lang = TESS_LANGS[langName] || "eng";
  dbg("OCR worker lang=" + lang);
  const worker = await Tesseract.createWorker(lang, 1, {
    logger: (m) => {
      if (m.status === "recognizing text") {
        setStatus("Reading image… " + Math.round((m.progress || 0) * 100) + "%");
      } else if (m.status) {
        setStatus(m.status.replace(/_/g, " ") + "…");
      }
    },
  });
  try {
    const { data } = await worker.recognize(file);
    return (data && data.text ? data.text : "").trim();
  } finally {
    try { await worker.terminate(); } catch {}
  }
}

// ---- Document text extraction (PDF / Word / text files) ----
const PDFJS_CDN = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js";
const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
const MAMMOTH_CDN = "https://cdn.jsdelivr.net/npm/mammoth@1.6.0/mammoth.browser.min.js";
const TEXT_EXTS = ["txt","md","markdown","csv","tsv","json","xml","html","htm","rtf","log","yaml","yml","ini","py","js","ts","css","java","c","cpp","cs","rb","go","rs","php","sql","sh","bat","ps1","tex"];

function loadScriptOnce(url, globalName, label) {
  if (window[globalName]) return Promise.resolve(window[globalName]);
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.onload = () => (window[globalName] ? resolve(window[globalName]) : reject(new Error(label + " did not initialize")));
    s.onerror = () => reject(new Error("Could not load " + label));
    document.head.appendChild(s);
  });
}
function fileExt(name) { const m = /\.([a-z0-9]+)$/i.exec(name || ""); return m ? m[1].toLowerCase() : ""; }
function isDocument(file) {
  if (file.type.startsWith("text/")) return true;
  if (file.type === "application/pdf" || /word|msword|openxml|document/i.test(file.type)) return true;
  return TEXT_EXTS.includes(fileExt(file.name)) || ["pdf", "docx", "doc"].includes(fileExt(file.name));
}
async function extractPdfText(file) {
  const pdfjsLib = await loadScriptOnce(PDFJS_CDN, "pdfjsLib", "PDF engine");
  pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  const buf = await file.arrayBuffer();
  const doc = await pdfjsLib.getDocument({ data: buf }).promise;
  let text = "";
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    text += content.items.map((it) => it.str).join(" ") + "\n";
    if (doc.numPages > 3 && i % 3 === 0) setStatus("Reading PDF… page " + i + "/" + doc.numPages);
  }
  return text.trim();
}
async function extractDocxText(file) {
  const mammoth = await loadScriptOnce(MAMMOTH_CDN, "mammoth", "DOCX engine");
  const buf = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer: buf });
  return (result.value || "").trim();
}
async function extractDocText(file) {
  const ext = fileExt(file.name);
  if (ext === "pdf") return await extractPdfText(file);
  if (ext === "docx") return await extractDocxText(file);
  if (file.type.startsWith("text/") || TEXT_EXTS.includes(ext)) return (await file.text()).trim();
  // Unknown type: best-effort read as text
  try { return (await file.text()).trim(); } catch { return ""; }
}

async function handleFileUpload(file) {
  if (!file) return;
  dbg("Upload: " + file.name + " (" + Math.round(file.size / 1024) + " KB, " + (file.type || "unknown") + ")");
  if (file.size > 500 * 1024 * 1024) {
    setStatus("File too large (max 500 MB).", true);
    return;
  }
  // Image -> OCR -> translate
  if (file.type.startsWith("image/")) {
    setStatus("Reading image…");
    const langName = sourceLang.value === "Auto" ? "English" : sourceLang.value;
    try {
      const text = await ocrImage(file, langName);
      dbg("OCR result (" + text.length + " chars): " + text.slice(0, 120));
      setStatus("");
      if (text.trim()) handleUserMessage(text.trim());
      else setStatus("No text found in the image. Set the From language to match the sign.", true);
    } catch (e) {
      dbg("OCR failed: " + (e.message || e));
      setStatus("Image OCR failed: " + (e.message || e), true);
    }
    return;
  }
  // Document (PDF/Word/text) -> extract text -> translate
  if (isDocument(file)) {
    setStatus("Reading document…");
    try {
      const text = await extractDocText(file);
      dbg("Document text (" + text.length + " chars): " + text.slice(0, 120));
      setStatus("");
      if (text.trim()) handleUserMessage(text.trim());
      else setStatus("No text found. If it's a scanned/image PDF, upload a photo of it instead.", true);
    } catch (e) {
      dbg("Document extract failed: " + (e.message || e));
      setStatus("Document read failed: " + (e.message || e), true);
    }
    return;
  }
  setStatus("Decoding " + file.name + "…");
  let pcm = null, sr = 0;
  try {
    const arrayBuf = await file.arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    try {
      const audioBuf = await ctx.decodeAudioData(arrayBuf);
      sr = audioBuf.sampleRate;
      pcm = audioBuf.getChannelData(0); // copy out before closing the context
    } finally {
      try { await ctx.close(); } catch {}
    }
  } catch (e) {
    dbg("Decode failed: " + (e.name || "") + ": " + (e.message || e));
    setStatus("Could not read audio from this file (" + (e.name || "error")
      + "). Try mp3/m4a/wav/mp4 in Chrome/Edge.", true);
    return;
  }
  if (!pcm || pcm.length === 0) {
    setStatus("No audio track found in this file.", true);
    return;
  }
  const seconds = pcm.length / sr;
  dbg("Decoded " + Math.round(seconds) + "s @ " + sr + " Hz (" + pcm.length + " samples)");
  if (seconds > 45 * 60) {
    setStatus("Very long file (" + Math.round(seconds / 60) + " min) — may be slow on mobile.", false);
  }

  // chunk size in SAMPLES so each WAV stays under MAX_WAV_BYTES regardless of rate
  const chunkSamples = Math.min(5 * 60 * sr, Math.floor((MAX_WAV_BYTES - 44) / 2));
  const langName = sourceLang.value === "Auto" ? targetLang.value : sourceLang.value;
  const n = Math.max(1, Math.ceil(pcm.length / chunkSamples));
  let full = "";
  for (let i = 0; i < n; i++) {
    const start = i * chunkSamples;
    const slice = pcm.subarray(start, Math.min(start + chunkSamples, pcm.length));
    const wav = encodeWav(slice, sr);
    setStatus(n > 1 ? "Transcribing chunk " + (i + 1) + "/" + n + "…" : "Transcribing…");
    dbg("Uploading chunk " + (i + 1) + "/" + n + " (" + Math.round(wav.size / 1024) + " KB, " + Math.round(slice.length / sr) + "s)");
    try {
      const text = await sttChunkWithRetry(wav, langName);
      if (text) full += (full ? " " : "") + text;
    } catch (e) {
      dbg("Chunk " + (i + 1) + " failed: " + (e.message || e));
      setStatus("Transcription failed on chunk " + (i + 1) + ": " + (e.message || e), true);
      return;
    }
  }
  dbg("Full transcript (" + full.length + " chars): " + full.slice(0, 120));
  setStatus("");
  if (full.trim()) {
    handleUserMessage(full.trim());
  } else {
    setStatus("No speech detected in the file.", true);
  }
}

// ---- Speech Synthesis (TTS) ----
// Use a native voice if the browser has one for the language (instant, offline);
// otherwise use the cloud TTS proxy (Google) which covers Urdu/Arabic/Hindi/etc.
let _ttsAudio = null;
function hasNativeVoiceFor(langName) {
  if (!("speechSynthesis" in window)) return false;
  const code = (LANG_CODES[langName] || "en").slice(0, 2).toLowerCase();
  return window.speechSynthesis.getVoices().some(
    (v) => v.lang && v.lang.toLowerCase().startsWith(code)
  );
}
async function speak(text, langName) {
  if (!text) return;
  if (hasNativeVoiceFor(langName)) {
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = codeFor(langName);
      const voices = window.speechSynthesis.getVoices();
      const code = (LANG_CODES[langName] || "en").slice(0, 2).toLowerCase();
      const match = voices.find((v) => v.lang === utter.lang)
                || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(code));
      if (match) utter.voice = match;
      window.speechSynthesis.speak(utter);
      return;
    } catch { /* fall through to cloud */ }
  }
  if (TTS_URL) {
    try {
      // Cloud TTS caps ~200 chars/request — split long text into pieces.
      const pieces = splitForTts(text, 185);
      for (const piece of pieces) {
        await playCloudTts(piece, langName);
      }
      return;
    } catch (e) { /* ignore */ }
  }
}
// Split text into <=maxLen chunks at word/sentence boundaries for cloud TTS.
function splitForTts(text, maxLen = 185) {
  const words = text.split(/(\s+)/);
  const out = [];
  let cur = "";
  for (const w of words) {
    if ((cur + w).length > maxLen) {
      if (cur.trim()) out.push(cur);
      cur = w.length > maxLen ? w.slice(0, maxLen) : w;
    } else {
      cur += w;
    }
  }
  if (cur.trim()) out.push(cur);
  return out;
}
async function playCloudTts(text, langName) {
  const fd = new FormData();
  fd.append("text", text);
  fd.append("lang", (LANG_CODES[langName] || "en").slice(0, 2));
  const r = await fetch(TTS_URL, { method: "POST", body: fd });
  if (!r.ok) throw new Error("tts http " + r.status);
  const blob = await r.blob();
  await new Promise((resolve) => {
    if (_ttsAudio) { _ttsAudio.pause(); _ttsAudio.src = ""; }
    _ttsAudio = new Audio(URL.createObjectURL(blob));
    _ttsAudio.onended = resolve;
    _ttsAudio.onerror = resolve;
    _ttsAudio.play().catch(resolve);
  });
}
if ("speechSynthesis" in window) window.speechSynthesis.onvoiceschanged = () => {};

// ---- Helpers ----
function setStatus(msg, isError = false) {
  statusEl.textContent = msg;
  statusEl.className = "status" + (isError ? " error" : "") + (msg ? " busy" : "");
}
function clearHint() {
  const hint = conversation.querySelector(".empty-hint");
  if (hint) hint.remove();
}
function addBubble({ who, original, translated, engine }) {
  clearHint();
  const bubble = document.createElement("div");
  bubble.className = "bubble " + who;

  const origEl = document.createElement("div");
  origEl.className = "orig";
  origEl.dir = "auto";
  origEl.textContent = original;
  bubble.appendChild(origEl);

  if (translated) {
    const transEl = document.createElement("div");
    transEl.className = "trans";
    transEl.dir = "auto";
    transEl.textContent = translated;
    bubble.appendChild(transEl);

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = engine ? `via ${engine}` : "";
    const play = document.createElement("button");
    play.className = "play";
    play.textContent = "🔊 Play";
    play.onclick = () => speak(translated, targetLang.value);
    meta.appendChild(play);
    bubble.appendChild(meta);
  }
  conversation.appendChild(bubble);
  conversation.scrollTop = conversation.scrollHeight;
  return bubble;
}

// ---- Core: send a message to the backend and render the result ----
async function handleUserMessage(text) {
  text = (text || "").trim();
  if (!text) return;

  const src = sourceLang.value;
  const tgt = targetLang.value;
  const mine = addBubble({ who: "mine", original: text, translated: null });
  setStatus("Translating…");

  try {
    const resp = await fetch(TRANSLATE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text, source_lang: src, target_lang: tgt, allow_offline: true,
      }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || ("HTTP " + resp.status));
    }
    const data = await resp.json();
    lastTranslated = data.text;

    // Fill in the translation under the user's bubble
    const transEl = document.createElement("div");
    transEl.className = "trans";
    transEl.dir = "auto";
    transEl.textContent = data.text;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `via ${data.engine}`;
    const play = document.createElement("button");
    play.className = "play";
    play.textContent = "🔊 Play";
    play.onclick = () => speak(data.text, tgt);
    meta.appendChild(play);
    mine.appendChild(transEl);
    mine.appendChild(meta);
    conversation.scrollTop = conversation.scrollHeight;

    // Also show as "their" side (the translated message) and speak it
    addBubble({ who: "theirs", original: data.text, translated: null, engine: data.engine });
    speak(data.text, tgt);
    setStatus("");
  } catch (err) {
    setStatus("Translation failed: " + err.message, true);
  }
}

// ---- Events ----
// ---- Voice input (push-to-talk, unified for all browsers) ----
const MAX_REC_SECONDS = 10;
let isRecording = false;
let recTimer = null;
let recCountdown = 0;

async function startVoice() {
  if (isRecording) return;
  dbg("Requesting microphone…");
  try {
    await startRecording();
  } catch (e) {
    dbg("Mic error: " + (e.message || e));
    setStatus((e.message || e), true);
    return;
  }
  isRecording = true;
  micBtn.classList.add("listening");
  recCountdown = MAX_REC_SECONDS;
  dbg("Recording started (auto-sends in " + MAX_REC_SECONDS + "s, or tap to stop)");
  setStatus("🔴 Recording — tap mic to stop (" + recCountdown + "s)");
  recTimer = setInterval(() => {
    recCountdown--;
    if (recCountdown <= 0) {
      dbg("Reached max time — auto-sending");
      stopVoice();
    } else {
      setStatus("🔴 Recording — tap mic to stop (" + recCountdown + "s)");
    }
  }, 1000);
}

async function stopVoice() {
  if (!isRecording) return;
  if (recTimer) { clearInterval(recTimer); recTimer = null; }
  isRecording = false;
  micBtn.classList.remove("listening");
  setStatus("Transcribing…");
  let blob;
  try {
    blob = await stopRecording();
    dbg("Captured " + Math.round(blob.size / 1024) + " KB, " + (blob.type || "audio"));
  } catch (e) {
    dbg("Stop failed: " + (e.message || e));
    setStatus("Recording failed: " + (e.message || e), true);
    return;
  }
  if (!blob.size) { setStatus("No audio captured — try again.", true); return; }
  const src = sourceLang.value;
  try {
    const text = await transcribeAudio(blob, src === "Auto" ? targetLang.value : src);
    dbg("Transcript: " + (text || "(empty)"));
    setStatus("");
    if (text) handleUserMessage(text);
    else setStatus("Didn't catch that — try again.", true);
  } catch (e) {
    dbg("Transcribe failed: " + (e.message || e));
    setStatus("Transcription failed: " + (e.message || e), true);
  }
}

micBtn.addEventListener("click", () => {
  if (isRecording) stopVoice();
  else startVoice();
});

sendBtn.addEventListener("click", () => {
  handleUserMessage(textInput.value);
  textInput.value = "";
});
uploadBtn.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  const f = fileInput.files && fileInput.files[0];
  fileInput.value = ""; // allow re-selecting the same file
  if (f) {
    uploadBtn.classList.add("busy");
    handleFileUpload(f).finally(() => uploadBtn.classList.remove("busy"));
  }
});
textInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    handleUserMessage(textInput.value);
    textInput.value = "";
  }
});

swapBtn.addEventListener("click", () => {
  if (sourceLang.value === "Auto") return; // can't swap from auto
  const a = sourceLang.value;
  sourceLang.value = targetLang.value;
  targetLang.value = a;
});

// ---- Populate language dropdowns ----
async function loadLanguages() {
  let list = ["English", "Spanish", "French", "German", "Italian",
    "Portuguese", "Russian", "Chinese", "Japanese", "Korean", "Arabic",
    "Hindi", "Urdu", "Turkish", "Dutch", "Indonesian", "Vietnamese",
    "Thai", "Korean", "Polish", "Swedish"];
  try {
    const resp = await fetch(LANGUAGES_URL);
    if (resp.ok) {
      const data = await resp.json();
      if (data.languages && data.languages.length) list = data.languages;
    }
  } catch {
    /* offline defaults are fine */
  }
  for (const sel of [sourceLang, targetLang]) sel.innerHTML = "";
  for (const lang of list) {
    sourceLang.add(new Option(lang, lang));
    targetLang.add(new Option(lang, lang));
  }
  sourceLang.value = "Auto";
  targetLang.value = "English";
}

loadLanguages();
