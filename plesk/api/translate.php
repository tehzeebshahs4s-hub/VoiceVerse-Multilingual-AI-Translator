<?php
// Translation endpoint for the Voice Translator.
// Engine order: on-disk CACHE -> Google Translate (fast, free, ~0.3s) -> LLM (jugaar.ai) fallback.
header('Content-Type: application/json; charset=utf-8');

function fail($msg, $code = 502) {
    http_response_code($code);
    echo json_encode(['detail' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

// --- read + validate input ---
$raw = file_get_contents('php://input');
$body = json_decode($raw, true);
if (!is_array($body)) $body = $_POST;

$text = isset($body['text']) ? trim((string)$body['text']) : '';
if ($text === '') fail('text is required', 400);
$source_lang = isset($body['source_lang']) ? trim((string)$body['source_lang']) : 'Auto';
$target_lang = isset($body['target_lang']) ? trim((string)$body['target_lang']) : 'English';

$cfg = include __DIR__ . '/config.php';
$apiKey  = $cfg['api_key'];
$baseUrl = rtrim($cfg['base_url'], '/');
$model   = isset($body['model']) && $body['model'] !== '' ? $body['model'] : $cfg['model'];

// --- cache lookup (instant on repeat phrases) ---
$cacheDir = __DIR__ . '/cache';
if (!is_dir($cacheDir)) { @mkdir($cacheDir, 0775, true); }
$cacheKey = hash('sha256', $source_lang . '|' . $target_lang . '|' . mb_strtolower($text, 'UTF-8'));
$cacheFile = $cacheDir . '/' . $cacheKey . '.json';
if (is_file($cacheFile)) {
    $cached = json_decode(@file_get_contents($cacheFile), true);
    if (isset($cached['text']) && $cached['text'] !== '') {
        echo json_encode(['text' => $cached['text'], 'engine' => 'cache',
            'source' => $source_lang, 'target' => $target_lang], JSON_UNESCAPED_UNICODE);
        exit;
    }
}

// --- language name -> Google Translate code ---
function google_code($name) {
    $n = strtolower(trim($name));
    $map = [
        'auto' => 'auto', 'english' => 'en', 'spanish' => 'es', 'french' => 'fr',
        'german' => 'de', 'italian' => 'it', 'portuguese' => 'pt', 'russian' => 'ru',
        'chinese' => 'zh-CN', 'japanese' => 'ja', 'korean' => 'ko', 'arabic' => 'ar',
        'hindi' => 'hi', 'urdu' => 'ur', 'bengali' => 'bn', 'turkish' => 'tr',
        'dutch' => 'nl', 'greek' => 'el', 'swedish' => 'sv', 'polish' => 'pl',
        'vietnamese' => 'vi', 'thai' => 'th', 'indonesian' => 'id', 'malay' => 'ms',
        'filipino' => 'tl', 'hebrew' => 'he', 'persian' => 'fa', 'punjabi' => 'pa',
        'marathi' => 'mr', 'tamil' => 'ta', 'telugu' => 'te', 'czech' => 'cs',
        'romanian' => 'ro', 'hungarian' => 'hu', 'ukrainian' => 'uk',
    ];
    return $map[$n] ?? substr($n, 0, 2);
}

// --- Google Translate (free, no key) ---
function google_translate($text, $srcCode, $tgtCode) {
    $url = 'https://translate.google.com/translate_a/single?client=gtx&sl='
         . rawurlencode($srcCode) . '&tl=' . rawurlencode($tgtCode)
         . '&dt=t&q=' . rawurlencode($text);
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_TIMEOUT        => 12,
        CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_SSL_VERIFYPEER => false,
        CURLOPT_USERAGENT      => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        CURLOPT_HTTPHEADER     => ['Referer: https://translate.google.com/'],
    ]);
    $resp = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($code >= 400 || $resp === false) return null;
    $data = json_decode($resp, true);
    if (!is_array($data) || !isset($data[0])) return null;
    $out = '';
    foreach ($data[0] as $seg) {
        if (isset($seg[0]) && is_string($seg[0])) $out .= $seg[0];
    }
    $out = trim($out);
    return $out !== '' ? $out : null;
}

// Try Google Translate first (fast).
$srcCode = google_code($source_lang);
$tgtCode = google_code($target_lang);
$translation = google_translate($text, $srcCode, $tgtCode);
$engine = 'google';

// Fallback to LLM if Google failed.
if ($translation === null) {
    $engine = 'llm';
    $prompt = "Translate into {$target_lang}. Output ONLY the translation.\n\n" . $text;
    $payload = json_encode([
        'model'       => $model,
        'temperature' => 0,
        'max_tokens'  => 256,
        'messages'    => [['role' => 'user', 'content' => $prompt]],
    ], JSON_UNESCAPED_UNICODE);

    $url = $baseUrl . '/chat/completions';
    $call = function($verifySsl) use ($url, $apiKey, $payload) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $payload,
            CURLOPT_HTTPHEADER     => ['Content-Type: application/json', 'Authorization: Bearer ' . $apiKey],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 30,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_SSL_VERIFYPEER => $verifySsl,
            CURLOPT_SSL_VERIFYHOST => $verifySsl ? 2 : 0,
        ]);
        $resp = curl_exec($ch);
        $errno = curl_errno($ch);
        $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err = curl_error($ch);
        curl_close($ch);
        return [$resp, $errno, $code, $err];
    };
    [$resp, $errno, $code, $err] = $call(true);
    if ($errno !== 0 && (strpos($err, 'certificate') !== false || strpos($err, 'SSL') !== false || $errno === 60 || $errno === 77)) {
        [$resp, $errno, $code, $err] = $call(false);
    }
    if ($errno !== 0) fail('Translation service unreachable: ' . $err, 502);
    if ($code >= 400) fail('Translation service error (HTTP ' . $code . '): ' . substr((string)$resp, 0, 300), 502);
    $data = json_decode($resp, true);
    $translation = isset($data['choices'][0]['message']['content']) ? trim((string)$data['choices'][0]['message']['content']) : '';
    if ($translation === '') fail('Empty translation from service.', 502);
}

// store in cache for instant repeat lookups
@file_put_contents($cacheFile, json_encode(['text' => $translation, 'engine' => $engine], JSON_UNESCAPED_UNICODE));

echo json_encode([
    'text'   => $translation,
    'engine' => $engine,
    'source' => $source_lang,
    'target' => $target_lang,
], JSON_UNESCAPED_UNICODE);
