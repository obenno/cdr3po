import assert from 'node:assert/strict';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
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
await requireContainedMutationPath(dist, root, 'package dist');
await requireRegularFile(wasm, 'compiled WebAssembly binary');

await mkdir(dirname(dist), { recursive: true });
const staging = await mkdtemp(resolve(dirname(dist), 'dist-staging-'));
try {
  await requireContainedMutationPath(staging, root, 'package dist staging');
  await execFileAsync(
    'tsc',
    ['--project', resolve(root, 'tsconfig.package.json'), '--outDir', staging],
    { cwd: root },
  );
  await copyFile(wasm, resolve(staging, 'cdr3po.wasm'));
  await writeFile(
    resolve(staging, 'build-info.json'),
    `${JSON.stringify({ schema: 'cdr3po.package-build/1', packageVersion: packageJson.version }, null, 2)}\n`,
    'utf8',
  );
  const existing = await lstat(dist).then(
    () => true,
    (error) => {
      if (error?.code === 'ENOENT') return false;
      throw error;
    },
  );
  let backup;
  if (existing) {
    backup = `${staging}.previous`;
    await rename(dist, backup);
  }
  try {
    await rename(staging, dist);
  } catch (renameError) {
    if (backup !== undefined) {
      await rename(backup, dist).catch(() => {});
    }
    throw renameError;
  }
  if (backup !== undefined) {
    await rm(backup, { recursive: true, force: true });
  }
} catch (error) {
  await rm(staging, { recursive: true, force: true }).catch(() => {});
  throw error;
}

console.log(`built ${dist}`);

async function requireRegularFile(path, label) {
  let metadata;
  try {
    metadata = await lstat(path);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`${label} is missing: ${path}`);
    }
    throw error;
  }
  assert.ok(!metadata.isSymbolicLink() && metadata.isFile(), `${label} must be a regular file: ${path}`);
}

async function requireContainedMutationPath(path, parent, label) {
  const lexicalParent = resolve(parent);
  const canonicalParent = await realpath(parent);
  const lexical = resolve(path);
  const canonical = await canonicalCandidate(path);
  for (const [candidate, candidateParent] of [
    [lexical, lexicalParent],
    [canonical, canonicalParent],
  ]) {
    const relation = relative(candidateParent, candidate);
    assert.ok(
      relation !== '' && !isOutsidePath(relation),
      `${label} must remain within package root`,
    );
  }
  await assertNoSymlinkComponents(lexicalParent, lexical, label);
}

function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation);
}

async function assertNoSymlinkComponents(base, path, label) {
  const relation = relative(base, path);
  let current = base;
  for (const part of relation.split(sep).filter(Boolean)) {
    current = resolve(current, part);
    try {
      const metadata = await lstat(current);
      assert.ok(!metadata.isSymbolicLink(), `${label} must not contain symbolic links`);
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
  }
}

async function canonicalCandidate(path) {
  let pending = resolve(path);
  for (let symlinks = 0; symlinks < 40; symlinks += 1) {
    const root = parse(pending).root;
    const parts = pending.slice(root.length).split(sep).filter(Boolean);
    let current = root;
    let redirected = false;
    for (let index = 0; index < parts.length; index += 1) {
      const candidate = resolve(current, parts[index]);
      let metadata;
      try {
        metadata = await lstat(candidate);
      } catch (error) {
        if (error?.code === 'ENOENT') return resolve(current, ...parts.slice(index));
        throw error;
      }
      if (metadata.isSymbolicLink()) {
        pending = resolve(dirname(candidate), await readlink(candidate), ...parts.slice(index + 1));
        redirected = true;
        break;
      }
      current = candidate;
    }
    if (!redirected) return current;
  }
  throw new Error(`too many symbolic links while resolving ${path}`);
}
