import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const work = mkdtempSync(join(tmpdir(), 'tgcloud-wasm2js-'));
const script = name => fileURLToPath(new URL(name, import.meta.url));
const run = (program, args, cwd = work) => execFileSync(program, args, { cwd, stdio: 'inherit' });

function fetchArchive(name, url, hash, format, digest) {
  run('curl', ['-fsSL', '--retry', '2', '--max-time', '180', url, '-o', name]);
  if (createHash(hash).update(readFileSync(join(work, name))).digest(format) !== digest) {
    throw new Error('Integrity check failed for ' + name);
  }
}

try {
  const version = execFileSync('emcc', ['--version'], { encoding: 'utf8' });
  if (!/\b3\.1\.64\b/.test(version)) throw new Error('Activate emsdk 3.1.64');
  const { dist } = JSON.parse(readFileSync(script('binaryen.json')));
  fetchArchive('binaryen.tgz', dist.tarball, 'sha512', 'base64', dist.integrity.slice(7));
  mkdirSync(join(work, 'binaryen'));
  run('tar', ['-xzf', 'binaryen.tgz', '--strip-components=1', '-C', 'binaryen']);
  fetchArchive('php.tar.xz', 'https://museum.php.net/php7/php-7.4.33.tar.xz', 'sha256', 'hex',
    '924846abf93bc613815c55dd3f5809377813ac62a9ec4eb3778675b82a27b927');
  run('tar', ['-xf', 'php.tar.xz']);
  for (const step of ['compile.sh', 'link.sh']) run('sh', [script(step)], join(work, 'php-7.4.33'));
  run(process.execPath, ['--stack-size=4096', script('convert.mjs')]);
  copyFileSync(join(work, 'engine.json.gz'), script('../../vendor/php-wasm/engine.json.gz'));
} finally {
  rmSync(work, { recursive: true, force: true });
}
