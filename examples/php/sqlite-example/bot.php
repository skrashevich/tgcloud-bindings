<?php

// Write with PDO and read with SQLite3 in the same private chat.
$payload = $tgcloudInput['payload'] ?? [];
$chatId = $payload['chat']['id'] ?? null;
$text = $payload['text'] ?? null;
if (($tgcloudInput['type'] ?? '') !== 'message' || filter_var($chatId, FILTER_VALIDATE_INT) !== $chatId || !$chatId || abs($chatId) >= 4503599627370496 || !is_string($text) || $text === '') {
    return [];
}
if (($payload['chat']['type'] ?? '') !== 'private') {
    return [['method' => 'sendMessage', 'params' => ['chat_id' => $chatId, 'text' => 'Use a private chat.']]];
}

// Both native connections must use the same file. The cloud adapter maps each
// filename/DSN to the bot's Telegram database. Set up binding_notes before use.
$file = $tgcloudInput['sqliteFile'] ?? 'binding-notes.sqlite';
$pdo = new PDO('sqlite:' . $file, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$write = $pdo->prepare(
    'INSERT INTO binding_notes (chat_id, note) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET note = excluded.note'
);
$write->execute([$chatId, $text]);

$sqlite = new SQLite3($file);
$sqlite->enableExceptions(true);
$read = $sqlite->prepare('SELECT note FROM binding_notes WHERE chat_id = :chat');
$read->bindValue(':chat', $chatId, SQLITE3_INTEGER);
$row = $read->execute()->fetchArray(SQLITE3_ASSOC);

return [['method' => 'sendMessage', 'params' => ['chat_id' => $chatId, 'text' => 'Note · ' . $row['note']]]];
