<?php

// Native-only stubs let fixtures exercise SDK-dependent routes without I/O.
$sdkHandler = null;
function sdk_db_get(string $sql, array $params = [])
{
    global $sdkHandler;
    return $sdkHandler('db.get', $sql, $params);
}

function sdk_db_run(string $sql, array $params = [])
{
    global $sdkHandler;
    return $sdkHandler('db.run', $sql, $params);
}

function sdk_fetch(string $url, array $options = []): array
{
    global $sdkHandler;
    return $sdkHandler('fetch', $url, $options);
}

// Load the entry file once so these tests call the same handle() used in V8.
$tgcloudInput = ['type' => 'message', 'payload' => []];
require __DIR__ . '/bot.php';

function testMessage(string $text, string $username = ''): array
{
    return [
        'type' => 'message',
        'payload' => [
            'chat' => ['id' => -1002345678901],
            'from' => ['id' => 9876543210],
            'text' => $text,
        ],
        'botUsername' => $username,
    ];
}

function testReply(string $text): array
{
    return [[
        'method' => 'sendMessage',
        'params' => ['chat_id' => -1002345678901, 'text' => $text],
    ]];
}

$help = "Привет! Я бот в Telegram Serverless.\n\n"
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
$helpActions = testReply($help);
$helpActions[0]['params']['reply_markup'] = [
    'inline_keyboard' => [[
        ['text' => 'Помощь', 'callback_data' => 'help'],
        ['text' => 'Мой ID', 'callback_data' => 'id'],
        ['text' => 'Кубик 🎲', 'callback_data' => 'dice'],
    ]],
];
$sumUsage = "Использование: /sum 10 -3 2\n"
    . "Укажите от 2 до 20 целых чисел от -1000000000 до 1000000000.";
$diceActions = [[
    'method' => 'sendDice',
    'params' => ['chat_id' => -1002345678901, 'emoji' => '🎲'],
]];

$cases = [
    ['start includes commands and keyboard', testMessage('/start'), $helpActions],
    ['case-insensitive command', testMessage('/HELP'), $helpActions],
    ['plain Unicode stays intact', testMessage("Привет 👋\n  вторая строка  "), testReply("Привет 👋\n  вторая строка  ")],
    ['echo preserves trailing space and newlines', testMessage("/echo \tПривет 👋\n  вторая строка  "), testReply("Привет 👋\n  вторая строка  ")],
    ['echo usage for whitespace only', testMessage("/echo \n\t"), testReply('Использование: /echo текст')],
    ['sum accepts signs and whitespace', testMessage("/sum \t+10\n-3 2"), testReply('Сумма: 9')],
    ['sum keeps 64-bit result', testMessage('/sum ' . implode(' ', array_fill(0, 20, '1000000000'))), testReply('Сумма: 20000000000')],
    ['sum accepts both limits', testMessage('/sum -1000000000 +1000000000'), testReply('Сумма: 0')],
    ['sum accepts decimal leading zeroes', testMessage('/sum +0002 -0001'), testReply('Сумма: 1')],
    ['sum rejects one operand', testMessage('/sum 1'), testReply($sumUsage)],
    ['sum rejects 21 operands', testMessage('/sum ' . implode(' ', array_fill(0, 21, '1'))), testReply($sumUsage)],
    ['sum rejects decimals', testMessage('/sum 1 2.5'), testReply($sumUsage)],
    ['sum rejects exponent', testMessage('/sum 1 1e3'), testReply($sumUsage)],
    ['sum rejects bare sign', testMessage('/sum 1 -'), testReply($sumUsage)],
    ['sum rejects Unicode digits', testMessage('/sum 1 ٢'), testReply($sumUsage)],
    ['sum rejects out-of-range value', testMessage('/sum 1 1000000001'), testReply($sumUsage)],
    ['sum rejects huge integer', testMessage('/sum 1 999999999999999999999999999999'), testReply($sumUsage)],
    ['id keeps large identifiers', testMessage('/id'), testReply("ID чата: -1002345678901\nID пользователя: 9876543210")],
    ['dice delegates randomness to Telegram', testMessage('/dice'), $diceActions],
    ['own mention is case-insensitive', testMessage('/id@MyBot', 'mybot'), testReply("ID чата: -1002345678901\nID пользователя: 9876543210")],
    ['foreign mention ignored', testMessage('/dice@OtherBot', 'mybot'), []],
    ['malformed mention ignored', testMessage('/dice@mybot@OtherBot', 'mybot'), []],
    ['mention accepted without username config', testMessage('/dice@MyBot'), $diceActions],
    ['unknown command explains help', testMessage('/unknown'), testReply('Неизвестная команда. Используйте /help.')],
    ['photo ignored', ['type' => 'message', 'payload' => ['chat' => ['id' => 123], 'photo' => []]], []],
    ['unsupported update ignored', ['type' => 'edited_message', 'payload' => ['chat' => ['id' => 123], 'text' => '/dice']], []],
    ['missing chat ignored', ['type' => 'message', 'payload' => ['text' => '/id']], []],
    ['empty text ignored', testMessage(''), []],
    ['malformed payload ignored', ['type' => 'message', 'payload' => null], []],
];

$withoutSender = testMessage('/id');
unset($withoutSender['payload']['from']);
$cases[] = ['missing sender has explicit fallback', $withoutSender, testReply("ID чата: -1002345678901\nID пользователя: недоступен")];

$callback = [
    'type' => 'callback_query',
    'payload' => [
        'id' => 'query-42',
        'data' => 'id',
        'from' => ['id' => 2468135790],
        'message' => [
            'chat' => ['id' => -1002345678901],
            // This is the bot's message author, never the button's user.
            'from' => ['id' => 1111111111],
        ],
    ],
];
$ack = [['method' => 'answerCallbackQuery', 'params' => ['callback_query_id' => 'query-42']]];
$cases[] = ['callback acknowledges before reply and uses clicking user', $callback, array_merge($ack, testReply("ID чата: -1002345678901\nID пользователя: 2468135790"))];
$callback['payload']['data'] = 'help';
$cases[] = ['help button opens same keyboard', $callback, array_merge($ack, $helpActions)];
$callback['payload']['data'] = 'dice';
$cases[] = ['dice button', $callback, array_merge($ack, $diceActions)];
$callback['payload']['data'] = 'old-button';
$cases[] = ['unknown button is acknowledged with hint', $callback, [[
    'method' => 'answerCallbackQuery',
    'params' => ['callback_query_id' => 'query-42', 'text' => 'Кнопка устарела. Откройте /help.'],
]]];
$callback['payload']['data'] = 'dice';
unset($callback['payload']['message']);
$cases[] = ['inline callback acknowledged without chat reply', $callback, $ack];
unset($callback['payload']['id']);
$cases[] = ['missing callback id ignored', $callback, []];

foreach ($cases as $case) {
    [$name, $input, $expected] = $case;
    $actual = handle($input);
    if ($actual !== $expected) {
        throw new RuntimeException(
            $name . "\nExpected " . json_encode($expected, JSON_UNESCAPED_UNICODE)
            . "\nActual   " . json_encode($actual, JSON_UNESCAPED_UNICODE)
        );
    }
}

echo count($cases), " native PHP cases passed.\n";

$sql = 'SELECT :phrase AS phrase, length(:phrase) AS letters';
$url = 'https://core.telegram.org/bots/serverless';
$sdkCases = [
    ['SQLite row', testMessage('/db hello'), testReply('SQLite · 5 · hello'),
        [['db.get', $sql, [':phrase' => 'hello']]], ['phrase' => 'hello', 'letters' => 5]],
    ['SQLite Unicode and trailing spaces', testMessage('/db Привет 👋  '), testReply('SQLite · 10 · Привет 👋  '),
        [['db.get', $sql, [':phrase' => 'Привет 👋  ']]], ['phrase' => 'Привет 👋  ', 'letters' => 10]],
    ['SQLite empty args', testMessage('/db'), testReply('Usage: /db hello'), [], null],
    ['SQLite SDK failure', testMessage('/db hello'), testReply('Service unavailable.'),
        [['db.get', $sql, [':phrase' => 'hello']]], new Exception('Database unavailable')],
    ['SQLite invalid row', testMessage('/db hello'), testReply('Service unavailable.'),
        [['db.get', $sql, [':phrase' => 'hello']]], null],
    ['HTTP response', testMessage('/http'), testReply('HTTP 200 · Telegram Serverless'),
        [['fetch', $url, []]], ['status' => 200, 'ok' => true, 'body' => '<h1>Telegram Serverless</h1>']],
    ['HTTP actual status', testMessage('/http'), testReply('HTTP 201 · Telegram Serverless'),
        [['fetch', $url, []]], ['status' => 201, 'ok' => true, 'body' => 'Telegram Serverless']],
    ['HTTP error status', testMessage('/http'), testReply('Service unavailable.'),
        [['fetch', $url, []]], ['status' => 503, 'ok' => false, 'body' => 'Telegram Serverless']],
    ['HTTP wrong content', testMessage('/http'), testReply('Service unavailable.'),
        [['fetch', $url, []]], ['status' => 200, 'ok' => true, 'body' => 'Unrelated page']],
    ['HTTP SDK failure', testMessage('/http'), testReply('Service unavailable.'),
        [['fetch', $url, []]], new Exception('Network unavailable')],
];
foreach ($sdkCases as $case) {
    [$name, $input, $expected, $expectedCalls, $result] = $case;
    $calls = [];
    $sdkHandler = function ($method, $arg, $options) use (&$calls, $result) {
        $calls[] = [$method, $arg, $options];
        if ($result instanceof Exception) {
            throw $result;
        }
        return $result;
    };
    if (handle($input) !== $expected || $calls !== $expectedCalls) {
        throw new RuntimeException('SDK fixture failed for ' . $name);
    }
}
echo count($sdkCases), " native PHP SDK cases passed.\n";

$insert = 'INSERT INTO binding_notes (chat_id, note) VALUES (:chat, :note) ON CONFLICT(chat_id) DO UPDATE SET note = excluded.note';
$select = 'SELECT note FROM binding_notes WHERE chat_id = :chat';
$note = testMessage('/note Remember tea');
$note['payload']['chat']['type'] = 'private';
$calls = [];
$sdkHandler = function ($method, $arg, $options) use (&$calls, $insert, $select) {
    $calls[] = [$method, $arg, $options];
    if ($method === 'db.run') {
        return ['rowsAffected' => 1];
    }
    return ['note' => 'Remember tea'];
};
if (handle($note) !== testReply('Note · Remember tea') || $calls !== [
    ['db.run', $insert, [':chat' => -1002345678901, ':note' => 'Remember tea']],
    ['db.get', $select, [':chat' => -1002345678901]],
]) {
    throw new RuntimeException('Private note must save and then read exactly once');
}
$note['payload']['text'] = '/note';
$calls = [];
$sdkHandler = function ($method, $arg, $options) use (&$calls) {
    $calls[] = [$method, $arg, $options];
    return null;
};
if (handle($note) !== testReply('No note yet.') || $calls !== [
    ['db.get', $select, [':chat' => -1002345678901]],
]) {
    throw new RuntimeException('Empty note must read without writing');
}
foreach (['group', 'supergroup', 'channel', ''] as $chatType) {
    $note['payload']['chat']['type'] = $chatType;
    $calls = [];
    if (handle($note) !== testReply('Use a private chat.') || $calls !== []) {
        throw new RuntimeException('Note must avoid database access outside private chats');
    }
}
$note['payload']['chat']['type'] = 'private';
$sdkHandler = function () {
    throw new Exception('Database unavailable');
};
if (handle($note) !== testReply('Service unavailable.')) {
    throw new RuntimeException('Note must handle database errors');
}
$note['payload']['text'] = '/note tea';
$calls = [];
$sdkHandler = function ($method) use (&$calls) {
    $calls[] = $method;
    throw new Exception('Write unavailable');
};
if (handle($note) !== testReply('Service unavailable.') || $calls !== ['db.run']) {
    throw new RuntimeException('A failed write must stop before the note read');
}
echo "8 native PHP note cases passed.\n";

// The unchanged PDO constructor uses a file. Keep its native test file temporary.
$directory = sys_get_temp_dir() . '/tgcloud-php-pdo-' . bin2hex(random_bytes(8));
mkdir($directory);
$originalDirectory = getcwd();
try {
    chdir($directory);
    foreach ([
        ['/sql hello', 'SQLite · 5 · hello'],
        ['/sql Привет 👋', 'SQLite · 8 · Привет 👋'],
        ['/sql', 'Usage: /sql hello'],
    ] as $fixture) {
        if (handle(testMessage($fixture[0])) !== testReply($fixture[1])) {
            throw new RuntimeException('Native PDO route failed for ' . $fixture[0]);
        }
    }
} finally {
    chdir($originalDirectory);
    foreach (glob($directory . '/*') as $file) unlink($file);
    rmdir($directory);
}
echo "3 native PHP PDO route cases passed.\n";
