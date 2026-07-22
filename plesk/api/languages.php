<?php
// Language list for the dropdowns.
header('Content-Type: application/json; charset=utf-8');
echo json_encode([
    'languages' => [
        'Auto', 'English', 'Spanish', 'French', 'German', 'Italian',
        'Portuguese', 'Russian', 'Chinese', 'Japanese', 'Korean',
        'Arabic', 'Hindi', 'Urdu', 'Bengali', 'Turkish', 'Dutch',
        'Greek', 'Swedish', 'Polish', 'Vietnamese', 'Thai', 'Indonesian',
        'Malay', 'Filipino', 'Hebrew', 'Persian', 'Punjabi', 'Marathi',
        'Tamil', 'Telugu', 'Czech', 'Romanian', 'Hungarian', 'Ukrainian',
    ],
], JSON_UNESCAPED_UNICODE);
