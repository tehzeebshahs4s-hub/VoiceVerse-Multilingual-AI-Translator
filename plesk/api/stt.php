<?php
// Speech-to-Text endpoint (cloud Whisper via Groq).
// Receives an audio recording (multipart "file"), forwards to Groq, returns text.
// If no Groq key is configured, returns HTTP 412 so the frontend falls back to
// the in-browser Whisper engine.
header('Content-Type: application/json; charset=utf-8');

function fail($msg, $code = 502) {
    http_response_code($code);
    echo json_encode(['detail' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

$cfg = include __DIR__ . '/config.php';
$groqKey = isset($cfg['groq_api_key']) ? trim($cfg['groq_api_key']) : '';
if ($groqKey === '') {
    fail('Cloud STT not configured (no Groq key).', 412); // triggers frontend fallback
}

if (!isset($_FILES['file']) || $_FILES['file']['error'] !== UPLOAD_ERR_OK) {
    fail('No audio file received.', 400);
}

$tmp  = $_FILES['file']['tmp_name'];
$name = $_FILES['file']['name'] ?: 'voice.webm';
$lang = isset($_POST['language']) ? trim((string)$_POST['language']) : '';
$model = isset($cfg['groq_stt_model']) && $cfg['groq_stt_model'] !== '' ? $cfg['groq_stt_model'] : 'whisper-large-v3-turbo';

$multipart = [
    'file' => new CURLFile($tmp, $_FILES['file']['type'] ?: 'audio/webm', $name),
    'model' => $model,
    'response_format' => 'json',
];
if ($lang !== '') {
    $multipart['language'] = $lang;
}

$ch = curl_init('https://api.groq.com/openai/v1/audio/transcriptions');
curl_setopt_array($ch, [
    CURLOPT_POST           => true,
    CURLOPT_POSTFIELDS     => $multipart,
    CURLOPT_HTTPHEADER     => ['Authorization: Bearer ' . $groqKey],
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT        => 40,
    CURLOPT_CONNECTTIMEOUT => 15,
    CURLOPT_SSL_VERIFYPEER => true,
    CURLOPT_SSL_VERIFYHOST => 2,
]);
$resp  = curl_exec($ch);
$errno = curl_errno($ch);
$code  = curl_getinfo($ch, CURLINFO_HTTP_CODE);
$err   = curl_error($ch);
curl_close($ch);

if ($errno !== 0) {
    // Retry once without strict SSL (misconfigured CA bundle)
    $ch = curl_init('https://api.groq.com/openai/v1/audio/transcriptions');
    curl_setopt_array($ch, [
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => $multipart,
        CURLOPT_HTTPHEADER     => ['Authorization: Bearer ' . $groqKey],
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 40,
        CURLOPT_SSL_VERIFYPEER => false,
        CURLOPT_SSL_VERIFYHOST => 0,
    ]);
    $resp  = curl_exec($ch);
    $errno = curl_errno($ch);
    $code  = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err   = curl_error($ch);
    curl_close($ch);
}

if ($errno !== 0) {
    fail('STT service unreachable: ' . $err, 502);
}
if ($code >= 400) {
    fail('STT service error (HTTP ' . $code . '): ' . substr((string)$resp, 0, 300), 502);
}

$data = json_decode($resp, true);
$text = isset($data['text']) ? trim((string)$data['text']) : '';
echo json_encode(['text' => $text, 'engine' => 'groq'], JSON_UNESCAPED_UNICODE);
