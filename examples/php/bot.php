<?php

// Telegram calls the generated JS adapter for each update. The adapter supplies
// $tgcloudInput and executes the Bot API actions returned by this file in order.
// Each invocation starts with a fresh PHP state.

function validTelegramId($value): bool
{
    return is_int($value) && $value !== 0 && abs($value) < 4503599627370496;
}

function sendText($chatId, string $text): array
{
    return [
        'method' => 'sendMessage',
        'params' => ['chat_id' => $chatId, 'text' => $text],
    ];
}

function helpAction($chatId): array
{
    $text = "Привет! Я бот в Telegram Serverless.\n\n"
        . "/echo текст — повторить текст\n"
        . "/sum 10 -3 2 — сложить от 2 до 20 целых чисел\n"
        . "/id — показать ID чата и пользователя\n"
        . "/dice — бросить кубик\n"
        . "/db текст — проверить SQLite\n"
        . "/sql текст — проверить драйвер SQLite\n"
        . "/note [текст] — сохранить или прочитать заметку в личном чате\n"
        . "/http — проверить HTTP\n"
        . "/help — открыть эту справку\n\n"
        . "Можно просто отправить текст.";

    $action = sendText($chatId, $text);
    $action['params']['reply_markup'] = [
        'inline_keyboard' => [[
            ['text' => 'Помощь', 'callback_data' => 'help'],
            ['text' => 'Мой ID', 'callback_data' => 'id'],
            ['text' => 'Кубик 🎲', 'callback_data' => 'dice'],
        ]],
    ];
    return $action;
}

function sumText(string $arguments): string
{
    $usage = "Использование: /sum 10 -3 2\n"
        . "Укажите от 2 до 20 целых чисел от -1000000000 до 1000000000.";

    // Only ASCII whitespace and digits are accepted, matching the Go example.
    $arguments = strtr($arguments, ["\t" => ' ', "\r" => ' ', "\n" => ' ', "\v" => ' ', "\f" => ' ']);
    $numbers = [];
    foreach (explode(' ', $arguments) as $word) {
        if ($word !== '') {
            $numbers[] = $word;
        }
    }
    if (count($numbers) < 2 || count($numbers) > 20) {
        return $usage;
    }

    $sum = 0;
    foreach ($numbers as $number) {
        $negative = $number[0] === '-';
        $digits = ($negative || $number[0] === '+') ? substr($number, 1) : $number;
        if (!ctype_digit($digits)) {
            return $usage;
        }

        $value = (int) $digits;
        if ($value > 1000000000) {
            return $usage;
        }
        $sum += $negative ? -$value : $value;
    }
    return 'Сумма: ' . $sum;
}

function commandActions(string $command, string $arguments, $chatId, array $sender, string $chatType = ''): array
{
    switch ($command) {
        case 'start':
        case 'help':
            return [helpAction($chatId)];
        case 'echo':
            return [sendText($chatId, $arguments === '' ? 'Использование: /echo текст' : $arguments)];
        case 'sum':
            return [sendText($chatId, sumText($arguments))];
        case 'id':
            $userId = $sender['id'] ?? null;
            $user = validTelegramId($userId) ? (string) $userId : 'недоступен';
            return [sendText($chatId, 'ID чата: ' . $chatId . "\nID пользователя: " . $user)];
        case 'dice':
            // Telegram generates and animates the dice roll through sendDice.
            return [['method' => 'sendDice', 'params' => ['chat_id' => $chatId, 'emoji' => '🎲']]];
        case 'db':
            if ($arguments === '') {
                return [sendText($chatId, 'Usage: /db hello')];
            }
            try {
                // The host binds parameters through sdk.db while PHP is paused.
                $row = sdk_db_get(
                    'SELECT :phrase AS phrase, length(:phrase) AS letters',
                    [':phrase' => $arguments]
                );
                if (!is_array($row) || !is_string($row['phrase'] ?? null) || !is_int($row['letters'] ?? null)) {
                    return [sendText($chatId, 'Service unavailable.')];
                }
                return [sendText($chatId, 'SQLite · ' . $row['letters'] . ' · ' . $row['phrase'])];
            } catch (Exception $error) {
                return [sendText($chatId, 'Service unavailable.')];
            }
        case 'sql':
            if ($arguments === '') {
                return [sendText($chatId, 'Usage: /sql hello')];
            }
            try {
                $db = new PDO('sqlite:bot.sqlite');
                $statement = $db->prepare('SELECT ? AS phrase, length(?) AS letters');
                $statement->execute([$arguments, $arguments]);
                $row = $statement->fetch(PDO::FETCH_ASSOC);
                return [sendText($chatId, 'SQLite · ' . $row['letters'] . ' · ' . $row['phrase'])];
            } catch (Exception $error) {
                return [sendText($chatId, 'Service unavailable.')];
            }
        case 'http':
            try {
                $response = sdk_fetch('https://core.telegram.org/bots/serverless');
                $body = $response['body'] ?? null;
                if (($response['ok'] ?? false) !== true || !is_string($body) || strpos($body, 'Telegram Serverless') === false) {
                    return [sendText($chatId, 'Service unavailable.')];
                }
                return [sendText($chatId, 'HTTP ' . $response['status'] . ' · Telegram Serverless')];
            } catch (Exception $error) {
                return [sendText($chatId, 'Service unavailable.')];
            }
        case 'note':
            // Default-deny outside an explicit private chat, including direct
            // calls that omit chat type. Group updates never access the table.
            if ($chatType !== 'private') {
                return [sendText($chatId, 'Use a private chat.')];
            }
            try {
                if ($arguments !== '') {
                    sdk_db_run(
                        'INSERT INTO binding_notes (chat_id, note) VALUES (:chat, :note) ON CONFLICT(chat_id) DO UPDATE SET note = excluded.note',
                        [':chat' => $chatId, ':note' => $arguments]
                    );
                }
                $row = sdk_db_get('SELECT note FROM binding_notes WHERE chat_id = :chat', [':chat' => $chatId]);
                return [sendText($chatId, $row === null ? 'No note yet.' : 'Note · ' . $row['note'])];
            } catch (Exception $error) {
                return [sendText($chatId, 'Service unavailable.')];
            }
        default:
            return [sendText($chatId, 'Неизвестная команда. Используйте /help.')];
    }
}

function handle(array $input): array
{
    $payload = $input['payload'] ?? [];
    if (!is_array($payload)) {
        return [];
    }

    if (($input['type'] ?? '') === 'callback_query') {
        $id = $payload['id'] ?? null;
        if (!is_string($id) || $id === '') {
            return [];
        }

        $answer = ['method' => 'answerCallbackQuery', 'params' => ['callback_query_id' => $id]];
        $command = $payload['data'] ?? '';
        if ($command !== 'help' && $command !== 'id' && $command !== 'dice') {
            $answer['params']['text'] = 'Кнопка устарела. Откройте /help.';
            return [$answer];
        }

        // Acknowledge first to dismiss Telegram's button spinner. Inline
        // callbacks have no message/chat, so acknowledging completes the work.
        $chatId = $payload['message']['chat']['id'] ?? null;
        if (!validTelegramId($chatId)) {
            return [$answer];
        }
        $sender = $payload['from'] ?? [];
        $actions = commandActions($command, '', $chatId, is_array($sender) ? $sender : []);
        array_unshift($actions, $answer);
        return $actions;
    }

    $text = $payload['text'] ?? null;
    $chatId = $payload['chat']['id'] ?? null;
    if (($input['type'] ?? '') !== 'message' || !is_string($text) || $text === '' || !validTelegramId($chatId)) {
        return [];
    }
    if ($text[0] !== '/') {
        return [sendText($chatId, $text)];
    }

    // The command and optional @username use ASCII. Strip only the delimiter
    // before /echo's argument so its Unicode text, newlines and trailing spaces
    // survive unchanged in both native PHP and the JavaScript runtime.
    $position = 1;
    $length = strlen($text);
    while ($position < $length && strpos(" \t\r\n\v\f", $text[$position]) === false) {
        $position++;
    }
    $command = strtolower(substr($text, 1, $position - 1));
    while ($position < $length && strpos(" \t\r\n\v\f", $text[$position]) !== false) {
        $position++;
    }
    $arguments = substr($text, $position);

    $address = explode('@', $command, 2);
    $username = $input['botUsername'] ?? '';
    if (count($address) > 1 && is_string($username) && $username !== '' && $address[1] !== strtolower($username)) {
        return [];
    }

    $sender = $payload['from'] ?? [];
    $chatType = $payload['chat']['type'] ?? '';
    return commandActions($address[0], $arguments, $chatId, is_array($sender) ? $sender : [], is_string($chatType) ? $chatType : '');
}

return handle($tgcloudInput);
