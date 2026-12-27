<?php

// Loaded by the builder before application files. Native PHP keeps ext-curl.
class TelegramBotApiException extends Exception
{
    public $method;
    public $description;
    public $parameters;
}

if (!class_exists('CURLFile', false)) {
    class CURLFile
    {
        public $name;
        public $mime;
        public $postname;
        public function __construct($filename, $mime = '', $postedFilename = '')
        {
            $this->name = $filename;
            $this->mime = $mime;
            $this->postname = $postedFilename;
        }
        public function getFilename() { return $this->name; }
        public function getMimeType() { return $this->mime; }
        public function getPostFilename() { return $this->postname; }
        public function setMimeType($mime) { $this->mime = $mime; }
        public function setPostFilename($name) { $this->postname = $name; }
    }
}

if (!class_exists('CURLStringFile', false)) {
    class CURLStringFile
    {
        public $data;
        public $postname;
        public $mime;
        public function __construct($data, $postname, $mime = 'application/octet-stream')
        {
            $this->data = $data;
            $this->postname = $postname;
            $this->mime = $mime;
        }
    }
}

function sdk_input_file($name, $data, $type = 'application/octet-stream')
{
    return ['$tgFile' => ['name' => $name, 'type' => $type, 'data' => base64_encode($data)]];
}

function sdk_input_file_path($path, $name = null, $type = 'application/octet-stream')
{
    // Hand off a MEMFS file to the same invocation's SDK upload store.
    if (!tgcloud_mount($path) && is_file($path)) {
        tgcloud_call('fs.write', $path, ['data' => base64_encode(file_get_contents($path))]);
    }
    return ['$tgFile' => ['name' => $name ?? basename($path), 'type' => $type, 'path' => $path]];
}

function tgcloud_normalize_files($value)
{
    if ($value instanceof CURLFile) {
        return sdk_input_file_path(
            $value->getFilename(),
            $value->getPostFilename() === '' ? basename($value->getFilename()) : $value->getPostFilename(),
            $value->getMimeType() === '' ? 'application/octet-stream' : $value->getMimeType()
        );
    }
    if ($value instanceof CURLStringFile) {
        return sdk_input_file($value->postname, $value->data, $value->mime);
    }
    if (is_array($value)) {
        foreach ($value as $key => $item) $value[$key] = tgcloud_normalize_files($item);
    }
    return $value;
}

function sdk_api($method, $params = [])
{
    return tgcloud_call('api', $method, tgcloud_normalize_files($params));
}

function sdk_fetch($url, $options = [])
{
    return tgcloud_call('fetch', $url, tgcloud_normalize_files($options));
}

if (!function_exists('curl_setopt')) {
    function curl_setopt($handle, $option, $value)
    {
        return tgcloud_curl_setopt($handle, $option, tgcloud_normalize_files($value));
    }
}

if (!function_exists('curl_setopt_array')) {
    function curl_setopt_array($handle, $options)
    {
        foreach ($options as $option => $value) {
            if (!curl_setopt($handle, $option, $value)) return false;
        }
        return true;
    }
}

if (!function_exists('curl_file_create')) {
    function curl_file_create($filename, $mime = '', $postedFilename = '')
    {
        return new CURLFile($filename, $mime, $postedFilename);
    }
}
