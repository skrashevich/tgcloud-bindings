<?php

function probeHTTP()
{
    $handle = curl_init('https://core.telegram.org/bots/serverless');
    curl_setopt($handle, CURLOPT_RETURNTRANSFER, true);
    $body = curl_exec($handle);
    if ($body === false) {
        throw new Exception('HTTP probe failed: ' . curl_error($handle));
    }
    $status = curl_getinfo($handle, CURLINFO_HTTP_CODE);
    curl_close($handle);
    if ($status !== 200 || strpos($body, 'Telegram Serverless') === false) {
        throw new Exception('Unexpected Telegram documentation response');
    }
    return $status;
}
