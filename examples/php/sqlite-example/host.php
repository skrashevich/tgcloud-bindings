<?php

// Test-only transport. Each request uses bound parameters in real native SQLite.
$db = new SQLite3($argv[1]);
$db->enableExceptions(true);
while (($line = fgets(STDIN)) !== false) {
    try {
        $request = json_decode($line, true, 512, JSON_THROW_ON_ERROR);
        $sql = $request['sql'];
        if (preg_match('/^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i', $sql)) {
            throw new Exception('Transactions are unsupported by Telegram Serverless');
        }
        $statement = $db->prepare($sql);
        foreach ($request['args'] as $arg) {
            $statement->bindValue($arg['index'] ?? $arg['name'], $arg['value']);
        }
        $result = $statement->execute();
        $columns = [];
        for ($index = 0; $index < $result->numColumns(); $index++) $columns[] = $result->columnName($index);
        $rows = [];
        if (count($columns) !== 0) {
            while (($row = $result->fetchArray(SQLITE3_NUM)) !== false) $rows[] = $row;
        }
        $value = [
            'columns' => $columns,
            'rows' => $rows,
            'rowsAffected' => $statement->readOnly() ? 0 : $db->changes(),
            'lastInsertRowid' => $statement->readOnly() ? null : $db->lastInsertRowID(),
        ];
        echo json_encode(['ok' => true, 'value' => $value], JSON_THROW_ON_ERROR), "\n";
    } catch (Throwable $error) {
        echo json_encode(['ok' => false, 'error' => $error->getMessage()], JSON_THROW_ON_ERROR), "\n";
    }
}
