import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { constants as fsConstants, readdirSync } from 'node:fs';
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyBrowserBuild } from './browser-build-contract.mjs';
import {
  assertDisjointPaths,
  decodeUtf8,
  readBrowserJson,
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
import {
  auditNetworkTrace,
  confinementExecutableIdentities,
  createNetworkTracePrefix,
  openNetworkConfinement,
  PINNED_RUNTIME_ROOT,
} from '../qualification/distribution/network-confinement.mjs';
import { createEvidenceStaging } from '../qualification/controlled-files.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const reviewedBrowserTooling = Object.freeze({
  smoke: resolve(root, 'tests/browser_example_smoke.mjs'),
  server: resolve(root, 'scripts/serve-browser-example.mjs'),
  playwright: resolve(root, 'tests/browser_example_playwright.py'),
});
const browserEnvironmentRoot = resolve(root, '.pixi/envs/browser-example-validate');
const browserEnvironmentBin = resolve(browserEnvironmentRoot, 'bin');
const browserExecutables = Object.freeze({
  node: resolve(browserEnvironmentBin, 'node'),
  npmCli: resolve(browserEnvironmentRoot, 'lib/node_modules/npm/bin/npm-cli.js'),
  python: resolve(browserEnvironmentBin, 'python'),
});
const playwrightPackageRoot = resolve(
  browserEnvironmentRoot,
  'lib/python3.14/site-packages/playwright',
);
const processEnvironment = Object.freeze({ LC_ALL: 'C', TZ: 'UTC' });
const npmProcessEnvironment = Object.freeze({
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  npm_config_ignore_scripts: 'true',
  npm_config_update_notifier: 'false',
});
const browserTempRoot = '/data/tmp/opencode/cdr3po-browser';
const MAX_TRACE_FILE_BYTES = 64 * 1024 * 1024;

export function browserValidationOptions(options = {}) {
  const supplied = [
    options.candidatePath,
    options.receiptPath,
    options.contractPath,
    options.inventoryPath,
    options.workspace,
    options.queryRoot,
  ].some((value) => value !== undefined);
  if (supplied) {
    assert.ok(options.candidatePath, 'candidate path is required');
    assert.ok(options.receiptPath, 'candidate receipt path is required');
    assert.ok(options.contractPath, 'candidate contract path is required');
    assert.ok(options.inventoryPath, 'installed inventory path is required');
    assert.ok(options.workspace, 'browser validation workspace is required');
    assert.ok(options.queryRoot, 'controlled query root is required');
  }
  return Object.freeze({
    candidatePath: options.candidatePath,
    receiptPath: options.receiptPath,
    contractPath: options.contractPath,
    inventoryPath: options.inventoryPath,
    workspace: options.workspace,
    queryRoot: options.queryRoot,
    fixturePath: options.fixturePath ?? (supplied ? resolve(root, 'tests/fixtures/trust4_port_toy.fa') : undefined),
    toolingPaths: options.toolingPaths ?? (supplied ? reviewedBrowserTooling : undefined),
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
  const {
    candidatePath,
    receiptPath,
    contractPath,
    inventoryPath,
    workspace,
    queryRoot,
    fixturePath,
    toolingPaths,
  } =
    browserValidationOptions(options);
  assert.ok(candidatePath, 'candidate path is required');
  assert.ok(receiptPath, 'candidate receipt path is required');
  assert.ok(contractPath, 'candidate contract path is required');
  assert.ok(inventoryPath, 'installed inventory path is required');
  assert.ok(workspace, 'browser validation workspace is required');
  assert.ok(queryRoot, 'controlled query root is required');
  assert.ok(fixturePath, 'browser fixture path is required');
  assert.ok(toolingPaths, 'browser tooling paths are required');
  assert.deepEqual(Object.keys(toolingPaths).sort(), ['playwright', 'server', 'smoke']);
  const workspaceRoot = resolve(workspace);
  const evidenceRoot = resolve(workspaceRoot, 'browser-evidence');
  const traceAnchor = resolve(dirname(workspaceRoot), `${basename(workspaceRoot)}-network-audit`);
  let browserToolchain;
  let projectRoot;
  let traceWorkspace;
  let before;
  let executablePaths;
  let chromeExecutable;
  let primaryError = null;
  try {
    await requireControlledReadPath(queryRoot, 'controlled query root');
    await requireControlledMutationPath(workspaceRoot, 'browser validation workspace');
    await requireControlledMutationPath(traceAnchor, 'browser trace workspace');
    await requireControlledReadPath(fixturePath, 'browser fixture');
    const protectedPaths = [
      candidatePath,
      receiptPath,
      contractPath,
      inventoryPath,
      queryRoot,
      fixturePath,
      ...Object.values(toolingPaths),
      root,
    ];
    for (const protectedPath of protectedPaths) {
      await assertDisjointPaths(
        workspaceRoot,
        protectedPath,
        'browser validation workspace must not overlap a protected input',
      );
      await assertDisjointPaths(
        traceAnchor,
        protectedPath,
        'browser trace workspace must not overlap a protected input',
      );
    }
    for (const source of Object.values(toolingPaths)) {
      await requireControlledReadPath(source, `browser tooling ${basename(source)}`);
    }
    const contract = await readBrowserJson(contractPath, 'browser candidate contract');
    const expectedInventory = await readBrowserJson(inventoryPath, 'browser installed-package inventory');
    executablePaths = await verifiedBrowserExecutables();
    assert.ok(contract.toolchain, 'browser candidate toolchain is required');
    chromeExecutable = await openPinnedFile(
      contract.toolchain.chromePath,
      'pinned browser Chrome executable',
      { kind: 'chrome' },
    );
    before = await verifyCandidateBinding({ candidatePath, receiptPath, contract });
    verifyInstalledCandidateBinding(expectedInventory, before);
    ({ projectRoot } = await setupBrowserExample({
      candidatePath,
      receiptPath,
      contractPath,
      inventoryPath,
      workspace: workspaceRoot,
    }));
    // Raw phase traces belong to this run and stay outside subprocess write mounts.
    traceWorkspace = createEvidenceStaging(traceAnchor);
    for (const protectedPath of [workspaceRoot, ...protectedPaths]) {
      await assertDisjointPaths(
        traceWorkspace.path,
        protectedPath,
        'browser trace workspace must not overlap a protected input or the browser workspace',
      );
    }

    await verifyCandidateBinding({ candidatePath, receiptPath, contract });
    await prepareBrowserProjectLock({
      projectRoot,
      candidatePath,
      candidateIntegrity: before.receipt.artifact.integrity,
      candidateVersion: before.receipt.artifact.version,
    });
    const browserPackagePath = resolve(projectRoot, 'package.json');
    const browserLockPath = resolve(projectRoot, 'package-lock.json');
    const installInputsBefore = await measuredBrowserInstallInputs(
      browserPackagePath,
      browserLockPath,
    );
    const installLog = resolve(workspaceRoot, 'npm-install.log');
    const npmCacheRoot = resolve(projectRoot, '.npm-cache');
    const npmLogRoot = resolve(projectRoot, '.npm-logs');
    await mkdir(npmCacheRoot, { recursive: true, mode: 0o700 });
    await mkdir(npmLogRoot, { recursive: true, mode: 0o700 });
    const npmCacheSeed = await seedBrowserNpmCache({
      lockPath: browserLockPath,
      cacheRoot: npmCacheRoot,
    });
    const installEnvironment = {
      ...processEnvironment,
      ...npmProcessEnvironment,
      npm_config_cache: npmCacheRoot,
      npm_config_logs_dir: npmLogRoot,
    };
    const installCommand = [
      executablePaths.node.path,
      executablePaths.npmCli.path,
      'ci',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--offline',
    ];
    await verifyCandidateBinding({ candidatePath, receiptPath, contract });
    const install = await run(installCommand[0], installCommand.slice(1), {
      cwd: projectRoot,
      env: installEnvironment,
      traceWorkspace,
      retainTraceRoot: resolve(workspaceRoot, 'retained-network-traces/install'),
      recordedRetainTraceRoot: resolve(evidenceRoot, 'network-traces/install'),
      readablePaths: [candidatePath],
      pinnedFiles: [executablePaths.node, executablePaths.npmCli],
    });
    await writeFile(installLog, `${install.stdout}${install.stderr}`, { mode: 0o600 });
    const installInputsAfter = await measuredBrowserInstallInputs(
      browserPackagePath,
      browserLockPath,
    );
    assert.deepEqual(
      installInputsAfter,
      installInputsBefore,
      'browser npm ci mutated package.json or package-lock.json',
    );
    await verifyCandidateBinding({ candidatePath, receiptPath, contract });

    const installedRoot = resolve(projectRoot, 'node_modules/@obenno/cdr3po');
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
    const toolingRoot = await stageBrowserFixtureAndTooling({
      fixturePath,
      toolingPaths,
      projectRoot,
      workspaceRoot,
    });
    const liveInputs = Object.freeze({
      fixture: Object.freeze({
        path: resolve(fixturePath),
        bytes: (await stat(resolve(fixturePath))).size,
        sha256: await sha256File(resolve(fixturePath)),
      }),
      queries: Object.freeze(Object.fromEntries(await Promise.all(
        ['human-igh.fa', 'mouse-igh.fa'].map(async (filename) => {
            const source = resolve(queryRoot, filename);
            return [filename, Object.freeze({
            path: source,
            bytes: (await stat(source)).size,
            sha256: await sha256File(source),
          })];
        }),
      ))),
      tooling: Object.freeze(Object.fromEntries(await Promise.all(
        ['browser_example_smoke.mjs', 'serve-browser-example.mjs', 'browser_example_playwright.py']
          .map(async (filename) => {
            const source = resolve(toolingRoot, filename);
            return [filename, Object.freeze({
              path: source,
              bytes: (await stat(source)).size,
              sha256: await sha256File(source),
            })];
          }),
      ))),
    });
    await verifyCandidateBinding({ candidatePath, receiptPath, contract });

    const viteCli = resolve(projectRoot, 'node_modules/vite/bin/vite.js');
    const pinnedViteCli = await openPinnedFile(viteCli, 'browser Vite CLI', { kind: 'script' });
    const buildCommand = [executablePaths.node.path, pinnedViteCli.path, 'build'];
    let build;
    try {
      build = await run(buildCommand[0], buildCommand.slice(1), {
        cwd: projectRoot,
        traceWorkspace,
        retainTraceRoot: resolve(workspaceRoot, 'retained-network-traces/build'),
        recordedRetainTraceRoot: resolve(evidenceRoot, 'network-traces/build'),
        writablePinnedPaths: [pinnedViteCli.path],
        pinnedFiles: [executablePaths.node, pinnedViteCli],
      });
    } finally {
      await pinnedViteCli.close();
    }
    await writeFile(
      resolve(workspaceRoot, 'vite-build.log'),
      `${build.stdout}${build.stderr}`,
      { mode: 0o600 },
    );
    await verifyCandidateBinding({ candidatePath, receiptPath, contract });
    const buildReport = await verifyBrowserBuild({
      distRoot: resolve(projectRoot, 'dist'),
      installedRoot,
    });
    const buildReportPath = resolve(workspaceRoot, 'browser-build-report.json');
    await writeFile(buildReportPath, `${JSON.stringify(buildReport, null, 2)}\n`, { mode: 0o600 });
    await verifyCandidateBinding({ candidatePath, receiptPath, contract });

    const smokeCommand = [
      executablePaths.node.path,
      resolve(toolingRoot, 'browser_example_smoke.mjs'),
      resolve(projectRoot, 'dist'),
      evidenceRoot,
    ];
    const smokeEnvironment = {
      BROWSER_NODE_PATH: executablePaths.node.path,
      BROWSER_NPM_CLI_PATH: executablePaths.npmCli.path,
      BROWSER_PYTHON_PATH: executablePaths.python.path,
      BROWSER_TOOLCHAIN_IDENTITY_JSON: JSON.stringify({
        chrome: chromeExecutable.identity.path,
        node: executablePaths.node.identity.path,
        npmCli: executablePaths.npmCli.identity.path,
        playwright: await realpath(playwrightPackageRoot),
        python: executablePaths.python.identity.path,
      }),
      PLAYWRIGHT_PACKAGE_ROOT: playwrightPackageRoot,
      CHROME_PATH: chromeExecutable.path,
      PYTHONDONTWRITEBYTECODE: '1',
      TMPDIR: browserTempRoot,
      ...processEnvironment,
    };
    await mkdir(evidenceRoot, { recursive: true, mode: 0o700 });
    const smoke = await run(smokeCommand[0], smokeCommand.slice(1), {
      cwd: toolingRoot,
      env: smokeEnvironment,
      traceWorkspace,
      retainTraceRoot: resolve(workspaceRoot, 'retained-network-traces/smoke'),
      recordedRetainTraceRoot: resolve(evidenceRoot, 'network-traces/smoke'),
      writablePaths: [evidenceRoot],
      privateRuntimePaths: [browserTempRoot],
      pinnedFiles: [
        executablePaths.node,
        executablePaths.npmCli,
        executablePaths.python,
        chromeExecutable,
      ],
    });
    await writeFile(resolve(workspaceRoot, 'browser-smoke.log'), `${smoke.stdout}${smoke.stderr}`, {
      mode: 0o600,
    });
    const after = await verifyCandidateBinding({ candidatePath, receiptPath, contract });
    const browserReport = await readBrowserJson(resolve(evidenceRoot, 'playwright/report.json'), 'Playwright report');
    browserToolchain = await collectBrowserToolchainIdentities(
      executablePaths,
      chromeExecutable,
      browserReport.toolchain,
    );
    assert.equal(browserReport.status, 'passed', 'browser evidence did not pass');
    assert.equal(browserReport.report?.status, 'passed', 'browser application report did not pass');
    assert.equal(
      browserReport.toolchain?.playwright?.version,
      contract.toolchain.playwright,
      'browser evidence Playwright version drift',
    );
    assert.equal(
      browserReport.toolchain?.chrome?.path,
      contract.toolchain.chromePath,
      'browser evidence Chrome path drift',
    );
    assert.equal(
      browserReport.toolchain?.chrome?.version,
      contract.toolchain.chromeVersion,
      'browser evidence Chrome version drift',
    );
    assert.deepEqual(
      browserReport.toolchain,
      browserToolchain,
      'browser evidence exact toolchain identity drift',
    );
    assert.deepEqual(browserReport.failedRequests, [], 'browser evidence contains failed requests');
    assert.deepEqual(browserReport.pageErrors, [], 'browser evidence contains page errors');
    assert.deepEqual(
      browserReport.console.filter((message) => ['error', 'warning'].includes(message.type)),
      [],
      'browser evidence contains console errors or warnings',
    );
    assert.equal(browserReport.report?.cleanup?.complete, true, 'browser cleanup did not complete');
    assert.equal(browserReport.report?.cleanup?.unsettled, 0, 'browser left unsettled resources');
    assert.equal(
      browserReport.report?.errors?.workerProtocol?.code,
      'WORKER_PROTOCOL_ERROR',
      'browser Worker protocol evidence drift',
    );
    assert.deepEqual(
      browserReport.report?.errors?.scopeOrganism,
      {
        schema: 'cdr3po.error/1',
        code: 'PROFILE_SCOPE_MISMATCH',
        operation: 'annotation.annotate',
        message: 'query organism is outside the selected compatibility profile',
        details: {
          profile: 'human-bcr',
          expectedOrganism: 'human',
          actualOrganism: 'mouse',
          locus: 'IGH',
        },
      },
      'browser organism-scope evidence drift',
    );
    assert.deepEqual(
      browserReport.report?.errors?.scopeLocus,
      {
        schema: 'cdr3po.error/1',
        code: 'PROFILE_SCOPE_MISMATCH',
        operation: 'annotation.annotate',
        message: 'query receptor locus is outside the selected compatibility profile',
        details: {
          profile: 'human-bcr',
          organism: 'human',
          locus: 'TRA',
        },
      },
      'browser locus-scope evidence drift',
    );
    assert.equal(
      browserReport.report?.workerProtocol?.pendingShared,
      true,
      'browser Worker pending terminal rejection drift',
    );
    assert.equal(
      browserReport.report?.workerProtocol?.futureShared,
      true,
      'browser Worker future terminal rejection drift',
    );

    const evidenceToolchain = Object.freeze({
      ...browserToolchain,
      networkConfinement: confinementExecutableIdentities(),
    });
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
      buildReportPath,
      installedInventoryPath: resolve(workspaceRoot, 'installed-inventory.json'),
      installInputs: {
        before: installInputsBefore,
        after: installInputsAfter,
      },
      npmCacheSeed,
      liveInputs,
      browserEvidence: {
        report: resolve(evidenceRoot, 'playwright/report.json'),
        reportSha256: await sha256File(resolve(evidenceRoot, 'playwright/report.json')),
        screenshot: resolve(evidenceRoot, 'playwright/browser-example.png'),
        screenshotSha256: await sha256File(resolve(evidenceRoot, 'playwright/browser-example.png')),
      },
      commands: {
        install: commandEvidence(installCommand, projectRoot, install),
        build: commandEvidence(buildCommand, projectRoot, build),
        smoke: commandEvidence(smokeCommand, toolingRoot, smoke, '127.0.0.1'),
      },
      toolchain: evidenceToolchain,
    });
    await materializeRetainedNetworkTraces(
      [
        install.networkConfinement.retainedTraces,
        build.networkConfinement.retainedTraces,
        smoke.networkConfinement.retainedTraces,
      ],
      { evidenceRoot },
    );
    await writeFile(resolve(workspaceRoot, 'browser-validation-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, {
      mode: 0o600,
    });
    console.log(JSON.stringify(evidence, null, 2));
    return evidence;
  } catch (error) {
    primaryError = error;
    if (before !== undefined && projectRoot !== undefined) {
      try {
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
          projectRoot,
          error: String(error?.stack ?? error),
        };
        await writeFile(resolve(evidenceRoot, 'failure.json'), `${JSON.stringify(failure, null, 2)}\n`, {
          mode: 0o600,
        });
      } catch (recordError) {
        console.error(
          `failed to record browser validation failure: ${recordError instanceof Error ? recordError.message : String(recordError)}`,
        );
      }
    }
    throw error;
  } finally {
    const cleanupErrors = [];
    if (projectRoot !== undefined) {
      for (const relPath of ['node_modules', 'public', '.npm-cache', '.npm-logs']) {
        try {
          await rm(resolve(projectRoot, relPath), { recursive: true, force: true });
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
      }
    }
    if (traceWorkspace !== undefined) {
      try {
        traceWorkspace.rollback();
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
      try {
        traceWorkspace.close();
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    for (const executable of [...Object.values(executablePaths ?? {}), chromeExecutable].filter(Boolean)) {
      try {
        await executable.close();
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    if (cleanupErrors.length > 0) {
      if (primaryError !== null) {
        for (const cleanupError of cleanupErrors) {
          console.error(
            `browser validation cleanup error: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
          );
        }
      } else {
        throw new Error(
          `browser validation cleanup failed (${cleanupErrors.length} operation(s)): ${cleanupErrors[0] instanceof Error ? cleanupErrors[0].message : String(cleanupErrors[0])}`,
          { cause: cleanupErrors[0] },
        );
      }
    }
  }
}

async function measuredBrowserInstallInputs(packagePath, lockPath) {
  return Object.freeze({
    packageJson: Object.freeze({
      path: resolve(packagePath),
      bytes: (await stat(packagePath)).size,
      sha256: await sha256File(packagePath),
    }),
    packageLock: Object.freeze({
      path: resolve(lockPath),
      bytes: (await stat(lockPath)).size,
      sha256: await sha256File(lockPath),
    }),
  });
}

async function verifiedBrowserExecutables() {
  const opened = {};
  try {
    for (const [name, executable] of Object.entries(browserExecutables)) {
      opened[name] = await openPinnedFile(
        executable,
        `pinned browser ${name} executable`,
        {
          environmentRoot: browserEnvironmentRoot,
          kind: name === 'npmCli' ? 'npm' : name,
        },
      );
    }
    return Object.freeze(opened);
  } catch (error) {
    await Promise.all(Object.values(opened).map((file) => file.close()));
    throw error;
  }
}

async function collectBrowserToolchainIdentities(executables, chrome, reportedToolchain) {
  return Object.freeze({
    node: executableIdentity(executables.node, reportedToolchain?.node?.version),
    npmCli: executableIdentity(executables.npmCli, reportedToolchain?.npmCli?.version),
    python: executableIdentity(executables.python, reportedToolchain?.python?.version),
    playwright: await directoryIdentity(
      playwrightPackageRoot,
      reportedToolchain?.playwright?.version,
    ),
    chrome: executableIdentity(chrome, reportedToolchain?.chrome?.version),
  });
}

function executableIdentity(subject, version) {
  assert.ok(typeof version === 'string' && version.length > 0, 'browser executable version is missing');
  return Object.freeze({
    path: subject.identity.path,
    bytes: subject.identity.bytes,
    sha256: subject.identity.sha256,
    version,
  });
}

export async function openPinnedFile(subjectPath, label, { environmentRoot, kind = 'script' } = {}) {
  const canonicalPath = await realpath(subjectPath);
  const canonicalEnvironmentRoot = environmentRoot === undefined
    ? undefined
    : await realpath(environmentRoot);
  const handle = await open(
    canonicalPath,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
  );
  try {
    const metadata = await handle.stat();
    assert.ok(metadata.isFile(), `${label} is missing`);
    const bytes = await handle.readFile();
    return Object.freeze({
      identity: Object.freeze({
        path: canonicalPath,
        bytes: bytes.length,
        sha256: sha256Bytes(bytes),
      }),
      path: canonicalPath,
      environmentRoot: canonicalEnvironmentRoot,
      kind,
      handle,
      async close() {
        await handle.close();
      },
    });
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function directoryIdentity(subjectPath, version) {
  const canonicalPath = await realpath(subjectPath);
  const files = [];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = resolve(directory, entry.name);
      assert.ok(!entry.isSymbolicLink(), `browser package identity contains a symlink: ${absolute}`);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile()) {
        const bytes = await readFile(absolute);
        files.push({
          path: relative(canonicalPath, absolute).split(sep).join('/'),
          bytes: bytes.length,
          sha256: sha256Bytes(bytes),
        });
      } else {
        assert.fail(`browser package identity contains an unsupported entry: ${absolute}`);
      }
    }
  }
  await visit(canonicalPath);
  files.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  const aggregate = Buffer.from(
    files.map((entry) => `${entry.path}\0${entry.bytes}\0${entry.sha256}\n`).join(''),
  );
  assert.ok(typeof version === 'string' && version.length > 0, 'browser package version is missing');
  return Object.freeze({
    path: canonicalPath,
    bytes: files.reduce((total, entry) => total + entry.bytes, 0),
    files: files.length,
    sha256: sha256Bytes(aggregate),
    version,
  });
}

export async function prepareBrowserProjectLock({
  projectRoot: projectRootInput,
  candidatePath,
  candidateIntegrity,
  candidateVersion,
}) {
  const projectRoot = resolve(projectRootInput);
  const lockPath = resolve(projectRoot, 'package-lock.json');
  const lock = await readBrowserJson(lockPath, 'browser package lock');
  const candidateSpecifier = `file:${resolve(candidatePath)}`;
  assert.match(candidateIntegrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/u, 'candidate integrity is invalid');
  assert.match(candidateVersion, /^\d+\.\d+\.\d+$/u, 'candidate version is invalid');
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
  lock.packages['node_modules/@obenno/cdr3po'].version = candidateVersion;
  lock.packages['node_modules/@obenno/cdr3po'].resolved = candidateSpecifier;
  lock.packages['node_modules/@obenno/cdr3po'].integrity = candidateIntegrity;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, { mode: 0o600 });
  return Object.freeze({ candidateSpecifier, candidateIntegrity });
}

export async function seedBrowserNpmCache({
  lockPath,
  cacheRoot,
  sourceCacheRoot,
}) {
  const lock = await readBrowserJson(resolve(lockPath), 'browser package lock');
  assert.equal(lock?.lockfileVersion, 3, 'browser package lock must use lockfileVersion 3');
  const dependencies = Object.entries(lock.packages ?? {})
    .filter(([packagePath, entry]) =>
      packagePath !== '' &&
      typeof entry?.resolved === 'string' &&
      entry.resolved.startsWith('https://registry.npmjs.org/') &&
      packageAppliesToCurrentPlatform(entry)
    )
    .map(([packagePath, entry]) => Object.freeze({
      packagePath,
      resolved: entry.resolved,
      integrity: entry.integrity,
    }))
    .sort((left, right) => Buffer.compare(Buffer.from(left.packagePath), Buffer.from(right.packagePath)));
  assert.ok(dependencies.length > 0, 'browser lock has no cacheable dependencies for this platform');

  let resolvedSourceCacheRoot = sourceCacheRoot;
  if (resolvedSourceCacheRoot === undefined) {
    assert.ok(Boolean(process.env.HOME), 'host npm cache root is unavailable');
    resolvedSourceCacheRoot = resolve(process.env.HOME, '.npm/_cacache');
  }
  const hostCache = resolve(resolvedSourceCacheRoot);
  const hostCacheMetadata = await stat(hostCache);
  assert.ok(hostCacheMetadata.isDirectory(), 'host npm cache is missing');
  const outputCache = resolve(cacheRoot, '_cacache');
  const entries = [];
  const seenDependencies = new Set();
  const writtenContentPaths = new Set();
  const writtenFiles = new Set();
  for (const dependency of dependencies) {
    assert.match(
      dependency.integrity ?? '',
      /^sha512-[A-Za-z0-9+/]+={0,2}$/u,
      `browser lock integrity is invalid: ${dependency.packagePath}`,
    );
    const dedupeKey = `${dependency.resolved}\0${dependency.integrity}`;
    if (seenDependencies.has(dedupeKey)) continue;
    seenDependencies.add(dedupeKey);
    const key = `make-fetch-happen:request-cache:${dependency.resolved}`;
    const sourceIndex = cacheIndexPath(hostCache, key);
    const indexEntry = await cachedIndexEntry(sourceIndex, key, dependency);
    const contentRelativePath = cacheContentRelativePath(dependency.integrity);
    const sourceContent = resolve(hostCache, contentRelativePath);
    const content = await readFile(sourceContent);
    assert.equal(
      content.length,
      indexEntry.entry.size,
      `browser cache content size drift: ${dependency.packagePath}`,
    );
    assert.equal(
      `sha512-${sha512Bytes(content)}`,
      dependency.integrity,
      `browser cache content integrity drift: ${dependency.packagePath}`,
    );
    const outputContent = resolve(outputCache, contentRelativePath);
    const indexRelativePath = relative(hostCache, sourceIndex);
    const outputIndex = resolve(outputCache, indexRelativePath);
    if (!writtenContentPaths.has(outputContent)) {
      await writeCacheFile(outputContent, content);
      writtenContentPaths.add(outputContent);
      writtenFiles.add(outputContent);
    }
    await writeCacheFile(outputIndex, indexEntry.bytes);
    writtenFiles.add(outputIndex);
    const contentIdentity = await cacheFileIdentity(cacheRoot, outputContent);
    const indexIdentity = await cacheFileIdentity(cacheRoot, outputIndex);
    entries.push(Object.freeze({
      packagePath: dependency.packagePath,
      resolved: dependency.resolved,
      integrity: dependency.integrity,
      content: contentIdentity,
      index: indexIdentity,
    }));
  }
  const aggregate = Buffer.from(
    entries.map((entry) =>
      [
        entry.packagePath,
        entry.resolved,
        entry.integrity,
        entry.index.path,
        entry.index.bytes,
        entry.index.sha256,
        entry.content.path,
        entry.content.bytes,
        entry.content.sha256,
      ].join('\0') + '\n'
    ).join(''),
  );
  return Object.freeze({
    schema: 'cdr3po.browser-npm-cache-seed/1',
    source: 'lock-derived-host-cache-copy',
    entries: Object.freeze(entries),
    entryCount: entries.length,
    fileCount: writtenFiles.size,
    bytes: entries.reduce(
      (total, entry) => total + entry.index.bytes + entry.content.bytes,
      0,
    ),
    sha256: sha256Bytes(aggregate),
  });
}

function packageAppliesToCurrentPlatform(entry) {
  return platformAllows(entry.os, process.platform) &&
    platformAllows(entry.cpu, process.arch) &&
    libcAllows(entry.libc);
}

function platformAllows(values, current) {
  if (!Array.isArray(values)) return true;
  const denied = values.includes(`!${current}`);
  const allowed = values.filter((value) => !value.startsWith('!'));
  return !denied && (allowed.length === 0 || allowed.includes(current));
}

function libcAllows(values) {
  if (!Array.isArray(values)) return true;
  return process.platform === 'linux' && platformAllows(values, 'glibc');
}

function cacheIndexPath(cacheRoot, key) {
  const digest = crypto.createHash('sha256').update(key).digest('hex');
  return resolve(cacheRoot, `index-v5/${digest.slice(0, 2)}/${digest.slice(2, 4)}/${digest.slice(4)}`);
}

async function cachedIndexEntry(indexPath, key, dependency) {
  const contents = decodeUtf8(await readFile(indexPath), 'browser npm cache index');
  const entries = contents.split('\n').filter(Boolean).map((line) => {
    const separator = line.indexOf('\t');
    assert.ok(separator > 0, `browser cache index is malformed: ${dependency.packagePath}`);
    const checksum = line.slice(0, separator);
    const serialized = line.slice(separator + 1);
    assert.equal(
      crypto.createHash('sha1').update(serialized).digest('hex'),
      checksum,
      `browser cache index checksum drift: ${dependency.packagePath}`,
    );
    return Object.freeze({
      bytes: Buffer.from(`\n${checksum}\t${serialized}`),
      entry: JSON.parse(serialized),
    });
  });
  const entry = entries.findLast((candidate) => candidate.entry.key === key);
  assert.ok(entry, `browser cache entry is missing: ${dependency.packagePath}`);
  assert.equal(
    entry.entry.integrity,
    dependency.integrity,
    `browser cache integrity drift: ${dependency.packagePath}`,
  );
  assert.ok(
    Number.isSafeInteger(entry.entry.size) && entry.entry.size > 0,
    `browser cache size drift: ${dependency.packagePath}`,
  );
  return entry;
}

function cacheContentRelativePath(integrity) {
  const digest = Buffer.from(integrity.slice('sha512-'.length), 'base64').toString('hex');
  assert.equal(digest.length, 128, 'browser cache integrity digest length drift');
  return `content-v2/sha512/${digest.slice(0, 2)}/${digest.slice(2, 4)}/${digest.slice(4)}`;
}

async function writeCacheFile(destination, bytes) {
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  await writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
}

async function cacheFileIdentity(cacheRoot, file) {
  const bytes = await readFile(file);
  return Object.freeze({
    path: relative(resolve(cacheRoot), resolve(file)).split(sep).join('/'),
    bytes: bytes.length,
    sha256: sha256Bytes(bytes),
  });
}

export async function stageBrowserFixtureAndTooling({
  fixturePath,
  toolingPaths,
  projectRoot,
  workspaceRoot,
}) {
  await mkdir(resolve(projectRoot, 'public/fixtures'), { recursive: true, mode: 0o700 });
  await copyFile(
    resolve(fixturePath),
    resolve(projectRoot, 'public/fixtures/trust4_port_toy.fa'),
    fsConstants.COPYFILE_EXCL,
  );
  const toolingRoot = resolve(workspaceRoot, 'tooling');
  await mkdir(toolingRoot, { recursive: true, mode: 0o700 });
  for (const [name, reviewedPath] of Object.entries(reviewedBrowserTooling)) {
    const source = resolve(toolingPaths[name]);
    const filename = basename(reviewedPath);
    const destination = resolve(toolingRoot, filename);
    await requireControlledReadPath(source, `browser tooling ${filename}`);
    await copyFile(source, destination, fsConstants.COPYFILE_EXCL);
    assert.equal(
      await sha256File(destination),
      await sha256File(reviewedPath),
      `browser tooling ${filename} differs from reviewed source`,
    );
  }
  return toolingRoot;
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
    await copyFile(source, resolve(outputRoot, filename), fsConstants.COPYFILE_EXCL);
  }
}

async function run(
  command,
  arguments_,
  {
    cwd,
    env = processEnvironment,
    traceWorkspace,
    retainTraceRoot,
    recordedRetainTraceRoot = retainTraceRoot,
    writablePaths = [cwd],
    readablePaths = [],
    privateRuntimePaths = [],
    pinnedFiles = [],
    writablePinnedPaths = [],
  },
) {
  const startedAt = new Date().toISOString();
  const effectiveEnvironment = Object.freeze({ ...env });
  const pinnedRuntime = browserPinnedRuntime(pinnedFiles, writablePinnedPaths);
  const pinnedByPath = pinnedRuntime.pinnedByPath;
  assert.ok(
    pinnedByPath.has(resolve(command)),
    `browser command executable is not descriptor-pinned: ${command}`,
  );
  const executionEnvironment = Object.freeze(Object.fromEntries(
    Object.entries({ ...effectiveEnvironment, ...pinnedRuntime.runtimeEnvironment }).map(([name, value]) => [
      name,
      typeof value === 'string' && isAbsolute(value) && pinnedByPath.has(resolve(value))
        ? pinnedByPath.get(resolve(value)).path
        : value,
    ]),
  ));
  const executionCommand = pinnedByPath.get(resolve(command)).path;
  const executionArguments = arguments_.map((value) =>
    typeof value === 'string' && isAbsolute(value) && pinnedByPath.has(resolve(value))
      ? pinnedByPath.get(resolve(value)).path
      : value
  );
  traceWorkspace.assertStaged();
  const tracePrefix = createNetworkTracePrefix(traceWorkspace.path);
  const launch = openNetworkConfinement(executionCommand, executionArguments, {
    tracePrefix,
    readablePaths: [
      cwd,
      ...arguments_.filter(
        (value) =>
          typeof value === 'string' &&
          value.startsWith('/') &&
          !pinnedByPath.has(resolve(value)),
      ),
      ...readablePaths,
    ],
    writablePaths,
    inheritedFileBinds: pinnedRuntime.binds,
    inheritedFileDescriptors: pinnedRuntime.descriptors,
    pinnedRuntimeMounts: pinnedRuntime.mounts,
    environment: pinnedRuntime.runtimeEnvironment,
  });
  try {
    const { confined: confinement } = launch;
    const confinementArgs = [...confinement.args];
    confinementArgs.unshift('--kill-on-exit');
    const bubblewrapIndex = confinementArgs.indexOf(confinement.bubblewrapExec);
    assert.ok(bubblewrapIndex !== -1, 'confinement argv missing bubblewrap executable');
    const separatorIndex = confinementArgs.indexOf('--', bubblewrapIndex + 1);
    assert.ok(separatorIndex > bubblewrapIndex, 'confinement argv missing bubblewrap separator');
    confinementArgs.splice(separatorIndex, 0, '--die-with-parent');
    const result = await spawnBuffered(confinement.command, confinementArgs, {
      cwd,
      env: executionEnvironment,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 180_000,
      inheritedFileDescriptors: launch.descriptors,
    });
    const stdoutBytes = Buffer.from(result.stdout ?? []);
    const stderrBytes = Buffer.from(result.stderr ?? []);
    traceWorkspace.assertStaged();
    return Object.freeze({
      ...result,
      stdout: decodeUtf8(stdoutBytes, `${command} stdout`),
      stderr: decodeUtf8(stderrBytes, `${command} stderr`),
      stdoutBytes,
      stderrBytes,
      startedAt,
      completedAt: new Date().toISOString(),
      environment: effectiveEnvironment,
      networkConfinement: auditNetworkTrace(
        confinement.tracePrefix,
        {
          ...networkTraceRetentionPaths(retainTraceRoot, recordedRetainTraceRoot, command),
          readablePaths: confinement.readablePaths,
          writablePaths: confinement.writablePaths,
          bubblewrapExec: confinement.bubblewrapExec,
          privateRuntimePaths,
        },
      ),
    });
  } finally {
    launch.close();
  }
}

function browserPinnedRuntime(pinnedFiles, writablePinnedPaths) {
  const pinnedByPath = new Map();
  const descriptors = [];
  const binds = [];
  const mounts = new Map();
  const libraryRoots = new Set();
  const runtimeEnvironment = {};
  let nodeFile;
  let pythonNodeAliasPath;
  for (const [index, file] of pinnedFiles.entries()) {
    const originalPath = resolve(file.path);
    assert.equal(pinnedByPath.has(originalPath), false, `browser pinned file is duplicated: ${originalPath}`);
    const usesWritablePath = writablePinnedPaths.some((candidate) => resolve(candidate) === originalPath);
    assert.ok(usesWritablePath || file.kind !== 'script', `browser pinned script must use its writable workspace path: ${originalPath}`);
    const layout = usesWritablePath
      ? Object.freeze({
          path: originalPath,
          mounts: Object.freeze([]),
          libraryRoots: Object.freeze([]),
          environment: Object.freeze({}),
          nodeAliasPath: undefined,
        })
      : browserPinnedRuntimeLayout(file, index);
    const bind = Object.freeze({ fd: 3 + descriptors.length, path: layout.path });
    descriptors.push(file.handle.fd);
    pinnedByPath.set(originalPath, bind);
    binds.push(bind);
    for (const mount of layout.mounts) mounts.set(mount.destination, mount);
    for (const root of layout.libraryRoots) libraryRoots.add(root);
    Object.assign(runtimeEnvironment, layout.environment);
    if (file.kind === 'node') nodeFile = file;
    if (layout.nodeAliasPath !== undefined) pythonNodeAliasPath = layout.nodeAliasPath;
  }
  if (pythonNodeAliasPath !== undefined) {
    assert.ok(nodeFile, 'browser Python runtime requires the descriptor-pinned Node executable');
    binds.push(Object.freeze({ fd: 3 + descriptors.length, path: pythonNodeAliasPath }));
    descriptors.push(nodeFile.handle.fd);
  }
  if (libraryRoots.size > 0) runtimeEnvironment.LD_LIBRARY_PATH = [...libraryRoots].join(':');
  return Object.freeze({
    pinnedByPath,
    descriptors: Object.freeze(descriptors),
    binds: Object.freeze(binds),
    mounts: Object.freeze([...mounts.values()]),
    runtimeEnvironment: Object.freeze(runtimeEnvironment),
  });
}

function browserPinnedRuntimeLayout(file, index) {
  const id = `${index}-${sha256Bytes(Buffer.from(file.path)).slice(0, 12)}`;
  if (file.kind === 'node' || file.kind === 'python') {
    const root = resolve(PINNED_RUNTIME_ROOT, `${file.kind}-${id}`);
    return Object.freeze({
      path: resolve(root, 'bin', basename(file.path)),
      mounts: Object.freeze([
        Object.freeze({ source: resolve(file.environmentRoot, 'lib'), destination: resolve(root, 'lib') }),
      ]),
      libraryRoots: Object.freeze([resolve(root, 'lib')]),
      environment: file.kind === 'python'
        ? Object.freeze({
            PLAYWRIGHT_PACKAGE_ROOT: resolve(root, 'lib/python3.14/site-packages/playwright'),
          })
        : Object.freeze({}),
      nodeAliasPath: file.kind === 'python' ? resolve(root, 'bin/node') : undefined,
    });
  }
  if (file.kind === 'npm') {
    const sourceRoot = dirname(dirname(file.path));
    const root = resolve(PINNED_RUNTIME_ROOT, `npm-${id}`);
    return Object.freeze({
      path: resolve(root, 'bin', basename(file.path)),
      mounts: Object.freeze([
        Object.freeze({ source: resolve(sourceRoot, 'lib'), destination: resolve(root, 'lib') }),
        Object.freeze({ source: resolve(sourceRoot, 'node_modules'), destination: resolve(root, 'node_modules') }),
        Object.freeze({ source: resolve(sourceRoot, 'package.json'), destination: resolve(root, 'package.json') }),
      ]),
      libraryRoots: Object.freeze([]),
      environment: Object.freeze({}),
      nodeAliasPath: undefined,
    });
  }
  if (file.kind === 'chrome') {
    const root = resolve(PINNED_RUNTIME_ROOT, `chrome-${id}`);
    return Object.freeze({
      path: resolve(root, 'chrome'),
      mounts: browserChromeSupportMounts(file.path, root),
      libraryRoots: Object.freeze([]),
      environment: Object.freeze({}),
      nodeAliasPath: undefined,
    });
  }
  assert.fail(`unsupported browser pinned runtime kind: ${file.kind}`);
}

function browserChromeSupportMounts(chromePath, root) {
  const sourceRoot = dirname(chromePath);
  return Object.freeze(
    readdirSync(sourceRoot, { withFileTypes: true })
      .filter((entry) => entry.name !== basename(chromePath))
      .map((entry) => Object.freeze({
        source: resolve(sourceRoot, entry.name),
        destination: resolve(root, entry.name),
      })),
  );
}

export async function spawnBuffered(command, args, {
  cwd,
  env,
  maxBuffer,
  timeout,
  inheritedFileDescriptors = [],
  terminationGraceMs = 5_000,
}) {
  return new Promise((resolveResult, rejectResult) => {
    const child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe', ...inheritedFileDescriptors],
    });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let pendingError = null;
    let killFallbackTimer = null;

    function terminateChildGroup() {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL');
          return;
        } catch (error) {
          if (error?.code === 'ESRCH') return;
        }
      }
      try {
        child.kill('SIGKILL');
      } catch {}
    }

    function onParentSigInt() {
      abortChild(new Error(`${command} was interrupted by SIGINT`));
    }

    function onParentSigTerm() {
      abortChild(new Error(`${command} was interrupted by SIGTERM`));
    }

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killFallbackTimer !== null) clearTimeout(killFallbackTimer);
      process.off('SIGINT', onParentSigInt);
      process.off('SIGTERM', onParentSigTerm);
      if (error) rejectResult(error);
      else resolveResult(result);
    }

    process.on('SIGINT', onParentSigInt);
    process.on('SIGTERM', onParentSigTerm);

    function abortChild(error) {
      if (pendingError !== null || settled) return;
      pendingError = error;
      clearTimeout(timer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      terminateChildGroup();
      killFallbackTimer = setTimeout(() => {
        finish(pendingError);
      }, terminationGraceMs);
      killFallbackTimer.unref?.();
    }

    const timer = setTimeout(() => {
      abortChild(new Error(`${command} timed out`));
    }, timeout);

    function collect(chunks, streamName, chunk) {
      if (pendingError !== null || settled) return;
      const bytes = Buffer.from(chunk);
      if (streamName === 'stdout') stdoutBytes += bytes.length;
      else stderrBytes += bytes.length;
      if (stdoutBytes > maxBuffer || stderrBytes > maxBuffer) {
        abortChild(new Error(`${command} output exceeded the configured byte limit`));
        return;
      }
      chunks.push(bytes);
    }

    child.stdout.on('data', (chunk) => collect(stdout, 'stdout', chunk));
    child.stderr.on('data', (chunk) => collect(stderr, 'stderr', chunk));
    child.once('error', () => {
      finish(pendingError ?? new Error(`${command} could not be started`));
    });
    child.once('close', (code, signal) => {
      if (pendingError !== null) {
        finish(pendingError);
        return;
      }
      if (signal !== null) {
        finish(new Error(`${command} was terminated by ${signal}`));
        return;
      }
      if (code !== 0) {
        finish(new Error(`${command} exited ${code}`));
        return;
      }
      finish(undefined, {
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      });
    });
  });
}

function commandEvidence(argv, cwd, result, bindAddress) {
  const stdout = result.stdoutBytes ?? Buffer.from(result.stdout ?? '');
  const stderr = result.stderrBytes ?? Buffer.from(result.stderr ?? '');
  return Object.freeze({
    argv: Object.freeze([...argv]),
    cwd: resolve(cwd),
    environment: result.environment,
    ...(bindAddress === undefined ? {} : { bindAddress }),
    result: Object.freeze({
      completedAt: result.completedAt,
      exitStatus: 0,
      startedAt: result.startedAt,
      stderr: Object.freeze({ bytes: stderr.length, sha256: sha256Bytes(stderr) }),
      stdout: Object.freeze({ bytes: stdout.length, sha256: sha256Bytes(stdout) }),
      networkConfinement: result.networkConfinement,
    }),
  });
}

function commandLabel(command) {
  return command.split('/').at(-1).toLowerCase().replace(/[^a-z0-9]+/gu, '-') || 'command';
}

function networkTraceRetentionPaths(retainTraceRoot, recordedRetainTraceRoot, command) {
  const traceId = `${commandLabel(command)}-${crypto.randomUUID()}`;
  return {
    retainRoot: resolve(retainTraceRoot, traceId),
    recordedRetainRoot: resolve(recordedRetainTraceRoot, traceId),
  };
}

function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation);
}

async function ensureDirectoryTracked(dirPath, createdDirs, createdDirSet) {
  const chain = [];
  let current = resolve(dirPath);
  while (true) {
    try {
      const metadata = await lstat(current);
      assert.ok(
        !metadata.isSymbolicLink() && metadata.isDirectory(),
        `materialized network trace directory is not a directory: ${current}`,
      );
      break;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      const parent = dirname(current);
      assert.notEqual(parent, current, `cannot create root directory: ${current}`);
      chain.push(current);
      current = parent;
    }
  }
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const nextDir = chain[index];
    try {
      await mkdir(nextDir, { mode: 0o700 });
      if (!createdDirSet.has(nextDir)) {
        createdDirSet.add(nextDir);
        createdDirs.push(nextDir);
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const metadata = await lstat(nextDir);
      assert.ok(
        !metadata.isSymbolicLink() && metadata.isDirectory(),
        `materialized network trace directory is not a directory: ${nextDir}`,
      );
    }
  }
}

export async function materializeRetainedNetworkTraces(retainedTracesList, { evidenceRoot }) {
  assert.ok(Array.isArray(retainedTracesList) && retainedTracesList.length > 0, 'retained network trace list is required');
  assert.ok(typeof evidenceRoot === 'string' && evidenceRoot.length > 0, 'browser evidence root is required');
  const tracesRoot = resolve(evidenceRoot, 'network-traces');
  await requireControlledMutationPath(tracesRoot, 'materialized network trace directory');

  // Phase 1: validate all metadata, paths, and source bytes before creating any files or directories.
  const planned = [];
  const seenDestinations = new Set();
  for (const retained of retainedTracesList) {
    assert.equal(retained?.schema, 'cdr3po.retained-network-traces/1', 'retained network trace schema drift');
    assert.ok(Array.isArray(retained.files) && retained.files.length > 0, 'retained network trace files are missing');
    const recordedRoot = resolve(retained.root);
    const rootRelation = relative(tracesRoot, recordedRoot);
    assert.ok(
      rootRelation !== '' && !isOutsidePath(rootRelation),
      `materialized network trace root is outside ${tracesRoot}: ${recordedRoot}`,
    );
    await requireControlledMutationPath(recordedRoot, 'materialized network trace root');
    for (const trace of retained.files) {
      const sourcePath = trace?.physicalPath;
      assert.ok(typeof sourcePath === 'string' && isAbsolute(sourcePath), 'retained network trace physical path is missing');
      const destinationPath = resolve(trace.path);
      assert.equal(
        dirname(destinationPath),
        recordedRoot,
        `materialized network trace path is outside ${recordedRoot}: ${destinationPath}`,
      );
      assert.notEqual(
        resolve(sourcePath),
        destinationPath,
        `retained network trace source and destination must be distinct: ${destinationPath}`,
      );
      assert.ok(
        !seenDestinations.has(destinationPath),
        `duplicate materialized network trace destination: ${destinationPath}`,
      );
      seenDestinations.add(destinationPath);
      assert.ok(
        Number.isSafeInteger(trace.bytes) && trace.bytes >= 0,
        `retained network trace byte length is invalid: ${destinationPath}`,
      );
      assert.ok(
        trace.bytes <= MAX_TRACE_FILE_BYTES,
        `retained network trace exceeds maximum byte limit: ${destinationPath}`,
      );
      assert.match(
        trace.sha256 ?? '',
        /^[0-9a-f]{64}$/u,
        `retained network trace SHA-256 is invalid: ${destinationPath}`,
      );
      await requireControlledMutationPath(sourcePath, 'retained network trace source');
      await requireControlledMutationPath(destinationPath, 'materialized network trace destination');

      const sourceHandle = await open(
        sourcePath,
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
      );
      let bytes;
      try {
        const beforeStat = await sourceHandle.stat({ bigint: true });
        assert.ok(beforeStat.isFile(), `retained network trace source must be a regular file: ${sourcePath}`);
        assert.equal(
          beforeStat.size,
          BigInt(trace.bytes),
          `retained network trace byte length mismatch: ${sourcePath}`,
        );
        bytes = Buffer.alloc(trace.bytes);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await sourceHandle.read(bytes, offset, bytes.length - offset, offset);
          assert.ok(bytesRead > 0, `retained network trace was truncated during read: ${sourcePath}`);
          offset += bytesRead;
        }
        const afterStat = await sourceHandle.stat({ bigint: true });
        assert.ok(
          afterStat.size === beforeStat.size &&
            afterStat.mtimeNs === beforeStat.mtimeNs &&
            afterStat.ctimeNs === beforeStat.ctimeNs,
          `retained network trace changed during read: ${sourcePath}`,
        );
      } finally {
        await sourceHandle.close();
      }
      assert.equal(bytes.length, trace.bytes, `retained network trace byte length mismatch: ${sourcePath}`);
      assert.equal(sha256Bytes(bytes), trace.sha256, `retained network trace SHA-256 mismatch: ${sourcePath}`);
      planned.push({ destinationPath, bytes, expectedBytes: trace.bytes, sha256: trace.sha256 });
    }
  }

  // Phase 2: write all verified traces with rollback of any created files and newly created directories.
  const materialized = [];
  const createdFiles = [];
  const createdDirs = [];
  const createdDirSet = new Set();
  try {
    for (const entry of planned) {
      const destinationDir = dirname(entry.destinationPath);
      await ensureDirectoryTracked(destinationDir, createdDirs, createdDirSet);
      await requireControlledMutationPath(destinationDir, 'materialized network trace directory');
      const destinationHandle = await open(
        entry.destinationPath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
        0o600,
      );
      createdFiles.push(entry.destinationPath);
      try {
        let written = 0;
        while (written < entry.bytes.length) {
          const { bytesWritten } = await destinationHandle.write(
            entry.bytes,
            written,
            entry.bytes.length - written,
            written,
          );
          assert.ok(bytesWritten > 0, `failed to write materialized network trace: ${entry.destinationPath}`);
          written += bytesWritten;
        }
        const writtenStat = await destinationHandle.stat({ bigint: true });
        assert.equal(
          writtenStat.size,
          BigInt(entry.expectedBytes),
          `materialized network trace byte length mismatch: ${entry.destinationPath}`,
        );
      } finally {
        await destinationHandle.close();
      }
      materialized.push(
        Object.freeze({ path: entry.destinationPath, bytes: entry.bytes.length, sha256: entry.sha256 }),
      );
    }
  } catch (error) {
    const cleanupErrors = [];
    for (let index = createdFiles.length - 1; index >= 0; index -= 1) {
      await unlink(createdFiles[index]).catch((cleanupError) => {
        if (cleanupError?.code !== 'ENOENT') cleanupErrors.push(cleanupError);
      });
    }
    for (let index = createdDirs.length - 1; index >= 0; index -= 1) {
      await rmdir(createdDirs[index]).catch((cleanupError) => {
        if (cleanupError?.code !== 'ENOENT' && cleanupError?.code !== 'ENOTEMPTY') {
          cleanupErrors.push(cleanupError);
        }
      });
    }
    if (cleanupErrors.length > 0) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}; rollback cleanup failed (${cleanupErrors.length} operation(s))`,
        { cause: error },
      );
    }
    throw error;
  }
  return Object.freeze(materialized);
}

function sha256Bytes(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function sha512Bytes(bytes) {
  return crypto.createHash('sha512').update(bytes).digest('base64');
}

async function main() {
  const args = process.argv.slice(2);
  assert.ok(args.length <= 8, 'browser validation accepts at most eight arguments');
  const [candidatePath, receiptPath, contractPath, inventoryPath, workspace, queryRoot, fixturePath, toolingRoot] = args;
  await runBrowserValidation({
    ...(candidatePath === undefined ? {} : { candidatePath }),
    ...(receiptPath === undefined ? {} : { receiptPath }),
    ...(contractPath === undefined ? {} : { contractPath }),
    ...(inventoryPath === undefined ? {} : { inventoryPath }),
    ...(workspace === undefined ? {} : { workspace }),
    ...(queryRoot === undefined ? {} : { queryRoot }),
    ...(fixturePath === undefined ? {} : { fixturePath }),
    ...(toolingRoot ? { toolingPaths: Object.freeze(Object.fromEntries(
      Object.entries(reviewedBrowserTooling).map(([name, file]) => [name, resolve(toolingRoot, basename(file))]),
    )) } : {}),
  });
}

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) await main();
