import assert from 'node:assert/strict';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BROWSER_SDK_PACKAGE,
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
  assert.equal(inventory.package, BROWSER_SDK_PACKAGE, 'installed package name mismatch');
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

  await requireControlledMutationPath(publicRoot, 'browser public asset root');
  await assertDisjointPaths(
    publicRoot,
    installedRoot,
    'browser public asset root must not overlap the installed package',
  );
  const installedMeta = await lstat(installedRoot);
  assert.ok(
    !installedMeta.isSymbolicLink() && installedMeta.isDirectory(),
    'installed package root must be a directory',
  );
  for (const requiredRel of [
    'npm/dist',
    'npm/dist/cdr3po.wasm',
    'npm/dist/worker-runtime.js',
    'references/human-bcr@1.fa.gz',
    'references/mouse-bcr@1.fa.gz',
  ]) {
    const meta = await lstat(resolve(installedRoot, requiredRel));
    assert.ok(!meta.isSymbolicLink(), `installed package must not contain symlinks: ${requiredRel}`);
  }

  const publicParent = dirname(publicRoot);
  await mkdir(publicParent, { recursive: true, mode: 0o700 });
  const stagingRoot = await mkdtemp(resolve(publicParent, '.cdr3po-public-staging-'));
  let mutantSourceSha256;
  try {
    await requireControlledMutationPath(stagingRoot, 'browser public asset staging');
    await assertDisjointPaths(
      stagingRoot,
      installedRoot,
      'browser public asset staging must not overlap the installed package',
    );
    await assertDisjointPaths(
      stagingRoot,
      publicRoot,
      'browser public asset staging must not overlap the browser public asset root',
    );

    const stagedVendorRoot = resolve(stagingRoot, 'vendor/cdr3po');
    const stagedRelocatedRoot = resolve(stagingRoot, 'assets/cdr3po');
    const stagedFailuresRoot = resolve(stagingRoot, 'failures');

    await mkdir(stagedVendorRoot, { recursive: true, mode: 0o700 });
    for (const path of browserCopyPaths) {
      const source = resolve(installedRoot, path);
      const destination = resolve(stagedVendorRoot, path);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await cp(source, destination, { recursive: true, errorOnExist: true, force: false });
    }

    await mkdir(resolve(stagedRelocatedRoot, 'references'), { recursive: true, mode: 0o700 });
    await cp(
      resolve(installedRoot, 'npm/dist/cdr3po.wasm'),
      resolve(stagedRelocatedRoot, 'cdr3po.wasm'),
      { errorOnExist: true, force: false },
    );
    for (const pack of ['human-bcr@1', 'mouse-bcr@1']) {
      await cp(
        resolve(installedRoot, `references/${pack}.fa.gz`),
        resolve(stagedRelocatedRoot, `references/${pack}.fa.gz`),
        { errorOnExist: true, force: false },
      );
    }

    await mkdir(stagedFailuresRoot, { recursive: true, mode: 0o700 });
    const mutantSource = resolve(installedRoot, 'references/human-bcr@1.fa.gz');
    const mutantBytes = new Uint8Array(await readFile(mutantSource));
    assert.ok(mutantBytes.length > 0, 'human Reference Pack is unexpectedly empty');
    mutantBytes[Math.floor(mutantBytes.length / 2)] ^= 0x01;
    await writeFile(
      resolve(stagedFailuresRoot, 'human-bcr@1-integrity-mutant.fa.gz'),
      mutantBytes,
      { mode: 0o600 },
    );

    const stagedProtocolMutantRoot = resolve(stagedFailuresRoot, 'protocol/npm/dist');
    await cp(resolve(installedRoot, 'npm/dist'), stagedProtocolMutantRoot, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    const stagedWorkerRuntimePath = resolve(stagedProtocolMutantRoot, 'worker-runtime.js');
    const workerRuntime = await readFile(stagedWorkerRuntimePath, 'utf8');
    const protocolMutant = workerRuntime.replace(
      'post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record, binding });',
      'post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record: null, binding });',
    );
    assert.notEqual(
      protocolMutant,
      workerRuntime,
      'installed Worker protocol mutation seam drift',
    );
    await writeFile(stagedWorkerRuntimePath, protocolMutant, { mode: 0o600 });
    mutantSourceSha256 = await sha256File(mutantSource);

    await replaceDirectoryWithRollback(stagingRoot, publicRoot);
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  return Object.freeze({
    vendorRoot,
    relocatedRoot,
    mutantSourceSha256,
    protocolMutantWorkerRuntime: resolve(publicRoot, 'failures/protocol/npm/dist/worker-runtime.js'),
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
  const inventory = await readBrowserJson(inventoryPath, 'browser installed-package inventory');
  assert.equal(
    inventory?.schema,
    'cdr3po.browser-installed-inventory/1',
    'invalid browser installed-package inventory',
  );
  assert.equal(inventory.package, binding.receipt.artifact.package, 'installed package name mismatch');
  assert.equal(inventory.version, binding.receipt.artifact.version, 'installed package version mismatch');
  assert.notEqual(
    inventory.status,
    'SUPERSEDED_HISTORICAL_CANDIDATE_DO_NOT_USE_FOR_TICKET_19',
    'installed-package inventory is superseded historical evidence',
  );
  assert.equal(
    inventory.candidateSha256,
    binding.candidateSha256,
    'installed-package inventory is not bound to the candidate',
  );
  assert.equal(
    inventory.receiptSha256,
    binding.receiptSha256,
    'installed-package inventory is not bound to the candidate receipt',
  );
  assert.deepEqual(
    inventory.source,
    {
      commit: binding.receipt.source.commit,
      tree: binding.receipt.source.tree,
    },
    'installed-package inventory is not bound to the candidate source',
  );
  assert.ok(Array.isArray(inventory.paths), 'installed-package inventory paths must be an array');
  assert.ok(
    inventory.sha256 && typeof inventory.sha256 === 'object' && !Array.isArray(inventory.sha256),
    'installed-package inventory digest map is required',
  );
  assert.deepEqual(
    Object.keys(inventory.sha256).sort(),
    [...inventory.paths].sort(),
    'installed-package inventory digest map mismatch',
  );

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
    packageJson.dependencies = { [BROWSER_SDK_PACKAGE]: `file:${resolve(candidatePath)}` };
    await writeFile(stagingPackageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, {
      mode: 0o600,
    });
    await verifyCandidateBinding({ candidatePath, receiptPath, contract });

    await replaceDirectoryWithRollback(stagingRoot, workspaceRoot);
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  await verifyCandidateBinding({ candidatePath, receiptPath, contract });

  return Object.freeze({ projectRoot, binding });
}

async function replaceDirectoryWithRollback(stagingRoot, targetRoot) {
  const existing = await lstat(targetRoot).then(
    () => true,
    (error) => {
      if (error?.code === 'ENOENT') return false;
      throw error;
    },
  );
  let backupRoot;
  if (existing) {
    backupRoot = `${stagingRoot}.previous`;
    await rename(targetRoot, backupRoot);
  }
  try {
    await rename(stagingRoot, targetRoot);
  } catch (renameError) {
    if (backupRoot !== undefined) {
      try {
        await rename(backupRoot, targetRoot);
        backupRoot = undefined;
      } catch (rollbackError) {
        throw new Error(
          `failed to promote ${targetRoot} (${renameError instanceof Error ? renameError.message : String(renameError)}); rollback from ${backupRoot} failed (${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)})`,
          { cause: renameError },
        );
      }
    }
    throw renameError;
  }
  if (backupRoot !== undefined) {
    await rm(backupRoot, { recursive: true, force: true });
  }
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
