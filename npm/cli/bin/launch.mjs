import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { version, optionalDependencies } = require('../package.json');
const native = `@axonflux/cdr3po-${process.platform}-${process.arch}`;
const sdk = '@axonflux/cdr3po-wasm';
const targets = 'Linux x64/arm64 (glibc 2.27+), macOS arm64 or Windows x64';
const windows = process.platform === 'win32';

function packageRoot(name) {
  let file;
  let pkg;
  try {
    // The SDK exports npm/dist/index.js for import only. Resolve it without loading it.
    file = name === sdk
      ? fileURLToPath(new URL('../../package.json', import.meta.resolve(sdk)))
      : require.resolve(`${name}/package.json`);
    pkg = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    const hint = name === native ? ` with --include=optional on ${targets}` : '';
    throw new Error(`Cannot find or read ${name}@${version}. Reinstall @axonflux/cdr3po@${version}${hint}.`);
  }
  if (pkg?.name !== name || pkg.version !== version) {
    throw new Error(`Expected ${name}@${version}, found ${pkg?.name}@${pkg?.version}. Reinstall @axonflux/cdr3po@${version}.`);
  }
  return dirname(file);
}

async function run(executable) {
  const child = spawn(executable, process.argv.slice(2), { stdio: 'inherit' });
  const signals = windows ? ['SIGINT', 'SIGTERM'] : ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
  const forward = (signal) => child.kill(signal);
  for (const signal of signals) process.on(signal, forward);
  try {
    return await once(child, 'exit');
  } finally {
    // Restore default handlers before mirroring the child's terminating signal.
    for (const signal of signals) process.off(signal, forward);
  }
}

export async function launch(command) {
  try {
    if (!Object.hasOwn(optionalDependencies, native)) {
      throw new Error(`Unsupported platform ${process.platform}-${process.arch}. Use ${targets}.`);
    }
    const executable = join(packageRoot(native), 'bin', windows ? `${command}.exe` : command);
    const wasm = packageRoot(sdk);
    // Keep Windows' case-insensitive lookup and explicit empty overrides.
    process.env.CDR3PO_REFERENCES_DIR ??= join(wasm, 'references');

    const [code, signal] = await run(executable);
    if (signal) process.kill(process.pid, signal);
    else process.exitCode = code;
  } catch (error) {
    console.error(`${command}: ${error.message}`);
    process.exitCode = 1;
  }
}
