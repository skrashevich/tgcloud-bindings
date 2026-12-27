import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createContext, SourceTextModule } from 'node:vm';
import test from 'node:test';
import { buildPhp } from '../scripts/build-php.mjs';
import { diagnose } from '../scripts/doctor.mjs';
import { createHost } from '../runtime/host.js';
import { previewSDK } from '../scripts/preview-host.mjs';

async function compile(t, body) {
  const dir = await mkdtemp(join(tmpdir(), 'tgcloud-stdlib-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'bot.php');
  await writeFile(file, '<?php\n' + body);
  const report = await diagnose(dir, 'php');
  assert.deepEqual(report.diagnostics, []);
  const source = await buildPhp(dir);
  const output = [];
  const context = createContext({ console: { ...console, log: text => output.push(text) }, WebAssembly: undefined },
    { codeGeneration: { strings: false, wasm: false } });
  const module = new SourceTextModule(source, { context });
  await module.link(() => { throw new Error('External dependency'); });
  await module.evaluate();
  return {
    output,
    run: async (input = {}) => JSON.parse(await module.namespace.run(JSON.stringify(input), createHost(previewSDK()))),
    native: () => JSON.parse(execFileSync('php', ['-d', 'date.timezone=UTC', '-r',
      'echo json_encode(require $argv[1], JSON_THROW_ON_ERROR);', file], { encoding: 'utf8' })),
  };
}

test('standard math, Unicode, binary strings, dates, digests and output match native PHP', async t => {
  const bot = await compile(t, `$s = '🍺Привет мир';
$binary = "a" . chr(255) . chr(0) . '👋';
$angle = M_PI * 30 / 180;
return [
  round(sin($angle), 8), round(cos($angle), 8), round(atan2(sqrt(pow(3,2) + pow(4,2)), 4), 10),
  is_float(sqrt(4)), is_nan(sqrt(-1)), is_infinite(INF), intdiv(-9, 2),
  round(-1.5), round(2.5, 0, PHP_ROUND_HALF_EVEN), round(-3.5, 0, PHP_ROUND_HALF_DOWN),
  round(2.835, 2), round(1250, -2), number_format(12345.678, 2, ',', ' '),
  decbin(1023), hexdec('ff'), base_convert('ff',16,2), pi(), floor(-0.4),
  bin2hex(pack('Nnv',42,128,65535)), unpack('Nid/nx/vy', pack('Nnv',42,128,65535)),
  convert_uuencode($binary), bin2hex(convert_uudecode(convert_uuencode($binary))),
  inet_ntop(inet_pton('127.0.0.1')), inet_ntop(inet_pton('2001:db8::1')),
  parse_ini_string("[s]\\nx=1\\ny=true",true,INI_SCANNER_TYPED),
  mb_substr($s, 0, 1), mb_substr($s, -3, null, 'UTF-8'), mb_substr($s, 1, -4),
  mb_strlen($s), mb_strtoupper($s), mb_stripos($s, 'МИР'), mb_strrpos($s, 'и'),
  mb_str_split('🤖abc', 2), mb_ord(mb_chr(128512)), mb_check_encoding(chr(255), 'UTF-8'),
  strlen($s), strpos($s, 'мир'), bin2hex(substr($s, 0, 2)), bin2hex(strrev($binary)),
  array_map(fn($x) => $x ** 2, [2, 3]),
  urlencode('a b+~'), rawurlencode('a b+~'), urldecode('a+b%2B%7E'), str_pad('x', 6, 'ab', STR_PAD_BOTH),
  md5($binary), bin2hex(sha1($binary, true)), hash('sha256', $binary), hash_hmac('sha256','data','key'), sprintf('%u', crc32($binary)),
  gmdate('Y-m-d H:i:s', 0), date('c', 1700000000), gmdate('o-W-N', 1609459200), gmmktime(0,0,0,2,29,2024),
  print_r(['msg'=>['id'=>42,'text'=>$s], 'ok'=>true, 'none'=>null, 'o'=>(object) ['a'=>1]], true)
];`);
  assert.deepEqual(await bot.run(), bot.native());
});

test('PHP arrays preserve callbacks, references, key order and fetch types', async t => {
  const bot = await compile(t, `$a = [4, 1, 3, 2];
$removed = array_splice($a, 1, 2, [8, 7]);
usort($a, function($x, $y) { return $y - $x; });
$walked = [1, 2, 3];
array_walk($walked, function(&$v, $key, $factor) { $v *= $factor; }, 3);
$assoc = ['b'=>2,'a'=>4];
ksort($assoc);
$distances = [100, 2, 10, 1.125, 2];
asort($distances, SORT_NUMERIC);
$ids = [30,2,2];
$names = ['zero','one','two'];
array_multisort($ids, SORT_ASC, SORT_NUMERIC, $names, SORT_DESC);
parse_str('foo=abc&bar%5B%5D=x&bar[]=y&z[q]=yes', $parsed);
function scoped($a) {
    $b = 3;
    extract(['x'=>5]);
    return [func_get_arg(0), compact('a', 'b', 'x')];
}
return [
  $a, $removed, $walked, $assoc, $parsed, scoped(7), $ids, $names,
  array_keys($distances), array_map(null,[1,2],[3]), array_keys($distances,2,true),
  array_values(array_filter([0,false,1,null,2])), count([1,[2,3]],COUNT_RECURSIVE),
  array_values(array_unique([2,'2',3], SORT_NUMERIC)),
  array_reduce($a, function($x,$y){return $x + $y;}, 0), array_chunk($a,2),
  array_column([['name'=>'X','id'=>'b'], ['name'=>'Y','id'=>'a']], 'name', 'id'),
  array_reverse($assoc), array_change_key_case($assoc, CASE_UPPER), array_keys(array_intersect_key($assoc, ['a'=>1])),
  array_diff_assoc($assoc,['a'=>3]), array_values(array_intersect([1,2,3], [2,3,4])),
  array_merge_recursive(['foo'=>1],['foo'=>2]), array_sum($a), array_product($a),
  array_key_last($assoc), array_key_first($a), min(4,2), max($a), range('c','a'),
  array_slice($a,-3,-1), array_pad([1],-3,0), array_count_values(['abc','abc','x'])
];`);
  assert.deepEqual(await bot.run(), bot.native());
});

test('supported regex flags, capture offsets, replacements and streams match PHP', async t => {
  const bot = await compile(t, `$n = preg_match_all('/([0-9]+)/', 'я123 45', $matches, PREG_OFFSET_CAPTURE);
$replaced = preg_replace('/([0-9]+)/', 'x$1', 'a123-b45', -1, $count);
$callback = preg_replace_callback('/[a-z]+/', function($m) { return strtoupper($m[0]); }, 'a-b');
$stream = fopen('php://memory','w+');
fwrite($stream,'abc');
fseek($stream, 1);
fwrite($stream, 'XY');
rewind($stream);
$data = fread($stream, 3);
fclose($stream);
$csv = fopen('php://temp', 'w+');
fputcsv($csv, ['a','b,c','d"e'], ',', '"', '');
rewind($csv);
return [$n, $matches, $replaced, $count, $callback, preg_split('/ +/', 'a   b c'),
  preg_match('/ab/', 'foo'), $data, fgetcsv($csv, null, ',', '"', '')];`);
  assert.deepEqual(await bot.run(), bot.native());
});

test('VFS streams, clock, stdout and state are usable in independent serverless calls', async t => {
  const bot = await compile(t, `$path = '/tmp/test.bin';
$missing = !file_exists($path);
$f = fopen($path, 'w+');
fputs($f, "first\\nsecond\\n");
rewind($f);
$first = fgets($f);
$rest = stream_get_contents($f);
fclose($f);
copy($path, '/tmp/copied');
rename('/tmp/copied', '/tmp/renamed');
$printed = print_r('ok');
return [$missing,$first,$rest,file('/tmp/renamed', FILE_IGNORE_NEW_LINES),$printed,
  glob('/tmp/*.bin'), stat('/tmp/renamed')['size'], round(microtime(true)*1000)];`);
  const before = Date.now();
  for (const result of await Promise.all([bot.run(),bot.run()])) {
    const ms = result.pop();
    assert.ok(ms >= before && ms <= Date.now());
    assert.deepEqual(result, [true, 'first\n', 'second\n', ['first','second'], true, ['/tmp/test.bin'], 13]);
  }
  assert.deepEqual(bot.output, ['ok','ok']);
});

test('wasm2js executes Zend built-ins, extensions and callbacks in PHP 7.4', async t => {
  const bot = await compile(t, `$names = ['sqrt','pow','sin','cos','round','atan2','print_r','mb_substr','bcadd'];
return [
  PHP_VERSION, PHP_INT_SIZE, count(get_extension_funcs('standard')),
  array_map(fn($name) => (new ReflectionFunction($name))->isInternal(), $names),
  bcadd('12345678901234567890', '10'),
  (new DateTimeImmutable('@0'))->format('Y-m-d'),
  (new ArrayObject(['a', 'b']))->getArrayCopy(),
  (string) $tgcloudInput['chat_id'],
];`);
  assert.deepEqual(await bot.run({ chat_id: -4503599627370495 }), [
    '7.4.33', 8, 527, Array(9).fill(true), '12345678901234567900',
    '1970-01-01', ['a', 'b'], '-4503599627370495',
  ]);
});

test('signed int64 arithmetic, array keys, date, filters, binary and decimal codecs match native PHP byte for byte', async t => {
  const bot = await compile(t, `$max = (int) '9223372036854775807';
$min = (int) '-9223372036854775808';
$n = 9007199254740993;
$map = [$min=>'a', $max=>'b', $n=>'c', (string)($n+1)=>'d'];
$all = [
    PHP_INT_SIZE, PHP_INT_MIN, PHP_INT_MAX, $min, $max,
    gettype($max), is_int($n), intval('9007199254740993'),
    $max - 1, intdiv($max, 3), $min >> 34, 1 << 62, ~(-1 << 57), $n | 2,
    $n * 7, $min % 9, $n - 123, $min + 1,
    json_decode('9223372036854775807'), json_decode('-9223372036854775808'),
    filter_var('-1002345678901', FILTER_VALIDATE_INT), filter_var((string)$max, FILTER_VALIDATE_INT),
    is_float($max+1), sprintf('%d, %d, %016x', $min, $max, $n),
    serialize($map), array_keys(unserialize(serialize($map))), $map[$n],
    unpack('J',pack('J',$n))[1], dechex($max), hexdec('7fffffffffffffff'),
    strval($min), strval($max), (int) '5123456789', 4294967297 * 65537,
    (string)(new DateTimeImmutable('@4102444800'))->getTimestamp()
];
return json_encode($all, JSON_THROW_ON_ERROR);`);
  const result = await bot.run();
  assert.equal(result, bot.native());
  assert.ok(result.includes('9223372036854775807'));
  assert.ok(result.includes('-9223372036854775808'));
});
