import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { verifyBrowserBuild } from './browser-build-contract.mjs';
import {
  assertDisjointPaths,
  requireControlledMutationPath,
  requireControlledReadPath,
  sha256File,
  verifyCandidateBinding,
} from './browser-validation-lib.mjs';
import {
  copyInstalledPackageForBrowser,
  setupBrowserExample,
  verifyInstalledPackageInventory,
} from './setup-browser-example.mjs';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultContract = resolve(root, 'qualification/browser/candidate.json');
const defaultQueryRoot = '/data/tmp/opencode/cdr3po-candidate-natural-v1-762';

export function browserValidationOptions(options = {}) {
  if (options.candidatePath !== undefined || options.receiptPath !== undefined || options.workspace !== undefined) {
    assert.ok(options.candidatePath, 'candidate path is required');
    assert.ok(options.receiptPath, 'candidate receipt path is required');
    assert.ok(options.workspace, 'browser validation workspace is required');
  }
  return Object.freeze({
    candidatePath: options.candidatePath,
    receiptPath: options.receiptPath,
    contractPath: options.contractPath ?? defaultContract,
    workspace: options.workspace,
    queryRoot: options.queryRoot ?? defaultQueryRoot,
  });
}

export function verifyInstalledCandidateBinding(inventory, binding) {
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
}

export async function runBrowserValidation(options = {}) {
  const { candidatePath, receiptPath, contractPath, workspace, queryRoot } =
    browserValidationOptions(options);
  assert.ok(candidatePath, 'candidate path is required');
  assert.ok(receiptPath, 'candidate receipt path is required');
  assert.ok(workspace, 'browser validation workspace is required');
  const workspaceRoot = resolve(workspace);
  const evidenceRoot = resolve(workspaceRoot, 'browser-evidence');
  const contract = JSON.parse(await readFile(contractPath, 'utf8'));
  let projectRoot;
  let before;
  try {
    await requireControlledReadPath(queryRoot, 'controlled query root');
    await requireControlledMutationPath(workspaceRoot, 'browser validation workspace');
    for (const protectedPath of [candidatePath, receiptPath, contractPath, queryRoot, root]) {
      await assertDisjointPaths(
        workspaceRoot,
        protectedPath,
        'browser validation workspace must not overlap a protected input',
      );
    }
    before = await verifyCandidateBinding({ candidatePath, receiptPath, contract });
    ({ projectRoot } = await setupBrowserExample({
      candidatePath,
      receiptPath,
      contractPath,
      workspace: workspaceRoot,
    }));

    await prepareBrowserProjectLock({
      projectRoot,
      candidatePath,
      candidateIntegrity: before.receipt.artifact.integrity,
    });
    const installLog = resolve(workspaceRoot, 'npm-install.log');
    const install = await run('npm', [
      'ci',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
    ], { cwd: projectRoot });
    await writeFile(installLog, `${install.stdout}${install.stderr}`, { mode: 0o600 });
    await verifyCandidateBinding({ candidatePath, receiptPath, contract });

    const installedRoot = resolve(projectRoot, 'node_modules/@obenno/cdr3po');
    const expectedInventory = JSON.parse(
      await readFile(resolve(root, 'qualification/browser/installed-inventory.json'), 'utf8'),
    );
    verifyInstalledCandidateBinding(expectedInventory, before);
    await verifyInstalledPackageInventory(
      installedRoot,
      expectedInventory,
      before.receipt.artifact.version,
    );
    await writeFile(
      resolve(workspaceRoot, 'installed-inventory.json'),
      `${JSON.stringify(expectedInventory, null, 2)}\n`,
      { mode: 0o600 },
    );
    await copyInstalledPackageForBrowser({ installedRoot, publicRoot: resolve(projectRoot, 'public') });
    await copyQueries(queryRoot, resolve(projectRoot, 'public/queries'));
    await mkdir(resolve(projectRoot, 'public/fixtures'), { recursive: true, mode: 0o700 });
    await cp(
      resolve(root, 'tests/fixtures/trust4_port_toy.fa'),
      resolve(projectRoot, 'public/fixtures/trust4_port_toy.fa'),
      { errorOnExist: true, force: false },
    );
    await verifyCandidateBinding({ candidatePath, receiptPath, contract });

    const build = await run('npm', ['run', 'build'], { cwd: projectRoot });
    await writeFile(
      resolve(workspaceRoot, 'vite-build.log'),
      `${build.stdout}${build.stderr}`,
      { mode: 0o600 },
    );
    const buildReport = await verifyBrowserBuild({
      distRoot: resolve(projectRoot, 'dist'),
      installedRoot,
    });
    await verifyCandidateBinding({ candidatePath, receiptPath, contract });

    const smoke = await run('node', [
      resolve(root, 'tests/browser_example_smoke.mjs'),
      resolve(projectRoot, 'dist'),
      evidenceRoot,
    ], {
      cwd: root,
      env: { ...process.env, CHROME_PATH: '/opt/google/chrome/chrome' },
    });
    await writeFile(resolve(workspaceRoot, 'browser-smoke.log'), `${smoke.stdout}${smoke.stderr}`, {
      mode: 0o600,
    });
    const after = await verifyCandidateBinding({ candidatePath, receiptPath, contract });
    const browserReport = JSON.parse(await readFile(resolve(evidenceRoot, 'playwright/report.json'), 'utf8'));
    assert.equal(browserReport.status, 'passed', 'browser evidence did not pass');
    assert.equal(browserReport.report?.status, 'passed', 'browser application report did not pass');
    assert.equal(browserReport.toolchain?.playwright, '1.58.0', 'browser evidence Playwright version drift');
    assert.equal(
      browserReport.toolchain?.chromePath,
      '/opt/google/chrome/chrome',
      'browser evidence Chrome path drift',
    );
    assert.equal(
      browserReport.toolchain?.chromeVersion,
      'Google Chrome 156.0.8078.47',
      'browser evidence Chrome version drift',
    );
    assert.deepEqual(browserReport.failedRequests, [], 'browser evidence contains failed requests');
    assert.deepEqual(browserReport.pageErrors, [], 'browser evidence contains page errors');
    assert.deepEqual(
      browserReport.console.filter((message) => ['error', 'warning'].includes(message.type)),
      [],
      'browser evidence contains console errors or warnings',
    );

    const evidence = Object.freeze({
      schema: 'cdr3po.browser-validation-evidence/1',
      status: 'passed',
      candidate: {
        path: before.candidatePath,
        sha256Before: before.candidateSha256,
        sha256After: after.candidateSha256,
        receiptPath: before.receiptPath,
        receiptSha256: before.receiptSha256,
      },
      workspace: workspaceRoot,
      projectRoot,
      buildReport,
      browserEvidence: {
        report: resolve(evidenceRoot, 'playwright/report.json'),
        reportSha256: await sha256File(resolve(evidenceRoot, 'playwright/report.json')),
        screenshot: resolve(evidenceRoot, 'playwright/browser-example.png'),
        screenshotSha256: await sha256File(resolve(evidenceRoot, 'playwright/browser-example.png')),
      },
    });
    await writeFile(resolve(workspaceRoot, 'browser-validation-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, {
      mode: 0o600,
    });
    console.log(JSON.stringify(evidence, null, 2));
    return evidence;
  } catch (error) {
    if (before !== undefined) {
      await mkdir(evidenceRoot, { recursive: true, mode: 0o700 });
      const candidateAfterFailure = await sha256File(candidatePath).catch(() => null);
      const failure = {
        schema: 'cdr3po.browser-validation-failure/1',
        status: 'failed',
        candidate: {
          path: resolve(candidatePath),
          sha256Before: before.candidateSha256,
          sha256AfterFailure: candidateAfterFailure,
          receiptPath: before.receiptPath,
          receiptSha256: before.receiptSha256,
        },
        workspace: workspaceRoot,
        projectRoot: projectRoot ?? null,
        error: String(error?.stack ?? error),
      };
      await writeFile(resolve(evidenceRoot, 'failure.json'), `${JSON.stringify(failure, null, 2)}\n`, {
        mode: 0o600,
      });
    }
    throw error;
  } finally {
    if (projectRoot !== undefined) {
      await Promise.all([
        rm(resolve(projectRoot, 'node_modules'), { recursive: true, force: true }),
        rm(resolve(projectRoot, 'public'), { recursive: true, force: true }),
      ]);
    }
  }
}

export async function prepareBrowserProjectLock({
  projectRoot: projectRootInput,
  candidatePath,
  candidateIntegrity,
}) {
  const projectRoot = resolve(projectRootInput);
  const lockPath = resolve(projectRoot, 'package-lock.json');
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  const candidateSpecifier = `file:${resolve(candidatePath)}`;
  assert.match(candidateIntegrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/u, 'candidate integrity is invalid');
  assert.equal(lock?.lockfileVersion, 3, 'browser package lock must use lockfileVersion 3');
  assert.equal(
    lock.packages?.['']?.dependencies?.['@obenno/cdr3po'],
    'file:__CDR3PO_CANDIDATE__',
    'browser package lock candidate placeholder mismatch',
  );
  assert.equal(
    lock.packages?.['node_modules/@obenno/cdr3po']?.resolved,
    'file:__CDR3PO_CANDIDATE__',
    'browser package lock candidate resolution placeholder mismatch',
  );
  assert.equal(
    lock.packages?.['node_modules/@obenno/cdr3po']?.integrity,
    '__CDR3PO_CANDIDATE_INTEGRITY__',
    'browser package lock candidate integrity placeholder mismatch',
  );
  lock.packages[''].dependencies['@obenno/cdr3po'] = candidateSpecifier;
  lock.packages['node_modules/@obenno/cdr3po'].resolved = candidateSpecifier;
  lock.packages['node_modules/@obenno/cdr3po'].integrity = candidateIntegrity;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, { mode: 0o600 });
  return Object.freeze({ candidateSpecifier, candidateIntegrity });
}

async function copyQueries(queryRoot, outputRoot) {
  const expected = Object.freeze({
    'human-igh.fa': '2bee3e236d1a01f66b55b644a94c5da4ef37b4699896d34b17ae18973ddf56d1',
    'mouse-igh.fa': '95b5811017138235ccf64cc116bd2eed573fdb026a7fca538b1fe29c4c1e00d7',
  });
  await mkdir(outputRoot, { recursive: true, mode: 0o700 });
  for (const [filename, sha256] of Object.entries(expected)) {
    const source = resolve(queryRoot, filename);
    assert.equal(await sha256File(source), sha256, `${filename} SHA-256 mismatch`);
    await cp(source, resolve(outputRoot, filename), { errorOnExist: true, force: false });
  }
}

async function run(command, arguments_, { cwd, env = process.env }) {
  return execFileAsync(command, arguments_, {
    cwd,
    env: {
      ...env,
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_ignore_scripts: 'true',
      npm_config_update_notifier: 'false',
    },
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function main() {
  const [candidatePath, receiptPath, workspace, queryRoot] = process.argv.slice(2);
  await runBrowserValidation({
    ...(candidatePath === undefined ? {} : { candidatePath }),
    ...(receiptPath === undefined ? {} : { receiptPath }),
    ...(workspace === undefined ? {} : { workspace }),
    ...(queryRoot === undefined ? {} : { queryRoot }),
  });
}

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) await main();
