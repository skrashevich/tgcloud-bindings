<?php

require_once __DIR__ . '/helpers.php';

$payload = $tgcloudInput['payload'] ?? [];
$document = $payload['document'] ?? [];
$size = $document['file_size'] ?? 0;
if (($tgcloudInput['type'] ?? '') === 'message' && ($payload['caption'] ?? '') === '/copy'
    && ($payload['chat']['type'] ?? '') === 'private' && !empty($payload['chat']['id'])
    && !empty($document['file_id']) && $size > 0 && $size <= 128 * 1024) {
    $data = sdk_download($document['file_id']);
    if (file_put_contents('/tmp/copy.bin', $data) !== $size) {
        throw new Exception('Unexpected download length');
    }
    return [[
        'method' => 'sendDocument',
        'params' => [
            'chat_id' => $payload['chat']['id'],
            'document' => sdk_input_file_path('/tmp/copy.bin', 'copy.bin'),
        ],
    ]];
}
if (($tgcloudInput['type'] ?? '') !== 'message' || ($payload['text'] ?? '') !== '/probe') {
    return [];
}
$chatId = $payload['chat']['id'] ?? null;
if (filter_var($chatId, FILTER_VALIDATE_INT) !== $chatId || !$chatId || abs($chatId) >= 4503599627370496) {
    throw new Exception('A chat ID is required');
}

$greeting = file_get_contents('/assets/greeting.txt');
if ($greeting === false) {
    throw new Exception('The greeting asset is unavailable');
}
$greeting = trim($greeting);
if (file_put_contents('/tmp/probe.txt', $greeting) === false
    || file_put_contents('/tmp/probe.txt', '!', FILE_APPEND) === false) {
    throw new Exception('Unable to write the probe file');
}
$content = file_get_contents('/tmp/probe.txt');
if ($content === false) {
    throw new Exception('Unable to read the probe file');
}
$binary = base64_decode('AH+A/w==');
if (file_put_contents('/tmp/binary.dat', $binary) !== 4
    || base64_encode(file_get_contents('/tmp/binary.dat')) !== 'AH+A/w=='
    || filesize('/tmp/binary.dat') !== 4 || !unlink('/tmp/binary.dat')) {
    throw new Exception('Binary file round-trip failed');
}
$me = sdk_api('getMe');
$status = probeHTTP();

return [[
    'method' => 'sendMessage',
    'params' => [
        'chat_id' => $chatId,
        'text' => $content . ' · @' . $me['username'] . ' · HTTP ' . $status,
    ],
]];
