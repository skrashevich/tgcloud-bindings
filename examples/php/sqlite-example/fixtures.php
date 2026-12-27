<?php

// The test runner executes this exact application code in native PHP and V8.
$file = $tgcloudInput['sqliteFile'];
$pdo = new PDO('sqlite:' . $file, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$pdo->exec('CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT, n INTEGER, ratio REAL, empty TEXT, flag INTEGER)');
$literal = "Tea 👋 '); DROP TABLE items; --";
$insert = $pdo->prepare('INSERT INTO items (label, n, ratio, empty, flag) VALUES (:label, :n, :ratio, :empty, :flag)');
$insert->bindValue(':label', $literal);
$insert->bindValue(':n', 42, PDO::PARAM_INT);
$insert->bindValue(':ratio', '1.5');
$insert->bindValue(':empty', null, PDO::PARAM_NULL);
$insert->bindValue(':flag', true, PDO::PARAM_BOOL);
$result = ['inserted' => $insert->execute(), 'affected' => $insert->rowCount(), 'id' => $pdo->lastInsertId()];
$insert = $pdo->prepare('INSERT INTO items (label, n, ratio, empty, flag) VALUES (?, ?, ?, ?, ?)');
$insert->execute(['Coffee', 7, 2.5, null, 0]);
$result['secondId'] = $pdo->lastInsertId();
$rows = $pdo->query('SELECT * FROM items ORDER BY id');
$result['columns'] = $rows->columnCount();
$result['selectedCount'] = $rows->rowCount();
$result['assoc'] = $rows->fetch(PDO::FETCH_ASSOC);
$result['numeric'] = $rows->fetch(PDO::FETCH_NUM);
$result['exhausted'] = $rows->fetch();
$result['labels'] = $pdo->query('SELECT id, label FROM items ORDER BY id')->fetchAll(PDO::FETCH_COLUMN, 1);
$result['pairs'] = $pdo->query('SELECT label, id FROM items ORDER BY id')->fetchAll(PDO::FETCH_KEY_PAIR);
$result['firstId'] = $pdo->query('SELECT id FROM items ORDER BY id')->fetchColumn();
$result['configuredColumn'] = $pdo->query('SELECT id, label FROM items ORDER BY id', PDO::FETCH_COLUMN, 1)->fetchAll();
$result['emptyColumn'] = $pdo->query('SELECT id FROM items WHERE id = 999')->fetchColumn();
$result['objectLabel'] = $pdo->query('SELECT label FROM items WHERE id = 1')->fetchObject()->label;
$pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
$labels = [];
foreach ($pdo->query('SELECT label FROM items ORDER BY id') as $row) $labels[] = $row['label'];
$result['iteration'] = $labels;
$value = 'before';
$statement = $pdo->prepare('SELECT :value AS text');
$statement->bindParam(':value', $value);
$value = 'after';
$statement->execute();
$result['reference'] = $statement->fetchColumn();
$value = 'again';
$statement->execute();
$result['referenceAgain'] = $statement->fetchColumn();
$statement = $pdo->prepare('SELECT ?1 AS one, ?2 AS two');
$statement->bindValue(2, 'second');
$statement->bindValue(1, 'first');
$statement->execute();
$result['outOfOrder'] = $statement->fetch(PDO::FETCH_ASSOC);
$result['closedCursor'] = $statement->closeCursor();
$result['afterClose'] = $statement->fetch();
$pdo->setAttribute(PDO::ATTR_STRINGIFY_FETCHES, true);
$result['stringified'] = $pdo->query('SELECT n, empty FROM items WHERE id = 1')->fetch(PDO::FETCH_ASSOC);
$pdo->setAttribute(PDO::ATTR_STRINGIFY_FETCHES, false);
$result['updated'] = $pdo->exec('UPDATE items SET n = n + 1 WHERE id = 2');
try {
    $pdo->query('SELECT missing FROM no_such_table');
    $result['pdoError'] = false;
} catch (PDOException $error) {
    $result['pdoError'] = true;
}
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_SILENT);
$result['silentError'] = $pdo->query('SELECT missing FROM no_such_table');
$result['errorCode'] = $pdo->errorCode();

$sqlite = new SQLite3($file);
$sqlite->enableExceptions(true);
$statement = $sqlite->prepare('INSERT INTO items (label, n) VALUES (:label, :n)');
$statement->bindValue(':label', 'Water');
$statement->bindValue(':n', 8, SQLITE3_INTEGER);
$statement->execute();
$result['sqliteChanges'] = $sqlite->changes();
$result['sqliteId'] = $sqlite->lastInsertRowID();
$result['single'] = $sqlite->querySingle('SELECT COUNT(*) FROM items');
$result['singleRow'] = $sqlite->querySingle('SELECT label, n FROM items WHERE id = 3', true);
$result['singleEmpty'] = $sqlite->querySingle('SELECT label FROM items WHERE id = 999');
$result['singleEmptyRow'] = $sqlite->querySingle('SELECT label FROM items WHERE id = 999', true);
$statement = $sqlite->prepare('SELECT ?1 AS one, ?2 AS two, NULL AS missing');
$statement->bindValue(2, 42, SQLITE3_INTEGER);
$word = 'before';
$statement->bindParam(1, $word, SQLITE3_TEXT);
$word = 'after';
$rows = $statement->execute();
$result['sqliteColumns'] = $rows->numColumns();
$result['sqliteColumnName'] = $rows->columnName(1);
$result['sqliteBoth'] = $rows->fetchArray(SQLITE3_BOTH);
$result['sqliteColumnType'] = $rows->columnType(1);
$result['sqliteNullType'] = $rows->columnType(2);
$result['sqliteExhausted'] = $rows->fetchArray();
$rows->reset();
$result['sqliteReset'] = $rows->fetchArray(SQLITE3_ASSOC);
$result['sqliteFinalize'] = $rows->finalize();
$statement->reset();
$statement->clear();
$statement->bindValue(1, 'new', SQLITE3_TEXT);
$statement->bindValue(2, 7, SQLITE3_INTEGER);
$result['sqliteRebound'] = $statement->execute()->fetchArray(SQLITE3_NUM);
$result['sqliteSQL'] = $statement->getSQL();
$result['sqliteStatementClosed'] = $statement->close();
try {
    $sqlite->query('SELECT missing FROM no_such_table');
    $result['sqliteError'] = false;
} catch (Exception $error) {
    $result['sqliteError'] = true;
}
$result['sqliteErrorRecorded'] = $sqlite->lastErrorCode() !== 0;
$result['sqliteClosed'] = $sqlite->close();
return $result;
