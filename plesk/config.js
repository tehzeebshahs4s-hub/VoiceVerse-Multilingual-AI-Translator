// Plesk production config.
// The PHP backend lives in /api on the SAME domain (same-origin, no CORS).
window.API_ENDPOINTS = {
  translate: "api/translate.php",
  languages: "api/languages.php",
  stt: "api/stt.php",
  tts: "api/tts.php",
};
