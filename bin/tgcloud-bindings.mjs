#!/usr/bin/env node
const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'secret') {
    await (await import('../scripts/secret.mjs')).secret(args);
  } else if (command === 'schema') {
    if (args.length !== 2) throw new Error('Expected <schema.json|db.sql> <project-dir>');
    await (await import('../scripts/schema.mjs')).writeSchema(...args);
  } else if (command === 'doctor') {
    const { doctor } = await import('../scripts/doctor.mjs');
    await doctor(args);
  } else if (command === 'build' || command === 'preview') {
    process.argv.splice(2, 1);
    await import(command === 'build' ? '../scripts/build.mjs' : '../scripts/preview.mjs');
  } else {
    console.log('Usage: tgcloud-bindings doctor [directory] [--lang php|go] [--strict] [--json]\n' +
      '       tgcloud-bindings secret <set|delete> <project-dir> <NAME>\n' +
      '       tgcloud-bindings schema <schema.json|db.sql> <project-dir>\n' +
      '       tgcloud-bindings build <go|php> [source-dir] [project-dir] [update-type ...]\n' +
      '       tgcloud-bindings preview <project-dir> [--sqlite file] [--mock file] [message]\n' +
      '       Omit the message to read a Telegram Update or {type, payload} JSON from stdin.');
    if (command && !['-h', '--help'].includes(command)) process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
