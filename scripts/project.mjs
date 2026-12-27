import { readFile, lstat, realpath, stat, readdir } from 'node:fs/promises';
import { resolve, sep, relative, join, isAbsolute } from 'node:path';

export async function readConfig(sourceDir) {
  let data;
  try {
    const file = join(sourceDir, 'tgcloud.json');
    if (!(await lstat(file)).isFile()) throw new Error('Expected a regular tgcloud.json file');
    data = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  let config;
  try { config = JSON.parse(data); } catch { throw new Error('Invalid JSON in tgcloud.json'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Expected a tgcloud.json object');
  if (config.assets !== undefined && (!Array.isArray(config.assets) ||
      config.assets.some(p => typeof p !== 'string' || !p))) throw new Error('assets must be an array of paths');
  if (config.updates !== undefined && (!Array.isArray(config.updates) || (!config.updates.length && !config.tasks?.length && !config.endpoints?.length) ||
      config.updates.some(p => typeof p !== 'string' || !/^[a-z][a-z0-9_]*$/.test(p)))) {
    throw new Error('updates must be an array of Telegram update names. An empty array requires tasks or endpoints');
  }
  if (config.php !== undefined && (!config.php || typeof config.php !== 'object' || Array.isArray(config.php))) {
    throw new Error('Expected a php configuration object');
  }
  validateCloud(config);
  return config;
}

export async function readAssets(sourceDir, config) {
  const root = await realpath(sourceDir);
  const assets = {};
  const visited = new Set();
  async function add(path) {
    const name = relative(root, path).split(sep).join('/');
    if (!name || name.split('/').some(part => part.startsWith('.') || part === 'node_modules') ||
        isAbsolute(name) || name.includes('\\') || /[\x00-\x1f]/.test(name)) {
      throw new Error('Invalid or hidden asset path: ' + name);
    }
    const target = await realpath(path);
    if (target !== path) throw new Error('Symlinks are not supported for assets: ' + name);
    if (visited.has(path)) return;
    visited.add(path);
    const info = await stat(path);
    if (info.isDirectory()) {
      for (const entry of (await readdir(path)).sort()) {
        if (!entry.startsWith('.')) await add(join(path, entry));
      }
    } else {
      if (!info.isFile()) throw new Error('Expected a regular file: ' + name);
      const key = name.startsWith('assets/') ? '/' + name : '/assets/' + name;
      if (Object.hasOwn(assets, key)) throw new Error('Duplicate virtual asset: ' + key);
      if (info.size > 750 * 1024) throw new Error('Asset exceeds the 750 KiB per-file limit: ' + name);
      assets[key] = await readFile(path, 'base64');
    }
  }
  for (const spec of config.assets ?? []) {
    if (isAbsolute(spec) || spec.split('/').includes('..')) throw new Error('Expected a project-relative asset: ' + spec);
    await add(resolve(root, spec));
  }
  return assets;
}

function validateCloud(config) {
  const object = v => v && typeof v === 'object' && !Array.isArray(v);
  for (const key of ['tasks','endpoints']) {
    const routes = config[key] ?? [];
    if (!Array.isArray(routes) || routes.some(n => typeof n !== 'string' || !/^[a-z_]\w*$/i.test(n))
        || new Set(routes.map(n => n.toLowerCase())).size !== routes.length) throw new Error('Invalid ' + key);
  }
  if (config.schedules !== undefined) {
    if (!object(config.schedules)) throw new Error('Expected schedules object');
    for (const [name, item] of Object.entries(config.schedules)) {
      if (!/^[\w-]{1,64}$/.test(name) || !object(item) || !config.tasks?.includes(item.task) ||
          Object.keys(item).some(k => !['task','cron','input','enabled'].includes(k)) ||
          typeof item.cron !== 'string' || item.cron.trim().split(/\s+/).length !== 5 ||
          (item.input !== undefined && !object(item.input)) ||
          (item.enabled !== undefined && typeof item.enabled !== 'boolean')) throw new Error('Invalid schedule ' + name);
    }
  }
  if (config.static !== undefined && (typeof config.static !== 'string' || !config.static.trim() ||
      config.static === '.' || isAbsolute(config.static) || config.static.split(/[\\/]/).includes('..'))) {
    throw new Error('Expected project-relative static directory');
  }
  if (config.php?.apiWrappers !== undefined && typeof config.php.apiWrappers !== 'boolean') {
    throw new Error('Expected boolean php.apiWrappers');
  }
}
