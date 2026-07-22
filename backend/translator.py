"""Hybrid translator: LLM (OpenAI-compatible) primary, Argos Translate offline fallback."""
from __future__ import annotations

import logging
import os
from typing import Optional

from dotenv import load_dotenv
from openai import OpenAI

load_dotenv()

logger = logging.getLogger("translator")

API_KEY = os.getenv("OPENAI_API_KEY", "")
BASE_URL = os.getenv("OPENAI_BASE_URL", "https://llm2.jugaar.ai/v1")
DEFAULT_MODEL = os.getenv("TRANSLATE_MODEL", "opencode:deepseek-v4-flash")

_client: Optional[OpenAI] = None


def get_client() -> Optional[OpenAI]:
    global _client
    if not API_KEY:
        return None
    if _client is None:
        _client = OpenAI(api_key=API_KEY, base_url=BASE_URL)
    return _client


def translate_with_llm(text: str, source_lang: str, target_lang: str,
                       model: str = DEFAULT_MODEL) -> str:
    """Translate using the OpenAI-compatible LLM endpoint."""
    client = get_client()
    if client is None:
        raise RuntimeError("OPENAI_API_KEY not configured")

    src_phrase = source_lang if source_lang.lower() in ("auto", "auto-detect") else source_lang
    if source_lang.lower() in ("auto", "auto-detect"):
        instruction = (
            f"Detect the source language automatically, then translate the "
            f"following text into {target_lang}. "
            f"Reply with ONLY the translation, no quotes, no explanations."
        )
    else:
        instruction = (
            f"Translate the following text from {src_phrase} into {target_lang}. "
            f"Reply with ONLY the translation, no quotes, no explanations."
        )

    resp = client.chat.completions.create(
        model=model,
        temperature=0,
        messages=[
            {"role": "system", "content": "You are a professional translator for travelers."},
            {"role": "user", "content": f"{instruction}\n\nText: {text}"},
        ],
    )
    return (resp.choices[0].message.content or "").strip()


def translate_with_argos(text: str, source_lang: str, target_lang: str) -> str:
    """Offline fallback using Argos Translate. Downloads language packs on demand.

    Raises if argostranslate is not installed or the pair is unavailable.
    """
    import argostranslate.translate as at_translate
    import argostranslate.package as at_package

    at_package.update_package_index()
    available = at_package.get_available_packages()

    def norm(name: str) -> str:
        return name.strip().lower().split("(")[0].strip()

    src = norm(source_lang)
    tgt = norm(target_lang)

    installed = at_translate.get_installed_packages()
    package = next(
        (p for p in available
         if p.from_name.lower() == src and p.to_name.lower() == tgt),
        None,
    )

    if package is not None and package not in installed:
        logger.info("Downloading Argos pack: %s -> %s", src, tgt)
        download_path = package.download()
        at_package.install_from_path(download_path)

    if source_lang.lower() in ("auto", "auto-detect"):
        return at_translate.translate(text, "", tgt)

    installed_langs = at_translate.get_installed_languages()
    from_lang = next((l for l in installed_langs if l.name.lower() == src), None)
    to_lang = next((l for l in installed_langs if l.name.lower() == tgt), None)
    if from_lang is None or to_lang is None:
        raise RuntimeError(
            f"Offline pair '{src}' -> '{tgt}' not available. "
            f"Connect to internet once to download it."
        )
    translation = from_lang.get_translation(to_lang)
    return translation.translate(text)


def translate(text: str, source_lang: str, target_lang: str,
              model: str = DEFAULT_MODEL, allow_offline: bool = True) -> dict:
    """Try LLM first; fall back to offline Argos Translate on failure.

    Returns dict with keys: text, engine ('llm' | 'offline'), source, target.
    """
    text = (text or "").strip()
    if not text:
        return {"text": "", "engine": "none", "source": source_lang, "target": target_lang}

    # Primary: LLM
    try:
        result = translate_with_llm(text, source_lang, target_lang, model=model)
        if result:
            return {"text": result, "engine": "llm",
                    "source": source_lang, "target": target_lang}
    except Exception as exc:  # noqa: BLE001
        logger.warning("LLM translation failed: %s", exc)

    # Fallback: offline
    if allow_offline:
        try:
            result = translate_with_argos(text, source_lang, target_lang)
            return {"text": result, "engine": "offline",
                    "source": source_lang, "target": target_lang}
        except Exception as exc:  # noqa: BLE001
            logger.error("Offline translation failed: %s", exc)
            raise RuntimeError(
                "Translation unavailable: the online service failed and no "
                "offline language pack is installed for this pair."
            ) from exc

    raise RuntimeError("Translation unavailable: online service failed.")
