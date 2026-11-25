import assert from 'node:assert/strict';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'npm/dist');
const wasm = resolve(root, 'target/wasm32-unknown-unknown/release/cdr3po.wasm');
const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const cargoToml = await readFile(resolve(root, 'Cargo.toml'), 'utf8');
const pixiToml = await readFile(resolve(root, 'pixi.toml'), 'utf8');
const cargoVersion = cargoToml.match(/^version = "([^"]+)"$/m)?.[1];
const pixiVersion = pixiToml.match(/^version = "([^"]+)"$/m)?.[1];

assert.equal(packageJson.version, cargoVersion, 'Cargo and npm versions must remain in lockstep');
assert.equal(packageJson.version, pixiVersion, 'Pixi and npm versions must remain in lockstep');

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await execFileAsync('tsc', ['--project', resolve(root, 'tsconfig.package.json')], { cwd: root });
await cp(wasm, resolve(dist, 'cdr3po.wasm'));
await writeFile(
  resolve(dist, 'build-info.json'),
  `${JSON.stringify({ schema: 'cdr3po.package-build/1', packageVersion: packageJson.version }, null, 2)}\n`,
  'utf8',
);

console.log(`built ${dist}`);
