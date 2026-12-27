<?php

// The builder installs this module in a fresh PHP instance before bot.php.
// Native PHP already supplies these classes and can keep using its extensions.
if (!class_exists('PDO', false)) {
    class PDOException extends Exception
    {
        public $errorInfo = null;
    }

    class TGCloudSQLiteBindings
    {
        private $pdo;
        private $values = [];

        public function __construct($pdo)
        {
            $this->pdo = $pdo;
        }

        public function clear()
        {
            $this->values = [];
        }

        public function bindValue($parameter, $value, $type)
        {
            $this->values[$parameter] = ['parameter' => $parameter, 'value' => $value, 'type' => $type];
            return true;
        }

        public function bindParam($parameter, &$value, $type)
        {
            $this->values[$parameter] = ['parameter' => $parameter, 'value' => null, 'type' => $type];
            $this->values[$parameter]['value'] =& $value;
            return true;
        }

        public function args($parameters = null)
        {
            if ($parameters !== null) {
                $this->clear();
                foreach ($parameters as $parameter => $value) {
                    $this->bindValue(is_int($parameter) ? $parameter + 1 : $parameter, $value, PDO::PARAM_STR);
                }
            }
            $args = [];
            foreach ($this->values as $binding) {
                $parameter = $binding['parameter'];
                $value = $this->value($binding['value'], $binding['type']);
                if (is_int($value) && ($value < -9007199254740991 || $value > 9007199254740991)) {
                    $value = ['$int64' => (string) $value];
                }
                if (is_int($parameter)) {
                    if ($parameter < 1) {
                        throw new Exception('SQLite parameter indexes start at 1');
                    }
                    $args[] = ['index' => $parameter, 'value' => $value];
                } else {
                    if (!is_string($parameter) || $parameter === '') {
                        throw new Exception('SQLite parameter names must be non-empty strings');
                    }
                    $args[] = ['name' => $parameter, 'value' => $value];
                }
            }
            return $args;
        }

        private function integer($value)
        {
            if (is_string($value) && preg_match('/^-?[0-9]+$/D', $value)) {
                $digits = ltrim(ltrim($value, '-'), '0') ?: '0';
                if ($digits !== ltrim((string) (int) $value, '-')) throw new Exception('SQLite integer out of range');
            }
            if (is_float($value) && (!is_finite($value) || abs($value) > 9007199254740991)) {
                throw new Exception('Unsafe SQLite integer');
            }
            return (int) $value;
        }

        private function value($value, $type)
        {
            if ($value !== null && !is_string($value) && !is_int($value) && !is_float($value) && !is_bool($value)) {
                throw new Exception('Only scalar SQLite parameter values are supported');
            }
            if ($this->pdo) {
                if ($type === PDO::PARAM_LOB) {
                    throw new Exception('SQLite LOB parameters are unsupported by the JSON bridge');
                }
                if ($value === null || $type === PDO::PARAM_NULL) return null;
                if ($type === PDO::PARAM_INT) return $this->integer($value);
                if ($type === PDO::PARAM_BOOL) return $value ? 1 : 0;
                if ($type === PDO::PARAM_STR) return (string) $value;
                throw new Exception('Unsupported PDO parameter type');
            }
            if ($type === SQLITE3_BLOB) {
                throw new Exception('SQLite BLOB parameters are unsupported by the JSON bridge');
            }
            if ($value === null || $type === SQLITE3_NULL) return null;
            if ($type === null) return is_bool($value) ? (int) $value : $value;
            if ($type === SQLITE3_INTEGER) return $this->integer($value);
            if ($type === SQLITE3_FLOAT) return (float) $value;
            if ($type === SQLITE3_TEXT) return (string) $value;
            throw new Exception('Unsupported SQLite3 parameter type');
        }
    }

    class TGCloudSQLiteCursor
    {
        public $fetchMode;
        public $columns = [];
        public $rows = [];
        public $position = 0;
        public $last = null;
        public $closed = false;

        public function __construct($result, $fetchMode = null)
        {
            $this->fetchMode = $fetchMode;
            $this->columns = $result['columns'];
            $this->rows = $result['rows'];
            foreach ($this->rows as $i => $row) {
                foreach ($row as $j => $value) {
                    if (isset($value['$int64'])) {
                        $this->rows[$i][$j] = (int) $value['$int64'];
                        continue;
                    }
                    if (is_array($value)) throw new Exception('SQLite BLOB results are unsupported by the PHP JSON bridge');
                }
            }
        }

        public function nextRow()
        {
            if ($this->closed || $this->position >= count($this->rows)) return false;
            $this->last = $this->rows[$this->position];
            $this->position++;
            return $this->last;
        }

        public function format($row, $mode, $stringify = false)
        {
            if ($mode === 'num') {
                if ($stringify) {
                    foreach ($row as $index => $value) {
                        if ($value !== null) $row[$index] = (string) $value;
                    }
                }
                return $row;
            }
            $result = [];
            foreach ($row as $index => $value) {
                if ($stringify && $value !== null) $value = (string) $value;
                if ($mode === 'both') $result[$index] = $value;
                $result[$this->columns[$index]] = $value;
            }
            return $mode === 'object' ? (object) $result : $result;
        }
    }

    class PDO
    {
        const PARAM_NULL = 0;
        const PARAM_INT = 1;
        const PARAM_STR = 2;
        const PARAM_LOB = 3;
        const PARAM_BOOL = 5;
        const FETCH_DEFAULT = 0;
        const FETCH_ASSOC = 2;
        const FETCH_NUM = 3;
        const FETCH_BOTH = 4;
        const FETCH_OBJ = 5;
        const FETCH_COLUMN = 7;
        const FETCH_CLASS = 8;
        const FETCH_KEY_PAIR = 12;
        const FETCH_ORI_NEXT = 0;
        const ATTR_TIMEOUT = 2;
        const ATTR_ERRMODE = 3;
        const ATTR_CURSOR = 10;
        const ATTR_PERSISTENT = 12;
        const ATTR_DRIVER_NAME = 16;
        const ATTR_STRINGIFY_FETCHES = 17;
        const ATTR_DEFAULT_FETCH_MODE = 19;
        const ATTR_EMULATE_PREPARES = 20;
        const CURSOR_FWDONLY = 0;
        const ERRMODE_SILENT = 0;
        const ERRMODE_WARNING = 1;
        const ERRMODE_EXCEPTION = 2;

        private $attributes = [3 => 2, 16 => 'sqlite', 17 => false, 19 => 4, 20 => false];
        private $error = ['00000', null, null];
        private $insertId = '0';

        public function __construct($dsn, $username = null, $password = null, $options = null)
        {
            if (!is_string($dsn) || substr($dsn, 0, 7) !== 'sqlite:') {
                throw new PDOException('Only sqlite: DSNs are supported by Telegram Serverless');
            }
            foreach ($options ?? [] as $attribute => $value) $this->setAttribute($attribute, $value);
        }

        public static function connect($dsn, $username = null, $password = null, $options = null)
        {
            return new PDO($dsn, $username, $password, $options);
        }

        public static function getAvailableDrivers() { return ['sqlite']; }
        public function errorCode() { return $this->error[0]; }
        public function errorInfo() { return $this->error; }
        public function inTransaction() { return false; }
        public function lastInsertId($name = null) { return $this->insertId; }
        public function beginTransaction() { throw new PDOException('Transactions are unsupported by Telegram Serverless'); }
        public function commit() { throw new PDOException('Transactions are unsupported by Telegram Serverless'); }
        public function rollBack() { throw new PDOException('Transactions are unsupported by Telegram Serverless'); }

        public function setAttribute($attribute, $value)
        {
            if ($attribute === self::ATTR_ERRMODE && ($value === 0 || $value === 1 || $value === 2)) {
                $this->attributes[$attribute] = $value;
                return true;
            }
            if ($attribute === self::ATTR_DEFAULT_FETCH_MODE) {
                PDOStatement::formatFor($value);
                $this->attributes[$attribute] = $value;
                return true;
            }
            if ($attribute === self::ATTR_STRINGIFY_FETCHES) {
                $this->attributes[$attribute] = (bool) $value;
                return true;
            }
            if ($attribute === self::ATTR_EMULATE_PREPARES && !$value) return true;
            if ($attribute === self::ATTR_PERSISTENT && !$value) return true;
            throw new PDOException('Unsupported PDO attribute or value');
        }

        public function getAttribute($attribute)
        {
            if (array_key_exists($attribute, $this->attributes)) return $this->attributes[$attribute];
            throw new PDOException('Unsupported PDO attribute');
        }

        public function prepare($query, $options = [])
        {
            foreach ($options as $attribute => $value) {
                if ($attribute !== self::ATTR_CURSOR || $value !== self::CURSOR_FWDONLY) {
                    throw new PDOException('Only forward-only PDO cursors are supported');
                }
            }
            return new PDOStatement($this, $query);
        }

        public function query($query, $fetchMode = null, $column = 0)
        {
            $statement = $this->prepare($query);
            if ($fetchMode !== null) $statement->setFetchMode($fetchMode, $column);
            return $statement->execute() ? $statement : false;
        }

        public function exec($query)
        {
            $result = $this->tgcloudExecute($query, []);
            return $result === false ? false : $result['rowsAffected'];
        }

        public function quote($value, $type = self::PARAM_STR)
        {
            if (strpos($value, "\0") !== false) throw new PDOException('NUL bytes in quoted strings are unsupported');
            return "'" . str_replace("'", "''", $value) . "'";
        }

        public function tgcloudExecute($query, $args)
        {
            try {
                $result = tgcloud_sqlite_execute($query, ['args' => $args]);
                $this->error = ['00000', null, null];
                if ($result['lastInsertRowid'] !== null) $this->insertId = (string) $result['lastInsertRowid'];
                return $result;
            } catch (Exception $error) {
                return $this->tgcloudFailure($error);
            }
        }
        public function tgcloudFailure($error)
        {
            $this->error = ['HY000', 1, $error->getMessage()];
            if ($this->attributes[self::ATTR_ERRMODE] === self::ERRMODE_EXCEPTION) {
                $exception = new PDOException($error->getMessage());
                $exception->errorInfo = $this->error;
                throw $exception;
            }
            if ($this->attributes[self::ATTR_ERRMODE] === self::ERRMODE_WARNING) {
                trigger_error($error->getMessage(), E_USER_WARNING);
            }
            return false;
        }
        public function __call($name, $arguments) { throw new PDOException('Unsupported PDO operation: ' . $name); }
    }

    class PDOStatement implements IteratorAggregate
    {
        public $queryString;
        private $connection;
        private $query;
        private $bindings;
        private $cursor;
        private $mode;
        private $column = 0;
        private $affected = 0;

        public function __construct($connection, $query)
        {
            $this->connection = $connection;
            $this->query = $query;
            $this->queryString = $query;
            $this->bindings = new TGCloudSQLiteBindings(true);
            $this->cursor = new TGCloudSQLiteCursor(['columns' => [], 'rows' => []]);
            $this->mode = $connection->getAttribute(PDO::ATTR_DEFAULT_FETCH_MODE);
        }

        public static function formatFor($mode)
        {
            if ($mode === PDO::FETCH_ASSOC) return 'assoc';
            if ($mode === PDO::FETCH_NUM) return 'num';
            if ($mode === PDO::FETCH_BOTH) return 'both';
            if ($mode === PDO::FETCH_OBJ) return 'object';
            if ($mode === PDO::FETCH_COLUMN) return 'column';
            if ($mode === PDO::FETCH_KEY_PAIR) return 'pair';
            throw new PDOException('Unsupported PDO fetch mode');
        }

        public function bindValue($parameter, $value, $type = PDO::PARAM_STR)
        {
            return $this->bindings->bindValue($parameter, $value, $type);
        }

        public function bindParam($parameter, &$value, $type = PDO::PARAM_STR, $length = 0, $options = null)
        {
            if ($length !== 0 || $options !== null) throw new PDOException('Unsupported PDO output parameter options');
            return $this->bindings->bindParam($parameter, $value, $type);
        }

        public function execute($parameters = null)
        {
            try {
                $result = $this->connection->tgcloudExecute($this->query, $this->bindings->args($parameters));
                if ($result === false) return false;
                $this->cursor = new TGCloudSQLiteCursor($result);
                $this->affected = $result['rowsAffected'];
                return true;
            } catch (PDOException $error) {
                throw $error;
            } catch (Exception $error) {
                return $this->connection->tgcloudFailure($error);
            }
        }

        public function fetch($mode = PDO::FETCH_DEFAULT, $orientation = PDO::FETCH_ORI_NEXT, $offset = 0)
        {
            if ($orientation !== PDO::FETCH_ORI_NEXT || $offset !== 0) throw new PDOException('Only forward-only PDO fetch is supported');
            $format = self::formatFor($mode === PDO::FETCH_DEFAULT ? $this->mode : $mode);
            if ($format === 'pair') throw new PDOException('FETCH_KEY_PAIR requires fetchAll()');
            $row = $this->cursor->nextRow();
            if ($row === false) return false;
            if ($format === 'column') return $this->columnValue($row, $this->column);
            return $this->cursor->format($row, $format, $this->connection->getAttribute(PDO::ATTR_STRINGIFY_FETCHES));
        }

        private function columnValue($row, $column)
        {
            if (!is_int($column) || $column < 0 || $column >= count($row)) throw new PDOException('Invalid column index');
            $value = $row[$column];
            return $this->connection->getAttribute(PDO::ATTR_STRINGIFY_FETCHES) && $value !== null ? (string) $value : $value;
        }

        public function fetchAll($mode = PDO::FETCH_DEFAULT, $column = null)
        {
            if ($column === null) $column = $mode === PDO::FETCH_DEFAULT ? $this->column : 0;
            $mode = $mode === PDO::FETCH_DEFAULT ? $this->mode : $mode;
            $format = self::formatFor($mode);
            $result = [];
            while (($row = $this->cursor->nextRow()) !== false) {
                if ($format === 'pair') {
                    if (count($row) !== 2) throw new PDOException('FETCH_KEY_PAIR requires exactly two columns');
                    $result[$row[0]] = $row[1];
                } elseif ($format === 'column') {
                    $result[] = $this->columnValue($row, $column);
                } else {
                    $result[] = $this->cursor->format($row, $format, $this->connection->getAttribute(PDO::ATTR_STRINGIFY_FETCHES));
                }
            }
            return $result;
        }

        public function fetchColumn($column = 0)
        {
            $row = $this->cursor->nextRow();
            return $row === false ? false : $this->columnValue($row, $column);
        }

        public function fetchObject($class = 'stdClass', $arguments = [])
        {
            if ($class !== 'stdClass' || count($arguments) !== 0) throw new PDOException('Only stdClass fetchObject() is supported');
            return $this->fetch(PDO::FETCH_OBJ);
        }

        public function setFetchMode($mode, $column = 0)
        {
            self::formatFor($mode);
            $this->mode = $mode;
            $this->column = $column;
            return true;
        }

        public function rowCount() { return $this->affected; }
        public function columnCount() { return count($this->cursor->columns); }
        public function errorCode() { return $this->connection->errorCode(); }
        public function errorInfo() { return $this->connection->errorInfo(); }
        public function closeCursor() { $this->cursor->closed = true; return true; }
        public function nextRowset() { throw new PDOException('Multiple rowsets are unsupported'); }
        public function getIterator() { return new TGCloudSQLiteIterator($this); }
        public function __call($name, $arguments) { throw new PDOException('Unsupported PDOStatement operation: ' . $name); }
    }

    class TGCloudSQLiteIterator implements Iterator
    {
        private $statement;
        private $row = false;
        private $index = 0;
        public function __construct($statement) { $this->statement = $statement; }
        public function rewind() { $this->index = 0; $this->row = $this->statement->fetch(); }
        public function current() { return $this->row; }
        public function key() { return $this->index; }
        public function valid() { return $this->row !== false; }
        public function next() { $this->index++; $this->row = $this->statement->fetch(); }
    }

    define('SQLITE3_ASSOC', 1);
    define('SQLITE3_NUM', 2);
    define('SQLITE3_BOTH', 3);
    define('SQLITE3_INTEGER', 1);
    define('SQLITE3_FLOAT', 2);
    define('SQLITE3_TEXT', 3);
    define('SQLITE3_BLOB', 4);
    define('SQLITE3_NULL', 5);
    define('SQLITE3_OPEN_READONLY', 1);
    define('SQLITE3_OPEN_READWRITE', 2);
    define('SQLITE3_OPEN_CREATE', 4);

    class SQLite3
    {
        private $closed = false;
        private $exceptions = false;
        private $error = '';
        private $affected = 0;
        private $insertId = 0;

        public function __construct($filename, $flags = 6, $encryptionKey = '')
        {
            $this->open($filename, $flags, $encryptionKey);
        }

        public function open($filename, $flags = 6, $encryptionKey = '')
        {
            if ($encryptionKey !== '' || ($flags !== 6 && $flags !== 2)) {
                throw new Exception('Only unencrypted read-write SQLite connections are supported');
            }
            $this->closed = false;
        }

        public function close() { $this->closed = true; return true; }
        public function changes() { return $this->affected; }
        public function lastInsertRowID() { return $this->insertId; }
        public function lastErrorCode() { return $this->error === '' ? 0 : 1; }
        public function lastExtendedErrorCode() { return $this->lastErrorCode(); }
        public function lastErrorMsg() { return $this->error === '' ? 'not an error' : $this->error; }
        public function enableExceptions($enable = false) { $old = $this->exceptions; $this->exceptions = $enable; return $old; }
        public static function escapeString($value) { return str_replace("'", "''", $value); }
        public static function version()
        {
            throw new Exception('SQLite3::version() is unavailable on Telegram Serverless');
        }

        public function prepare($query)
        {
            if ($this->closed) throw new Exception('SQLite connection is closed');
            return new SQLite3Stmt($this, $query);
        }

        public function query($query) { return $this->prepare($query)->execute(); }
        public function exec($query) { return $this->tgcloudExecute($query, []) !== false; }
        public function querySingle($query, $entireRow = false)
        {
            $result = $this->query($query);
            if ($result === false) return false;
            $row = $result->fetchArray($entireRow ? SQLITE3_ASSOC : SQLITE3_NUM);
            return $row === false ? ($entireRow ? [] : null) : ($entireRow ? $row : $row[0]);
        }

        public function tgcloudExecute($query, $args)
        {
            try {
                if ($this->closed) throw new Exception('SQLite connection is closed');
                $result = tgcloud_sqlite_execute($query, ['args' => $args]);
                $this->error = '';
                $this->affected = $result['rowsAffected'];
                if ($result['lastInsertRowid'] !== null) $this->insertId = $result['lastInsertRowid'];
                return $result;
            } catch (Exception $error) {
                $this->error = $error->getMessage();
                if ($this->exceptions) throw $error;
                trigger_error($this->error, E_USER_WARNING);
                return false;
            }
        }

        public function __call($name, $arguments) { throw new Exception('Unsupported SQLite3 operation: ' . $name); }
    }

    class SQLite3Stmt
    {
        private $connection;
        private $query;
        private $bindings;
        private $closed = false;
        public function __construct($connection, $query)
        {
            $this->connection = $connection;
            $this->query = $query;
            $this->bindings = new TGCloudSQLiteBindings(false);
        }
        public function bindValue($parameter, $value, $type = null) { return $this->bindings->bindValue($parameter, $value, $type); }
        public function bindParam($parameter, &$value, $type = null) { return $this->bindings->bindParam($parameter, $value, $type); }
        public function clear() { $this->bindings->clear(); return true; }
        public function reset() { return true; }
        public function close() { $this->closed = true; return true; }
        public function getSQL($expand = false)
        {
            if ($expand) throw new Exception('Expanded SQL is unsupported; parameters are always bound');
            return $this->query;
        }
        public function execute()
        {
            if ($this->closed) throw new Exception('SQLite statement is closed');
            $result = $this->connection->tgcloudExecute($this->query, $this->bindings->args());
            return $result === false ? false : new SQLite3Result($result);
        }
        public function __call($name, $arguments) { throw new Exception('Unsupported SQLite3Stmt operation: ' . $name); }
    }

    class SQLite3Result
    {
        private $cursor;
        public function __construct($result) { $this->cursor = new TGCloudSQLiteCursor($result); }
        public function numColumns() { return count($this->cursor->columns); }
        public function columnName($column)
        {
            return $this->cursor->columns[$column] ?? false;
        }
        public function columnType($column)
        {
            $row = $this->cursor->last ?? ($this->cursor->rows[0] ?? []);
            if (!array_key_exists($column, $row)) return false;
            $value = $row[$column];
            if ($value === null) return SQLITE3_NULL;
            if (is_int($value)) return SQLITE3_INTEGER;
            if (is_float($value)) return SQLITE3_FLOAT;
            return SQLITE3_TEXT;
        }
        public function fetchArray($mode = SQLITE3_BOTH)
        {
            if ($mode !== SQLITE3_ASSOC && $mode !== SQLITE3_NUM && $mode !== SQLITE3_BOTH) {
                throw new Exception('Unsupported SQLite3 fetch mode');
            }
            $row = $this->cursor->nextRow();
            if ($row === false) return false;
            return $this->cursor->format($row, $mode === SQLITE3_ASSOC ? 'assoc' : ($mode === SQLITE3_NUM ? 'num' : 'both'));
        }
        public function fetchAll($mode = SQLITE3_BOTH)
        {
            $rows = [];
            while (($row = $this->fetchArray($mode)) !== false) $rows[] = $row;
            return $rows;
        }
        public function reset() { $this->cursor->position = 0; $this->cursor->last = null; return true; }
        public function finalize() { $this->cursor->closed = true; return true; }
        public function __call($name, $arguments) { throw new Exception('Unsupported SQLite3Result operation: ' . $name); }
    }
}

// Legacy ext/sqlite uses resources and string-valued columns. Share the same
// Telegram database and statement checks as SQLite3, regardless of filename.
if (!function_exists('sqlite_open')) {
    define('SQLITE_ASSOC', 1);
    define('SQLITE_NUM', 2);
    define('SQLITE_BOTH', 3);

    // Legacy callers use is_resource() and pass either argument order.
    function tgcloud_sqlite_resource($kind, $value)
    {
        static $handles = [];
        if (is_resource($value)) return $handles[$kind][(int) $value] ?? false;
        if (!is_object($value)) return false;
        $handle = fopen('php://memory', 'r+');
        $handles[$kind][(int) $handle] = $value;
        return $handle;
    }

    function sqlite_open($filename, $mode = 0666, &$error_msg = null)
    {
        $error_msg = null;
        return tgcloud_sqlite_resource('db', new SQLite3($filename));
    }

    function sqlite_query($dbhandle, $query, $result_type = SQLITE_BOTH, &$error_msg = null)
    {
        if (is_string($dbhandle) && is_resource($query)) {
            $sql = $dbhandle;
            $dbhandle = $query;
            $query = $sql;
        }
        $db = tgcloud_sqlite_resource('db', $dbhandle);
        if (!$db || ($result_type !== SQLITE_ASSOC && $result_type !== SQLITE_NUM && $result_type !== SQLITE_BOTH)) {
            $error_msg = 'Invalid SQLite connection or fetch mode';
            trigger_error($error_msg, E_USER_WARNING);
            return false;
        }
        $result = $db->tgcloudExecute($query, []);
        if ($result === false) {
            $error_msg = $db->lastErrorMsg();
            return false;
        }
        $error_msg = null;
        return tgcloud_sqlite_resource('result', new TGCloudSQLiteCursor($result, $result_type));
    }

    function sqlite_fetch_array($result, $result_type = null, $decode_binary = true)
    {
        $cursor = tgcloud_sqlite_resource('result', $result);
        if ($cursor && $result_type === null) $result_type = $cursor->fetchMode;
        if (!$cursor || ($result_type !== SQLITE_ASSOC && $result_type !== SQLITE_NUM && $result_type !== SQLITE_BOTH)) {
            trigger_error('Invalid SQLite result or fetch mode', E_USER_WARNING);
            return false;
        }
        $row = $cursor->nextRow();
        if ($row === false) return false;
        $mode = $result_type === SQLITE_ASSOC ? 'assoc' : ($result_type === SQLITE_NUM ? 'num' : 'both');
        return $cursor->format($row, $mode, true);
    }

    function sqlite_escape_string($value)
    {
        if (strpos($value, "\0") !== false) throw new Exception('SQLite text cannot contain NUL bytes');
        return SQLite3::escapeString($value);
    }
}

// Legacy bots sometimes use this name to build SQLite single-quoted literals.
// SQLite requires doubled apostrophes and treats backslashes as ordinary text.
if (!function_exists('mysql_escape_string')) {
    function mysql_escape_string($value)
    {
        return sqlite_escape_string($value);
    }
}
