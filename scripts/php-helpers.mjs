import { readFile } from 'node:fs/promises';

// Both doctor and the generated runner consume this ordered list.
const modules = [
  ['../runtime/php/cloud.php', '/__tgcloud/cloud.php'],
  ['../runtime/php/sdk.php', '/__tgcloud/sdk.php'],
  ['../runtime/php/http.php', '/__tgcloud/http.php'],
  ['../examples/php/sqlite-compat.php', '/__tgcloud/sqlite-compat.php'],
  ['../examples/php/host-compat.php', '/__tgcloud/host-compat.php'],
];

export function phpHelpers(wrappers = false) {
  const selected = wrappers ? [...modules, ['../runtime/php/wrappers.php', '/__tgcloud/wrappers.php']] : modules;
  return Promise.all(selected.map(async ([file, path]) => ({
    path, source: await readFile(new URL(file, import.meta.url), 'utf8'),
  })));
}
