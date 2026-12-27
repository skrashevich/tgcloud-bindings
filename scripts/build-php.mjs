import { readFileSync } from 'node:fs';
import { phpHelpers } from './php-helpers.mjs';
import { preparedEngine, standaloneEngine } from './php-engine.mjs';
import { analyzePhpProject, phpString } from './php-project.mjs';
import { validateSizes } from './modules.mjs';

const notices = [
  readFileSync(new URL('../vendor/php-wasm/fflate-LICENSE', import.meta.url), 'utf8'),
  'This product includes PHP software, freely available from <http://www.php.net/software/>.',
  'This product includes the Zend Engine, freely available at http://www.zend.com',
  ...['php-LICENSE', 'php-Zend-LICENSE', 'emscripten-LICENSE', 'timelib-LICENSE', 'php-ext-pcre-LICENSE',
    'php-ext-mbstring-libmbfl-LICENSE'].map(file =>
    readFileSync(new URL('../vendor/php-wasm/' + file, import.meta.url), 'utf8')),
].join('\n').replace(/^/gm, '// ') + '\n';

export async function buildPhp(sourceDir, chunks) {
  const project = await analyzePhpProject(sourceDir);
  const errors = project.diagnostics.filter(item => item.severity === 'error');
  if (errors.length) {
    throw new Error(errors.map(error => `${error.path}:${error.line} [${error.code}] ${error.message}`).join('\n'));
  }

  const helpers = await phpHelpers(project.config.php?.apiWrappers);
  const routes = ['task', 'endpoint'].flatMap(type => (project.config[type + 's'] ?? []).map(name =>
    phpString(type + '/' + name) + ' => ' + phpString(name))).join(', ');
  const start = `<?php
ob_start();
register_shutdown_function(function () {
    $last = error_get_last();
    if ($last && ($last['type'] & (E_ERROR | E_PARSE | E_CORE_ERROR | E_COMPILE_ERROR | E_USER_ERROR))) {
        file_put_contents('/__tgcloud/error', $last['message'] . ' at ' . $last['file'] . ':' . $last['line']);
    } elseif (!file_exists('/__tgcloud/result')) {
        // A webhook can call the SDK and terminate with exit or die.
        file_put_contents('/__tgcloud/result', '[]');
    }
    if (ob_get_level()) file_put_contents('/__tgcloud/stdout', ob_get_clean());
});
try {
    ini_set('precision', '16');
    $tgcloudInput = json_decode(file_get_contents('/__tgcloud/input.json'), true, 512, JSON_THROW_ON_ERROR);
    $tgcloudUpdate = $tgcloudInput['update'] ?? (isset($tgcloudInput['type'])
        ? [$tgcloudInput['type'] => $tgcloudInput['payload']] : $tgcloudInput);
    file_put_contents('/__tgcloud/update.json', json_encode($tgcloudUpdate, JSON_THROW_ON_ERROR));
    $tgcloudResult = require ${phpString(project.entry)};
    $tgcloudRoutes = [${routes}];
    $tgcloudKey = ($tgcloudInput['type'] ?? '') . '/' . ($tgcloudInput['name'] ?? '');
    if (isset($tgcloudRoutes[$tgcloudKey])) {
        $tgcloudResult = call_user_func($tgcloudRoutes[$tgcloudKey], $tgcloudInput['payload'], $tgcloudInput['context']);
    } else {
        ${project.handler ? `$tgcloudResult = call_user_func(${phpString(project.handler)}, $tgcloudUpdate) ?? [];`
        : 'if ($tgcloudResult === 1 || $tgcloudResult === null) $tgcloudResult = [];'}
    }
    file_put_contents('/__tgcloud/result', json_encode($tgcloudResult, JSON_THROW_ON_ERROR));
} catch (Throwable $error) {
    file_put_contents('/__tgcloud/error', $error->getMessage() . ' at ' . $error->getFile() . ':' . $error->getLine());
}
`;
  const files = JSON.stringify([
    ['/__tgcloud/start.php', start],
    ...helpers.map(({ path, source }) => [path, source]),
    ...project.files.map(file => [file.virtualPath, file.bundledSource]),
  ]);
  const run = 'export function run(inputJSON, call) { return execute(files, inputJSON, call); }\n';
  const engine = await preparedEngine(helpers);
  if (!chunks) return notices + 'const execute=' + standaloneEngine(engine) + ';\nconst files=' + files + ';\n' + run;

  for (const [name, code] of Object.entries(engine)) chunks.set(name, code);
  const imports = ['import execute from "./php-part-0.js";'];
  const refs = [];
  // Split the serialized filesystem, including individual large source files.
  for (let i = 0; i < files.length; i += 300000) {
    const id = 'files' + refs.length;
    const name = 'php-part-' + (Object.keys(engine).length + refs.length);
    chunks.set(name, 'export default ' + JSON.stringify(files.slice(i, i + 300000)) + ';\n');
    imports.push('import ' + id + ' from "./' + name + '.js";');
    refs.push(id);
  }
  validateSizes(chunks);
  return notices + imports.join('\n') + '\nconst files=JSON.parse(' + refs.join('+') + ');\n' + run;
}
