<?php
// Text-to-Speech proxy (Google Translate TTS).
// Returns an audio/mpeg stream for any of 100+ languages, including Urdu,
// Arabic, Hindi, Chinese, etc. that most browsers cannot speak natively.
header('Content-Type: audio/mpeg; charset=utf-8');

function tts_fail($code) { http_response_code($code); exit; }

$text = isset($_POST['text']) ? trim((string)$_POST['text']) : (isset($_GET['text']) ? trim((string)$_GET['text']) : '');
$lang = isset($_POST['lang']) ? trim((string)$_POST['lang']) : (isset($_GET['lang']) ? trim((string)$_GET['lang']) : 'en');
if ($text === '') tts_fail(400);
if (function_exists('mb_substr')) {
    if (mb_strlen($text) > 1900) $text = mb_substr($text, 0, 1900);
}

// Normalize to a Google TTS language code (accept "ur", "ur-PK", "zh-CN", ...)
$lang = strtolower($lang);

$url = 'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=' . rawurlencode($lang) . '&q=' . rawurlencode($text);

$fetch = function($verifySsl) use ($url) {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_TIMEOUT        => 20,
        CURLOPT_CONNECTTIMEOUT => 12,
        CURLOPT_SSL_VERIFYPEER => $verifySsl,
        CURLOPT_SSL_VERIFYHOST => $verifySsl ? 2 : 0,
        CURLOPT_USERAGENT      => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        CURLOPT_HTTPHEADER     => ['Referer: https://translate.google.com/'],
    ]);
    $data = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return [$data, $code];
};

list($audio, $code) = $fetch(true);
if ($code >= 400 || $audio === false || $audio === '') {
    list($audio, $code) = $fetch(false);
}
if ($code >= 400 || $audio === false || $audio === '') tts_fail(502);

echo $audio;
