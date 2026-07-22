<?php
// Copy this file to "config.php" and fill in your real keys.
// The real config.php is gitignored and must NEVER be committed.
return [
    // LLM translation endpoint (OpenAI-compatible, e.g. jugaar.ai)
    'api_key'  => 'sk-proxy-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    'base_url' => 'https://llm2.jugaar.ai/v1',
    'model'    => 'opencode:deepseek-v4-flash',

    // Cloud Speech-to-Text (Groq Whisper). Get a FREE key at https://console.groq.com/keys
    'groq_api_key'    => 'gsk_xxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    'groq_stt_model'  => 'whisper-large-v3-turbo',
];
