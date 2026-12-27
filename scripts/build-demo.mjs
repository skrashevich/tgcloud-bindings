import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGo } from './build-go.mjs';
import { buildPhp } from './build-php.mjs';
import { generated, isPart, sharedModules, validateSizes } from './modules.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = resolve(process.argv[2] ?? join(root, 'dist', 'demo'));
const botUsername = (process.argv[3] ?? 'svkserverlessbot').replace(/^@/, '');
if (!/^[a-zA-Z0-9_]+$/.test(botUsername)) throw new Error('Invalid bot username');
const cloud = join(project, 'tgcloud');
const temp = await mkdtemp(join(tmpdir(), 'tgcloud-demo-build-'));

try {
  const chunks = new Map();
  const files = new Map([
    ['lib/tgcloud-bindings/go.js', await buildGo(join(root, 'examples', 'go'), temp, chunks)],
    ['lib/tgcloud-bindings/php.js', await buildPhp(join(root, 'examples', 'php'), chunks)],
    ['lib/tgcloud-bindings/router.js', await readFile(join(root, 'examples', 'demo', 'router.js'), 'utf8')],
    ['lib/tgcloud-bindings/config.js', 'export const botUsername = ' + JSON.stringify(botUsername) + ';\n'],
    ['handlers/message.js', "export { message as default } from '../lib/tgcloud-bindings/router.js';\n"],
    ['handlers/callback_query.js', "export { callbackQuery as default } from '../lib/tgcloud-bindings/router.js';\n"],
  ]);
  for (const [name, code] of await sharedModules()) files.set('lib/tgcloud-bindings/' + name + '.js', code);
  for (const [name, code] of chunks) files.set('lib/tgcloud-bindings/' + name + '.js', code);
  validateSizes(files);
  for (const path of files.keys()) {
    try {
      const old = await readFile(join(cloud, path), 'utf8');
      if (!old.startsWith(generated)) throw new Error('Refusing to overwrite existing module: ' + path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  for (const [path, code] of files) {
    await mkdir(dirname(join(cloud, path)), { recursive: true });
    await writeFile(join(cloud, path), generated + code);
  }
  for (const name of await readdir(join(cloud, 'lib/tgcloud-bindings'))) {
    const path = 'lib/tgcloud-bindings/' + name;
    if (isPart(name) && !files.has(path) &&
        (await readFile(join(cloud, path), 'utf8')).startsWith(generated)) {
      await rm(join(cloud, path));
    }
  }
  await mkdir(join(project, '.tgcloud'), { recursive: true });
  console.log('Built Go + PHP demo → ' + project);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await rm(temp, { recursive: true, force: true });
}
