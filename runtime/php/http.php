<?php

function tgcloud_headers($lines)
{
    $headers = [];
    if (is_string($lines)) $lines = preg_split('/\r?\n/', $lines);
    foreach ($lines as $line) {
        if ($line === '') continue;
        if (!strpos($line, ':')) throw new Exception('Expected HTTP headers as Name: value lines');
        [$key, $value] = array_map('trim', explode(':', $line, 2));
        if (isset(array_change_key_case($headers)[strtolower($key)])) {
            throw new Exception('Repeated HTTP request headers are unsupported');
        }
        $headers[$key] = $value;
    }
    return $headers;
}

function tgcloud_response_lines($response)
{
    $lines = [rtrim('HTTP/1.1 ' . $response['status'] . ' ' . ($response['statusText'] ?? ''))];
    foreach ($response['headers'] as $key => $value) {
        foreach ($response['headerValues'][$key] ?? [$value] as $item) $lines[] = "$key: $item";
    }
    return $lines;
}

function tgcloud_http_request($url, $context)
{
    $context = stream_context_get_options($context ?? stream_context_get_default());
    if (array_diff_key($context, ['http' => true])) throw new Exception('Unsupported stream wrapper options');
    $options = $context['http'] ?? [];
    $allowed = ['method', 'header', 'content', 'ignore_errors', 'follow_location', 'timeout', 'user_agent', 'max_redirects'];
    if (array_diff(array_keys($options), $allowed)) throw new Exception('Unsupported HTTP stream options');
    $request = [
        'responseType' => 'base64', 'method' => $options['method'] ?? 'GET',
        'redirect' => ($options['follow_location'] ?? 1) ? 'follow' : 'manual',
        'headers' => tgcloud_headers($options['header'] ?? []),
    ];
    if (isset($options['timeout'])) {
        if (!is_numeric($options['timeout']) || !is_finite((float) $options['timeout']) || $options['timeout'] <= 0) {
            throw new Exception('Invalid HTTP timeout');
        }
        $request['timeoutMs'] = (int) ceil($options['timeout'] * 1000);
    }
    if (isset($options['user_agent']) && !isset(array_change_key_case($request['headers'])['user-agent'])) {
        $request['headers']['User-Agent'] = $options['user_agent'];
    }
    if (isset($options['max_redirects'])) {
        if ($options['max_redirects'] > 1) throw new Exception('Custom redirect limits unavailable');
        $request['redirect'] = 'manual';
    }
    if (isset($options['content'])) $request['bodyBase64'] = base64_encode($options['content']);
    return [tgcloud_call('fetch', $url, $request), !empty($options['ignore_errors'])];
}

function tgcloud_http_get(&$headers, $url, $context)
{
    [$response, $ignore] = tgcloud_http_request($url, $context);
    $headers = tgcloud_response_lines($response);
    if (!$ignore && $response['status'] >= 400) throw new Exception($headers[0]);
    return base64_decode($response['body']);
}

function tgcloud_get_headers($url, $associative = false, $context = null)
{
    try {
        [$response] = tgcloud_http_request($url, $context);
        $lines = tgcloud_response_lines($response);
        if (!$associative) return $lines;
        $result = [$lines[0]];
        foreach ($response['headers'] as $key => $value) {
            $values = $response['headerValues'][$key] ?? [$value];
            $result[$key] = count($values) > 1 ? $values : $value;
        }
        return $result;
    } catch (Exception $e) {
        trigger_error($e->getMessage(), E_USER_WARNING);
        return false;
    }
}

// The embedded engine routes the supported subset through the SDK.
// Preserve ext-curl if this file is loaded by a native PHP test.
if (!function_exists('curl_init')) {
    define('CURLOPT_URL', 10002);
    define('CURLOPT_RETURNTRANSFER', 19913);
    define('CURLOPT_POST', 47);
    define('CURLOPT_POSTFIELDS', 10015);
    define('CURLOPT_HTTPHEADER', 10023);
    define('CURLOPT_HEADER', 42);
    define('CURLOPT_NOBODY', 44);
    define('CURLOPT_CUSTOMREQUEST', 10036);
    define('CURLOPT_FAILONERROR', 45);
    define('CURLOPT_FOLLOWLOCATION', 52);
    define('CURLOPT_MAXREDIRS', 68);
    define('CURLOPT_TIMEOUT', 13);
    define('CURLOPT_TIMEOUT_MS', 155);
    define('CURLOPT_CONNECTTIMEOUT', 78);
    define('CURLOPT_CONNECTTIMEOUT_MS', 156);
    define('CURLOPT_SSL_VERIFYPEER', 64);
    define('CURLOPT_SSL_VERIFYHOST', 81);
    define('CURLOPT_USERAGENT', 10018);
    define('CURLINFO_HTTP_CODE', 2097154);
    define('CURLINFO_RESPONSE_CODE', 2097154);
    define('CURLINFO_HEADER_SIZE', 2097163);
    define('CURLINFO_EFFECTIVE_URL', 1048577);
    define('CURLINFO_CONTENT_TYPE', 1048594);
    define('CURLE_OK', 0);
    define('CURLE_UNSUPPORTED_PROTOCOL', 1);
    define('CURLE_FAILED_INIT', 2);
    define('CURLE_HTTP_RETURNED_ERROR', 22);
    define('CURLE_OPERATION_TIMEDOUT', 28);
    define('CURLE_COULDNT_CONNECT', 7);

    final class TGCloudCurl
    {
        public $options = [];
        public $errno = 0;
        public $error = '';
        public $info = [];
    }

    function curl_init($url = null)
    {
        $handle = new TGCloudCurl();
        if ($url !== null) $handle->options[CURLOPT_URL] = $url;
        return $handle;
    }

    function tgcloud_curl_setopt($handle, $option, $value)
    {
        $allowed = [CURLOPT_URL, CURLOPT_RETURNTRANSFER, CURLOPT_POST, CURLOPT_POSTFIELDS, CURLOPT_HTTPHEADER,
            CURLOPT_HEADER, CURLOPT_NOBODY, CURLOPT_CUSTOMREQUEST, CURLOPT_FAILONERROR, CURLOPT_FOLLOWLOCATION, CURLOPT_USERAGENT];
        if (in_array($option, [CURLOPT_TIMEOUT, CURLOPT_TIMEOUT_MS, CURLOPT_CONNECTTIMEOUT, CURLOPT_CONNECTTIMEOUT_MS], true)) {
            if (!is_int($value) || $value < 0) throw new Exception('Invalid cURL timeout');
            if ($value && in_array($option, [CURLOPT_CONNECTTIMEOUT, CURLOPT_CONNECTTIMEOUT_MS], true)) {
                throw new Exception('Separate connection timeouts are unsupported by Telegram SDK');
            }
            if ($option === CURLOPT_TIMEOUT) { $option = CURLOPT_TIMEOUT_MS; $value *= 1000; }
        } elseif ($option === CURLOPT_SSL_VERIFYPEER) {
            if ($value !== true && $value !== 1) throw new Exception('Disabling TLS certificate verification is unsupported');
        } elseif ($option === CURLOPT_SSL_VERIFYHOST) {
            if ($value !== 2) throw new Exception('Changing TLS hostname verification is unsupported');
        } elseif (!in_array($option, $allowed, true)) {
            throw new Exception('Unsupported cURL option: ' . $option);
        }
        $handle->options[$option] = $value;
        return true;
    }

    function curl_exec($handle)
    {
        $options = $handle->options;
        $handle->error = '';
        $handle->errno = 0;
        $handle->info = [];
        try {
            $url = $options[CURLOPT_URL] ?? '';
            if (!preg_match('~^https?://~i', $url)) {
                $handle->errno = CURLE_UNSUPPORTED_PROTOCOL;
                throw new Exception('Only HTTP and HTTPS cURL URLs are supported');
            }
            $head = !empty($options[CURLOPT_NOBODY]);
            $post = !empty($options[CURLOPT_POST]) || isset($options[CURLOPT_POSTFIELDS]);
            $request = [
                'method' => $options[CURLOPT_CUSTOMREQUEST] ?? ($head ? 'HEAD' : ($post ? 'POST' : 'GET')),
                'responseType' => 'base64', 'redirect' => empty($options[CURLOPT_FOLLOWLOCATION]) ? 'manual' : 'follow',
                'headers' => tgcloud_headers($options[CURLOPT_HTTPHEADER] ?? []),
            ];
            if (!empty($options[CURLOPT_TIMEOUT_MS])) $request['timeoutMs'] = $options[CURLOPT_TIMEOUT_MS];
            if (isset($options[CURLOPT_USERAGENT])) $request['headers']['User-Agent'] = $options[CURLOPT_USERAGENT];
            if (isset($options[CURLOPT_POSTFIELDS])) {
                $fields = $options[CURLOPT_POSTFIELDS];
                if (is_string($fields)) {
                    $request['bodyBase64'] = base64_encode($fields);
                    if (!isset(array_change_key_case($request['headers'])['content-type'])) {
                        $request['headers']['Content-Type'] = 'application/x-www-form-urlencoded';
                    }
                } else $request['form'] = $fields;
            }
            $response = tgcloud_call('fetch', $url, $request);
            $bytes = base64_decode($response['body']);
            $header = implode("\r\n", tgcloud_response_lines($response)) . "\r\n\r\n";
            $handle->info = [
                'url' => $response['url'] ?? $url, 'http_code' => $response['status'],
                'header_size' => strlen($header), 'size_download' => strlen($bytes),
                'content_type' => array_change_key_case($response['headers'])['content-type'] ?? null,
            ];
            if (!empty($options[CURLOPT_FAILONERROR]) && $response['status'] >= 400) {
                $handle->errno = CURLE_HTTP_RETURNED_ERROR;
                throw new Exception('HTTP request returned status ' . $response['status']);
            }
            $body = (empty($options[CURLOPT_HEADER]) ? '' : $header) . ($head ? '' : $bytes);
            if (!empty($options[CURLOPT_RETURNTRANSFER])) return $body;
            echo $body;
            return true;
        } catch (Exception $e) {
            $handle->error = $e->getMessage();
            if (preg_match('/timed? ?out|timeout/i', $handle->error)) $handle->errno = CURLE_OPERATION_TIMEDOUT;
            if (!$handle->errno) $handle->errno = CURLE_COULDNT_CONNECT;
            return false;
        }
    }

    function curl_getinfo($handle, $option = null)
    {
        $info = $handle->info + ['url' => $handle->options[CURLOPT_URL] ?? '', 'http_code' => 0,
            'header_size' => 0, 'content_type' => null, 'size_download' => 0];
        if ($option === null) return $info;
        $keys = [CURLINFO_EFFECTIVE_URL => 'url', CURLINFO_HTTP_CODE => 'http_code',
            CURLINFO_HEADER_SIZE => 'header_size', CURLINFO_CONTENT_TYPE => 'content_type'];
        if (!isset($keys[$option])) throw new Exception('Unsupported cURL info option');
        return $info[$keys[$option]];
    }
    function curl_errno($handle) { return $handle->errno; }
    function curl_error($handle) { return $handle->error; }
    function curl_reset($handle)
    {
        $handle->options = $handle->info = [];
        $handle->errno = 0;
        $handle->error = '';
    }
    function curl_close($handle) { curl_reset($handle); }
}
