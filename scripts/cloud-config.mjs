import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { readAssets } from './project.mjs';
import { generated } from './modules.mjs';

export async function prepareConfig(source, project, config, readIfPresent) {
  const path = join(project, 'tgcloud.jsonc');
  const old = await readIfPresent(path);
  if (!config.static && !config.schedules && !old?.startsWith(generated)) return;
  if ((old !== undefined && !old.startsWith(generated)) || await readIfPresent(join(project, 'tgcloud.json')) !== undefined) {
    throw new Error('Refusing to overwrite an existing Telegram project configuration');
  }
  const settings = { schedules: config.schedules };
  const files = [];
  if (config.static) {
    const root = resolve(source, config.static);
    const dir = relative(source, root).replace(/^assets\//, '');
    if (!dir || dir.startsWith('..') || !relative(root, project) || !relative(root, project).startsWith('..')) {
      throw new Error('Choose a separate static directory');
    }
    const assets = await readAssets(source, { assets: [config.static] });
    const prefix = config.static === 'assets' ? '/assets/' : '/assets/' + dir + '/';
    if (!assets[prefix + 'index.html']) throw new Error('Missing static index.html');
    settings.static = 'miniapp/' + createHash('sha256').update(JSON.stringify(assets)).digest('hex').slice(0, 20);
    for (const [name, data] of Object.entries(assets)) {
      if (!name.startsWith(prefix)) throw new Error('Invalid static file');
      const target = join(project, settings.static, name.slice(prefix.length));
      try {
        if ((await readFile(target, 'base64')) !== data) throw new Error('Modified static file: ' + target);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        files.push([target, Buffer.from(data, 'base64')]);
      }
    }
  }
  return async () => {
    for (const [target, data] of files) {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data, { flag: 'wx' });
    }
    await writeFile(path, generated + JSON.stringify(settings, null, 2) + '\n');
  };
}
