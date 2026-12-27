<?php

function sdk_secret($name) { return tgcloud_call('secret.get', $name); }

function sdk_task_enqueue($name, $input = [], $options = [])
{
    return tgcloud_call('tasks.enqueue', $name, ['input' => (object) $input, 'options' => (object) $options]);
}

function sdk_endpoint_error($description, $parameters = [])
{
    return ['$endpointError' => ['description' => $description, 'parameters' => (object) $parameters]];
}

function sdk_api_request($method, $parameters = [])
{
    if (!is_string($method) || !is_array($parameters ?? [])) return false;
    $parameters = $parameters ?? [];
    foreach (['reply_markup', 'entities', 'caption_entities', 'reply_parameters', 'link_preview_options',
              'allowed_updates', 'commands', 'results', 'media', 'permissions', 'message_ids'] as $name) {
        $raw = $parameters[$name] ?? null;
        if (is_string($raw) && preg_match('/^\s*[\[{]/', $raw)) {
            $parameters[$name] = json_decode($raw, false, 512, JSON_THROW_ON_ERROR);
        }
    }
    try { return sdk_api($method, $parameters); }
    catch (TelegramBotApiException $error) { return false; }
}

// OpenSSL-compatible AES-256-CBC with PKCS#7 or OPENSSL_ZERO_PADDING.
if (!function_exists('openssl_encrypt')) {
    define('OPENSSL_RAW_DATA', 1);
    define('OPENSSL_ZERO_PADDING', 2);
    function openssl_cipher_iv_length($cipher)
    {
        return strtolower($cipher) === 'aes-256-cbc' ? 16 : false;
    }
    function openssl_random_pseudo_bytes($length, &$strong = null)
    {
        $strong = false;
        $bytes = base64_decode(tgcloud_call('crypto.random', '', ['length' => $length]), true);
        if ($bytes === false || strlen($bytes) !== $length) throw new Exception('Secure randomness unavailable');
        $strong = true;
        return $bytes;
    }
    function tgcloud_aes($op, $data, $cipher, $key, $flags, $iv)
    {
        if (openssl_cipher_iv_length($cipher) !== 16 || strlen($iv) !== 16 || ($flags & ~3)) return false;
        if ($op === 'decrypt' && !($flags & OPENSSL_RAW_DATA)) {
            $data = base64_decode($data, true);
            if ($data === false) return false;
        }
        $encoded = tgcloud_call('crypto.cbc', $op, [
            'key' => base64_encode(str_pad(substr($key, 0, 32), 32, "\0")),
            'iv' => base64_encode($iv), 'data' => base64_encode($data),
            'padding' => !($flags & OPENSSL_ZERO_PADDING),
        ]);
        if ($encoded === false || ($op === 'encrypt' && !($flags & OPENSSL_RAW_DATA))) return $encoded;
        return base64_decode($encoded, true);
    }
    function openssl_encrypt($data, $cipher, $key, $flags = 0, $iv = '')
    {
        return tgcloud_aes('encrypt', $data, $cipher, $key, $flags, $iv);
    }
    function openssl_decrypt($data, $cipher, $key, $flags = 0, $iv = '')
    {
        return tgcloud_aes('decrypt', $data, $cipher, $key, $flags, $iv);
    }
}
