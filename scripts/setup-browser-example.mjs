import assert from 'node:assert/strict';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertDisjointPaths,
  readBrowserJson,
  requireControlledMutationPath,
  sha256File,
  verifyCandidateBinding,
} from './browser-validation-lib.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultExampleRoot = resolve(root, 'examples/browser');
const browserCopyPaths = Object.freeze([
  'npm/dist',
  'references/human-bcr@1.fa.gz',
  'references/mouse-bcr@1.fa.gz',
]);

export async function verifyInstalledPackageInventory(installedRootInput, inventory, expectedVersion) {
  const installedRoot = resolve(installedRootInput);
  assert.equal(
    inventory?.schema,
    'cdr3po.browser-installed-inventory/1',
    'invalid browser installed-package inventory',
  );
  assert.equal(inventory.package, '@obenno/cdr3po', 'installed package name mismatch');
  assert.ok(
    typeof expectedVersion === 'string' && expectedVersion.length > 0,
    'expected installed package version is required',
  );
  assert.equal(inventory.version, expectedVersion, 'installed package version mismatch');
  assert.notEqual(
    inventory.status,
    'SUPERSEDED_HISTORICAL_CANDIDATE_DO_NOT_USE_FOR_TICKET_19',
    'installed-package inventory is superseded historical evidence',
  );
  assert.deepEqual(
    Object.keys(inventory.sha256).sort(),
    [...inventory.paths].sort(),
    'installed-package inventory digest map mismatch',
  );
  const actualPaths = await listFiles(installedRoot);
  const expectedPaths = [...inventory.paths].sort();
  assert.deepEqual(actualPaths, expectedPaths, 'installed package inventory mismatch');
  for (const path of expectedPaths) {
    assert.equal(
      await sha256File(resolve(installedRoot, path)),
      inventory.sha256[path],
      `installed package digest mismatch: ${path}`,
    );
  }
  return Object.freeze({ paths: Object.freeze(actualPaths) });
}

export async function copyInstalledPackageForBrowser({
  installedRoot: installedRootInput,
  publicRoot: publicRootInput,
}) {
  const installedRoot = resolve(installedRootInput);
  const publicRoot = resolve(publicRootInput);
  const vendorRoot = resolve(publicRoot, 'vendor/cdr3po');
  const relocatedRoot = resolve(publicRoot, 'assets/cdr3po');
  const failuresRoot = resolve(publicRoot, 'failures');

  await requireControlledMutationPath(publicRoot, 'browser public asset root');
  await assertDisjointPaths(
    publicRoot,
    installedRoot,
    'browser public asset root must not overlap the installed package',
  );
  await rm(publicRoot, { recursive: true, force: true });
  await mkdir(vendorRoot, { recursive: true, mode: 0o700 });
  for (const path of browserCopyPaths) {
    const source = resolve(installedRoot, path);
    const destination = resolve(vendorRoot, path);
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await cp(source, destination, { recursive: true, errorOnExist: true, force: false });
  }

  await mkdir(resolve(relocatedRoot, 'references'), { recursive: true, mode: 0o700 });
  await cp(
    resolve(installedRoot, 'npm/dist/cdr3po.wasm'),
    resolve(relocatedRoot, 'cdr3po.wasm'),
    { errorOnExist: true, force: false },
  );
  for (const pack of ['human-bcr@1', 'mouse-bcr@1']) {
    await cp(
      resolve(installedRoot, `references/${pack}.fa.gz`),
      resolve(relocatedRoot, `references/${pack}.fa.gz`),
      { errorOnExist: true, force: false },
    );
  }

  await mkdir(failuresRoot, { recursive: true, mode: 0o700 });
  const mutantSource = resolve(installedRoot, 'references/human-bcr@1.fa.gz');
  const mutantBytes = new Uint8Array(await readFile(mutantSource));
  assert.ok(mutantBytes.length > 0, 'human Reference Pack is unexpectedly empty');
  mutantBytes[Math.floor(mutantBytes.length / 2)] ^= 0x01;
  await writeFile(
    resolve(failuresRoot, 'human-bcr@1-integrity-mutant.fa.gz'),
    mutantBytes,
    { mode: 0o600 },
  );

  const protocolMutantRoot = resolve(failuresRoot, 'protocol/npm/dist');
  await cp(resolve(installedRoot, 'npm/dist'), protocolMutantRoot, {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  const workerRuntimePath = resolve(protocolMutantRoot, 'worker-runtime.js');
  const workerRuntime = await readFile(workerRuntimePath, 'utf8');
  const protocolMutant = workerRuntime.replace(
    'post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record, binding });',
    'post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record: null, binding });',
  );
  assert.notEqual(
    protocolMutant,
    workerRuntime,
    'installed Worker protocol mutation seam drift',
  );
  await writeFile(workerRuntimePath, protocolMutant, { mode: 0o600 });

  return Object.freeze({
    vendorRoot,
    relocatedRoot,
    mutantSourceSha256: await sha256File(mutantSource),
    protocolMutantWorkerRuntime: workerRuntimePath,
  });
}

export async function setupBrowserExample({
  candidatePath,
  receiptPath,
  contractPath,
  inventoryPath,
  workspace,
  exampleRoot = defaultExampleRoot,
}) {
  const workspaceRoot = resolve(workspace);
  const projectRoot = resolve(workspaceRoot, 'project');
  await requireControlledMutationPath(workspaceRoot, 'browser workspace');
  for (const protectedPath of [candidatePath, receiptPath, contractPath, inventoryPath, exampleRoot]) {
    await assertDisjointPaths(workspaceRoot, protectedPath, 'browser workspace must not overlap an input');
  }

  const contract = await readBrowserJson(contractPath, 'browser candidate contract');
  const binding = await verifyCandidateBinding({ candidatePath, receiptPath, contract });
  const workspaceParent = dirname(workspaceRoot);
  await mkdir(workspaceParent, { recursive: true, mode: 0o700 });
  const stagingRoot = await mkdtemp(resolve(workspaceParent, 'cdr3po-browser-staging-'));
  try {
    await requireControlledMutationPath(stagingRoot, 'browser staging workspace');
    for (const protectedPath of [candidatePath, receiptPath, contractPath, inventoryPath, exampleRoot]) {
      await assertDisjointPaths(
        stagingRoot,
        protectedPath,
        'browser staging workspace must not overlap an input',
      );
    }
    await assertDisjointPaths(workspaceRoot, stagingRoot, 'browser workspace and staging workspace must be disjoint');
    await mkdir(resolve(stagingRoot, 'project'), { recursive: true, mode: 0o700 });
    await cp(exampleRoot, resolve(stagingRoot, 'project'), {
      recursive: true,
      filter(source) {
        const path = relative(exampleRoot, source);
        return (
          path !== 'node_modules' &&
          path !== 'dist' &&
          path !== 'public' &&
          path !== 'scripts' &&
          path !== '.browser-validation'
        );
      },
    });

    const stagingPackageJsonPath = resolve(stagingRoot, 'project/package.json');
    const packageJson = await readBrowserJson(stagingPackageJsonPath, 'browser package manifest');
    packageJson.dependencies = { '@obenno/cdr3po': `file:${resolve(candidatePath)}` };
    await writeFile(stagingPackageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, {
      mode: 0o600,
    });
    await verifyCandidateBinding({ candidatePath, receiptPath, contract });

    const existing = await lstat(workspaceRoot).then(
      () => true,
      (error) => {
        if (error?.code === 'ENOENT') return false;
        throw error;
      },
    );
    let backupRoot;
    if (existing) {
      backupRoot = `${stagingRoot}.previous`;
      await rename(workspaceRoot, backupRoot);
    }
    try {
      await rename(stagingRoot, workspaceRoot);
    } catch (renameError) {
      if (backupRoot !== undefined) {
        await rename(backupRoot, workspaceRoot).catch(() => {});
      }
      throw renameError;
    }
    if (backupRoot !== undefined) {
      await rm(backupRoot, { recursive: true, force: true });
    }
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  await verifyCandidateBinding({ candidatePath, receiptPath, contract });

  return Object.freeze({ projectRoot, binding });
}

async function listFiles(root) {
  const paths = [];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      assert.ok(!entry.isSymbolicLink(), `installed package must not contain symlinks: ${path}`);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) paths.push(relative(root, path).split(sep).join('/'));
      else assert.fail(`installed package contains unsupported entry: ${path}`);
    }
  }
  const rootMetadata = await lstat(root);
  assert.ok(
    !rootMetadata.isSymbolicLink() && rootMetadata.isDirectory(),
    'installed package root must be a directory',
  );
  await visit(root);
  return paths.sort();
}

async function main() {
  const [candidatePath, receiptPath, contractPath, inventoryPath, workspace] = process.argv.slice(2);
  assert.ok(
    candidatePath && receiptPath && contractPath && inventoryPath && workspace,
    'usage: setup-browser-example CANDIDATE RECEIPT CONTRACT INVENTORY WORKSPACE',
  );
  const result = await setupBrowserExample({
    candidatePath,
    receiptPath,
    contractPath,
    inventoryPath,
    workspace,
  });
  console.log(result.projectRoot);
}

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) await main();
