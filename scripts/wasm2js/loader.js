// One idle buffer per module. Never share a live heap across an SDK await.
// Only the zeroed storage survives, not the FS, handles or Zend globals.
const initialMemory = 12 * 1024 * 1024;
const maximumMemory = 32 * 1024 * 1024;
let spare, image;

function growHeap(buffer, size) {
  if (!buffer.resizable || size > maximumMemory || size <= buffer.byteLength) return false;
  buffer.resize(Math.ceil(size / 1048576) * 1048576);
  return true;
}

export default async function execute(files, input, call, capture = false) {
  const buffer = spare ?? (typeof ArrayBuffer.prototype.resize === 'function'
    ? new ArrayBuffer(initialMemory, { maxByteLength: maximumMemory })
    : new ArrayBuffer(maximumMemory));
  spare = undefined;
  try {
    return await request(buffer, files, input, call, capture);
  } finally {
    if (buffer.resizable && buffer.byteLength > initialMemory) buffer.resize(initialMemory);
    new Uint8Array(buffer).fill(0);
    spare ??= buffer;
  }
}

async function request(buffer, files, input, call, capture) {
  const output = [], errors = [];
  const memory = { buffer };
  const php = PHP({
    wasmMemory: memory,
    instantiateWasm(info, receive) {
      const exports = instantiate(info);
      // Emscripten invokes constructors and its memory helpers synchronously.
      // tg_eval and invoke_* must keep their generator stacks across awaits.
      for (const [key, fn] of Object.entries(exports)) {
        if (typeof fn !== 'function' || EVAL_KEY.includes(key)) continue;
        exports[key] = (...args) => {
          const value = fn(...args);
          if (typeof value?.next !== 'function') return value;
          const step = value.next();
          if (!step.done) throw new Error('Unexpected suspension during PHP initialization');
          return step.value;
        };
      }
      receive({ exports });
      return exports;
    },
    print: line => output.push(line),
    printErr: line => errors.push(line),
  });
  const fs = php.FS;
  fs.mkdir('/app');
  fs.mkdir('/__tgcloud');
  fs.chdir('/tmp');
  for (const [path, data] of files) {
    fs.mkdirTree(path.slice(0, path.lastIndexOf('/')));
    fs.writeFile(path, data);
  }
  fs.writeFile('/__tgcloud/input.json', input);
  const boot = BOOT_IMAGE;
  if (boot) {
    new Uint8Array(buffer).set(boot.head);
    new Uint8Array(buffer).set(boot.tail, boot.offset);
  } else if (php._tg_init() !== 0) {
    throw new Error(errors.join("\n") || "PHP startup failed");
  }
  const task = php._tg_eval(capture ? 0 : 1);
  for (let step = task.next(); !step.done; step = task.next()) {
    if (step.value !== 'tgcloud') throw new Error('Unexpected PHP suspension');
    const [method, arg, options] = parseWire(fs.readFile('/__tgcloud/request', { encoding: 'utf8' }));
    let result;
    try {
      if (typeof call !== 'function') throw new Error('SDK host is unavailable');
      result = await call(method, arg, options);
    } catch (error) {
      result = { ok: false, error: String(error?.message ?? error) };
    }
    fs.writeFile('/__tgcloud/response', JSON.stringify(result ?? { ok: false, error: 'Empty SDK response' }));
  }
  if (capture) {
    const top = php._tg_top();
    if (!top || !fs.analyzePath('/__tgcloud/ready').exists || top > buffer.byteLength) {
      throw new Error(errors.join('\n') || 'PHP helper preload failed');
    }
    return { bytes: new Uint8Array(buffer).slice(0, top) };
  }
  for (const line of output) if (line) console.log(line);
  for (const line of errors) console.error(line);
  const read = path => fs.readFile('/__tgcloud/' + path, { encoding: 'utf8' });
  if (fs.analyzePath('/__tgcloud/stdout').exists && read('stdout')) console.log(read('stdout'));
  if (fs.analyzePath('/__tgcloud/error').exists) throw new Error(read('error'));
  if (!fs.analyzePath('/__tgcloud/result').exists) {
    throw new Error(errors.join('\n') || output.join('\n') || 'PHP exited without a result');
  }
  return read('result');
}
