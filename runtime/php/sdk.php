<?php

// The wasm2js loader resumes this exact Zend frame once the host has replied.
function tgcloud_call($method, $argument, $options = [])
{
    $request = json_encode([$method, $argument, $options === [] ? (object) [] : $options], JSON_THROW_ON_ERROR);
    if (file_put_contents('/__tgcloud/request', $request) !== strlen($request)) {
        throw new Exception('Could not write SDK request');
    }
    getenv('TGCLOUD_RPC');
    unlink('/__tgcloud/request');
    $response = json_decode(file_get_contents('/__tgcloud/response'), true, 512, JSON_THROW_ON_ERROR);
    unlink('/__tgcloud/response');
    if ($response['ok']) return $response['value'] ?? null;
    $details = $response['details'] ?? null;
    if (!$details) throw new Exception($response['error']);
    $error = new TelegramBotApiException($response['error'], $details['code']);
    $error->method = $details['method'];
    $error->description = $details['description'];
    $error->parameters = $details['parameters'];
    throw $error;
}

function sdk_db_get($query, $args = []) { return tgcloud_call('db.get', $query, $args); }
function sdk_db_all($query, $args = []) { return tgcloud_call('db.all', $query, $args); }
function sdk_db_values($query, $args = []) { return tgcloud_call('db.values', $query, $args); }
function sdk_db_run($query, $args = []) { return tgcloud_call('db.run', $query, $args); }
function tgcloud_sqlite_execute($query, $options) { return tgcloud_call('sqlite.execute', $query, $options); }
function sdk_download($id) { return base64_decode(tgcloud_call('file.download', $id)); }

// Use Zend's filesystem for application sources and /tmp. The two SDK
// mounts are backed by Telegram KV and the build's asset table.
function tgcloud_mount($path)
{
    return preg_match('~^/?(?:kv|assets)(?:/|$)~', $path);
}

function tgcloud_file_get_contents(&$headers, $path, ...$args)
{
    if ($path === 'php://input') return file_get_contents('/__tgcloud/update.json', ...$args);
    $http = preg_match('~^https?://~i', $path);
    if (!$http && !tgcloud_mount($path)) return file_get_contents($path, ...$args);
    try {
        $value = $http ? tgcloud_http_get($headers, $path, $args[1] ?? null)
                       : base64_decode(tgcloud_call('fs.read', $path));
        if ($value === false || count($args) < 3) return $value;
        return isset($args[3]) ? substr($value, $args[2], $args[3]) : substr($value, $args[2]);
    } catch (Exception $e) {
        trigger_error($e->getMessage(), E_USER_WARNING);
        return false;
    }
}

function tgcloud_file_put_contents($path, $data, ...$args)
{
    if (!tgcloud_mount($path)) return file_put_contents($path, $data, ...$args);
    if (is_resource($data)) $data = stream_get_contents($data);
    if (is_array($data)) $data = implode('', $data);
    try {
        return tgcloud_call('fs.write', $path, [
            'data' => base64_encode($data), 'append' => (bool) (($args[0] ?? 0) & FILE_APPEND),
        ]);
    } catch (Exception $e) {
        trigger_error($e->getMessage(), E_USER_WARNING);
        return false;
    }
}

function tgcloud_file_exists($path)
{
    return tgcloud_mount($path) ? (bool) tgcloud_call('fs.stat', $path) : file_exists($path);
}
function tgcloud_is_file($path)
{
    if (!tgcloud_mount($path)) return is_file($path);
    $stat = tgcloud_call('fs.stat', $path);
    return $stat && !$stat['isDir'];
}
function tgcloud_is_dir($path)
{
    return tgcloud_mount($path) ? (tgcloud_call('fs.stat', $path)['isDir'] ?? false) : is_dir($path);
}
function tgcloud_filesize($path)
{
    return tgcloud_mount($path) ? (tgcloud_call('fs.stat', $path)['size'] ?? false) : filesize($path);
}
function tgcloud_unlink($path, ...$args)
{
    return tgcloud_mount($path) ? tgcloud_call('fs.remove', $path) : unlink($path, ...$args);
}
function tgcloud_realpath($path)
{
    if (!tgcloud_mount($path)) return realpath($path);
    $name = '/' . implode('/', array_filter(explode('/', $path), fn($s) => $s !== '' && $s !== '.'));
    return tgcloud_file_exists($name) ? $name : false;
}
function tgcloud_scandir($path, ...$args)
{
    if (!tgcloud_mount($path)) return scandir($path, ...$args);
    $names = array_merge(['.', '..'], array_column(tgcloud_call('fs.list', $path), 'name'));
    $order = $args[0] ?? SCANDIR_SORT_ASCENDING;
    if ($order === SCANDIR_SORT_ASCENDING) sort($names, SORT_STRING);
    if ($order === SCANDIR_SORT_DESCENDING) rsort($names, SORT_STRING);
    return $names;
}
