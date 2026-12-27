import { prepareConfig } from './cloud-config.mjs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { readConfig } from './project.mjs';
import { generated, isPart, sharedModules, validateSizes } from './modules.mjs';

async function readIfPresent(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function build() {
  const [language, sourceArg, projectArg, ...routeArgs] = process.argv.slice(2);
  if (language !== 'go' && language !== 'php') {
    throw new Error('Usage: node scripts/build.mjs <go|php> [source-dir] [project-dir] [update-type ...]');
  }
  const source = resolve(sourceArg ?? join('examples', language));
  const config = await readConfig(source);
  const routes = [...new Set(routeArgs.length ? routeArgs : config.updates ?? ['message', 'callback_query'])];
  for (const route of routes) {
    if (!/^[a-z][a-z0-9_]*$/.test(route)) {
      throw new Error('Invalid Telegram update type: ' + route);
    }
  }

  const project = resolve(projectArg ?? join('dist', language));
  const cloud = join(project, 'tgcloud');
  const handlers = join(cloud, 'handlers');
  const lib = join(cloud, 'lib', 'tgcloud-bindings');
  const temp = await mkdtemp(join(tmpdir(), 'tgcloud-build-'));
  try {
    const chunks = new Map();
    const runSource = language === 'go'
      ? await (await import('./build-go.mjs')).buildGo(source, temp, chunks)
      : await (await import('./build-php.mjs')).buildPhp(source, chunks);
    const files = new Map([[join(lib, 'bot.js'), runSource]]);
    for (const [name, code] of await sharedModules(source, config)) files.set(join(lib, name + '.js'), code);
    for (const [name, code] of chunks) files.set(join(lib, name + '.js'), code);
    for (const route of routes) {
      files.set(join(handlers, route + '.js'), `import { run } from '../lib/tgcloud-bindings/bot.js';
import { dispatch } from '../lib/tgcloud-bindings/dispatch.js';

export default function (payload, ctx) {
  return dispatch(run, ${JSON.stringify(route)}, payload, ctx);
}
`);
    }
    for (const type of ['task', 'endpoint']) {
      for (const name of config[type + 's'] ?? []) {
        files.set(join(cloud, type + 's', name + '.js'), `import { run } from '../lib/tgcloud-bindings/bot.js';
import { invoke } from '../lib/tgcloud-bindings/dispatch.js';

export default function (input, ctx) {
  return invoke(run, '${type}', '${name}', input, ctx);
}
`);
      }
    }
    const writeConfig = await prepareConfig(source, project, config, readIfPresent);
    validateSizes(files);
    for (const path of files.keys()) {
      const old = await readIfPresent(path);
      if (old !== undefined && !old.startsWith(generated)) {
        throw new Error('Refusing to overwrite existing module: ' + path);
      }
    }

    await mkdir(lib, { recursive: true });
    const directories = [handlers, join(cloud, 'tasks'), join(cloud, 'endpoints')];
    for (const directory of directories) await mkdir(directory, { recursive: true });
    await writeConfig?.();
    await mkdir(join(project, '.tgcloud'), { recursive: true });
    for (const [path, code] of files) {
      await writeFile(path, generated + code);
    }
    for (const directory of directories) for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      const path = join(directory, entry.name);
      if (!files.has(path) && (await readIfPresent(path))?.startsWith(generated)) {
        await rm(path, { force: true });
      }
    }
    for (const name of await readdir(lib)) {
      const path = join(lib, name);
      if (isPart(name) && !files.has(path) && (await readIfPresent(path))?.startsWith(generated)) {
        await rm(path);
      }
    }
    console.log(`Built ${language} → ${project} (${files.size} modules)`);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

try {
  await build();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
