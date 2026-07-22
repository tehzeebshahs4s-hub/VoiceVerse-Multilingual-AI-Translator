"""FastAPI server for the Voice Translator app."""
from __future__ import annotations

import logging
import os

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

import translator

load_dotenv()

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("main")

app = FastAPI(title="Voice Translator API", version="1.0.0")

# Allow the frontend (local file, localhost, Netlify) to call this API.
allowed_origins = [
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://localhost:5500",
    "null",  # opened directly as a file://
]
extra = os.getenv("CORS_ORIGINS")
if extra:
    allowed_origins += [o.strip() for o in extra.split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

DEFAULT_MODEL = os.getenv("TRANSLATE_MODEL", "opencode:deepseek-v4-flash")


class TranslateRequest(BaseModel):
    text: str
    source_lang: str = "Auto"
    target_lang: str = "English"
    model: str | None = None
    allow_offline: bool = True


@app.get("/health")
def health():
    return {
        "status": "ok",
        "model": DEFAULT_MODEL,
        "llm_configured": bool(os.getenv("OPENAI_API_KEY")),
    }


@app.get("/languages")
def languages():
    """Common languages for the dropdowns. Browsers' Web Speech API + LLM
    support many more; these cover the main travel languages."""
    return {
        "languages": [
            "Auto", "English", "Spanish", "French", "German", "Italian",
            "Portuguese", "Russian", "Chinese", "Japanese", "Korean",
            "Arabic", "Hindi", "Urdu", "Bengali", "Turkish", "Dutch",
            "Greek", "Swedish", "Polish", "Vietnamese", "Thai", "Indonesian",
            "Malay", "Filipino", "Hebrew", "Persian", "Punjabi", "Marathi",
            "Tamil", "Telugu", "Czech", "Romanian", "Hungarian", "Ukrainian",
        ]
    }


@app.post("/translate")
def translate_endpoint(req: TranslateRequest):
    if not (req.text or "").strip():
        raise HTTPException(status_code=400, detail="text is required")
    try:
        result = translator.translate(
            text=req.text,
            source_lang=req.source_lang,
            target_lang=req.target_lang,
            model=req.model or DEFAULT_MODEL,
            allow_offline=req.allow_offline,
        )
        return result
    except Exception as exc:  # noqa: BLE001
        logger.exception("Translation failed")
        raise HTTPException(status_code=502, detail=str(exc)) from exc


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
