import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';

import { createPackClaim } from '../scripts/stage-controlled-package.mjs';

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const checker = resolve(root, 'scripts/check-package-inventory.mjs');
const stageControlledPackage = resolve(root, 'scripts/stage-controlled-package.mjs');
const smokeExactProfiles = resolve(root, 'scripts/smoke-exact-profiles.mjs');
const smokePackedConsumer = resolve(root, 'scripts/smoke-packed-consumer.mjs');
const buildPackage = resolve(root, 'scripts/build-package.mjs');
const workerBrowserSmoke = resolve(root, 'tests/worker_browser_smoke.mjs');
const FIXED_CHILD_PID = 424_242;
const PACK_POLICY = Object.freeze({
  publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
  researchOnly: true,
  useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
});
const GIT_EXECUTABLE = '/usr/bin/git';

test('package inventory checker accepts only its exact approved file and digest contract', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-package-inventory-');
  try {
    const packageRoot = resolve(workspace, 'package');
    const contractPath = resolve(workspace, 'inventory.json');
    const reportPath = resolve(workspace, 'report.json');
    await mkdir(packageRoot);
    const payload = Buffer.from('approved payload\n');
    await writeFile(resolve(packageRoot, 'payload.txt'), payload);
    await writeFile(
      resolve(packageRoot, 'package.json'),
      `${JSON.stringify({
        name: '@obenno/inventory-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        cdr3po: {
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        files: ['payload.txt'],
      }, null, 2)}\n`,
    );
    await writeFile(
      contractPath,
      `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/inventory-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json', 'payload.txt'],
        controlledPaths: [],
        sha256: { 'payload.txt': sha256(payload) },
      }, null, 2)}\n`,
    );

    await execFileAsync(
      process.execPath,
      [checker, '--package-root', packageRoot, '--contract', contractPath, '--report', reportPath],
      { cwd: root },
    );

    await writeFile(resolve(packageRoot, 'payload.txt'), 'mutated payload\n');
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', packageRoot, '--contract', contractPath],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /SHA-256 mismatch/);
        return true;
      },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging copies only approved files and rejects sidecar drift', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-controlled-package-stage-');
  try {
    const sourceRoot = resolve(workspace, 'source');
    const assetsRoot = resolve(workspace, 'assets');
    const contractPath = resolve(workspace, 'inventory.json');
    const output = resolve(workspace, 'package-root');
    const receipt = resolve(workspace, 'stage-receipt.json');
    await mkdir(sourceRoot, { recursive: true });
    await execFileAsync(GIT_EXECUTABLE, ['init', '-q'], { cwd: sourceRoot });
    await execFileAsync(GIT_EXECUTABLE, ['config', 'user.email', 'staging@example.invalid'], { cwd: sourceRoot });
    await execFileAsync(GIT_EXECUTABLE, ['config', 'user.name', 'Staging Fixture'], { cwd: sourceRoot });
    await mkdir(resolve(assetsRoot, 'references'), { recursive: true });
    const payload = Buffer.from('approved software payload\n');
    const stagingHelper = Buffer.from('approved staging helper\n');
    const sidecar = Buffer.from('approved controlled sidecar\n');
    await writeFile(resolve(sourceRoot, 'payload.txt'), payload);
    await writeFile(resolve(sourceRoot, 'staging-helper.txt'), stagingHelper);
    await writeFile(resolve(assetsRoot, 'references/test.fa.gz'), sidecar);
    await writeFile(
      resolve(sourceRoot, 'package.json'),
      `${JSON.stringify({
        name: '@obenno/staging-workspace-test',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        cdr3po: {
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        files: ['payload.txt', 'references/**'],
      }, null, 2)}\n`,
    );
    await writeFile(
      contractPath,
      `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/staging-workspace-test',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json', 'payload.txt', 'references/test.fa.gz'],
        stagingPaths: ['staging-helper.txt'],
        controlledPaths: ['references/test.fa.gz'],
        sha256: {
          'payload.txt': sha256(payload),
          'references/test.fa.gz': sha256(sidecar),
          'staging-helper.txt': sha256(stagingHelper),
        },
      }, null, 2)}\n`,
    );
    await execFileAsync(GIT_EXECUTABLE, ['add', '.'], { cwd: sourceRoot });
    await execFileAsync(GIT_EXECUTABLE, ['commit', '-qm', 'fixture source'], { cwd: sourceRoot });
    const { stdout: sourceCommitOutput } = await execFileAsync(GIT_EXECUTABLE, ['rev-parse', 'HEAD'], {
      cwd: sourceRoot,
    });
    const { stdout: sourceTreeOutput } = await execFileAsync(GIT_EXECUTABLE, ['rev-parse', 'HEAD^{tree}'], {
      cwd: sourceRoot,
    });
    const { stdout: gitVersionOutput } = await execFileAsync(GIT_EXECUTABLE, ['--version']);
    const sourceCommit = sourceCommitOutput.trim();
    const sourceTree = sourceTreeOutput.trim();

    await execFileAsync(
      process.execPath,
      [
        stageControlledPackage,
        '--source-root', sourceRoot,
        '--assets-root', assetsRoot,
        '--contract', contractPath,
        '--output', output,
        '--receipt', receipt,
      ],
      { cwd: root },
    );
    assert.deepEqual(await readFile(resolve(output, 'payload.txt')), payload);
    assert.deepEqual(await readFile(resolve(output, 'references/test.fa.gz')), sidecar);
    assert.deepEqual(await readFile(resolve(output, 'staging-helper.txt')), stagingHelper);
    const stageReceipt = JSON.parse(await readFile(receipt, 'utf8'));
    assert.equal((await lstat(receipt)).mode & 0o777, 0o444);
    assert.equal(stageReceipt.schema, 'cdr3po.controlled-package-stage/1');
    const workspaceRoot = '/data/tmp/opencode';
    const { dev, ino } = await stat(workspaceRoot, { bigint: true });
    assert.deepEqual(stageReceipt.workspace, {
      schema: 'cdr3po.local-qualification-workspace/1', root: workspaceRoot,
      rootIdentity: { device: String(dev), inode: String(ino) },
    });
    assert.deepEqual(stageReceipt.paths, ['package.json', 'payload.txt', 'references/test.fa.gz']);
    assert.deepEqual(stageReceipt.stagingPaths, ['staging-helper.txt']);
    assert.deepEqual(stageReceipt.source, {
      commit: sourceCommit,
      git: {
        bytes: (await stat('/usr/bin/git')).size,
        environment: { LC_ALL: 'C', TZ: 'UTC' },
        path: await realpath('/usr/bin/git'),
        sha256: sha256(await readFile('/usr/bin/git')),
        version: gitVersionOutput.trim(),
      },
      repository: sourceRoot,
      tree: sourceTree,
      untrackedFiles: 0,
      workingTreeClean: true,
    });

    const shadowRoot = resolve(workspace, 'shadow-bin');
    const shadowLog = resolve(workspace, 'shadow-git-invoked');
    await mkdir(shadowRoot);
    await writeFile(
      resolve(shadowRoot, 'git'),
      `#!/bin/sh\ntouch ${JSON.stringify(shadowLog)}\nexit 99\n`,
      { mode: 0o755 },
    );
    const shadowOutput = resolve(workspace, 'shadow-output');
    const shadowReceipt = resolve(workspace, 'shadow-receipt.json');
    await execFileAsync(
      process.execPath,
      [
        stageControlledPackage,
        '--source-root', sourceRoot,
        '--assets-root', assetsRoot,
        '--contract', contractPath,
        '--output', shadowOutput,
        '--receipt', shadowReceipt,
      ],
      { cwd: root, env: { ...process.env, PATH: `${shadowRoot}:${process.env.PATH ?? ''}` } },
    );
    assert.equal(await stat(shadowLog).then(() => true, () => false), false);
    assert.equal(JSON.parse(await readFile(shadowReceipt, 'utf8')).source.git.path, await realpath('/usr/bin/git'));

    assert.deepEqual(
      (await readdir(output, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile()).map(({ name, parentPath }) => resolve(parentPath, name).slice(output.length + 1)).sort(),
      ['package.json', 'payload.txt', 'references/test.fa.gz', 'staging-helper.txt'],
    );

    await writeFile(resolve(sourceRoot, 'payload.txt'), 'mutated approved software payload\n');
    await execFileAsync(GIT_EXECUTABLE, ['add', 'payload.txt'], { cwd: sourceRoot });
    await execFileAsync(GIT_EXECUTABLE, ['commit', '-qm', 'mutate approved software payload'], {
      cwd: sourceRoot,
    });
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', resolve(workspace, 'mutated-output'),
          '--receipt', resolve(workspace, 'mutated-receipt.json'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /payload\.txt SHA-256 mismatch/);
        return true;
      },
    );
    await writeFile(resolve(sourceRoot, 'payload.txt'), payload);
    await execFileAsync(GIT_EXECUTABLE, ['add', 'payload.txt'], { cwd: sourceRoot });
    await execFileAsync(GIT_EXECUTABLE, ['commit', '-qm', 'restore approved software payload'], {
      cwd: sourceRoot,
    });

    await writeFile(resolve(sourceRoot, 'untracked.txt'), 'uncommitted source\n');
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', resolve(workspace, 'dirty-output'),
          '--receipt', resolve(workspace, 'dirty-receipt.json'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /source root must be a clean committed Git worktree/);
        return true;
      },
    );
    await rm(resolve(sourceRoot, 'untracked.txt'));

    await writeFile(resolve(assetsRoot, 'references/test.fa.gz'), 'drifted sidecar\n');
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', resolve(workspace, 'drifted-output'),
          '--receipt', resolve(workspace, 'drifted-receipt.json'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /references\/test\.fa\.gz SHA-256 mismatch/);
        return true;
      },
    );
  } finally {
    for (const stage of ['package-root', 'shadow-output']) await makeStageWritable(resolve(workspace, stage));
    await rm(workspace, { recursive: true, force: true });
  }
});

test('production package staging rejects assets outside the workspace before creating outputs', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-production-stage-');
  try {
    const assetsRoot = resolve(root, 'unopened-assets');
    const output = resolve(workspace, 'stage');
    const receipt = resolve(workspace, 'stage-receipt.json');
    await assert.rejects(
      execFileAsync(process.execPath, [
        stageControlledPackage,
        '--source-root', root,
        '--assets-root', assetsRoot,
        '--contract', resolve(root, 'qualification/reference-packs/axonflux-wasm-package-inventory.json'),
        '--output', output,
        '--receipt', receipt,
      ], { cwd: root }),
      (error) => {
        assert.match(error.stderr, /controlled assets root must be under \/data\/tmp\/opencode/);
        return true;
      },
    );
    assert.deepEqual(await readdir(workspace), []);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled candidate pack seals one immutable tarball and exact emitted one-record evidence', async () => {
  const fixture = await createCandidatePackFixture('success', {
    prepackStdout: 'prepack chatter\n> @obenno/cdr3po@1.0.0 prepack',
  });
  try {
    await runCandidatePack(fixture);

    assert.deepEqual(await readdir(fixture.candidateDirectory), [fixture.filename]);
    const candidate = resolve(fixture.candidateDirectory, fixture.filename);
    assert.equal((await stat(candidate)).mode & 0o777, 0o444);
    assert.equal((await stat(fixture.candidateDirectory)).mode & 0o777, 0o555);
    assert.equal((await stat(fixture.actualPackPath)).mode & 0o777, 0o444);
    assert.equal((await stat(fixture.candidateReceiptPath)).mode & 0o777, 0o444);
    const actualPackBytes = await readFile(fixture.actualPackPath);
    const actualPackText = actualPackBytes.toString('utf8');
    const actualPack = JSON.parse(actualPackText.slice(actualPackText.lastIndexOf('\n[') + 1));
    assert.equal(actualPack.length, 1);
    assert.equal(actualPack[0].filename, fixture.filename);
    assert.equal(actualPack[0].integrity, npmIntegrity(fixture.tarballBytes));
    assert.equal(actualPack[0].shasum, createHash('sha1').update(fixture.tarballBytes).digest('hex'));
    assert.equal(actualPack[0].size, fixture.tarballBytes.length);
    assert.match(actualPackText, /^prepack chatter\n/);

    const receipt = JSON.parse(await readFile(fixture.candidateReceiptPath, 'utf8'));
    assert.equal(receipt.schema, 'cdr3po.candidate-receipt/1');
    assert.equal(receipt.status, 'CANDIDATE_SEALED_LOCAL_BYTES_PUBLICATION_BLOCKED');
    assert.equal(receipt.artifact.path, candidate);
    assert.equal(receipt.artifact.successfulRealPackInvocations, 1);
    assert.equal(receipt.pack.successfulRealPackInvocations, 1);
    assert.equal(receipt.pack.actualPackJson, fixture.actualPackPath);
    assert.equal(receipt.pack.actualPackJsonSha256, sha256(actualPackBytes));
    assert.equal(receipt.pack.claim.path, fixture.claimPath);
    assert.equal(receipt.pack.claim.markerPath, fixture.claimMarkerPath);
    assert.equal(receipt.pack.claim.schema, 'cdr3po.candidate-pack-claim/1');
    const claimBytes = await readFile(fixture.claimMarkerPath);
    assert.equal(receipt.pack.claim.markerBytes, claimBytes.length);
    assert.equal(receipt.pack.claim.markerSha256, sha256(claimBytes));
    assert.equal(receipt.pack.claim.stageIdentity, fixture.stageIdentitySha256);
    assert.equal((await stat(fixture.claimPath)).mode & 0o777, 0o555);
    assert.equal((await stat(fixture.claimMarkerPath)).mode & 0o777, 0o444);
    assert.deepEqual(receipt.policy, PACK_POLICY);
    assert.deepEqual(receipt.source, fixture.stageReceipt.source);
    for (const name of ['bun', 'cargo', 'chrome', 'node', 'npm', 'pixi', 'rustc', 'wasmTools']) {
      assert.equal(typeof receipt.toolchain[name], 'string');
      assert.ok(receipt.toolchain[name].length > 0);
    }
    assert.equal(receipt.toolchain.node, process.version);
    assert.equal(receipt.toolchain.npm, '99.2.0-fixture');
    assert.equal(receipt.toolchainExact.node.path, await realpath(process.execPath));
    assert.equal(receipt.toolchainExact.node.sha256, sha256(await readFile(process.execPath)));
    assert.equal(receipt.toolchainExact.npmCli.path, await realpath(fixture.fakeNpmCli));
    assert.equal(receipt.toolchainExact.npmCli.sha256, sha256(await readFile(fixture.fakeNpmCli)));
    assert.equal(receipt.toolchainExact.input.path, fixture.toolchainPath);
    assert.equal(receipt.toolchainExact.input.sha256, sha256(await readFile(fixture.toolchainPath)));
    assert.deepEqual(receipt.pack.rawStdout, {
      bytes: actualPackBytes.length,
      sha256: sha256(actualPackBytes),
    });
    assert.equal(receipt.pack.environment.LC_ALL, 'C');
    assert.equal(receipt.pack.environment.TZ, 'UTC');
    assert.equal(receipt.pack.environment.PATH, `${dirname(process.execPath)}:/usr/bin:/bin`);
    assert.match(receipt.pack.environment.HOME, /\.candidate\.pack-\d+\/home$/);
    assert.match(receipt.pack.environment.npm_config_cache, /\.candidate\.pack-\d+\/npm-cache$/);

    const invocation = JSON.parse(await readFile(fixture.invocationLog, 'utf8'));
    assert.deepEqual(invocation.argv, [
      'pack',
      '--json',
      '--ignore-scripts',
      '--pack-destination',
      invocation.packDestination,
      fixture.stageRoot,
    ]);
    assert.equal(invocation.node, process.execPath);
    assert.equal(invocation.cli, '/proc/self/fd/4');
    assert.equal(invocation.npmCliIdentity, receipt.toolchainExact.npmCli.sha256);
    assert.equal(invocation.cwd, fixture.stageRoot);
    assert.deepEqual(invocation.environment, { LC_ALL: 'C', TZ: 'UTC' });
    assert.equal(invocation.packDestination.startsWith(fixture.candidateDirectory), false);

    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /stage receipt is already spent/);
      return true;
    });
    assert.deepEqual(await readFile(candidate), fixture.tarballBytes);
    assert.deepEqual(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')), {
      invocations: 1,
      successfulPacks: 1,
    });
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack permanently rejects successful npm pack stderr', async () => {
  const fixture = await createCandidatePackFixture('successful-stderr', {
    packStderr: 'npm warn unknown candidate warning\n',
  });
  try {
    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /successful npm pack emitted stderr/);
      return true;
    });
    await assertCandidateOutputsAbsent(fixture);
    assert.deepEqual(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')), {
      invocations: 1,
      successfulPacks: 1,
    });
    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /stage receipt is already spent/);
      return true;
    });
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack preflight validates inputs and plans a scripts-disabled command without a claim', async () => {
  const fixture = await createCandidatePackFixture('preflight-no-pack');
  try {
    const { stdout } = await runCandidatePack(fixture, fixture.stageReceipt.source, ['--preflight']);
    const result = JSON.parse(stdout);
    assert.equal(result.status, 'CANDIDATE_PACK_PREFLIGHT_PASSED_NO_PACK');
    assert.equal(result.claim.stageIdentity, fixture.stageIdentitySha256);
    assert.ok(result.pack.argv.includes('--ignore-scripts'));
    assert.equal(result.approval.buildReceipt.sha256, fixture.buildReceiptSha256);
    assert.equal(await fileExists(fixture.invocationLog), false);
    assert.equal(await fileExists(fixture.claimPath), false);
    await assertCandidateOutputsAbsent(fixture);
    await runCandidatePack(fixture);
    assert.equal(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')).invocations, 1);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('candidate pack requires a Chrome version and absolute executable path before claiming the stage', async () => {
  const fixture = await createCandidatePackFixture('chrome-identity');
  try {
    const validInput = await readFile(fixture.toolchainPath);
    const input = JSON.parse(validInput);
    input.toolchain.chrome = 'Google Chrome 156.0.8078.47';
    await writeFile(fixture.toolchainPath, JSON.stringify(input));
    for (const args of [['--preflight'], []]) {
      await assert.rejects(runCandidatePack(fixture, fixture.stageReceipt.source, args),
        /candidate Chrome identity must include an absolute executable path/);
      assert.equal(await fileExists(fixture.claimPath), false);
      assert.equal(await fileExists(fixture.invocationLog), false);
      await assertCandidateOutputsAbsent(fixture);
    }

    await writeFile(fixture.toolchainPath, validInput);
    const { stdout } = await runCandidatePack(fixture, fixture.stageReceipt.source, ['--preflight']);
    const report = JSON.parse(stdout);
    assert.equal(report.status, 'CANDIDATE_PACK_PREFLIGHT_PASSED_NO_PACK');
    assert.equal(report.toolchain.chrome, 'Google Chrome 156.0.8078.47 /opt/google/chrome/chrome');
    assert.equal(await fileExists(fixture.claimPath), false);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('production pack preflight rejects a fixture stage missing its workspace binding', async () => {
  const fixture = await createCandidatePackFixture('missing-workspace-binding');
  try {
    const args = candidatePackArguments(fixture, fixture.stageReceipt.source, ['--preflight']);
    args.splice(args.indexOf('--fixture'), 1);
    await assert.rejects(execFileAsync(process.execPath, [stageControlledPackage, ...args], { cwd: root }),
      /stage workspace binding drift/);
    await assertCandidateOutputsAbsent(fixture);
    assert.equal(await fileExists(fixture.invocationLog), false);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack preflight rejects a writable stage receipt without taking a claim', async () => {
  const fixture = await createCandidatePackFixture('unsealed-stage-receipt');
  try {
    await chmod(fixture.stageReceiptPath, 0o644);
    await assert.rejects(runCandidatePack(fixture, fixture.stageReceipt.source, ['--preflight']), (error) => {
      assert.match(error.stderr, /stage receipt must be sealed/);
      return true;
    });
    assert.equal(await fileExists(dirname(fixture.claimPath)), false);
    assert.equal(await fileExists(fixture.invocationLog), false);
    await assertCandidateOutputsAbsent(fixture);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack preflight rejects an output created during its version probes', async () => {
  const fixture = await createCandidatePackFixture('preflight-late-output', { mode: 'late-output-in-probe' });
  try {
    await assert.rejects(runCandidatePack(fixture, fixture.stageReceipt.source, ['--preflight']), (error) => {
      assert.match(error.stderr, /candidate receipt must not already exist/);
      return true;
    });
    assert.equal(await readFile(fixture.candidateReceiptPath, 'utf8'), 'independent receipt\n');
    assert.equal(await fileExists(fixture.candidateDirectory), false);
    assert.equal(await fileExists(fixture.actualPackPath), false);
    assert.equal(await fileExists(fixture.invocationLog), false);
    assert.equal(await fileExists(dirname(fixture.claimPath)), false);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack rejects an extra empty directory in the sealed stage before taking a claim', async () => {
  const fixture = await createCandidatePackFixture('extra-stage-directory');
  try {
    await chmod(fixture.stageRoot, 0o755);
    await mkdir(resolve(fixture.stageRoot, 'unreviewed-empty-directory'), { mode: 0o555 });
    await chmod(fixture.stageRoot, 0o555);
    await assert.rejects(runCandidatePack(fixture, fixture.stageReceipt.source, ['--preflight']), (error) => {
      assert.match(error.stderr, /controlled package stage inventory drift/);
      return true;
    });
    assert.equal(await fileExists(dirname(fixture.claimPath)), false);
    assert.equal(await fileExists(fixture.invocationLog), false);
    await assertCandidateOutputsAbsent(fixture);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack rejects extra receipt file fields that could change the claim key', async () => {
  const fixture = await createCandidatePackFixture('noncanonical-stage-file');
  try {
    const alternateReceipt = resolve(fixture.workspace, 'alternate-stage-receipt.json');
    const files = fixture.stageReceipt.files.map((file) => ({ ...file, comment: 'same file bytes' }));
    await writeFile(alternateReceipt, JSON.stringify({ ...fixture.stageReceipt, files }), { mode: 0o600 });
    await chmod(alternateReceipt, 0o444);
    fixture.stageReceiptPath = alternateReceipt;
    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /stage receipt file measurement fields/);
      return true;
    });
    assert.equal(await fileExists(dirname(fixture.claimPath)), false);
    assert.equal(await fileExists(fixture.invocationLog), false);
    await assertCandidateOutputsAbsent(fixture);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack preflight rejects writable staged bytes before spending the claim', async () => {
  const fixture = await createCandidatePackFixture('unsealed-stage');
  try {
    await chmod(resolve(fixture.stageRoot, 'payload.txt'), 0o644);
    await assert.rejects(runCandidatePack(fixture, fixture.stageReceipt.source, ['--preflight']), (error) => {
      assert.match(error.stderr, /controlled package stage inventory drift: unsealed file/);
      return true;
    });
    assert.equal(await fileExists(fixture.claimPath), false);
    assert.equal(await fileExists(fixture.invocationLog), false);
    await assertCandidateOutputsAbsent(fixture);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack preflight measures and launches version probes in the production confinement', async (t) => {
  const pixiEnvironment = await findPixiEnvironment();
  if (pixiEnvironment === null) {
    t.skip('requires the pinned Pixi toolchain');
    return;
  }
  const fixture = await createCandidatePackFixture('production-preflight', { productionPreflight: pixiEnvironment });
  try {
    const { stdout } = await runCandidatePack(fixture, fixture.stageReceipt.source, ['--preflight']);
    const report = JSON.parse(stdout);
    assert.equal(report.status, 'CANDIDATE_PACK_PREFLIGHT_PASSED_NO_PACK');
    assert.equal(report.pack.argv[0], '/run/cdr3po-pinned/pack/bin/node');
    assert.equal(report.pack.argv[1], '/run/cdr3po-pinned/pack/lib/node_modules/npm/bin/npm-cli.js');
    assert.equal(report.pack.argv.at(-1), '/run/cdr3po-pinned/pack/stage');
    assert.ok(report.pack.argv.includes('--ignore-scripts'));
    const confinementArgv = report.pack.confinement.argv;
    assert.ok(confinementArgv.includes('--unshare-pid'));
    for (const path of report.pack.confinement.writablePaths) {
      const index = confinementArgv.indexOf(path);
      assert.equal(confinementArgv[index - 2], '--bind-fd');
    }
    // C1 regression: strace -o must use canonical tracePrefix, never an inherited /proc/self/fd/
    // trace directory descriptor, and every inherited fd before straceExec must be bound by bwrap.
    const traceOptionIndex = confinementArgv.indexOf('-o');
    assert.ok(traceOptionIndex > 0, 'confinement argv must include strace -o');
    const traceArg = confinementArgv[traceOptionIndex + 1];
    assert.equal(traceArg.startsWith('/proc/self/fd/'), false, 'strace -o must not use /proc/self/fd/');
    assert.match(traceArg, /\/\.candidate\.pack-\d+\/traces\/pack$/u);
    const boundFds = [];
    const consumedToolFds = [];
    for (let index = 0; index < confinementArgv.length - 2; index += 1) {
      if (confinementArgv[index] === '--ro-bind-fd' || confinementArgv[index] === '--bind-fd') {
        const fd = Number(confinementArgv[index + 1]);
        const target = confinementArgv[index + 2];
        if (target === '/run/.confinement-strace' || target === '/run/.confinement-bwrap') {
          consumedToolFds.push(fd);
        } else {
          boundFds.push(fd);
        }
      }
    }
    boundFds.sort((left, right) => left - right);
    consumedToolFds.sort((left, right) => left - right);
    assert.deepEqual(boundFds, [3, 4, 5, 6, 7, 8]);
    const expectedStraceFd = boundFds.at(-1) + 1;
    assert.deepEqual(consumedToolFds, [expectedStraceFd, expectedStraceFd + 1]);
    assert.equal(confinementArgv[0], `/proc/self/fd/${expectedStraceFd}`);
    assert.equal(confinementArgv[traceOptionIndex + 2], `/proc/self/fd/${expectedStraceFd + 1}`);
    assert.equal(report.toolchainExact.node.path, fixture.nodeExecutable);
    assert.equal(report.toolchainExact.npmCli.path, fixture.npmExecutable);
    assert.equal(report.approval.archive.path, fixture.archivedRoot);
    assert.equal(report.approval.wasm.sha256, fixture.contract.sha256['npm/dist/cdr3po.wasm']);
    assert.equal(await fileExists(report.claim.path), false);
    assert.equal(await fileExists(fixture.invocationLog), false);
    await assertCandidateOutputsAbsent(fixture);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack requires the independently reviewed commit and tree before a claim', async () => {
  const fixture = await createCandidatePackFixture('reviewed-source');
  try {
    const approval = {
      commit: fixture.stageReceipt.source.commit,
      tree: fixture.stageReceipt.source.tree,
    };
    for (const field of ['commit', 'tree']) {
      await assert.rejects(runCandidatePack(fixture, { ...approval, [field]: 'f'.repeat(40) }), (error) => {
        assert.match(error.stderr, /stage source does not match the independently reviewed commit\/tree/);
        return true;
      });
      assert.equal(await fileExists(fixture.invocationLog), false);
      assert.equal(await fileExists(fixture.claimPath), false);
    }
    await runCandidatePack(fixture, approval);
    assert.equal(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')).invocations, 1);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack rejects inventory bytes that differ from the reviewed Git blob before a claim', async () => {
  const fixture = await createCandidatePackFixture('committed-inventory');
  try {
    const exactContract = await readFile(fixture.contractPath);
    // A JSON-equivalent contract from outside Git must not mint a different claim.
    await writeFile(fixture.contractPath, Buffer.concat([exactContract, Buffer.from('\n')]));
    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /inventory contract does not match the reviewed commit/);
      return true;
    });
    assert.equal(await fileExists(fixture.invocationLog), false);
    await writeFile(fixture.contractPath, exactContract);
    await runCandidatePack(fixture);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack rejects a reviewed archived build with different WASM before a claim', async () => {
  const fixture = await createCandidatePackFixture('wrong-archived-wasm', { wrongBuildWasm: true });
  try {
    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /stage WASM does not match the reviewed archived-source build/);
      return true;
    });
    assert.equal(await fileExists(fixture.invocationLog), false);
    assert.equal(await fileExists(fixture.claimPath), false);
    await assertCandidateOutputsAbsent(fixture);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack rejects a changed archived source before taking a claim', async () => {
  const fixture = await createCandidatePackFixture('dirty-source-archive');
  try {
    await writeFile(resolve(fixture.archivedRoot, 'payload.txt'), 'changed archived payload\n');
    await assert.rejects(runCandidatePack(fixture, fixture.stageReceipt.source, ['--preflight']), (error) => {
      assert.match(error.stderr, /archived source bytes differ from the reviewed tree/);
      return true;
    });
    assert.equal(await fileExists(fixture.invocationLog), false);
    assert.equal(await fileExists(fixture.claimPath), false);
    await assertCandidateOutputsAbsent(fixture);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack rolls back every output on pack, parse, identity, inventory, and write failures', async () => {
  const cases = [
    ['pack-failure', { mode: 'fail-after-partial' }, /npm pack failed/],
    ['multiple-tarballs', { mode: 'multiple-tarballs' }, /exactly one tarball/],
    ['symlink-tarball', { mode: 'symlink-tarball' }, /regular file/],
    ['malformed-json', { mode: 'malformed-json' }, /exactly one terminal JSON array/],
    ['trailing-json', { mode: 'trailing-json' }, /exactly one terminal JSON array/],
    ['multiple-records', { mode: 'multiple-records' }, /exactly one package record/],
    ['filename-mismatch', { mode: 'filename-mismatch' }, /filename mismatch/],
    ['integrity-mismatch', { mode: 'integrity-mismatch' }, /integrity mismatch/],
    ['tarball-content-mismatch', { mode: 'tarball-content-mismatch' }, /tarball file (size|SHA-256) mismatch/],
    ['inventory-mismatch', { mode: 'inventory-mismatch' }, /inventory mismatch|entry count mismatch/],
    ['duplicate-inventory', { mode: 'duplicate-inventory' }, /paths must be unique/],
    ['package-id-mismatch', { mode: 'package-id-mismatch' }, /package id mismatch/],
    ['stage-mutation', { mode: 'mutate-stage' }, /stage changed during npm pack/],
    ['toolchain-mutation', { mode: 'mutate-toolchain' }, /toolchain identity input changed during npm pack/],
    ['archived-wasm-mutation', { mode: 'mutate-archived-wasm' }, /archived build receipt WASM identity drift/],
    ['receipt-write-failure', { receiptParentFile: true }, /EEXIST|ENOTDIR|not a directory/],
  ];
  for (const [label, options, expected] of cases) {
    const fixture = await createCandidatePackFixture(label, options);
    try {
      await assert.rejects(runCandidatePack(fixture), (error) => {
        assert.match(error.stderr, expected);
        return true;
      }, label);
      await assertCandidateOutputsAbsent(fixture);
      assert.equal(
        JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')).successfulPacks ?? 0,
        options.mode === 'fail-after-partial' ? 0 : 1,
      );
      assert.equal((await stat(fixture.claimPath)).mode & 0o777, 0o555);
      assert.equal((await stat(fixture.claimMarkerPath)).mode & 0o777, 0o444);
      await assert.rejects(runCandidatePack(fixture), (error) => {
        assert.match(error.stderr, /stage receipt is already spent/);
        return true;
      });
      assert.equal(
        JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')).successfulPacks,
        options.mode === 'fail-after-partial' ? 0 : 1,
      );
      assert.equal(
        JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')).invocations,
        1,
        'every started real pack invocation must permanently consume the stage claim',
      );
    } finally {
      await cleanupCandidatePackFixture(fixture);
    }
  }
});

test('controlled candidate pack keeps post-success parse, identity, and write failures permanently spent', async () => {
  const cases = [
    ['post-success-parse', { mode: 'malformed-json' }, /terminal JSON array/],
    ['post-success-identity', { mode: 'integrity-mismatch' }, /integrity mismatch/],
    ['post-success-write', { receiptParentFile: true }, /EEXIST|ENOTDIR|not a directory/],
  ];
  for (const [label, options, expected] of cases) {
    const fixture = await createCandidatePackFixture(label, options);
    try {
      await assert.rejects(runCandidatePack(fixture), (error) => {
        assert.match(error.stderr, expected);
        return true;
      }, label);
      await assertCandidateOutputsAbsent(fixture);
      assert.deepEqual(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')), {
        invocations: 1,
        successfulPacks: 1,
      });
      assert.equal((await stat(fixture.claimPath)).mode & 0o777, 0o555);
      assert.equal((await stat(fixture.claimMarkerPath)).mode & 0o777, 0o444);

      await assert.rejects(runCandidatePack(fixture), (error) => {
        assert.match(error.stderr, /stage receipt is already spent/);
        return true;
      });
      await assertCandidateOutputsAbsent(fixture);
      assert.deepEqual(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')), {
        invocations: 1,
        successfulPacks: 1,
      });
    } finally {
      await cleanupCandidatePackFixture(fixture);
    }
  }
});

test('controlled candidate pack remains spent after successful outputs are removed', async () => {
  const fixture = await createCandidatePackFixture('spent-after-output-removal');
  try {
    await runCandidatePack(fixture);
    await chmod(fixture.candidateDirectory, 0o700);
    await rm(fixture.candidateDirectory, { recursive: true });
    await rm(fixture.actualPackPath);
    await rm(fixture.candidateReceiptPath);

    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /stage receipt is already spent/);
      return true;
    });
    await assertCandidateOutputsAbsent(fixture);
    assert.deepEqual(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')), {
      invocations: 1,
      successfulPacks: 1,
    });
    assert.equal((await stat(fixture.claimPath)).mode & 0o777, 0o555);
    assert.equal((await stat(fixture.claimMarkerPath)).mode & 0o777, 0o444);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack claim follows immutable stage identity across receipt aliases', async () => {
  const fixture = await createCandidatePackFixture('receipt-alias');
  try {
    await runCandidatePack(fixture);
    const alias = resolve(fixture.workspace, 'copied-stage-receipt.json');
    await writeFile(alias, await readFile(fixture.stageReceiptPath), { flag: 'wx', mode: 0o600 });
    await chmod(alias, 0o444);
    fixture.stageReceiptPath = alias;
    await chmod(fixture.candidateDirectory, 0o700);
    await rm(fixture.candidateDirectory, { recursive: true });
    await rm(fixture.actualPackPath);
    await rm(fixture.candidateReceiptPath);

    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /stage receipt is already spent/);
      return true;
    });
    assert.deepEqual(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')), {
      invocations: 1,
      successfulPacks: 1,
    });
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack cannot spend the same stage from a relocated checkout', async () => {
  const fixture = await createCandidatePackFixture('relocated-checkout');
  try {
    await runCandidatePack(fixture);
    const relocated = resolve(fixture.workspace, 'relocated-source');
    await execFileAsync(GIT_EXECUTABLE, ['clone', '-q', '--local', fixture.sourceRoot, relocated]);
    const stageRoot = resolve(fixture.workspace, 'relocated-stage');
    const stageReceiptPath = resolve(fixture.workspace, 'relocated-stage-receipt.json');
    await execFileAsync(process.execPath, [
      stageControlledPackage, '--source-root', relocated, '--assets-root', resolve(fixture.workspace, 'assets'),
      '--contract', fixture.contractPath, '--output', stageRoot, '--receipt', stageReceiptPath,
    ], { cwd: root });
    const stageReceipt = JSON.parse(await readFile(stageReceiptPath, 'utf8'));
    const retry = {
      ...fixture, stageRoot, stageReceiptPath, stageReceipt,
      candidateDirectory: resolve(fixture.workspace, 'relocated-candidate'),
      actualPackPath: resolve(fixture.workspace, 'relocated-stdout.json'),
      candidateReceiptPath: resolve(fixture.workspace, 'relocated-candidate-receipt.json'),
    };
    assert.equal(stageReceipt.source.repository, relocated);
    await assert.rejects(runCandidatePack(retry), (error) => {
      assert.match(error.stderr, /stage receipt is already spent/);
      return true;
    });
    await assertCandidateOutputsAbsent(retry);
    assert.deepEqual(await readdir(dirname(fixture.claimPath)), [fixture.stageIdentitySha256]);
    assert.equal(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')).invocations, 1);
  } finally {
    await makeStageWritable(resolve(fixture.workspace, 'relocated-stage'));
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack fixture mode rejects a forged test environment on a direct CLI run', async () => {
  const fixture = await createCandidatePackFixture('forged-test-context');
  try {
    const args = candidatePackArguments(fixture);
    await assert.rejects(execFileAsync(process.execPath, [stageControlledPackage, ...args], {
      cwd: root,
      env: { NODE_TEST_CONTEXT: 'child-v8', CDR3PO_TEST_PACK_ARGS: JSON.stringify(args) },
    }), (error) => {
      assert.match(error.stderr, /fixtures require a Node test runner/);
      return true;
    });
    assert.equal(await fileExists(fixture.invocationLog), false);
    assert.equal(await fileExists(dirname(fixture.claimPath)), false);
    await assertCandidateOutputsAbsent(fixture);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack crash after pack output leaves the precreated claim blocking retries', async () => {
  const fixture = await createCandidatePackFixture('crash-after-pack', { mode: 'kill-parent-after-success' });
  try {
    await assert.rejects(runCandidatePack(fixture));
    assert.equal(await fileExists(fixture.candidateDirectory), false);
    assert.equal(await fileExists(fixture.actualPackPath), false);
    assert.equal(await fileExists(fixture.candidateReceiptPath), false);
    assert.equal((await stat(fixture.claimPath)).mode & 0o777, 0o555);
    assert.equal((await stat(fixture.claimMarkerPath)).mode & 0o777, 0o444);
    assert.deepEqual(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')), {
      invocations: 1,
      successfulPacks: 1,
    });

    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /stage receipt is already spent/);
      return true;
    });
    assert.deepEqual(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')), {
      invocations: 1,
      successfulPacks: 1,
    });
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack rejects preexisting, symlinked, and overlapping outputs before pack', async () => {
  const cases = ['candidate', 'actual-pack', 'receipt', 'symlink', 'overlap'];
  for (const kind of cases) {
    const fixture = await createCandidatePackFixture(`preflight-${kind}`);
    try {
      let expected;
      if (kind === 'candidate') {
        await mkdir(fixture.candidateDirectory);
        expected = /candidate directory must not already exist/;
      } else if (kind === 'actual-pack') {
        await writeFile(fixture.actualPackPath, 'existing actual pack\n');
        expected = /actual pack JSON must not already exist/;
      } else if (kind === 'receipt') {
        await writeFile(fixture.candidateReceiptPath, 'existing receipt\n');
        expected = /candidate receipt must not already exist/;
      } else if (kind === 'symlink') {
        const target = resolve(fixture.workspace, 'candidate-target');
        await symlink(target, fixture.candidateDirectory, 'dir');
        expected = /candidate directory must not contain symbolic links/;
      } else {
        fixture.actualPackPath = resolve(fixture.candidateDirectory, 'actual-pack.json');
        expected = /candidate directory must not overlap actual pack JSON|actual pack JSON must not overlap candidate directory/;
      }
      await assert.rejects(runCandidatePack(fixture), (error) => {
        assert.match(error.stderr, expected);
        return true;
      }, kind);
      assert.equal(await fileExists(fixture.invocationLog), false);
    } finally {
      await cleanupCandidatePackFixture(fixture);
    }
  }
});

test('controlled candidate pack keeps unrelated outputs out of the claim ledger', async () => {
  const fixture = await createCandidatePackFixture('output-in-ledger');
  try {
    fixture.actualPackPath = resolve(dirname(fixture.claimPath), 'unrelated-output.json');
    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /actual pack JSON must not overlap the candidate pack claim ledger/);
      return true;
    });
    assert.equal(await fileExists(dirname(fixture.claimPath)), false);
    assert.equal(await fileExists(fixture.invocationLog), false);
    await assertCandidateOutputsAbsent(fixture);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack rejects a substituted output parent after npm starts', async () => {
  const fixture = await createCandidatePackFixture('pack-parent-swap', {
    mode: 'substitute-receipt-parent',
    separateEvidenceParent: true,
  });
  try {
    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /output parent identity changed/);
      return true;
    });
    assert.equal(await readFile(resolve(dirname(fixture.candidateReceiptPath), 'sentinel'), 'utf8'), 'replacement\n');
    await assertCandidateOutputsAbsent(fixture);
    assert.equal(await fileExists(fixture.claimMarkerPath), true);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack rolls back its outputs without replacing a late receipt', async () => {
  const fixture = await createCandidatePackFixture('late-receipt', { mode: 'late-receipt' });
  try {
    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /exclusive .*promotion failed/);
      return true;
    });
    assert.equal(await readFile(fixture.candidateReceiptPath, 'utf8'), 'independent receipt\n');
    assert.equal(await fileExists(fixture.candidateDirectory), false);
    assert.equal(await fileExists(fixture.actualPackPath), false);
    assert.equal(await fileExists(fixture.claimMarkerPath), true);
    assert.equal(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')).invocations, 1);
    assert.deepEqual((await readdir(fixture.workspace)).filter((entry) => entry.startsWith('.candidate')), []);
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('controlled candidate pack rejects toolchain drift before pack', async () => {
  for (const kind of ['node-version', 'node-bytes', 'npm-bytes', 'missing-legacy-field']) {
    const fixture = await createCandidatePackFixture(`toolchain-${kind}`);
    try {
      const toolchain = JSON.parse(await readFile(fixture.toolchainPath, 'utf8'));
      if (kind === 'node-version') toolchain.toolchain.node = 'v0.0.0-drift';
      else if (kind === 'node-bytes') toolchain.exact.node.sha256 = '0'.repeat(64);
      else if (kind === 'npm-bytes') toolchain.exact.npmCli.sha256 = '0'.repeat(64);
      else delete toolchain.toolchain.wasmTools;
      await writeFile(fixture.toolchainPath, `${JSON.stringify(toolchain, null, 2)}\n`);
      await assert.rejects(runCandidatePack(fixture), (error) => {
        assert.match(error.stderr, /pinned (Node|npm)( version| CLI identity| identity)? mismatch|toolchain identity is missing/);
        return true;
      }, kind);
      assert.equal(await fileExists(fixture.invocationLog), false);
      await assertCandidateOutputsAbsent(fixture);
    } finally {
      await cleanupCandidatePackFixture(fixture);
    }
  }
});

test('controlled candidate pack permits only one concurrent real pack invocation', async () => {
  const fixture = await createCandidatePackFixture('concurrent', { delayMilliseconds: 300 });
  let first;
  try {
    first = runCandidatePack(fixture);
    await waitForFile(fixture.invocationLog);
    await assert.rejects(runCandidatePack(fixture), (error) => {
      assert.match(error.stderr, /candidate pack invocation is already in progress/);
      return true;
    });
    await first;
    assert.equal(JSON.parse(await readFile(fixture.invocationCountPath, 'utf8')).successfulPacks, 1);
    assert.deepEqual(await readdir(fixture.candidateDirectory), [fixture.filename]);
  } finally {
    await first?.catch(() => {});
    await cleanupCandidatePackFixture(fixture);
  }
});

test('package inventory checker rejects omitted required assets and notices', async () => {
  const workspace = await createInventoryFixture('missing-required');
  try {
    const contract = JSON.parse(await readFile(workspace.contractPath, 'utf8'));
    contract.paths.push('NOTICE');
    await writeFile(workspace.contractPath, `${JSON.stringify(contract, null, 2)}\n`);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', workspace.packageRoot, '--contract', workspace.contractPath],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /packed inventory must remain exact/);
        return true;
      },
    );
  } finally {
    await rm(workspace.root, { recursive: true, force: true });
  }
});

test('package inventory checker rejects prohibited corpus oracle and research paths', async () => {
  for (const prohibitedPath of [
    'corpus/query.fa',
    'oracle/airr.raw.tsv',
    'rights-research/capture.json',
    'source-download/upstream.fa.gz',
  ]) {
    const workspace = await createInventoryFixture('prohibited-path');
    try {
      await mkdir(resolve(workspace.packageRoot, prohibitedPath, '..'), { recursive: true });
      await writeFile(resolve(workspace.packageRoot, prohibitedPath), 'must not be packed\n');
      const packageJsonPath = resolve(workspace.packageRoot, 'package.json');
      const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8'));
      packageJson.files.push(prohibitedPath);
      await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
      const contract = JSON.parse(await readFile(workspace.contractPath, 'utf8'));
      contract.paths.push(prohibitedPath);
      await writeFile(workspace.contractPath, `${JSON.stringify(contract, null, 2)}\n`);

      await assert.rejects(
        execFileAsync(
          process.execPath,
          [checker, '--package-root', workspace.packageRoot, '--contract', workspace.contractPath],
          { cwd: root },
        ),
        (error) => {
          assert.match(error.stderr, /prohibited controlled or research artifact|oracle or query leak/);
          return true;
        },
      );
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  }
});

test('package inventory checker rejects tarballs with entries outside package/', async () => {
  const workspace = await createInventoryFixture('unsafe-tar-entry');
  try {
    const packageDirectory = resolve(workspace.root, 'archive', 'package');
    const tarball = resolve(workspace.root, 'unsafe.tgz');
    await mkdir(packageDirectory, { recursive: true });
    await writeFile(resolve(packageDirectory, 'package.json'), await readFile(resolve(workspace.packageRoot, 'package.json')));
    await writeFile(resolve(packageDirectory, 'payload.txt'), await readFile(resolve(workspace.packageRoot, 'payload.txt')));
    await writeFile(resolve(workspace.root, 'archive', 'outside.txt'), 'outside package prefix\n');
    await execFileAsync('tar', ['-czf', tarball, '-C', resolve(workspace.root, 'archive'), 'package', 'outside.txt']);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          checker,
          '--package-root', workspace.packageRoot,
          '--contract', workspace.contractPath,
          '--tarball', tarball,
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /unsafe tarball entry/);
        return true;
      },
    );
  } finally {
    await rm(workspace.root, { recursive: true, force: true });
  }
});

test('package inventory checker rejects symlink entries before extraction', async () => {
  const workspace = await createInventoryFixture('unsafe-tar-symlink');
  try {
    const packageDirectory = resolve(workspace.root, 'archive', 'package');
    const tarball = resolve(workspace.root, 'unsafe-symlink.tgz');
    await mkdir(packageDirectory, { recursive: true });
    await writeFile(resolve(packageDirectory, 'package.json'), await readFile(resolve(workspace.packageRoot, 'package.json')));
    await writeFile(resolve(packageDirectory, 'payload.txt'), await readFile(resolve(workspace.packageRoot, 'payload.txt')));
    await symlink('/etc/passwd', resolve(packageDirectory, 'link'));
    await execFileAsync('tar', ['-czf', tarball, '-C', resolve(workspace.root, 'archive'), 'package']);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          checker,
          '--package-root', workspace.packageRoot,
          '--contract', workspace.contractPath,
          '--tarball', tarball,
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /unsafe tarball entry: package\/link/);
        return true;
      },
    );
  } finally {
    await rm(workspace.root, { recursive: true, force: true });
  }
});

test('package inventory checker accepts line-wrapped research and non-clinical notices', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-package-inventory-notices-');
  try {
    const packageRoot = resolve(workspace, 'package-root');
    const archiveRoot = resolve(workspace, 'archive', 'package');
    const contractPath = resolve(workspace, 'inventory.json');
    const tarball = resolve(workspace, 'candidate.tgz');
    const publicationStatus = 'APPROVED_FOR_PUBLIC_NPM';
    const packageJson = `${JSON.stringify({
      name: '@obenno/notice-fixture',
      version: '1.0.0',
      license: 'SEE LICENSE IN LICENSES.md',
      cdr3po: {
        researchOnly: true,
        useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
        publicationStatus,
      },
      files: ['LICENSES.md', 'NOTICE', 'README.md', 'references/manifest.json'],
    }, null, 2)}\n`;
    const files = {
      'package.json': packageJson,
      'README.md': 'For research use only. Not validated for clinical diagnosis or\ntreatment.\n',
      NOTICE: 'For research use only. Not validated for clinical diagnosis or treatment.\n',
      'LICENSES.md': 'This is a research-only project and is not validated for clinical diagnosis\nor treatment.\n',
      'references/manifest.json': `${JSON.stringify({
        schema: 'cdr3po.reference-manifest/1',
        package: { name: '@obenno/notice-fixture', version: '1.0.0' },
        packageVersion: '1.0.0',
        publication: { researchOnly: true, status: publicationStatus },
        notices: ['LICENSE', 'LICENSES.md', 'NOTICE', 'README.md'],
        packs: [],
      }, null, 2)}\n`,
    };
    const stagingHelper = 'console.log("staging-only helper");\n';
    for (const rootPath of [packageRoot, archiveRoot]) {
      await mkdir(resolve(rootPath, 'references'), { recursive: true });
      for (const [path, contents] of Object.entries(files)) {
        await writeFile(resolve(rootPath, path), contents);
      }
    }
    await writeFile(resolve(packageRoot, 'staging-helper.mjs'), stagingHelper);
    const paths = Object.keys(files).sort();
    await writeFile(
      contractPath,
      `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/notice-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus,
        },
        paths,
        stagingPaths: ['staging-helper.mjs'],
        controlledPaths: [],
        sha256: {
          ...Object.fromEntries(
            Object.entries(files).map(([path, contents]) => [path, sha256(Buffer.from(contents))]),
          ),
          'staging-helper.mjs': sha256(Buffer.from(stagingHelper)),
        },
      }, null, 2)}\n`,
    );
    await execFileAsync('tar', ['-czf', tarball, '-C', resolve(workspace, 'archive'), 'package']);

    await execFileAsync(
      process.execPath,
      [
        checker,
        '--package-root', packageRoot,
        '--contract', contractPath,
        '--tarball', tarball,
      ],
      { cwd: root },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging refuses source files that escape the declared source root', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-controlled-package-escape-');
  try {
    const sourceRoot = resolve(workspace, 'source');
    const assetsRoot = resolve(workspace, 'assets');
    const contractPath = resolve(workspace, 'inventory.json');
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(assetsRoot, { recursive: true });
    await writeFile(resolve(workspace, 'outside.txt'), 'outside source root\n');
    await writeFile(
      resolve(sourceRoot, 'package.json'),
      `${JSON.stringify({
        name: '@obenno/stage-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        cdr3po: {
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        files: [],
      }, null, 2)}\n`,
    );
    await writeFile(
      contractPath,
      `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/stage-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json', '../outside.txt'],
        controlledPaths: [],
        sha256: {},
      }, null, 2)}\n`,
    );

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', resolve(workspace, 'package-root'),
          '--receipt', resolve(workspace, 'receipt.json'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /unsafe inventory path/);
        return true;
      },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging refuses symlink escapes from either source root', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-controlled-package-symlink-');
  try {
    const sourceRoot = resolve(workspace, 'source');
    const assetsRoot = resolve(workspace, 'assets');
    const contractPath = resolve(workspace, 'inventory.json');
    const outside = resolve(workspace, 'outside.txt');
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(assetsRoot, { recursive: true });
    const outsideBytes = Buffer.from('outside declared source root\n');
    await writeFile(outside, outsideBytes);
    await symlink(outside, resolve(sourceRoot, 'payload.txt'));
    await writeFile(
      resolve(sourceRoot, 'package.json'),
      `${JSON.stringify({
        name: '@obenno/stage-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        cdr3po: {
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        files: ['payload.txt'],
      }, null, 2)}\n`,
    );
    await writeFile(
      contractPath,
      `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/stage-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json', 'payload.txt'],
        controlledPaths: [],
        sha256: { 'payload.txt': sha256(outsideBytes) },
      }, null, 2)}\n`,
    );

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', resolve(workspace, 'package-root'),
          '--receipt', resolve(workspace, 'receipt.json'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /escapes source root|must not contain symbolic links/);
        return true;
      },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging requires every staging-only helper to be digest-pinned', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-controlled-package-helper-');
  try {
    const sourceRoot = resolve(workspace, 'source');
    const assetsRoot = resolve(workspace, 'assets');
    const contractPath = resolve(workspace, 'inventory.json');
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(assetsRoot, { recursive: true });
    await writeFile(resolve(sourceRoot, 'helper.mjs'), 'console.log("helper");\n');
    await writeFile(
      resolve(sourceRoot, 'package.json'),
      `${JSON.stringify({
        name: '@obenno/stage-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        cdr3po: {
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        files: [],
      }, null, 2)}\n`,
    );
    await writeFile(
      contractPath,
      `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/stage-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json'],
        stagingPaths: ['helper.mjs'],
        controlledPaths: [],
        sha256: {},
      }, null, 2)}\n`,
    );

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', resolve(workspace, 'package-root'),
          '--receipt', resolve(workspace, 'receipt.json'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /staging path has no approved SHA-256/);
        return true;
      },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging refuses an output that overlaps controlled assets', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-controlled-package-output-overlap-');
  try {
    const sourceRoot = resolve(workspace, 'source');
    const assetsRoot = resolve(workspace, 'assets');
    const contractPath = resolve(workspace, 'inventory.json');
    const sentinel = resolve(assetsRoot, 'sentinel.txt');
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(assetsRoot, { recursive: true });
    await writeFile(sentinel, 'controlled asset sentinel\n');
    const packageJson = `${JSON.stringify({
      name: '@obenno/stage-fixture',
      version: '1.0.0',
      license: 'SEE LICENSE IN LICENSES.md',
      cdr3po: {
        researchOnly: true,
        useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
        publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
      },
      files: [],
    }, null, 2)}\n`;
    await writeFile(resolve(sourceRoot, 'package.json'), packageJson);
    await writeFile(
      contractPath,
      `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/stage-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json'],
        controlledPaths: [],
        sha256: { 'package.json': sha256(Buffer.from(packageJson)) },
      }, null, 2)}\n`,
    );

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', assetsRoot,
          '--receipt', resolve(workspace, 'receipt.json'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(
          error.stderr,
          /staged package output must not overlap controlled assets root|staged package output must not contain symbolic links/,
        );
        return true;
      },
    );
    assert.equal(await readFile(sentinel, 'utf8'), 'controlled asset sentinel\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging refuses an output that contains its inventory contract', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-controlled-package-contract-overlap-');
  try {
    const sourceRoot = resolve(workspace, 'source');
    const assetsRoot = resolve(workspace, 'assets');
    const output = resolve(workspace, 'package-root');
    const contractPath = resolve(output, 'inventory.json');
    const receipt = resolve(workspace, 'receipt.json');
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(assetsRoot, { recursive: true });
    await mkdir(output, { recursive: true });
    const packageJson = `${JSON.stringify({
      name: '@obenno/stage-fixture',
      version: '1.0.0',
      license: 'SEE LICENSE IN LICENSES.md',
      cdr3po: {
        researchOnly: true,
        useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
        publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
      },
      files: [],
    }, null, 2)}\n`;
    await writeFile(resolve(sourceRoot, 'package.json'), packageJson);
    const contractBytes = `${JSON.stringify({
      schema: 'cdr3po.package-inventory/1',
      package: {
        name: '@obenno/stage-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        researchOnly: true,
        useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
        publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
      },
      paths: ['package.json'],
      controlledPaths: [],
      sha256: { 'package.json': sha256(Buffer.from(packageJson)) },
    }, null, 2)}\n`;
    await writeFile(contractPath, contractBytes);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', output,
          '--receipt', receipt,
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /staged package output must not overlap inventory contract/);
        return true;
      },
    );
    assert.equal(await readFile(contractPath, 'utf8'), contractBytes);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging refuses canonical output overlap through a symlinked parent', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-controlled-package-canonical-output-');
  try {
    const sourceRoot = resolve(workspace, 'source');
    const assetsRoot = resolve(workspace, 'assets');
    const alias = resolve(workspace, 'alias');
    const contractPath = resolve(workspace, 'inventory.json');
    const sentinel = resolve(assetsRoot, 'sentinel.txt');
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(assetsRoot, { recursive: true });
    await symlink(workspace, alias, 'dir');
    await writeFile(sentinel, 'controlled asset sentinel\n');
    const packageJson = `${JSON.stringify({
      name: '@obenno/stage-fixture',
      version: '1.0.0',
      license: 'SEE LICENSE IN LICENSES.md',
      cdr3po: {
        researchOnly: true,
        useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
        publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
      },
      files: [],
    }, null, 2)}\n`;
    await writeFile(resolve(sourceRoot, 'package.json'), packageJson);
    await writeFile(
      contractPath,
      `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/stage-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json'],
        controlledPaths: [],
        sha256: { 'package.json': sha256(Buffer.from(packageJson)) },
      }, null, 2)}\n`,
    );

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', resolve(alias, 'assets'),
          '--receipt', resolve(workspace, 'receipt.json'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(
          error.stderr,
          /staged package output must not overlap controlled assets root|staged package output must not contain symbolic links/,
        );
        return true;
      },
    );
    assert.equal(await readFile(sentinel, 'utf8'), 'controlled asset sentinel\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging refuses to place its receipt inside the package root', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-controlled-package-receipt-overlap-');
  try {
    const sourceRoot = resolve(workspace, 'source');
    const assetsRoot = resolve(workspace, 'assets');
    const output = resolve(workspace, 'package-root');
    const contractPath = resolve(workspace, 'inventory.json');
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(assetsRoot, { recursive: true });
    const packageJson = `${JSON.stringify({
      name: '@obenno/stage-fixture',
      version: '1.0.0',
      license: 'SEE LICENSE IN LICENSES.md',
      cdr3po: {
        researchOnly: true,
        useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
        publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
      },
      files: [],
    }, null, 2)}\n`;
    await writeFile(resolve(sourceRoot, 'package.json'), packageJson);
    await writeFile(
      contractPath,
      `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/stage-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json'],
        controlledPaths: [],
        sha256: { 'package.json': sha256(Buffer.from(packageJson)) },
      }, null, 2)}\n`,
    );

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', output,
          '--receipt', resolve(output, 'receipt.json'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(
          error.stderr,
          /staging receipt must remain disjoint from staged package output|staging receipt must not contain symbolic links/,
        );
        return true;
      },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging refuses a canonical in-package receipt through a symlinked parent', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-controlled-package-canonical-receipt-');
  try {
    const sourceRoot = resolve(workspace, 'source');
    const assetsRoot = resolve(workspace, 'assets');
    const output = resolve(workspace, 'package-root');
    const alias = resolve(workspace, 'alias');
    const contractPath = resolve(workspace, 'inventory.json');
    const sentinel = resolve(output, 'sentinel.txt');
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(assetsRoot, { recursive: true });
    await mkdir(output, { recursive: true });
    await symlink(workspace, alias, 'dir');
    await writeFile(sentinel, 'package output sentinel\n');
    const packageJson = `${JSON.stringify({
      name: '@obenno/stage-fixture',
      version: '1.0.0',
      license: 'SEE LICENSE IN LICENSES.md',
      cdr3po: {
        researchOnly: true,
        useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
        publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
      },
      files: [],
    }, null, 2)}\n`;
    await writeFile(resolve(sourceRoot, 'package.json'), packageJson);
    await writeFile(
      contractPath,
      `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/stage-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json'],
        controlledPaths: [],
        sha256: { 'package.json': sha256(Buffer.from(packageJson)) },
      }, null, 2)}\n`,
    );

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          stageControlledPackage,
          '--source-root', sourceRoot,
          '--assets-root', assetsRoot,
          '--contract', contractPath,
          '--output', output,
          '--receipt', resolve(alias, 'package-root', 'receipt.json'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(
          error.stderr,
          /staging receipt must remain disjoint from staged package output|staging receipt must not contain symbolic links/,
        );
        return true;
      },
    );
    assert.equal(await readFile(sentinel, 'utf8'), 'package output sentinel\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging protects source, assets, contract, and output from its receipt', async () => {
  for (const protectedPath of ['source', 'assets', 'contract', 'output']) {
    const workspace = await mkdtemp(`/data/tmp/opencode/cdr3po-controlled-package-receipt-${protectedPath}-`);
    try {
      const sourceRoot = resolve(workspace, 'source');
      const assetsRoot = resolve(workspace, 'assets');
      const contractPath = resolve(workspace, 'inventory.json');
      const alias = resolve(workspace, 'alias');
      let output = resolve(workspace, 'package-root');
      let receipt = resolve(workspace, 'receipt.json');
      await mkdir(sourceRoot, { recursive: true });
      await mkdir(assetsRoot, { recursive: true });
      await symlink(workspace, alias, 'dir');
      const packageJson = `${JSON.stringify({
        name: '@obenno/stage-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        cdr3po: {
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        files: [],
      }, null, 2)}\n`;
      const assetSentinel = 'controlled asset sentinel\n';
      const contractBytes = `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/stage-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json'],
        controlledPaths: [],
        sha256: { 'package.json': sha256(Buffer.from(packageJson)) },
      }, null, 2)}\n`;
      await writeFile(resolve(sourceRoot, 'package.json'), packageJson);
      await writeFile(resolve(assetsRoot, 'sentinel.txt'), assetSentinel);
      await writeFile(contractPath, contractBytes);

      let expectedMessage;
      let sentinelPath;
      let sentinelBytes;
      if (protectedPath === 'source') {
        receipt = resolve(alias, 'source', 'package.json');
        expectedMessage = /staging receipt must not overlap source root/;
        sentinelPath = resolve(sourceRoot, 'package.json');
        sentinelBytes = packageJson;
      } else if (protectedPath === 'assets') {
        receipt = resolve(alias, 'assets', 'sentinel.txt');
        expectedMessage = /staging receipt must not overlap controlled assets root/;
        sentinelPath = resolve(assetsRoot, 'sentinel.txt');
        sentinelBytes = assetSentinel;
      } else if (protectedPath === 'contract') {
        receipt = resolve(alias, 'inventory.json');
        expectedMessage = /staging receipt must not overlap inventory contract/;
        sentinelPath = contractPath;
        sentinelBytes = contractBytes;
      } else {
        const receiptRoot = resolve(workspace, 'evidence');
        output = resolve(receiptRoot, 'package-root');
        receipt = resolve(alias, 'evidence');
        await mkdir(receiptRoot, { recursive: true });
        sentinelPath = resolve(receiptRoot, 'sentinel.txt');
        sentinelBytes = 'receipt-root sentinel\n';
        await writeFile(sentinelPath, sentinelBytes);
        expectedMessage = /staging receipt must remain disjoint from staged package output/;
      }

      await assert.rejects(
        execFileAsync(
          process.execPath,
          [
            stageControlledPackage,
            '--source-root', sourceRoot,
            '--assets-root', assetsRoot,
            '--contract', contractPath,
            '--output', output,
            '--receipt', receipt,
          ],
          { cwd: root },
        ),
        (error) => {
          assert.match(error.stderr, new RegExp(`${expectedMessage.source}|staging receipt must not contain symbolic links`));
          return true;
        },
        protectedPath,
      );
      assert.equal(await readFile(sentinelPath, 'utf8'), sentinelBytes);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

test('controlled package staging protects every input from its derived staging cleanup', async () => {
  for (const protectedPath of ['output', 'source', 'assets', 'contract', 'receipt']) {
    const workspace = await mkdtemp(`/data/tmp/opencode/cdr3po-controlled-package-derived-${protectedPath}-`);
    try {
      const output = resolve(workspace, 'package-root');
      const staging = resolve(dirname(output), `.${basename(output)}.staging-${FIXED_CHILD_PID}`);
      const fixedPidHook = resolve(workspace, 'fixed-pid.mjs');
      let sourceRoot = resolve(workspace, 'source');
      let assetsRoot = resolve(workspace, 'assets');
      let contractPath = resolve(workspace, 'inventory.json');
      let receipt = resolve(workspace, 'receipt.json');
      if (protectedPath === 'source') sourceRoot = resolve(staging, 'source');
      if (protectedPath === 'assets') assetsRoot = resolve(staging, 'assets');
      if (protectedPath === 'contract') contractPath = resolve(staging, 'inventory.json');
      if (protectedPath === 'receipt') receipt = resolve(staging, 'receipt.json');

      await mkdir(staging, { recursive: true });
      await mkdir(sourceRoot, { recursive: true });
      await mkdir(assetsRoot, { recursive: true });
      const sentinel = resolve(staging, 'sentinel.txt');
      await writeFile(sentinel, `${protectedPath} sentinel\n`);
      const packageJson = `${JSON.stringify({
        name: '@obenno/stage-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        cdr3po: {
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        files: [],
      }, null, 2)}\n`;
      await writeFile(resolve(sourceRoot, 'package.json'), packageJson);
      await mkdir(dirname(contractPath), { recursive: true });
      await writeFile(
        contractPath,
        `${JSON.stringify({
          schema: 'cdr3po.package-inventory/1',
          package: {
            name: '@obenno/stage-fixture',
            version: '1.0.0',
            license: 'SEE LICENSE IN LICENSES.md',
            researchOnly: true,
            useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
            publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
          },
          paths: ['package.json'],
          controlledPaths: [],
          sha256: { 'package.json': sha256(Buffer.from(packageJson)) },
        }, null, 2)}\n`,
      );
      await writeFile(
        fixedPidHook,
        `Object.defineProperty(process, 'pid', { value: ${FIXED_CHILD_PID} });\n`,
      );
      if (protectedPath === 'output') await symlink(staging, output, 'dir');

      await assert.rejects(
        execFileAsync(
          process.execPath,
          [
            '--import', pathToFileURL(fixedPidHook).href,
            stageControlledPackage,
            '--source-root', sourceRoot,
            '--assets-root', assetsRoot,
            '--contract', contractPath,
            '--output', output,
            '--receipt', receipt,
          ],
          { cwd: root },
        ),
        (error) => {
          assert.match(
            error.stderr,
            /temporary staging must not overlap|staged package output must not contain symbolic links/,
          );
          return true;
        },
        protectedPath,
      );
      assert.equal(await readFile(sentinel, 'utf8'), `${protectedPath} sentinel\n`);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

test('exact-profile smoke refuses a workspace that overlaps the staged package', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-exact-smoke-overlap-');
  try {
    const packageRoot = resolve(workspace, 'package');
    const queryRoot = resolve(workspace, 'queries');
    const sentinel = resolve(packageRoot, 'sentinel.txt');
    await mkdir(resolve(packageRoot, 'npm/dist'), { recursive: true });
    await mkdir(queryRoot, { recursive: true });
    await writeFile(
      resolve(packageRoot, 'npm/dist/direct.js'),
      'export async function createDirectAnnotator() { throw new Error("must not initialize"); }\n',
    );
    await writeFile(sentinel, 'staged package sentinel\n');

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [smokeExactProfiles, packageRoot, queryRoot, packageRoot],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /smoke workspace must not overlap package root|smoke workspace must not contain symbolic links/);
        return true;
      },
    );
    assert.equal(await readFile(sentinel, 'utf8'), 'staged package sentinel\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('exact-profile smoke refuses canonical package overlap through a symlinked parent', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-exact-smoke-canonical-overlap-');
  try {
    const packageRoot = resolve(workspace, 'package');
    const queryRoot = resolve(workspace, 'queries');
    const alias = resolve(workspace, 'alias');
    const sentinel = resolve(packageRoot, 'sentinel.txt');
    await mkdir(resolve(packageRoot, 'npm/dist'), { recursive: true });
    await mkdir(queryRoot, { recursive: true });
    await symlink(workspace, alias, 'dir');
    await writeFile(resolve(packageRoot, 'npm/dist/direct.js'), 'export async function createDirectAnnotator() {}\n');
    await writeFile(resolve(packageRoot, 'npm/dist/worker.js'), 'export async function createWorkerAnnotator() {}\n');
    await writeFile(sentinel, 'staged package sentinel\n');

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [smokeExactProfiles, packageRoot, queryRoot, resolve(alias, 'package')],
        { cwd: root },
      ),
      (error) => {
        assert.match(
          error.stderr,
          /smoke workspace must not overlap package root|smoke workspace must not contain symbolic links/,
        );
        return true;
      },
    );
    assert.equal(await readFile(sentinel, 'utf8'), 'staged package sentinel\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('packed-consumer smoke checks both installed and exported versions against the supplied acceptance', async () => {
  const fixture = await mkdtemp('/data/tmp/opencode/cdr3po-packed-version-');
  try {
    const tarball = resolve(fixture, 'candidate.tgz');
    const version = '2.3.4';
    const pkg = {
      name: '@axonflux/cdr3po-wasm', version, type: 'module',
      exports: { '.': './index.js', './direct': './direct.js' },
    };
    // Stop at the first adapter import so this inventory test needs no WASM build.
    const pack = exported => writeFile(tarball, createPackageTarball([
      { path: 'package.json', bytes: Buffer.from(JSON.stringify(pkg)) },
      { path: 'index.js', bytes: Buffer.from(`
        export const PACKAGE_NAME = '@axonflux/cdr3po-wasm', VERSION = '${exported}';
        export const COMPATIBILITY_PROFILES = [1, 2], REFERENCE_PACKS = [1, 2];`) },
      { path: 'direct.js', bytes: Buffer.from('throw new Error("reached adapter smoke")') },
    ]));
    const smoke = (...args) => execFileAsync(process.execPath,
      [smokePackedConsumer, 'npm', tarball, resolve(fixture, 'consumer'), ...args], { cwd: root });
    await pack(version);
    await assert.rejects(smoke('--expected-version', version), /reached adapter smoke/u);
    await assert.rejects(smoke('--expected-version', '2.3.5'), /installed package version mismatch/u);
    await pack('2.3.5');
    await assert.rejects(smoke('--expected-version', version), /exported package version mismatch/u);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('packed-consumer smoke refuses a workspace that contains the candidate tarball', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-packed-smoke-overlap-');
  try {
    const tarball = resolve(workspace, 'candidate.tgz');
    await writeFile(tarball, 'candidate sentinel\n');

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [smokePackedConsumer, 'npm', tarball, workspace],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /consumer workspace must not overlap tarball|consumer workspace must not contain symbolic links/);
        return true;
      },
    );
    assert.equal(await readFile(tarball, 'utf8'), 'candidate sentinel\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('packed-consumer smoke refuses canonical tarball overlap through a symlinked parent', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-packed-smoke-canonical-overlap-');
  try {
    const protectedRoot = resolve(workspace, 'protected');
    const alias = resolve(workspace, 'alias');
    const tarball = resolve(protectedRoot, 'candidate.tgz');
    await mkdir(protectedRoot, { recursive: true });
    await symlink(workspace, alias, 'dir');
    await writeFile(tarball, 'candidate sentinel\n');

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [smokePackedConsumer, 'npm', tarball, resolve(alias, 'protected')],
        { cwd: root },
      ),
      (error) => {
        assert.match(
          error.stderr,
          /consumer workspace must not overlap tarball|consumer workspace must not contain symbolic links/,
        );
        return true;
      },
    );
    assert.equal(await readFile(tarball, 'utf8'), 'candidate sentinel\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled package staging rejects dangling receipt symlinks to protected or external targets', async () => {
  for (const targetKind of ['source', 'assets', 'output', 'external']) {
    const workspace = await mkdtemp(`/data/tmp/opencode/cdr3po-controlled-package-dangling-receipt-${targetKind}-`);
    try {
      const sourceRoot = resolve(workspace, 'source');
      const assetsRoot = resolve(workspace, 'assets');
      const output = resolve(workspace, 'package-root');
      const contractPath = resolve(workspace, 'inventory.json');
      const receipt = resolve(workspace, 'receipt-link.json');
      await mkdir(sourceRoot, { recursive: true });
      await mkdir(assetsRoot, { recursive: true });
      const packageJson = `${JSON.stringify({
        name: '@obenno/stage-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        cdr3po: {
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        files: [],
      }, null, 2)}\n`;
      const contractBytes = `${JSON.stringify({
        schema: 'cdr3po.package-inventory/1',
        package: {
          name: '@obenno/stage-fixture',
          version: '1.0.0',
          license: 'SEE LICENSE IN LICENSES.md',
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
        paths: ['package.json'],
        controlledPaths: [],
        sha256: { 'package.json': sha256(Buffer.from(packageJson)) },
      }, null, 2)}\n`;
      await writeFile(resolve(sourceRoot, 'package.json'), packageJson);
      await writeFile(contractPath, contractBytes);
      const target = targetKind === 'source'
        ? resolve(sourceRoot, 'receipt.json')
        : targetKind === 'assets'
          ? resolve(assetsRoot, 'receipt.json')
        : targetKind === 'output'
          ? resolve(output, 'receipt.json')
          : resolve('/data/tmp', `cdr3po-forbidden-receipt-${process.pid}-${Date.now()}.json`);
      await symlink(target, receipt, 'file');
      const expected = /staging receipt must not contain symbolic links|staging receipt must be under/;

      await assert.rejects(
        execFileAsync(
          process.execPath,
          [
            stageControlledPackage,
            '--source-root', sourceRoot,
            '--assets-root', assetsRoot,
            '--contract', contractPath,
            '--output', output,
            '--receipt', receipt,
          ],
          { cwd: root },
        ),
        (error) => {
          assert.match(error.stderr, expected);
          return true;
        },
        targetKind,
      );
      await assert.rejects(readFile(target), (error) => error?.code === 'ENOENT');
      assert.equal(await readFile(resolve(sourceRoot, 'package.json'), 'utf8'), packageJson);
      assert.equal(await readFile(contractPath, 'utf8'), contractBytes);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

test('package inventory checker rejects reports that overlap protected paths through dangling symlinks', async () => {
  for (const protectedPath of ['package', 'contract', 'tarball', 'external']) {
    const fixture = await createInventoryFixture(`report-${protectedPath}`);
    try {
      const report = resolve(fixture.root, 'report-link.json');
      const tarball = resolve(fixture.root, 'candidate.tgz');
      await writeFile(tarball, 'candidate sentinel\n');
      const target = protectedPath === 'package'
        ? resolve(fixture.packageRoot, 'report.json')
        : protectedPath === 'contract'
          ? fixture.contractPath
          : protectedPath === 'tarball'
            ? tarball
            : resolve('/data/tmp', `cdr3po-forbidden-report-${process.pid}-${Date.now()}.json`);
      if (protectedPath === 'contract' || protectedPath === 'tarball') await rm(target);
      await symlink(target, report, 'file');
      const expected = /inventory report must not contain symbolic links|inventory report must be under/;

      await assert.rejects(
        execFileAsync(
          process.execPath,
          [
            checker,
            '--package-root', fixture.packageRoot,
            '--contract', fixture.contractPath,
            '--report', report,
            ...(protectedPath === 'tarball' ? ['--tarball', tarball] : []),
          ],
          { cwd: root },
        ),
        (error) => {
          assert.match(error.stderr, expected);
          return true;
        },
        protectedPath,
      );
      if (protectedPath === 'package') {
        await assert.rejects(readFile(target), (error) => error?.code === 'ENOENT');
      }
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  }
});

test('package inventory checker protects every input from its workspace cleanup', async () => {
  for (const protectedPath of ['package', 'contract', 'report', 'tarball']) {
    const fixture = await createInventoryFixture(`workspace-${protectedPath}`);
    try {
      const tarball = resolve(fixture.root, 'candidate.tgz');
      const inventoryWorkspace = resolve(fixture.root, 'inventory-workspace');
      let packageRoot = fixture.packageRoot;
      let contractPath = fixture.contractPath;
      let report = resolve(fixture.root, 'report.json');
      let candidate = tarball;
      await mkdir(inventoryWorkspace, { recursive: true });
      const sentinel = resolve(inventoryWorkspace, 'sentinel.txt');
      await writeFile(sentinel, `${protectedPath} sentinel\n`);
      if (protectedPath === 'package') packageRoot = inventoryWorkspace;
      if (protectedPath === 'contract') contractPath = resolve(inventoryWorkspace, 'inventory.json');
      if (protectedPath === 'report') report = resolve(inventoryWorkspace, 'report.json');
      if (protectedPath === 'tarball') candidate = inventoryWorkspace;

      await assert.rejects(
        execFileAsync(
          process.execPath,
          [
            checker,
            '--package-root', packageRoot,
            '--contract', contractPath,
            '--report', report,
            '--tarball', candidate,
            '--workspace', inventoryWorkspace,
          ],
          { cwd: root },
        ),
        (error) => {
          assert.match(error.stderr, /inventory workspace must not overlap/);
          return true;
        },
        protectedPath,
      );
      assert.equal(await readFile(sentinel, 'utf8'), `${protectedPath} sentinel\n`);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  }
});

test('destructive package workspaces reject existing and dangling symlink leaves', async () => {
  for (const operation of ['stage-output', 'stage-staging', 'inventory-workspace', 'exact-workspace', 'consumer-workspace']) {
    for (const targetState of ['existing', 'dangling']) {
      const workspace = await mkdtemp(`/data/tmp/opencode/cdr3po-destructive-leaf-${operation}-${targetState}-`);
      try {
        const target = resolve(workspace, 'target');
        if (targetState === 'existing') {
          await mkdir(target, { recursive: true });
          await writeFile(resolve(target, 'sentinel.txt'), `${operation} target sentinel\n`);
        }
        let mutationPath;
        let command;
        let expected;

        if (operation === 'stage-output' || operation === 'stage-staging') {
          const sourceRoot = resolve(workspace, 'source');
          const assetsRoot = resolve(workspace, 'assets');
          const output = resolve(workspace, 'package-root');
          const staging = resolve(dirname(output), `.${basename(output)}.staging-${FIXED_CHILD_PID}`);
          const contractPath = resolve(workspace, 'inventory.json');
          const fixedPidHook = resolve(workspace, 'fixed-pid.mjs');
          await mkdir(sourceRoot, { recursive: true });
          await mkdir(assetsRoot, { recursive: true });
          const packageJson = `${JSON.stringify({
            name: '@obenno/stage-fixture',
            version: '1.0.0',
            license: 'SEE LICENSE IN LICENSES.md',
            cdr3po: {
              researchOnly: true,
              useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
              publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
            },
            files: [],
          }, null, 2)}\n`;
          await writeFile(resolve(sourceRoot, 'package.json'), packageJson);
          await writeFile(
            contractPath,
            `${JSON.stringify({
              schema: 'cdr3po.package-inventory/1',
              package: {
                name: '@obenno/stage-fixture',
                version: '1.0.0',
                license: 'SEE LICENSE IN LICENSES.md',
                researchOnly: true,
                useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
                publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
              },
              paths: ['package.json'],
              controlledPaths: [],
              sha256: { 'package.json': sha256(Buffer.from(packageJson)) },
            }, null, 2)}\n`,
          );
          await writeFile(fixedPidHook, `Object.defineProperty(process, 'pid', { value: ${FIXED_CHILD_PID} });\n`);
          mutationPath = operation === 'stage-output' ? output : staging;
          await symlink(target, mutationPath, 'dir');
          command = [
            '--import', pathToFileURL(fixedPidHook).href,
            stageControlledPackage,
            '--source-root', sourceRoot,
            '--assets-root', assetsRoot,
            '--contract', contractPath,
            '--output', output,
            '--receipt', resolve(workspace, 'receipt.json'),
          ];
          expected = /must not contain symbolic links/;
        } else if (operation === 'inventory-workspace') {
          const fixture = await createInventoryFixture(`leaf-${targetState}`);
          try {
            const tarball = resolve(fixture.root, 'candidate.tgz');
            mutationPath = resolve(fixture.root, 'inventory-workspace-link');
            await writeFile(tarball, 'candidate sentinel\n');
            await symlink(target, mutationPath, 'dir');
            command = [
              checker,
              '--package-root', fixture.packageRoot,
              '--contract', fixture.contractPath,
              '--tarball', tarball,
              '--workspace', mutationPath,
            ];
            expected = /inventory workspace must not contain symbolic links/;
            await assert.rejects(
              execFileAsync(process.execPath, command, { cwd: root }),
              (error) => {
                assert.match(error.stderr, expected);
                return true;
              },
            );
          } finally {
            await rm(fixture.root, { recursive: true, force: true });
          }
          continue;
        } else if (operation === 'exact-workspace') {
          const packageRoot = resolve(workspace, 'package');
          const queryRoot = resolve(workspace, 'queries');
          mutationPath = resolve(workspace, 'exact-workspace');
          await mkdir(packageRoot, { recursive: true });
          await mkdir(queryRoot, { recursive: true });
          await symlink(target, mutationPath, 'dir');
          command = [smokeExactProfiles, packageRoot, queryRoot, mutationPath];
          expected = /smoke workspace must not contain symbolic links/;
        } else {
          const tarball = resolve(workspace, 'candidate.tgz');
          mutationPath = resolve(workspace, 'consumer-workspace');
          await writeFile(tarball, 'candidate sentinel\n');
          await symlink(target, mutationPath, 'dir');
          command = [smokePackedConsumer, 'npm', tarball, mutationPath];
          expected = /consumer workspace must not contain symbolic links/;
        }

        await assert.rejects(
          execFileAsync(process.execPath, command, { cwd: root }),
          (error) => {
            assert.match(error.stderr, expected);
            return true;
          },
          `${operation}-${targetState}`,
        );
        assert.equal((await lstat(mutationPath)).isSymbolicLink(), true);
        if (targetState === 'existing') {
          assert.equal(await readFile(resolve(target, 'sentinel.txt'), 'utf8'), `${operation} target sentinel\n`);
        } else {
          await assert.rejects(lstat(target), (error) => error?.code === 'ENOENT');
        }
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    }
  }
});

test('browser smoke rejects uncontrolled and symlinked Chrome profiles before spawn', async () => {
  for (const pathKind of ['existing-leaf', 'dangling-leaf', 'parent', 'external']) {
    const workspace = await mkdtemp(`/data/tmp/opencode/cdr3po-browser-profile-${pathKind}-`);
    const external = resolve('/data/tmp', `cdr3po-browser-profile-${process.pid}-${Date.now()}`);
    try {
      const target = resolve(workspace, 'target');
      let profile;
      if (pathKind === 'external') {
        profile = external;
      } else if (pathKind === 'parent') {
        await mkdir(target, { recursive: true });
        const alias = resolve(workspace, 'alias');
        await symlink(target, alias, 'dir');
        profile = resolve(alias, 'profile');
      } else {
        profile = resolve(workspace, 'profile');
        if (pathKind === 'existing-leaf') {
          await mkdir(target, { recursive: true });
          await writeFile(resolve(target, 'sentinel.txt'), 'Chrome profile sentinel\n');
        }
        await symlink(target, profile, 'dir');
      }

      await assert.rejects(
        execFileAsync(
          process.execPath,
          [workerBrowserSmoke, resolve(root, 'npm/dist'), resolve(root, 'tests/fixtures/trust4_port_toy.fa')],
          {
            cwd: root,
            env: {
              ...process.env,
              CDR3PO_CHROME_PROFILE: profile,
              CHROME_PATH: '/definitely/missing/google-chrome',
            },
          },
        ),
        (error) => {
          assert.match(
            error.stderr,
            pathKind === 'external'
              ? /Chrome profile must be under \/data\/tmp\/opencode/
              : /Chrome profile must not contain symbolic links/,
          );
          return true;
        },
        pathKind,
      );
      if (pathKind === 'existing-leaf') {
        assert.equal(await readFile(resolve(target, 'sentinel.txt'), 'utf8'), 'Chrome profile sentinel\n');
      } else if (pathKind === 'dangling-leaf' || pathKind === 'parent') {
        await assert.rejects(lstat(resolve(target, 'profile')), (error) => error?.code === 'ENOENT');
      } else {
        await assert.rejects(lstat(external), (error) => error?.code === 'ENOENT');
      }
    } finally {
      await rm(external, { recursive: true, force: true });
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

test('browser smoke does not hang when Chrome already exited before cleanup', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-browser-exited-child-');
  try {
    const packageRoot = resolve(workspace, 'package');
    const fixture = resolve(workspace, 'fixture.fa');
    const chrome = resolve(workspace, 'fake-chrome');
    const profile = resolve(workspace, 'profile');
    await mkdir(resolve(packageRoot, 'npm/dist'), { recursive: true });
    await writeFile(resolve(packageRoot, 'npm/dist/worker.js'), 'export {};\n');
    await writeFile(fixture, '>fixture\nATGC\n');
    await writeFile(
      chrome,
      `#!/bin/sh
for argument in "$@"; do
  case "$argument" in
    --user-data-dir=*) profile="\${argument#*=}" ;;
  esac
done
mkdir -p "$profile"
printf '1\\n' > "$profile/DevToolsActivePort"
exit 0
`,
    );
    await chmod(chrome, 0o700);

    const started = Date.now();
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [workerBrowserSmoke, packageRoot, fixture],
        {
          cwd: root,
          env: {
            ...process.env,
            CDR3PO_CHROME_PROFILE: profile,
            CHROME_PATH: chrome,
          },
          timeout: 3_000,
        },
      ),
      (error) => {
        assert.equal(error.killed, false);
        assert.match(error.stderr, /fetch failed|ECONNREFUSED/u);
        return true;
      },
    );
    assert.ok(Date.now() - started < 3_000, 'cleanup must observe an already-emitted child exit');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('package build rejects symlinked dist paths before cleanup or TypeScript', async () => {
  for (const pathKind of ['existing-leaf', 'dangling-leaf', 'existing-parent', 'dangling-parent']) {
    const workspace = await mkdtemp(`/data/tmp/opencode/cdr3po-build-dist-${pathKind}-`);
    try {
      const scripts = resolve(workspace, 'scripts');
      const npm = resolve(workspace, 'npm');
      const target = resolve(workspace, 'target');
      await mkdir(scripts, { recursive: true });
      await writeFile(resolve(scripts, 'build-package.mjs'), await readFile(buildPackage));
      await writeFile(resolve(workspace, 'package.json'), '{"version":"0.1.0"}\n');
      await writeFile(resolve(workspace, 'Cargo.toml'), '[package]\nversion = "0.1.0"\n');
      await writeFile(resolve(workspace, 'pixi.toml'), '[workspace]\nversion = "0.1.0"\n');
      const parentCase = pathKind.endsWith('parent');
      const existing = pathKind.startsWith('existing');
      if (existing) {
        await mkdir(target, { recursive: true });
        await writeFile(resolve(target, 'sentinel.txt'), 'package build sentinel\n');
      }
      let mutationPath;
      if (parentCase) {
        await symlink(target, npm, 'dir');
        mutationPath = npm;
      } else {
        await mkdir(npm, { recursive: true });
        mutationPath = resolve(npm, 'dist');
        await symlink(target, mutationPath, 'dir');
      }

      await assert.rejects(
        execFileAsync(process.execPath, [resolve(scripts, 'build-package.mjs')], { cwd: workspace }),
        (error) => {
          assert.match(error.stderr, /package dist must not contain symbolic links/);
          return true;
        },
        pathKind,
      );
      assert.equal((await lstat(mutationPath)).isSymbolicLink(), true);
      if (existing) {
        assert.equal(await readFile(resolve(target, 'sentinel.txt'), 'utf8'), 'package build sentinel\n');
      } else {
        await assert.rejects(lstat(target), (error) => error?.code === 'ENOENT');
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

test('package build preserves existing npm/dist when cdr3po.wasm is missing', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-build-missing-wasm-');
  try {
    const scripts = resolve(workspace, 'scripts');
    const dist = resolve(workspace, 'npm/dist');
    await mkdir(scripts, { recursive: true });
    await mkdir(dist, { recursive: true });
    await writeFile(resolve(scripts, 'build-package.mjs'), await readFile(buildPackage));
    await writeFile(resolve(workspace, 'package.json'), '{"version":"0.1.0"}\n');
    await writeFile(resolve(workspace, 'Cargo.toml'), '[package]\nversion = "0.1.0"\n');
    await writeFile(resolve(workspace, 'pixi.toml'), '[workspace]\nversion = "0.1.0"\n');
    await writeFile(resolve(dist, 'existing.js'), 'export const preserved = true;\n');

    await assert.rejects(
      execFileAsync(process.execPath, [resolve(scripts, 'build-package.mjs')], { cwd: workspace }),
      (error) => {
        assert.match(error.stderr, /compiled WebAssembly binary is missing/);
        return true;
      },
    );
    assert.equal(await readFile(resolve(dist, 'existing.js'), 'utf8'), 'export const preserved = true;\n');
    assert.deepEqual(await readdir(resolve(workspace, 'npm')), ['dist']);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('package build rejects symlinked cdr3po.wasm without modifying existing npm/dist', async () => {
  for (const targetKind of ['existing-target', 'dangling-target']) {
    const workspace = await mkdtemp(`/data/tmp/opencode/cdr3po-build-symlink-wasm-${targetKind}-`);
    try {
      const scripts = resolve(workspace, 'scripts');
      const dist = resolve(workspace, 'npm/dist');
      const wasmDir = resolve(workspace, 'target/wasm32-unknown-unknown/release');
      const wasmPath = resolve(wasmDir, 'cdr3po.wasm');
      const wasmTarget = resolve(workspace, 'external.wasm');
      await mkdir(scripts, { recursive: true });
      await mkdir(dist, { recursive: true });
      await mkdir(wasmDir, { recursive: true });
      await writeFile(resolve(scripts, 'build-package.mjs'), await readFile(buildPackage));
      await writeFile(resolve(workspace, 'package.json'), '{"version":"0.1.0"}\n');
      await writeFile(resolve(workspace, 'Cargo.toml'), '[package]\nversion = "0.1.0"\n');
      await writeFile(resolve(workspace, 'pixi.toml'), '[workspace]\nversion = "0.1.0"\n');
      await writeFile(resolve(dist, 'existing.js'), 'export const preserved = true;\n');
      if (targetKind === 'existing-target') {
        await writeFile(wasmTarget, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
      }
      await symlink(wasmTarget, wasmPath, 'file');

      await assert.rejects(
        execFileAsync(process.execPath, [resolve(scripts, 'build-package.mjs')], { cwd: workspace }),
        (error) => {
          assert.match(error.stderr, /compiled WebAssembly binary must be a regular file/u);
          return true;
        },
        targetKind,
      );
      assert.equal(await readFile(resolve(dist, 'existing.js'), 'utf8'), 'export const preserved = true;\n');
      assert.deepEqual(await readdir(resolve(workspace, 'npm')), ['dist']);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
  const buildSource = await readFile(buildPackage, 'utf8');
  assert.match(buildSource, /O_NOFOLLOW\s*\|\s*fsConstants\.O_NONBLOCK/u);
  assert.doesNotMatch(buildSource, /\bcopyFile\s*\(/u);
  assert.doesNotMatch(buildSource, /\bcp\s*\(/u);
});

test('package inventory checker verifies a tarball inside a 0555 sealed directory without mutating it', async () => {
  const fixture = await createInventoryFixture('sealed-tarball');
  const sealedDir = resolve(fixture.root, 'sealed-candidate');
  try {
    await mkdir(sealedDir, { mode: 0o755 });
    const packageJsonBytes = await readFile(resolve(fixture.packageRoot, 'package.json'));
    const payloadBytes = await readFile(resolve(fixture.packageRoot, 'payload.txt'));
    const tarballBytes = createPackageTarball([
      { path: 'package.json', bytes: packageJsonBytes },
      { path: 'payload.txt', bytes: payloadBytes },
    ]);
    const tarballPath = resolve(sealedDir, 'obenno-inventory-fixture-1.0.0.tgz');
    await writeFile(tarballPath, tarballBytes, { mode: 0o444 });
    await chmod(sealedDir, 0o555);

    const reportPath = resolve(fixture.root, 'reports/report.json');
    await execFileAsync(
      process.execPath,
      [
        checker,
        '--package-root', fixture.packageRoot,
        '--contract', fixture.contractPath,
        '--tarball', tarballPath,
        '--report', reportPath,
      ],
      { cwd: root },
    );
    assert.deepEqual(await readdir(sealedDir), ['obenno-inventory-fixture-1.0.0.tgz']);
    assert.equal((await stat(dirname(reportPath))).mode & 0o777, 0o700);
    assert.equal((await stat(reportPath)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(await readFile(reportPath, 'utf8')).schema, 'cdr3po.npm-pack-report/1');
  } finally {
    await chmod(sealedDir, 0o755).catch(() => {});
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('release workflow pins the version and archive recorded in the latest acceptance', async () => {
  const [workflow, gate, inventory] = await Promise.all([
    readFile(resolve(root, '.github/workflows/release.yml'), 'utf8'),
    readFile(resolve(root, 'docs/reference-publication-gate.md'), 'utf8'),
    readFile(resolve(root, 'qualification/reference-packs/axonflux-wasm-packed-inventory.json')),
  ]);
  const version = JSON.parse(inventory).package.version;
  const acceptance = gate.split('## Release acceptance\n')[1].split('\n### ')[1];
  assert.equal(acceptance.split('\n')[0], version);
  const digest = workflow.match(/^  ACCEPTED_TARBALL_SHA256: '([a-f0-9]{64})'$/mu)[1];
  assert.ok(workflow.includes(`ACCEPTED_VERSION: '${version}'`));
  const name = JSON.parse(inventory).package.name.slice(1).replace('/', '-');
  assert.ok(acceptance.split('\n').some(line => line.includes(`${name}-${version}.tgz`) && line.includes(digest)));
  const inventoryDigest = createHash('sha256').update(inventory).digest('hex');
  assert.ok(workflow.includes(`ACCEPTED_INVENTORY_SHA256: '${inventoryDigest}'`));
  assert.ok(acceptance.includes(inventoryDigest));
});

test('release smoke and publication pass npm the same explicit local tarball path', async () => {
  const workflow = await readFile(resolve(root, '.github/workflows/release.yml'), 'utf8');
  const output = workflow.match(/^      tarball_path: (.+)$/mu)?.[1];
  assert.equal(output, './release-artifact/${{ steps.pack.outputs.tarball_name }}',
    'npm treats a bare directory/filename as a GitHub repository');

  const smoke = workflow.split('\n  smoke-cross-os:\n')[1].split('\n  build-docs:\n')[0];
  const publish = workflow.split('\n  publish:\n')[1].split('\n  github-release:\n')[0];
  for (const job of [smoke, publish]) {
    assert.ok(job.includes('TARBALL: ${{ needs.build-and-verify.outputs.tarball_path }}'));
    assert.doesNotMatch(job, /^\s*TARBALL=/mu, 'do not override the verified job path');
  }
  assert.ok(smoke.includes('npm publish "$TARBALL" --dry-run --offline --ignore-scripts --access public'));
  assert.ok(publish.includes('"$ACCEPTED_TARBALL_SHA256  $TARBALL" | sha256sum -c -'));
  assert.ok(publish.includes('node scripts/npm-release.mjs publish'));
  assert.ok(workflow.includes('node scripts/npm-release.mjs rehearse'));
  assert.ok(workflow.includes('TARBALL_NAME="axonflux-cdr3po-wasm-${ACCEPTED_VERSION}.tgz"'));
  assert.ok(workflow.includes('cp "docs/release-notes/$TAG.md" release-notes.md'));
});

test('release requires the exact accepted tag for push and non-dry dispatch', async () => {
  const workflow = await readFile(resolve(root, '.github/workflows/release.yml'), 'utf8');
  const version = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')).version;
  // Execute just the local gates, never the release commands or Actions.
  const metadata = workflow.match(/VERSION="\$\(pixi run node --input-type=module -e '([\s\S]+?)'\)"/u)[1];
  const verify = (ref, event = 'workflow_dispatch', dry = 'false') =>
    execFileAsync(process.execPath, ['--input-type=module', '-e', metadata], {
      cwd: root,
      env: { ACCEPTED_VERSION: version, GITHUB_REF: ref, GITHUB_EVENT_NAME: event, DRY_RUN: dry },
    });
  const exact = `refs/tags/v${version}`;
  const invalid = [`refs/tags/V${version}`, 'refs/tags/V9.9.9', 'refs/tags/v9.9.9', `${exact}-rc`, 'refs/heads/main'];
  assert.equal((await verify('refs/heads/main', 'workflow_dispatch', 'true')).stdout, version);
  for (const event of ['workflow_dispatch', 'push']) {
    assert.equal((await verify(exact, event)).stdout, version);
    for (const ref of invalid) await assert.rejects(verify(ref, event), /release tag/u, `${event}: ${ref}`);
  }

  const publish = workflow.split('\n  publish:\n')[1];
  assert.match(publish, /if: .*workflow_dispatch.*inputs\.dry_run == false/u);
  const guard = publish.match(/steps:\n      - name: .*\n        run: \|\n((?:          .*\n)+)/u)[1];
  const check = ref => execFileAsync('/bin/bash', ['-ec', guard], {
    env: { PATH: '/nonexistent', ACCEPTED_VERSION: version, GITHUB_REF: ref },
  });
  await check(exact);
  for (const ref of invalid) await assert.rejects(check(ref), /release tag/u, ref);
});

test('release requires a stable bump over every published stable npm version', async () => {
  const { published } = await import('../scripts/npm-release.mjs');
  const name = '@axonflux/cdr3po';
  const prior = { name, versions: { '1.10.0': {}, '0.0.0-stage': {}, '1.9.9': {} } };
  const check = (version, metadata = prior) => published({ name, version, integrity: 'test' }, metadata);
  assert.equal(check('1.4.0', null), false);
  assert.equal(check('1.4.0', { name, versions: { '0.0.0-stage': {} } }), false);
  assert.equal(check('1.10.1'), false);
  assert.equal(check('2.0.0'), false);
  for (const version of ['1.10.0', '1.9.10', '1.11.0-beta', 'bad']) {
    assert.throws(() => check(version), undefined, version);
  }
  for (const response of [{}, { name, versions: [] }, { name, versions: {} }, { error: 'unavailable' }]) {
    assert.throws(() => check('2.0.0', response));
  }
});

test('docs validation and dry runs cannot deploy, and GitHub Release can retry independently of npm', async () => {
  const [docs, release] = await Promise.all(['docs', 'release'].map(name =>
    readFile(resolve(root, `.github/workflows/${name}.yml`), 'utf8')));
  assert.doesNotMatch(docs, /deploy-pages@|pages: write|id-token: write/u);
  assert.match(docs, /workflow_call:/u);
  assert.match(docs, /cache: npm\s+cache-dependency-path: website\/package-lock\.json/u);
  assert.match(docs, /if: inputs\.stage_pages\s+uses: actions\/upload-pages-artifact@/u);
  assert.match(docs, /artifact_name:\s+value: \$\{\{ jobs\.build\.outputs\.artifact_name \}\}/u);
  assert.match(release, /stage_pages: .*github\.event_name == 'push'.*workflow_dispatch.*inputs\.dry_run == false/u);
  assert.match(release, /publish:\n[^\n]*\n    needs: \[build-and-verify, smoke-cross-os, build-docs, build-native, smoke-native-npm\]/u);
  assert.match(release, /github-release:\n[^\n]*\n    needs: \[build-and-verify, build-native, publish\]/u);
  assert.doesNotMatch(release.split('\n  github-release:\n')[1], /npm publish/u);
  const deploy = release.split('\n  deploy-docs:\n')[1];
  assert.match(deploy, /needs: \[build-docs, publish, github-release\]/u);
  assert.match(deploy, /if: needs.publish.result == 'success' && needs.github-release.result == 'success'/u);
  assert.match(deploy, /artifact_name: \$\{\{ needs.build-docs.outputs.artifact_name \}\}/u);
});

test('a Pages retry requires the current npm version and latest GitHub Release to match the exact tag', async () => {
  const release = await readFile(resolve(root, '.github/workflows/release.yml'), 'utf8');
  const deploy = release.split('\n  deploy-docs:\n')[1];
  // A retry of a failed Pages job must never roll back a newer release.
  const guard = deploy.match(/run: \|\n((?:          .*\n)+)/u)[1];
  const verify = (ref, npmVersion, tag) => execFileAsync('/bin/bash', ['-ec', `
    npm() { [[ "$1" == view ]] || exit 1; echo "$NPM_VERSION"; }
    gh() { [[ "$1 $2" == 'release view' ]] || exit 1; echo "$RELEASE_TAG"; }
    ${guard}`], {
    env: { PATH: '/nonexistent', ACCEPTED_VERSION: '1.2.0', GITHUB_REF: ref,
      GITHUB_REPOSITORY: 'obenno/cdr3po', NPM_VERSION: npmVersion, RELEASE_TAG: tag },
  });
  const exact = 'refs/tags/v1.2.0';
  await verify(exact, '1.2.0', 'v1.2.0');
  await assert.rejects(verify('refs/heads/main', '1.2.0', 'v1.2.0'));
  await assert.rejects(verify('refs/tags/V1.2.0', '1.2.0', 'v1.2.0'));
  await assert.rejects(verify(exact, '1.2.1', 'v1.2.0'));
  await assert.rejects(verify(exact, '1.2.0', 'v1.2.1'));
});

test('the quick start output examples match current record provenance without per-query qualification', async () => {
  const { VERSION, COMPATIBILITY_PROFILES } = await import('../npm/src/metadata.ts');
  const docs = resolve(root, 'website/src/content/docs');
  const [reference, quickstart] = await Promise.all(['reference/output-format.md', 'getting-started/quickstart.mdx']
    .map(file => readFile(resolve(docs, file), 'utf8')));
  const examples = [...reference.matchAll(/^```json\n([\s\S]*?)\n```/gmu)].map(match => JSON.parse(match[1]));
  assert.deepEqual(examples.map(record => record.provenance.reference.kind), ['pack', 'custom']);
  const human = COMPATIBILITY_PROFILES.find(profile => profile.id === 'human-bcr');
  assert.ok(human);
  for (const { schema, result, provenance } of examples) {
    assert.equal(schema, 'cdr3po.annotation/3');
    assert.equal(provenance.schema, 'cdr3po.annotation-provenance/2');
    assert.ok(quickstart.includes(result.airr.sequence), 'Example query differs from quick start');
    assert.equal(provenance.cdr3poVersion, VERSION);
    const profile = provenance.reference.kind === 'pack' ? human : undefined;
    assert.deepEqual(provenance.compatibilityProfile, profile ? { id: profile.id, revision: profile.revision } : null);
    assert.equal(provenance.reference.packId, profile?.referencePack.id ?? null);
    assert.equal('qualification' in provenance, false);
    assert.equal('organism' in provenance, false);
    assert.equal('locus' in provenance, false);
    assert.match(provenance.reference.rawSha256, /^[0-9a-f]{64}$/u);
    assert.equal(provenance.algorithm.sourceBaselineVersion, 'v1.1.10');
    assert.equal(provenance.trust4Baseline?.version ?? null, profile ? 'v1.1.10' : null);
  }
});

test('site build keys local downloads by release and rejects stale install instructions', async t => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-docs-');
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const site = resolve(workspace, 'website');
  const dist = resolve(site, 'dist');
  const script = resolve(site, 'scripts/prepare-site.mjs');
  await mkdir(dirname(script), { recursive: true });
  await copyFile(resolve(root, 'website/scripts/prepare-site.mjs'), script);
  await writeFile(resolve(workspace, 'package.json'), JSON.stringify({ name: '@axonflux/cdr3po', version: '1.2.3' }));
  const prepare = (origin = '') => execFileAsync(process.execPath, [script], {
    cwd: site, env: { CDR3PO_DOCS_ORIGIN: origin },
  });
  const guide = '---\nversion: "1.2.3"\n---\nUse @axonflux/cdr3po@1.2.3.\n';
  for (const name of ['agents.md', 'agents/developer-integration.md', 'getting-started/installation.md']) {
    await mkdir(dirname(resolve(dist, name)), { recursive: true });
    await writeFile(resolve(dist, name), guide);
  }
  const example = '```text\n[Example](/cdr3po/agents.md)\n```';
  await writeFile(resolve(dist, 'llms.txt'), `[Agent](https://obenno.github.io/cdr3po/agents.md)\n${example}`);
  await writeFile(resolve(dist, 'index.html'), '<a href="/cdr3po/llms.txt">Docs</a>');
  await prepare();
  assert.equal(await readFile(resolve(dist, 'llms.txt'), 'utf8'),
    `[Agent](https://obenno.github.io/cdr3po/agents.md?v=1.2.3)\n${example}`);
  assert.equal(await readFile(resolve(dist, 'index.html'), 'utf8'), '<a href="/cdr3po/llms.txt?v=1.2.3">Docs</a>');
  const icon = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24">';
  await writeFile(resolve(dist, 'index.html'), `${icon}</svg><span>Run the native CLI</span>`);
  await assert.rejects(prepare(), /Empty Starlight icon in .*index.html/u);
  await writeFile(resolve(dist, 'index.html'), `${icon}<path d="M4 4l8 8-8 8"/></svg>`);
  const origin = 'http://localhost:4321';
  await writeFile(resolve(dist, 'llms.txt'), `[Agent](https://obenno.github.io/cdr3po/agents.md)\n${example}`);
  await prepare(origin);
  assert.equal(await readFile(resolve(dist, 'llms.txt'), 'utf8'),
    `[Agent](${origin}/cdr3po/agents.md?v=1.2.3)\n${example}`);
  for (const [name, notice] of [
    ['index.html', '<p>The packages are <strong>awaiting publication</strong>.</p>'],
    ['llms.txt', 'In the v1.2.3 preview, use a local checkout.'],
    ['agents.md', `${guide}The SDK is **not yet published**.`],
  ]) {
    const file = resolve(dist, name);
    const original = await readFile(file, 'utf8');
    await writeFile(file, notice);
    await assert.rejects(prepare(), /Remove prerelease copy/u);
    await writeFile(file, original);
  }
  await writeFile(resolve(dist, 'agents.md'), guide + 'Check release qualification and pending requests.\n');
  await prepare(origin);
  await writeFile(resolve(dist, 'agents.md'), guide + 'npm install @axonflux/cdr3po@1.2.30\n');
  await assert.rejects(prepare(), /Update the npm install pin in agents.md/u);
  await writeFile(resolve(dist, 'agents.md'), guide + 'Use GitHub tag v1.1.0.\n');
  await assert.rejects(prepare(), /Update the native release tag in agents.md/u);
});

test('sealed inventory rejects changed software even when the other files still match', async () => {
  const fixture = await createInventoryFixture('sealed-software-mismatch');
  try {
    const tarball = resolve(fixture.root, 'modified.tgz');
    const metadata = await readFile(resolve(fixture.packageRoot, 'package.json'));
    const payload = await readFile(resolve(fixture.packageRoot, 'payload.txt'));
    const changed = Buffer.from(payload);
    changed[0] ^= 1;
    await writeFile(tarball, createPackageTarball([
      { path: 'package.json', bytes: metadata },
      { path: 'payload.txt', bytes: changed },
    ]));
    await assert.rejects(execFileAsync(process.execPath, [checker,
      '--package-root', fixture.packageRoot, '--contract', fixture.contractPath, '--tarball', tarball,
    ], { cwd: root }), error => /payload\.txt.*SHA-256 mismatch/.test(error.stderr));
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('package inventory checker rejects unsafe contract.sha256 paths, unknown keys, and symlinks', async () => {
  const fixture = await createInventoryFixture('unsafe-sha256');
  try {
    const baseContract = JSON.parse(await readFile(fixture.contractPath, 'utf8'));
    const outsideFile = resolve(fixture.root, 'secret.txt');
    await writeFile(outsideFile, 'outside secret\n');
    const outsideDigest = sha256(Buffer.from('outside secret\n'));

    for (const [label, sha256Map, expected] of [
      ['traversal', { '../secret.txt': outsideDigest }, /unsafe inventory path/],
      ['absolute', { [outsideFile]: outsideDigest }, /unsafe inventory path/],
      ['backslash', { 'sub\\file.txt': outsideDigest }, /unsafe inventory path/],
      ['unknown-key', { 'unlisted.txt': outsideDigest }, /sha256 path absent from inventory/],
    ]) {
      const badContract = resolve(fixture.root, `bad-${label}.json`);
      await writeFile(badContract, JSON.stringify({ ...baseContract, sha256: sha256Map }));
      await assert.rejects(
        execFileAsync(
          process.execPath,
          [checker, '--package-root', fixture.packageRoot, '--contract', badContract],
          { cwd: root },
        ),
        (error) => {
          assert.match(error.stderr, expected);
          return true;
        },
        label,
      );
    }

    const symlinkContract = resolve(fixture.root, 'symlink-staging.json');
    await symlink(outsideFile, resolve(fixture.packageRoot, 'staging-link.txt'));
    await writeFile(
      symlinkContract,
      JSON.stringify({
        ...baseContract,
        stagingPaths: ['staging-link.txt'],
        sha256: { ...baseContract.sha256, 'staging-link.txt': outsideDigest },
      }),
    );
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', fixture.packageRoot, '--contract', symlinkContract],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /must not contain symbolic links/);
        return true;
      },
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('packed-consumer smoke rejects ..-prefixed overlapping tarball inside workspace', async () => {
  const fixture = await mkdtemp('/data/tmp/opencode/cdr3po-dotdot-overlap-');
  try {
    const ws = resolve(fixture, 'ws');
    const dotDotTarball = resolve(ws, '..candidate.tgz');
    await mkdir(ws, { recursive: true, mode: 0o700 });
    await writeFile(dotDotTarball, 'protected tarball sentinel\n', { mode: 0o600 });

    await assert.rejects(
      execFileAsync(process.execPath, [smokePackedConsumer, 'npm', dotDotTarball, ws], { cwd: root }),
      (error) => {
        assert.match(error.stderr, /consumer workspace must not overlap tarball/);
        return true;
      },
    );
    assert.equal(await readFile(dotDotTarball, 'utf8'), 'protected tarball sentinel\n');
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('installed-consumer smoke cleans up .cdr3po-installed-consumer-mutations on failure', async () => {
  const fixture = await mkdtemp('/data/tmp/opencode/cdr3po-installed-mutation-cleanup-');
  try {
    const installed = resolve(fixture, 'node_modules/@axonflux/cdr3po-wasm');
    const dist = resolve(installed, 'npm/dist');
    const inputs = resolve(fixture, 'inputs');
    await mkdir(dist, { recursive: true });
    await mkdir(resolve(installed, 'references'), { recursive: true });
    await mkdir(resolve(inputs, 'queries'), { recursive: true });
    await writeFile(
      resolve(installed, 'package.json'),
      JSON.stringify({
        name: '@axonflux/cdr3po-wasm',
        version: '1.4.0',
        type: 'module',
        exports: {
          '.': './npm/dist/index.js',
          './direct': './npm/dist/direct.js',
          './worker': './npm/dist/worker.js',
        },
      }),
    );
    await writeFile(
      resolve(dist, 'index.js'),
      `export const PACKAGE_NAME = '@axonflux/cdr3po-wasm';
export const VERSION = '1.4.0';
export const PACKAGE_METADATA = Object.freeze({ version: '1.4.0', publicationStatus: 'APPROVED_FOR_PUBLIC_NPM' });
export const COMPATIBILITY_PROFILES = Object.freeze([Object.freeze({ queryPreparationPolicy: 'iupac-query-preparation/1', runtimeLimitPolicy: 'runtime-limits/2', trust4Baseline: Object.freeze({ commit: '4032f90' }) })]);
export const REFERENCE_PACKS = Object.freeze([Object.freeze({ asset: 'human-bcr@1.fa.gz' })]);
export const RUNTIME_LIMITS = Object.freeze({ queryBytes: 1024, queryTransportBytes: 2048 });
export const CDR3PO_ERROR_CODES = Object.freeze(['QUERY_REQUIRED']);
export const COMPARED_FIELDS = Object.freeze(['v_call']);
`,
    );
    await writeFile(
      resolve(dist, 'direct.js'),
      `export async function createDirectAnnotator() { throw new Error('injected direct failure'); }\n`,
    );
    await writeFile(resolve(dist, 'worker.js'), `export async function createWorkerAnnotator() {}\n`);
    await writeFile(resolve(installed, 'references/human-bcr@1.fa.gz'), Buffer.from('synthetic controlled pack'));
    await writeFile(resolve(inputs, 'fixture.fa'), '>fixture\nATGC\n');
    await writeFile(resolve(inputs, 'worker-node-host.mjs'), 'export {};\n');
    await writeFile(resolve(inputs, 'queries/human-igh.fa'), '>q\nATGC\n');
    await writeFile(resolve(inputs, 'queries/mouse-igh.fa'), '>q\nATGC\n');
    const harness = resolve(fixture, 'smoke-installed-consumer.mjs');
    await copyFile(resolve(root, 'scripts/smoke-installed-consumer.mjs'), harness);

    await assert.rejects(
      execFileAsync(process.execPath, [harness, 'npm', fixture, inputs], { cwd: fixture }),
      (error) => {
        assert.equal(error.stderr, 'installed consumer checks failed: direct-checks\n');
        return true;
      },
    );
    assert.equal(await fileExists(resolve(fixture, '.cdr3po-installed-consumer-mutations')), false);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('package inventory checker rejects unexpected empty directories, duplicate entries, and symlink tarballs', async () => {
  const fixture = await createInventoryFixture('tarball-strict');
  try {
    const packageJsonBytes = await readFile(resolve(fixture.packageRoot, 'package.json'));
    const payloadBytes = await readFile(resolve(fixture.packageRoot, 'payload.txt'));

    const emptyDirArchiveRoot = resolve(fixture.root, 'empty-dir-archive', 'package');
    const emptyDirTarball = resolve(fixture.root, 'extra-empty-dir.tgz');
    await mkdir(resolve(emptyDirArchiveRoot, 'unapproved-empty-dir'), { recursive: true });
    await writeFile(resolve(emptyDirArchiveRoot, 'package.json'), packageJsonBytes);
    await writeFile(resolve(emptyDirArchiveRoot, 'payload.txt'), payloadBytes);
    await execFileAsync('tar', ['-czf', emptyDirTarball, '-C', resolve(fixture.root, 'empty-dir-archive'), 'package']);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', fixture.packageRoot, '--contract', fixture.contractPath, '--tarball', emptyDirTarball],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /unexpected tarball directory: package\/unapproved-empty-dir/);
        return true;
      },
    );

    const duplicateFileTarball = resolve(fixture.root, 'duplicate-file.tgz');
    await writeFile(
      duplicateFileTarball,
      createPackageTarball([
        { path: 'package.json', bytes: packageJsonBytes },
        { path: 'payload.txt', bytes: payloadBytes },
        { path: 'payload.txt', bytes: Buffer.from('overwriting payload\n') },
      ]),
    );
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', fixture.packageRoot, '--contract', fixture.contractPath, '--tarball', duplicateFileTarball],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /duplicate tarball entry: package\/payload\.txt/);
        return true;
      },
    );

    const validTarball = resolve(fixture.root, 'valid.tgz');
    const symlinkTarball = resolve(fixture.root, 'valid-link.tgz');
    await writeFile(
      validTarball,
      createPackageTarball([
        { path: 'package.json', bytes: packageJsonBytes },
        { path: 'payload.txt', bytes: payloadBytes },
      ]),
    );
    await symlink(validTarball, symlinkTarball);
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', fixture.packageRoot, '--contract', fixture.contractPath, '--tarball', symlinkTarball],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /tarball must not contain symbolic links|ELOOP/);
        return true;
      },
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('package inventory checker rejects tar entries with non-zero data-block padding', async () => {
  const fixture = await createInventoryFixture('tar-nonzero-padding');
  try {
    const packageJsonBytes = await readFile(resolve(fixture.packageRoot, 'package.json'));
    const payloadBytes = await readFile(resolve(fixture.packageRoot, 'payload.txt'));
    assert.notEqual(payloadBytes.length % 512, 0, 'payload fixture must have non-empty tar padding');
    const validTar = gunzipSync(
      createPackageTarball([
        { path: 'package.json', bytes: packageJsonBytes },
        { path: 'payload.txt', bytes: payloadBytes },
      ]),
    );
    const payloadHeaderOffset = 512 + Math.ceil(packageJsonBytes.length / 512) * 512;
    const payloadPaddingOffset = payloadHeaderOffset + 512 + payloadBytes.length;
    const corruptedTar = Buffer.from(validTar);
    corruptedTar[payloadPaddingOffset] = 0x58;
    const paddedTarball = resolve(fixture.root, 'nonzero-padding.tgz');
    await writeFile(paddedTarball, gzipSync(corruptedTar, { mtime: 0 }));

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', fixture.packageRoot, '--contract', fixture.contractPath, '--tarball', paddedTarball],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /tarball entry has non-zero block padding: package\/payload\.txt/u);
        return true;
      },
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('package inventory checker fails fast on FIFO tarballs and FIFO package files', async (t) => {
  try {
    await execFileAsync('which', ['mkfifo']);
  } catch {
    t.skip('mkfifo is unavailable');
    return;
  }
  const fixture = await createInventoryFixture('fifo-nonblock');
  try {
    const fifoTarball = resolve(fixture.root, 'tarball.fifo');
    await execFileAsync('mkfifo', [fifoTarball]);
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', fixture.packageRoot, '--contract', fixture.contractPath, '--tarball', fifoTarball],
        { cwd: root, timeout: 3_000 },
      ),
      (error) => {
        assert.equal(error.killed, false, 'checker must fail fast on FIFO tarball instead of hanging');
        assert.match(error.stderr, /tarball must be a regular file/u);
        return true;
      },
    );

    const stagingFifo = resolve(fixture.packageRoot, 'staging-fifo.txt');
    await execFileAsync('mkfifo', [stagingFifo]);
    const baseContract = JSON.parse(await readFile(fixture.contractPath, 'utf8'));
    const fifoContract = resolve(fixture.root, 'fifo-contract.json');
    await writeFile(
      fifoContract,
      JSON.stringify({
        ...baseContract,
        stagingPaths: ['staging-fifo.txt'],
        sha256: { ...baseContract.sha256, 'staging-fifo.txt': '0'.repeat(64) },
      }),
    );
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', fixture.packageRoot, '--contract', fifoContract],
        { cwd: root, timeout: 3_000 },
      ),
      (error) => {
        assert.equal(error.killed, false, 'checker must fail fast on FIFO package file instead of hanging');
        assert.match(error.stderr, /staging-fifo\.txt must be a regular file/u);
        return true;
      },
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('package inventory checker rejects symlinked package.json and invalid UTF-8 in package.json or contract', async () => {
  const fixture = await createInventoryFixture('metadata-strict');
  try {
    const validPackageJson = await readFile(resolve(fixture.packageRoot, 'package.json'));

    // 1. Symlinked package.json must be rejected even when contract.sha256 does not pin package.json.
    const outsidePackageJson = resolve(fixture.root, 'outside-package.json');
    await rename(resolve(fixture.packageRoot, 'package.json'), outsidePackageJson);
    await symlink(outsidePackageJson, resolve(fixture.packageRoot, 'package.json'));
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', fixture.packageRoot, '--contract', fixture.contractPath],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /package\.json must not contain symbolic links/u);
        return true;
      },
    );
    await rm(resolve(fixture.packageRoot, 'package.json'));

    // 2. Invalid UTF-8 inside package.json string must be rejected fatally.
    const pkgText = validPackageJson.toString('utf8').trimEnd();
    await writeFile(
      resolve(fixture.packageRoot, 'package.json'),
      Buffer.concat([
        Buffer.from(`${pkgText.slice(0, -1)},"description":"bad`),
        Buffer.from([0xff]),
        Buffer.from('"}\n'),
      ]),
    );
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', fixture.packageRoot, '--contract', fixture.contractPath],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /package\.json contains invalid UTF-8/u);
        return true;
      },
    );
    await writeFile(resolve(fixture.packageRoot, 'package.json'), validPackageJson);

    // 3. Invalid UTF-8 inside contract JSON string must be rejected fatally.
    const contractText = (await readFile(fixture.contractPath, 'utf8')).trimEnd();
    const badUtf8Contract = resolve(fixture.root, 'bad-utf8-contract.json');
    await writeFile(
      badUtf8Contract,
      Buffer.concat([
        Buffer.from(`${contractText.slice(0, -1)},"note":"bad`),
        Buffer.from([0xff]),
        Buffer.from('"}\n'),
      ]),
    );
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [checker, '--package-root', fixture.packageRoot, '--contract', badUtf8Contract],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /inventory contract contains invalid UTF-8/u);
        return true;
      },
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('worker browser smoke rejects ..-prefixed package overlap and unsafe exactProfile.queryFile before mutating profile', async () => {
  const fixture = await mkdtemp('/data/tmp/opencode/cdr3po-worker-browser-dotdot-');
  try {
    const profileDir = resolve(fixture, 'ws');
    const dotDotPackage = resolve(profileDir, '..pkg');
    const fixtureFile = resolve(fixture, 'fixture.fa');
    const sentinel = resolve(dotDotPackage, 'sentinel.txt');
    await mkdir(dotDotPackage, { recursive: true, mode: 0o700 });
    await writeFile(sentinel, 'preserve package\n', { mode: 0o600 });
    await writeFile(fixtureFile, '>fixture\nATGC\n', { mode: 0o600 });

    await assert.rejects(
      execFileAsync(process.execPath, [workerBrowserSmoke, dotDotPackage, fixtureFile], {
        cwd: root,
        env: { ...process.env, CDR3PO_CHROME_PROFILE: profileDir },
      }),
      (error) => {
        assert.match(error.stderr, /Chrome profile must not overlap package root/);
        return true;
      },
    );
    assert.equal(await readFile(sentinel, 'utf8'), 'preserve package\n');

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          workerBrowserSmoke,
          resolve(fixture, 'pkg-safe'),
          fixtureFile,
          JSON.stringify({
            profile: 'human-bcr',
            pack: 'human-bcr@1',
            organism: 'human',
            queryRoot: fixture,
            queryFile: '../escape.fa',
          }),
        ],
        { cwd: root, env: { ...process.env, CDR3PO_CHROME_PROFILE: resolve(fixture, 'other-profile') } },
      ),
      (error) => {
        assert.match(error.stderr, /exactProfile\.queryFile must be a single safe filename component/);
        return true;
      },
    );
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('createPackClaim rolls back staging directory and closes descriptors even when existing-claim probe fails', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-claim-probe-error-');
  const grandParent = resolve(workspace, 'grandparent');
  const claimRoot = resolve(grandParent, 'claims');
  const claimPath = resolve(claimRoot, 'stage-identity');
  let parentFd;
  try {
    await mkdir(claimRoot, { recursive: true, mode: 0o700 });
    parentFd = fs.openSync(claimRoot, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    // Make dirname(claimPath) untraversable by path so the catch-block probe throws EACCES,
    // while descriptor-anchored createEvidenceStaging and marker creation still succeed.
    await chmod(grandParent, 0o000);
    const fdsBefore = new Set(fs.readdirSync('/proc/self/fd'));
    assert.throws(
      () => createPackClaim(claimPath, { ensure: () => parentFd, assertAbsent() {} }, null),
      { code: 'ERR_INVALID_ARG_TYPE' },
    );
    const fdsAfter = new Set(fs.readdirSync('/proc/self/fd'));
    const leakedFds = [...fdsAfter].filter((fd) => !fdsBefore.has(fd));
    assert.deepEqual(leakedFds, [], `createPackClaim leaked descriptors: ${leakedFds.join(', ')}`);
    await chmod(grandParent, 0o700);
    assert.deepEqual(await readdir(claimRoot), [], 'createPackClaim left staging directory behind');
  } finally {
    if (parentFd !== undefined) fs.closeSync(parentFd);
    await chmod(grandParent, 0o700).catch(() => {});
    await rm(workspace, { recursive: true, force: true });
  }
});

test('installed and packed consumer smoke harnesses guard queued capacity promises and await worker exit before cleanup', async () => {
  const installedSource = await readFile(resolve(root, 'scripts/smoke-installed-consumer.mjs'), 'utf8');
  const packedSource = await readFile(resolve(root, 'scripts/smoke-packed-consumer.mjs'), 'utf8');
  assert.equal(
    (installedSource.match(/for \(const queued of accepted\) queued\.catch\(\(\) => \{\}\);/gu) ?? []).length,
    2,
    'smoke-installed-consumer must guard accepted promises in both capacity checks',
  );
  assert.equal(
    (packedSource.match(/for \(const queued of accepted\) queued\.catch\(\(\) => \{\}\);/gu) ?? []).length,
    2,
    'smoke-packed-consumer must guard accepted promises in both capacity checks',
  );
  // H9 regression: TrackedBunWorker must not call markTerminated() synchronously inside terminate().
  const bunTerminateMatch = installedSource.match(/Object\.defineProperty\(worker, 'terminate', \{[\s\S]*?\}\);/u);
  assert.ok(bunTerminateMatch !== null, 'TrackedBunWorker terminate override missing');
  assert.doesNotMatch(bunTerminateMatch[0], /\bmarkTerminated\(\)/u);

  // M17 regression: when capacity check fails while queued accepted promises reject on dispose(),
  // smoke-installed-consumer must not trigger unhandledRejection.
  const fixture = await mkdtemp('/data/tmp/opencode/cdr3po-installed-capacity-guard-');
  try {
    const installed = resolve(fixture, 'node_modules/@axonflux/cdr3po-wasm');
    const dist = resolve(installed, 'npm/dist');
    const inputs = resolve(fixture, 'inputs');
    await mkdir(dist, { recursive: true });
    await mkdir(resolve(installed, 'references'), { recursive: true });
    await mkdir(resolve(inputs, 'queries'), { recursive: true });
    await writeFile(
      resolve(installed, 'package.json'),
      JSON.stringify({
        name: '@axonflux/cdr3po-wasm',
        version: '1.4.0',
        type: 'module',
        exports: {
          '.': './npm/dist/index.js',
          './direct': './npm/dist/direct.js',
          './worker': './npm/dist/worker.js',
        },
      }),
    );
    await writeFile(
      resolve(dist, 'index.js'),
      `export const PACKAGE_NAME = '@axonflux/cdr3po-wasm';
export const VERSION = '1.4.0';
export const PACKAGE_METADATA = Object.freeze({ version: '1.4.0', publicationStatus: 'APPROVED_FOR_PUBLIC_NPM' });
export const COMPATIBILITY_PROFILES = Object.freeze([Object.freeze({ queryPreparationPolicy: 'iupac-query-preparation/1', runtimeLimitPolicy: 'runtime-limits/2', trust4Baseline: Object.freeze({ commit: '4032f90' }) })]);
export const REFERENCE_PACKS = Object.freeze([Object.freeze({ asset: 'human-bcr@1.fa.gz' })]);
export const RUNTIME_LIMITS = Object.freeze({ queryBytes: 1024, queryTransportBytes: 2048 });
export const CDR3PO_ERROR_CODES = Object.freeze(['QUERY_REQUIRED']);
export const COMPARED_FIELDS = Object.freeze(['v_call']);
`,
    );
    await writeFile(
      resolve(dist, 'direct.js'),
      `function coded(code, resource, extra = {}) {
  const error = new Error(code);
  error.schema = 'cdr3po.error/1';
  error.code = code;
  error.operation = 'test';
  error.details = { ...(resource ? { resource } : {}), ...extra };
  return error;
}
export async function createDirectAnnotator(options) {
  if (options.locateAsset) {
    const url = String(options.locateAsset(options.reference.kind === 'profile' ? 'human-bcr@1' : 'wasm'));
    if (url.includes('definitely/missing')) throw coded('ASSET_LOAD_FAILED', undefined, { asset: 'wasm' });
    throw coded('REFERENCE_INTEGRITY_MISMATCH');
  }
  let disposed = false;
  return {
    annotate(seq) {
      if (disposed) throw coded('ANNOTATOR_DISPOSED');
      if (seq.length > 2048) throw coded('RESOURCE_LIMIT_EXCEEDED', 'query_transport_bytes');
      if (seq.length > 1024) throw coded('RESOURCE_LIMIT_EXCEEDED', 'query_bytes');
      if (seq.trim() === '') throw coded('QUERY_REQUIRED');
      if (seq.includes('acgtryswkmbdhvn')) {
        return { result: { airr: { sequence: 'ACGTRYSWKMBDHVNNNNN' } }, provenance: { queryPreparationPolicy: 'iupac-query-preparation/1' } };
      }
      return { ok: true, seq };
    },
    dispose() { disposed = true; },
  };
}
`,
    );
    await writeFile(
      resolve(dist, 'worker.js'),
      `export async function createWorkerAnnotator() {
  const pendingRejects = [];
  let calls = 0;
  return {
    annotate(seq) {
      calls += 1;
      if (calls === 1) return Promise.resolve({ ok: true, seq });
      if (calls === 4) return Promise.resolve({ unexpectedCapacitySuccess: true });
      return new Promise((_, reject) => { pendingRejects.push(reject); });
    },
    dispose() {
      while (pendingRejects.length > 0) {
        const reject = pendingRejects.shift();
        const error = new Error('disposed');
        error.code = 'ANNOTATOR_DISPOSED';
        reject(error);
      }
    },
  };
}
`,
    );
    await writeFile(resolve(installed, 'references/human-bcr@1.fa.gz'), Buffer.from('synthetic pack'));
    await writeFile(resolve(inputs, 'fixture.fa'), '>fixture\nATGC\n');
    await writeFile(resolve(inputs, 'worker-node-host.mjs'), 'export {};\n');
    await writeFile(resolve(inputs, 'queries/human-igh.fa'), '>q\nATGC\n');
    await writeFile(resolve(inputs, 'queries/mouse-igh.fa'), '>q\nATGC\n');
    const harness = resolve(fixture, 'smoke-installed-consumer.mjs');
    const instrumented = installedSource.replace(
      "process.on('unhandledRejection', failWithoutPayload);",
      "process.on('unhandledRejection', () => { fs.writeSync(2, 'UNHANDLED_REJECTION_DETECTED\\n'); process.exit(99); });",
    );
    await writeFile(harness, instrumented);
    await assert.rejects(
      execFileAsync(process.execPath, [harness, 'npm', fixture, inputs], { cwd: fixture }),
      (error) => {
        assert.doesNotMatch(error.stderr, /UNHANDLED_REJECTION_DETECTED/u);
        assert.equal(error.stderr, 'installed consumer checks failed: worker-checks\n');
        return true;
      },
    );
    assert.equal(await fileExists(resolve(fixture, '.cdr3po-installed-consumer-mutations')), false);

    // H9 runtime regression: protocol/reference failure teardown must await worker exit before rmSync
    // deletes mutantPackageRoot or mutationRoot (under both Node and Bun when available).
    await writeFile(
      resolve(dist, 'worker-runtime.js'),
      `const WORKER_PROTOCOL_SCHEMA = 'cdr3po.worker/1';
const post = (message) => globalThis.postMessage(message);
globalThis.addEventListener('message', (event) => {
  const message = event.data;
  if (message.type === 'init') {
    post({ schema: WORKER_PROTOCOL_SCHEMA, type: 'ready' });
    return;
  }
  const record = { ok: true, seq: message.seq };
  const binding = 'synthetic';
  post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record, binding });
});
`,
    );
    await writeFile(
      resolve(dist, 'worker.js'),
      `function coded(code, resource, extra = {}) {
  const error = new Error(code);
  error.schema = 'cdr3po.error/1';
  error.code = code;
  error.operation = code === 'WORKER_PROTOCOL_ERROR' ? 'worker.protocol' : 'test';
  error.details = { ...(resource ? { resource } : {}), ...extra };
  return error;
}
export async function createWorkerAnnotator(options) {
  const worker = new globalThis.Worker(new URL('./worker-runtime.js', import.meta.url), { type: 'module' });
  const maxPending = options.maxPending ?? 64;
  let disposed = false;
  let terminalError = null;
  let nextId = 1;
  const pending = new Map();
  let readyResolve;
  let readyReject;
  const ready = new Promise((res, rej) => { readyResolve = res; readyReject = rej; });
  worker.addEventListener('error', () => {
    worker.terminate();
    readyReject(coded('WORKER_START_FAILED'));
  });
  worker.addEventListener('message', (event) => {
    const data = event.data;
    if (data?.type === 'ready') {
      if (options.reference?.kind === 'profile') {
        worker.terminate();
        readyReject(coded('REFERENCE_INTEGRITY_MISMATCH'));
      } else {
        readyResolve();
      }
      return;
    }
    if (data?.type === 'result') {
      if (data.record === null) {
        terminalError = coded('WORKER_PROTOCOL_ERROR');
        worker.terminate();
        for (const entry of pending.values()) entry.reject(terminalError);
        pending.clear();
        return;
      }
      const entry = pending.get(data.id);
      if (entry) {
        pending.delete(data.id);
        entry.resolve(data.record);
      }
    }
  });
  worker.postMessage({ type: 'init' });
  await ready;
  return {
    annotate(seq) {
      if (disposed) return Promise.reject(coded('ANNOTATOR_DISPOSED'));
      if (terminalError) return Promise.reject(terminalError);
      if (typeof seq === 'string' && seq.length > 1024) return Promise.reject(coded('RESOURCE_LIMIT_EXCEEDED', 'query_bytes'));
      if (typeof seq === 'string' && seq.trim() === '') return Promise.reject(coded('QUERY_REQUIRED'));
      if (pending.size >= maxPending) {
        return Promise.reject(coded('WORKER_CAPACITY_EXCEEDED', undefined, { pending: pending.size, capacity: maxPending }));
      }
      const id = nextId++;
      return new Promise((resolvePromise, rejectPromise) => {
        pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
        worker.postMessage({ type: 'annotate', id, seq });
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      worker.terminate();
      for (const entry of pending.values()) entry.reject(coded('ANNOTATOR_DISPOSED'));
      pending.clear();
    },
  };
}
`,
    );
    await copyFile(resolve(root, 'qualification/candidate/worker-node-host.mjs'), resolve(inputs, 'worker-node-host.mjs'));
    // Instrument rmSync inside smoke-installed-consumer to fail loudly if any worker is still active
    // when mutantPackageRoot or mutationRoot is deleted.
    const rmGuarded = installedSource
      .replace(
        'fs.rmSync(mutantPackageRoot, { recursive: true, force: true });\n  }\n}',
        `if (workerResources.active !== 0) { fs.writeSync(2, 'ACTIVE_WORKER_BEFORE_MUTANT_RM\\n'); process.exit(98); }
    fs.rmSync(mutantPackageRoot, { recursive: true, force: true });
  }
}`,
      )
      .replace(
        'fs.rmSync(mutationRoot, { recursive: true, force: true });\n  cleanupMutationRoot = null;',
        `if (workerResources.active !== 0) { fs.writeSync(2, 'ACTIVE_WORKER_BEFORE_ROOT_RM\\n'); process.exit(97); }
  fs.rmSync(mutationRoot, { recursive: true, force: true });
  cleanupMutationRoot = null;`,
      );
    await writeFile(harness, rmGuarded);
    const runtimes = [['npm', process.execPath, []]];
    const pixiEnvironment = await findPixiEnvironment();
    if (pixiEnvironment !== null && await fileExists(resolve(pixiEnvironment, 'bin/bun'))) {
      runtimes.push(['bun', resolve(pixiEnvironment, 'bin/bun'), ['--no-install']]);
    }
    for (const [runtimeName, executable, flags] of runtimes) {
      await assert.rejects(
        execFileAsync(executable, [...flags, harness, runtimeName, fixture, inputs], { cwd: fixture }),
        (error) => {
          assert.doesNotMatch(error.stderr, /ACTIVE_WORKER_BEFORE_/u, runtimeName);
          assert.equal(error.stderr, 'installed consumer checks failed: profile-checks\n', runtimeName);
          return true;
        },
      );
      assert.equal(await fileExists(resolve(fixture, '.cdr3po-installed-consumer-mutations')), false, runtimeName);
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test('H2: post-publication workspace cleanup failure preserves published candidate, actualPack, and candidateReceipt', async () => {
  const fixture = await createCandidatePackFixture('post-publish-cleanup-failure');
  try {
    const hook = resolve(fixture.workspace, 'fail-workspace-rmdir.mjs');
    await writeFile(
      hook,
      [
        `import fs from 'node:fs';`,
        `import { syncBuiltinESMExports } from 'node:module';`,
        `const originalRmdirSync = fs.rmdirSync;`,
        `fs.rmdirSync = function wrappedRmdirSync(target, ...rest) {`,
        `  if (typeof target === 'string' && target.includes('.candidate.pack-')) {`,
        `    throw new Error('injected post-publication workspace cleanup failure');`,
        `  }`,
        `  return originalRmdirSync.call(this, target, ...rest);`,
        `};`,
        `syncBuiltinESMExports();`,
      ].join('\n') + '\n',
    );
    const args = candidatePackArguments(fixture);
    await assert.rejects(
      execFileAsync(
        process.execPath,
        ['--test', '--test-isolation=none', stageControlledPackage],
        {
          cwd: root,
          env: {
            LC_ALL: 'C',
            TZ: 'UTC',
            CDR3PO_TEST_PACK_ARGS: JSON.stringify(args),
            NODE_OPTIONS: `--import ${pathToFileURL(hook).href} --test-reporter=spec --test-reporter-destination=stderr`,
          },
        },
      ),
      (error) => {
        assert.match(error.stderr, /injected post-publication workspace cleanup failure/u);
        return true;
      },
    );

    const candidateFile = resolve(fixture.candidateDirectory, fixture.filename);
    assert.deepEqual(await readFile(candidateFile), fixture.tarballBytes);
    assert.equal(await fileExists(fixture.actualPackPath), true);
    const publishedReceipt = JSON.parse(await readFile(fixture.candidateReceiptPath, 'utf8'));
    assert.equal(publishedReceipt.schema, 'cdr3po.candidate-receipt/1');
    assert.equal(publishedReceipt.artifact.sha256, sha256(fixture.tarballBytes));
  } finally {
    await cleanupCandidatePackFixture(fixture);
  }
});

test('M2: package inventory checker enforces full tarball metadata policy, directory notice checks, tar mode bits, and FIFO contract fast-fail', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-inventory-m2-');
  try {
    const packageRoot = resolve(workspace, 'package');
    const contractPath = resolve(workspace, 'inventory.json');
    await mkdir(packageRoot);
    const validNotice = 'Research use only. Not validated for clinical diagnosis or treatment.\n';
    const validPackageJson = {
      name: '@obenno/m2-fixture',
      version: '1.0.0',
      license: 'SEE LICENSE IN LICENSES.md',
      cdr3po: PACK_POLICY,
      files: ['README.md'],
    };
    const contract = {
      schema: 'cdr3po.package-inventory/1',
      package: {
        name: '@obenno/m2-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        ...PACK_POLICY,
      },
      paths: ['README.md', 'package.json'],
      controlledPaths: [],
      sha256: {},
    };
    await writeFile(resolve(packageRoot, 'package.json'), `${JSON.stringify(validPackageJson, null, 2)}\n`);
    await writeFile(resolve(packageRoot, 'README.md'), 'Missing required disclaimers.\n');
    await writeFile(contractPath, `${JSON.stringify(contract, null, 2)}\n`);

    // 1. Directory mode (no --tarball) must run verifyRequiredContent and reject missing notice.
    await assert.rejects(
      execFileAsync(process.execPath, [checker, '--package-root', packageRoot, '--contract', contractPath], { cwd: root }),
      (error) => {
        assert.match(error.stderr, /README\.md must state research-only use/u);
        return true;
      },
    );
    await writeFile(resolve(packageRoot, 'README.md'), validNotice);

    // 2. Tarball package.json with private: true or drifted cdr3po policy must be rejected even when unpinned by sha256.
    for (const [label, mutatedPkg, expected] of [
      ['private-true', { ...validPackageJson, private: true }, /staged package must remain installable/u],
      ['research-only-false', { ...validPackageJson, cdr3po: { ...PACK_POLICY, researchOnly: false } }, /false !== true/u],
    ]) {
      const tarball = resolve(workspace, `${label}.tgz`);
      await writeFile(
        tarball,
        createPackageTarball([
          { path: 'README.md', bytes: Buffer.from(validNotice) },
          { path: 'package.json', bytes: Buffer.from(`${JSON.stringify(mutatedPkg, null, 2)}\n`) },
        ]),
      );
      await assert.rejects(
        execFileAsync(
          process.execPath,
          [checker, '--package-root', packageRoot, '--contract', contractPath, '--tarball', tarball],
          { cwd: root },
        ),
        (error) => {
          assert.match(error.stderr, expected, label);
          return true;
        },
        label,
      );
    }

    // 3. Tarball entries with unsafe mode bits (setuid, setgid, sticky, world-writable) must be rejected.
    for (const unsafeMode of [0o4644, 0o2644, 0o1644, 0o666]) {
      const tarball = resolve(workspace, `mode-${unsafeMode.toString(8)}.tgz`);
      await writeFile(
        tarball,
        createPackageTarballWithModes([
          { path: 'README.md', bytes: Buffer.from(validNotice), mode: unsafeMode },
          { path: 'package.json', bytes: Buffer.from(`${JSON.stringify(validPackageJson, null, 2)}\n`), mode: 0o644 },
        ]),
      );
      await assert.rejects(
        execFileAsync(
          process.execPath,
          [checker, '--package-root', packageRoot, '--contract', contractPath, '--tarball', tarball],
          { cwd: root },
        ),
        (error) => {
          assert.match(error.stderr, /unsafe tarball entry mode: package\/README\.md/u);
          return true;
        },
        unsafeMode.toString(8),
      );
    }

    // 4. FIFO --contract must fail fast without blocking.
    const mkfifoCheck = await execFileAsync('which', ['mkfifo']).catch(() => null);
    if (mkfifoCheck !== null) {
      const fifoContract = resolve(workspace, 'contract.fifo');
      await execFileAsync('mkfifo', [fifoContract]);
      await assert.rejects(
        execFileAsync(
          process.execPath,
          [checker, '--package-root', packageRoot, '--contract', fifoContract],
          { cwd: root, timeout: 3_000 },
        ),
        (error) => {
          assert.equal(error.killed, false);
          assert.match(error.stderr, /inventory contract must be a regular file/u);
          return true;
        },
      );
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('M3: controlled package staging validates contract.package, contract.sha256 keys, and rejects private: true', async () => {
  const workspace = await mkdtemp('/data/tmp/opencode/cdr3po-stage-m3-');
  try {
    const sourceRoot = resolve(workspace, 'source');
    const assetsRoot = resolve(workspace, 'assets');
    await mkdir(sourceRoot, { recursive: true });
    await mkdir(assetsRoot, { recursive: true });
    await execFileAsync(GIT_EXECUTABLE, ['init', '-q'], { cwd: sourceRoot });
    await execFileAsync(GIT_EXECUTABLE, ['config', 'user.email', 'm3@example.invalid'], { cwd: sourceRoot });
    await execFileAsync(GIT_EXECUTABLE, ['config', 'user.name', 'M3 Fixture'], { cwd: sourceRoot });
    const privatePkg = `${JSON.stringify({
      name: '@obenno/stage-fixture',
      version: '1.0.0',
      license: 'SEE LICENSE IN LICENSES.md',
      private: true,
      cdr3po: PACK_POLICY,
    }, null, 2)}\n`;
    await writeFile(resolve(sourceRoot, 'package.json'), privatePkg);
    await execFileAsync(GIT_EXECUTABLE, ['add', '.'], { cwd: sourceRoot });
    await execFileAsync(GIT_EXECUTABLE, ['commit', '-qm', 'm3 fixture'], { cwd: sourceRoot });

    const cases = [
      [
        'missing-license',
        {
          schema: 'cdr3po.package-inventory/1',
          package: { name: '@obenno/stage-fixture', version: '1.0.0' },
          paths: ['package.json'],
          controlledPaths: [],
          sha256: {},
        },
        /inventory contract package metadata is required/u,
      ],
      [
        'extra-sha256-key',
        {
          schema: 'cdr3po.package-inventory/1',
          package: { name: '@obenno/stage-fixture', version: '1.0.0', license: 'SEE LICENSE IN LICENSES.md', ...PACK_POLICY },
          paths: ['package.json'],
          controlledPaths: [],
          sha256: { 'undeclared.txt': 'a'.repeat(64) },
        },
        /sha256 path absent from inventory: undeclared\.txt/u,
      ],
      [
        'private-package',
        {
          schema: 'cdr3po.package-inventory/1',
          package: { name: '@obenno/stage-fixture', version: '1.0.0', license: 'SEE LICENSE IN LICENSES.md', ...PACK_POLICY },
          paths: ['package.json'],
          controlledPaths: [],
          sha256: { 'package.json': sha256(Buffer.from(privatePkg)) },
        },
        /staged package must remain installable/u,
      ],
    ];
    for (const [label, contractObj, expected] of cases) {
      const contractPath = resolve(workspace, `${label}.json`);
      await writeFile(contractPath, `${JSON.stringify(contractObj, null, 2)}\n`);
      await assert.rejects(
        execFileAsync(
          process.execPath,
          [
            stageControlledPackage,
            '--source-root', sourceRoot,
            '--assets-root', assetsRoot,
            '--contract', contractPath,
            '--output', resolve(workspace, `out-${label}`),
            '--receipt', resolve(workspace, `receipt-${label}.json`),
          ],
          { cwd: root },
        ),
        (error) => {
          assert.match(error.stderr, expected, label);
          return true;
        },
        label,
      );
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('M7: smoke-installed-consumer fails fast on leaked workers and smoke scripts redact controlled sequences', async () => {
  const fixture = await mkdtemp('/data/tmp/opencode/cdr3po-installed-leaked-worker-');
  try {
    const installedSource = await readFile(resolve(root, 'scripts/smoke-installed-consumer.mjs'), 'utf8');
    const packedSource = await readFile(resolve(root, 'scripts/smoke-packed-consumer.mjs'), 'utf8');
    const exactSource = await readFile(resolve(root, 'scripts/smoke-exact-profiles.mjs'), 'utf8');
    assert.match(packedSource, /class TrackedBunWorker/u);
    assert.match(packedSource, /isDeepStrictEqual/u);
    assert.match(exactSource, /isDeepStrictEqual/u);
    assert.doesNotMatch(exactSource, /assert\.equal\(record\.result\.airr\.sequence, query\)/u);
    assert.doesNotMatch(packedSource, /assert\.equal\(record\.result\.airr\.sequence, query\)/u);

    // Runtime check: a callback that returns normally while leaving an active worker un-terminated
    // must terminate the leaked worker and fail quickly instead of hanging forever.
    const installed = resolve(fixture, 'node_modules/@axonflux/cdr3po-wasm');
    const dist = resolve(installed, 'npm/dist');
    const inputs = resolve(fixture, 'inputs');
    await mkdir(dist, { recursive: true });
    await mkdir(resolve(installed, 'references'), { recursive: true });
    await mkdir(resolve(inputs, 'queries'), { recursive: true });
    await writeFile(
      resolve(installed, 'package.json'),
      JSON.stringify({
        name: '@axonflux/cdr3po-wasm',
        version: '1.4.0',
        type: 'module',
        exports: {
          '.': './npm/dist/index.js',
          './direct': './npm/dist/direct.js',
          './worker': './npm/dist/worker.js',
        },
      }),
    );
    await writeFile(
      resolve(dist, 'index.js'),
      `export const PACKAGE_NAME = '@axonflux/cdr3po-wasm';
export const VERSION = '1.4.0';
export const PACKAGE_METADATA = Object.freeze({ version: '1.4.0', publicationStatus: 'APPROVED_FOR_PUBLIC_NPM' });
export const COMPATIBILITY_PROFILES = Object.freeze([Object.freeze({ queryPreparationPolicy: 'iupac-query-preparation/1', runtimeLimitPolicy: 'runtime-limits/2', trust4Baseline: Object.freeze({ commit: '4032f90' }) })]);
export const REFERENCE_PACKS = Object.freeze([Object.freeze({ asset: 'human-bcr@1.fa.gz' })]);
export const RUNTIME_LIMITS = Object.freeze({ queryBytes: 1024, queryTransportBytes: 2048 });
export const CDR3PO_ERROR_CODES = Object.freeze(['QUERY_REQUIRED']);
export const COMPARED_FIELDS = Object.freeze(['v_call']);
`,
    );
    await writeFile(
      resolve(dist, 'direct.js'),
      `function coded(code, resource, extra = {}) {
  const error = new Error(code);
  error.schema = 'cdr3po.error/1';
  error.code = code;
  error.operation = 'test';
  error.details = { ...(resource ? { resource } : {}), ...extra };
  return error;
}
export async function createDirectAnnotator(options) {
  if (options.locateAsset) {
    const url = String(options.locateAsset(options.reference.kind === 'profile' ? 'human-bcr@1' : 'wasm'));
    if (url.includes('definitely/missing')) throw coded('ASSET_LOAD_FAILED', undefined, { asset: 'wasm' });
    throw coded('REFERENCE_INTEGRITY_MISMATCH');
  }
  let disposed = false;
  return {
    annotate(seq) {
      if (disposed) throw coded('ANNOTATOR_DISPOSED');
      if (seq.length > 2048) throw coded('RESOURCE_LIMIT_EXCEEDED', 'query_transport_bytes');
      if (seq.length > 1024) throw coded('RESOURCE_LIMIT_EXCEEDED', 'query_bytes');
      if (seq.trim() === '') throw coded('QUERY_REQUIRED');
      if (seq.includes('acgtryswkmbdhvn')) {
        return { result: { airr: { sequence: 'ACGTRYSWKMBDHVNNNNN' } }, provenance: { queryPreparationPolicy: 'iupac-query-preparation/1' } };
      }
      return { ok: true, seq };
    },
    dispose() { disposed = true; },
  };
}
`,
    );
    await writeFile(
      resolve(dist, 'worker-runtime.js'),
      `setInterval(() => {}, 1000);\n`,
    );
    await writeFile(
      resolve(dist, 'worker.js'),
      `function coded(code, resource) {
  const error = new Error(code);
  error.schema = 'cdr3po.error/1';
  error.code = code;
  error.operation = 'test';
  error.details = resource ? { resource } : {};
  return error;
}
export async function createWorkerAnnotator() {
  // Spawn a real worker and intentionally forget to terminate it in dispose().
  new globalThis.Worker(new URL('./worker-runtime.js', import.meta.url), { type: 'module' });
  let calls = 0;
  return {
    annotate(seq) {
      calls += 1;
      if (calls === 4) return Promise.reject(coded('WORKER_CAPACITY_EXCEEDED'));
      if (typeof seq === 'string' && seq.length > 1024) return Promise.reject(coded('RESOURCE_LIMIT_EXCEEDED', 'query_bytes'));
      if (typeof seq === 'string' && seq.trim() === '') return Promise.reject(coded('QUERY_REQUIRED'));
      return Promise.resolve({ ok: true, seq });
    },
    dispose() {},
  };
}
`,
    );
    await writeFile(resolve(installed, 'references/human-bcr@1.fa.gz'), Buffer.from('synthetic pack'));
    await writeFile(resolve(inputs, 'fixture.fa'), '>fixture\nATGC\n');
    await copyFile(resolve(root, 'qualification/candidate/worker-node-host.mjs'), resolve(inputs, 'worker-node-host.mjs'));
    await writeFile(resolve(inputs, 'queries/human-igh.fa'), '>q\nATGC\n');
    await writeFile(resolve(inputs, 'queries/mouse-igh.fa'), '>q\nATGC\n');
    const harness = resolve(fixture, 'smoke-installed-consumer.mjs');
    await writeFile(harness, installedSource);

    await assert.rejects(
      execFileAsync(process.execPath, [harness, 'npm', fixture, inputs], { cwd: fixture, timeout: 5_000 }),
      (error) => {
        assert.equal(error.killed, false, 'leaked worker must fail fast instead of hanging until timeout');
        assert.equal(error.stderr, 'installed consumer checks failed: worker-checks\n');
        return true;
      },
    );
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

function createPackageTarballWithModes(files) {
  const blocks = [];
  for (const file of files) {
    const archivePath = `package/${file.path}`;
    const header = Buffer.alloc(512);
    writeTarString(header, 0, 100, archivePath);
    writeTarOctal(header, 100, 8, file.mode ?? 0o644);
    writeTarOctal(header, 108, 8, 0);
    writeTarOctal(header, 116, 8, 0);
    writeTarOctal(header, 124, 12, file.bytes.length);
    writeTarOctal(header, 136, 12, 0);
    header.fill(0x20, 148, 156);
    header[156] = 0x30;
    writeTarString(header, 257, 6, 'ustar');
    writeTarString(header, 263, 2, '00');
    writeTarOctal(header, 148, 8, header.reduce((sum, byte) => sum + byte, 0));
    blocks.push(header, file.bytes);
    const padding = (512 - (file.bytes.length % 512)) % 512;
    if (padding > 0) blocks.push(Buffer.alloc(padding));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { mtime: 0 });
}

async function findPixiEnvironment() {
  const candidates = [
    resolve(root, '.pixi/envs/default'),
    resolve(dirname(process.execPath), '..'),
  ];
  for (const candidate of candidates) {
    if (
      await fileExists(resolve(candidate, 'bin/node')) &&
      await fileExists(resolve(candidate, 'bin/cargo')) &&
      await fileExists(resolve(candidate, 'bin/rustc')) &&
      await fileExists(resolve(candidate, 'lib/node_modules/npm/bin/npm-cli.js')) &&
      await fileExists(resolve(candidate, '../../..', '.pixi/envs'))
    ) {
      return candidate;
    }
  }
  return null;
}

async function createCandidatePackFixture(label, options = {}) {
  const workspace = await mkdtemp(`/data/tmp/opencode/cdr3po-candidate-pack-${label}-`);
  const sourceRoot = resolve(workspace, 'source');
  const assetsRoot = resolve(workspace, 'assets');
  const stageRoot = resolve(workspace, 'stage');
  const stageReceiptPath = resolve(workspace, 'stage-receipt.json');
  const contractPath = resolve(workspace, 'inventory.json');
  const candidateDirectory = resolve(workspace, 'candidate');
  const actualPackPath = resolve(workspace, 'actual-pack.json');
  const candidateReceiptPath = options.receiptParentFile || options.separateEvidenceParent
    ? resolve(workspace, 'receipt-parent', 'candidate-receipt.json')
    : resolve(workspace, 'candidate-receipt.json');
  const fakeNpmCli = resolve(workspace, 'fake-npm-cli.mjs');
  const buildRoot = resolve(workspace, 'build');
  const buildReceiptPath = resolve(buildRoot, 'build-receipt.json');
  const archivedRoot = resolve(workspace, 'archived-source');
  const productionPreflight = options.productionPreflight;
  const nodeExecutable = productionPreflight
    ? await realpath(resolve(productionPreflight, 'bin/node'))
    : process.execPath;
  const npmExecutable = productionPreflight
    ? await realpath(resolve(productionPreflight, 'lib/node_modules/npm/bin/npm-cli.js'))
    : fakeNpmCli;
  const toolchainPath = resolve(workspace, 'toolchain.json');
  const invocationLog = resolve(workspace, 'fake-npm-invocation.json');
  const invocationCountPath = resolve(workspace, 'fake-npm-count.json');
  const packageJson = Buffer.from(`${JSON.stringify({
    name: '@obenno/candidate-fixture',
    version: '1.0.0',
    license: 'SEE LICENSE IN LICENSES.md',
    cdr3po: PACK_POLICY,
    files: ['payload.txt', 'npm/dist/cdr3po.wasm'],
  }, null, 2)}\n`);
  const payload = Buffer.from('approved candidate payload\n');
  const wasm = Buffer.from('0061736d01000000', 'hex');
  const files = [
    { path: 'npm/dist/cdr3po.wasm', bytes: wasm },
    { path: 'package.json', bytes: packageJson },
    { path: 'payload.txt', bytes: payload },
  ];
  const filename = 'obenno-candidate-fixture-1.0.0.tgz';
  const tarballBytes = createPackageTarball(files);
  const contract = {
    controlledPaths: [],
    package: {
      license: 'SEE LICENSE IN LICENSES.md',
      name: '@obenno/candidate-fixture',
      ...PACK_POLICY,
      version: '1.0.0',
    },
    paths: files.map(({ path }) => path),
    requireAllDigests: true,
    schema: 'cdr3po.package-inventory/1',
    sha256: Object.fromEntries(files.map(({ path, bytes }) => [path, sha256(bytes)])),
    stagingPaths: [],
  };

  await mkdir(sourceRoot);
  await mkdir(assetsRoot);
  if (options.separateEvidenceParent) await mkdir(dirname(candidateReceiptPath));
  for (const { path, bytes } of files) {
    await mkdir(dirname(resolve(sourceRoot, path)), { recursive: true });
    await writeFile(resolve(sourceRoot, path), bytes);
  }
  const committedInventory = resolve(sourceRoot, 'qualification/reference-packs/axonflux-wasm-package-inventory.json');
  await mkdir(dirname(committedInventory), { recursive: true });
  const contractBytes = `${JSON.stringify(contract, null, 2)}\n`;
  await writeFile(committedInventory, contractBytes);
  const buildInputs = {
    cargo_lock: 'Cargo.lock',
    cargo_manifest: 'Cargo.toml',
    harness_source: 'qualification/candidate/rust-library-runner.rs',
    pixi_lock: 'pixi.lock',
    pixi_manifest: 'pixi.toml',
  };
  if (productionPreflight) {
    for (const path of Object.values(buildInputs)) {
      await mkdir(dirname(resolve(sourceRoot, path)), { recursive: true });
      await writeFile(resolve(sourceRoot, path), `synthetic ${path}\n`);
    }
  }
  await execFileAsync('/usr/bin/git', ['init', '-q'], { cwd: sourceRoot });
  await execFileAsync('/usr/bin/git', ['config', 'user.email', 'candidate@example.invalid'], { cwd: sourceRoot });
  await execFileAsync('/usr/bin/git', ['config', 'user.name', 'Candidate Fixture'], { cwd: sourceRoot });
  await execFileAsync('/usr/bin/git', ['add', '.'], { cwd: sourceRoot });
  await execFileAsync('/usr/bin/git', ['commit', '-qm', 'fixture source'], { cwd: sourceRoot });
  await writeFile(contractPath, contractBytes);
  await execFileAsync(
    process.execPath,
    [
      stageControlledPackage,
      '--source-root', sourceRoot,
      '--assets-root', assetsRoot,
      '--contract', contractPath,
      '--output', stageRoot,
      '--receipt', stageReceiptPath,
    ],
    { cwd: root },
  );
  const stageReceipt = JSON.parse(await readFile(stageReceiptPath, 'utf8'));
  await mkdir(archivedRoot);
  const archive = resolve(workspace, 'source.tar');
  await execFileAsync(GIT_EXECUTABLE, ['archive', '--format=tar', '--output', archive, stageReceipt.source.commit], { cwd: sourceRoot });
  await execFileAsync('/usr/bin/tar', ['-xf', archive, '-C', archivedRoot]);
  await rm(archive);
  const buildWasm = options.wrongBuildWasm ? Buffer.from('different synthetic build') : wasm;
  await mkdir(resolve(buildRoot, 'wasm'), { recursive: true });
  await writeFile(resolve(buildRoot, 'wasm/cdr3po.wasm'), buildWasm);
  const toolchain = {
    bun: 'fixture-bun',
    cargo: 'fixture-cargo',
    chrome: 'Google Chrome 156.0.8078.47 /opt/google/chrome/chrome',
    node: process.version,
    npm: '99.2.0-fixture',
    pixi: 'fixture-pixi',
    rustc: 'fixture-rustc',
    wasmTools: 'fixture-wasm-tools',
  };
  const build = {
    schema: 'cdr3po.candidate-native-build/1',
    source: { commit: stageReceipt.source.commit, tree: stageReceipt.source.tree },
    artifacts: { wasm: { bytes: buildWasm.length, sha256: sha256(buildWasm) } },
    commands: [{ cwd: archivedRoot }],
  };
  if (productionPreflight) {
    const environmentRoot = resolve(productionPreflight, '../../..');
    const tooling = resolve(workspace, 'build-tooling');
    await mkdir(resolve(tooling, '.pixi'), { recursive: true });
    await symlink(resolve(environmentRoot, '.pixi/envs'), resolve(tooling, '.pixi/envs'), 'dir');
    await copyFile(resolve(archivedRoot, 'pixi.toml'), resolve(tooling, 'pixi.toml'));
    await copyFile(resolve(archivedRoot, 'pixi.lock'), resolve(tooling, 'pixi.lock'));
    const node = (await execFileAsync(nodeExecutable, ['--version'])).stdout.trim();
    const npm = JSON.parse(await readFile(resolve(dirname(npmExecutable), '../package.json'), 'utf8')).version;
    Object.assign(toolchain, { cargo: 'cargo 1.2.3', node, npm, pixi: 'pixi 1.2.3', rustc: 'rustc 1.2.3' });
    const pixi = await fixtureExecutableIdentity('/usr/bin/true');
    const executables = {
      cargo: await fixtureExecutableIdentity(resolve(productionPreflight, 'bin/cargo')),
      node: await fixtureExecutableIdentity(nodeExecutable),
      npm_cli: await fixtureExecutableIdentity(npmExecutable),
      rustc: await fixtureExecutableIdentity(resolve(productionPreflight, 'bin/rustc')),
    };
    const pixiRun = [pixi.path, 'run', '--manifest-path', resolve(tooling, 'pixi.toml'), '--frozen', '--offline', '--no-install', '--no-progress', '--executable'];
    const cargo = [...pixiRun, executables.cargo.path, 'build', '--manifest-path', resolve(archivedRoot, 'Cargo.toml'), '--target-dir', resolve(archivedRoot, 'target')];
    const rlib = resolve(archivedRoot, 'target/release/libcdr3po.rlib');
    build.commands = [
      [...cargo, '--release', '--locked', '--offline'],
      [...cargo, '--lib', '--target', 'wasm32-unknown-unknown', '--release', '--locked', '--offline'],
      [...pixiRun, executables.rustc.path, '--edition=2021', resolve(archivedRoot, buildInputs.harness_source), '-O', '-L',
        `dependency=${resolve(archivedRoot, 'target/release/deps')}`, '--extern', `cdr3po=${rlib}`, '-o', resolve(buildRoot, 'bin/rust-library-runner')],
    ].map((argv) => ({ argv, cwd: archivedRoot }));
    build.inputs = {};
    for (const [key, path] of Object.entries(buildInputs)) {
      const bytes = await readFile(resolve(archivedRoot, path));
      build.inputs[key] = { bytes: bytes.length, sha256: sha256(bytes) };
    }
    build.inputs.tooling_pixi_lock = build.inputs.pixi_lock;
    build.inputs.tooling_pixi_manifest = build.inputs.pixi_manifest;
    build.executables = executables;
    build.pixi_executable = pixi;
    build.process_environment = { LC_ALL: 'C', TZ: 'UTC' };
    build.toolchain = { cargo: '1.2.3', node: node.slice(1), npm, pixi: '1.2.3', rustc: '1.2.3' };
    build.diagnostics = Object.fromEntries(['native_release_build', 'rust_library_harness_build', 'wasm_release_build'].map((key) =>
      [key, { bytes: 0, lines: 0, sha256: sha256(Buffer.alloc(0)) }]));
    for (const [key, path] of Object.entries({ native_cli: 'bin/cdr3po', rust_library_rlib: 'lib/libcdr3po.rlib', rust_library_harness: 'bin/rust-library-runner' })) {
      const bytes = Buffer.from(`synthetic ${key}\n`);
      await mkdir(dirname(resolve(buildRoot, path)), { recursive: true });
      await writeFile(resolve(buildRoot, path), bytes);
      build.artifacts[key] = { bytes: bytes.length, sha256: sha256(bytes) };
    }
  }
  const buildReceiptBytes = `${JSON.stringify(build, null, 2)}\n`;
  await writeFile(buildReceiptPath, buildReceiptBytes);
  const stageIdentity = {
    package: contract.package,
    schema: 'cdr3po.candidate-pack-stage-identity/2',
    source: { commit: stageReceipt.source.commit, tree: stageReceipt.source.tree },
    contractSha256: sha256(await readFile(contractPath)),
    stage: {
      files: stageReceipt.files,
      paths: stageReceipt.paths,
      stagingPaths: stageReceipt.stagingPaths,
    },
  };
  const stageIdentitySha256 = sha256(Buffer.from(`${canonicalJson(stageIdentity)}\n`));
  const claimRoot = resolve(workspace, '.fixture-pack-claims');
  const claimPath = resolve(claimRoot, stageIdentitySha256);
  const claimMarkerPath = resolve(claimPath, 'claim.json');
  await writeFile(invocationCountPath, '{"invocations":0,"successfulPacks":0}\n');
  await writeFile(
    fakeNpmCli,
    `import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const argv = process.argv.slice(2);
if (argv.length === 1 && argv[0] === '--version') {
  if (${JSON.stringify(options.mode)} === 'late-output-in-probe') {
    await writeFile(${JSON.stringify(candidateReceiptPath)}, 'independent receipt\\n', { flag: 'wx' });
  }
  console.log('99.2.0-fixture');
  process.exit(0);
}
if (argv[0] !== 'pack' || argv[1] !== '--json' || (argv[2] === '--ignore-scripts' ? argv.length !== 6 : argv.length !== 5)) {
  console.error('unexpected fake npm invocation');
  process.exit(96);
}
const packDestination = resolve(argv.at(-2));
const stageRoot = resolve(argv.at(-1));
await writeFile(${JSON.stringify(invocationLog)}, JSON.stringify({
  argv,
  cli: process.argv[1],
  cwd: process.cwd(),
  environment: { LC_ALL: process.env.LC_ALL, TZ: process.env.TZ },
  node: process.execPath,
  npmCliIdentity: createHash('sha256').update(await readFile(process.argv[1])).digest('hex'),
  packDestination,
}) + '\\n');
await mkdir(packDestination, { recursive: true });
const count = JSON.parse(await readFile(${JSON.stringify(invocationCountPath)}, 'utf8'));
count.invocations += 1;
await writeFile(${JSON.stringify(invocationCountPath)}, JSON.stringify(count) + '\\n');
if (${Number(options.delayMilliseconds ?? 0)} > 0) {
  await new Promise((resolveDelay) => setTimeout(resolveDelay, ${Number(options.delayMilliseconds ?? 0)}));
}
if (${JSON.stringify(options.mode ?? 'success')} === 'fail-after-partial') {
  await writeFile(resolve(packDestination, 'partial.tgz'), 'partial candidate');
  process.exit(23);
}
count.successfulPacks += 1;
await writeFile(${JSON.stringify(invocationCountPath)}, JSON.stringify(count) + '\\n');
const tarball = Buffer.from(${JSON.stringify(tarballBytes.toString('base64'))}, 'base64');
const outputTarball = ${JSON.stringify(options.mode ?? 'success')} === 'tarball-content-mismatch'
  ? Buffer.from(${JSON.stringify(createPackageTarball([
      { path: 'npm/dist/cdr3po.wasm', bytes: wasm },
      { path: 'package.json', bytes: packageJson },
      { path: 'payload.txt', bytes: Buffer.from('forged candidate payload\n') },
    ]).toString('base64'))}, 'base64')
  : tarball;
const actualFilename = ${JSON.stringify(filename)};
if (${JSON.stringify(options.mode ?? 'success')} === 'symlink-tarball') {
  const externalTarball = resolve(dirname(packDestination), 'external-candidate.tgz');
  await writeFile(externalTarball, outputTarball);
  await symlink(externalTarball, resolve(packDestination, actualFilename));
} else {
  await writeFile(resolve(packDestination, actualFilename), outputTarball);
}
if (${JSON.stringify(options.mode ?? 'success')} === 'multiple-tarballs') {
  await writeFile(resolve(packDestination, 'extra.tgz'), outputTarball);
}
const stageFiles = ${JSON.stringify(stageReceipt.files.filter(({ path }) => contract.paths.includes(path)))};
const mode = ${JSON.stringify(options.mode ?? 'success')};
const record = {
  bundled: [],
  entryCount: stageFiles.length,
  filename: mode === 'filename-mismatch' ? 'wrong-name.tgz' : actualFilename,
  files: stageFiles.map(({ path, bytes }) => ({ mode: 420, path, size: bytes })),
  id: mode === 'package-id-mismatch' ? '@obenno/other@1.0.0' : '@obenno/candidate-fixture@1.0.0',
  integrity: mode === 'integrity-mismatch'
    ? 'sha512-' + Buffer.alloc(64).toString('base64')
    : 'sha512-' + createHash('sha512').update(outputTarball).digest('base64'),
  name: '@obenno/candidate-fixture',
  shasum: createHash('sha1').update(outputTarball).digest('hex'),
  size: outputTarball.length,
  unpackedSize: stageFiles.reduce((total, file) => total + file.bytes, 0),
  version: '1.0.0',
};
if (mode === 'inventory-mismatch') {
  record.files = record.files.slice(0, -1);
  record.entryCount = record.files.length;
  record.unpackedSize = record.files.reduce((total, file) => total + file.size, 0);
}
if (mode === 'duplicate-inventory') {
  record.files[1] = { ...record.files[0] };
}
if (mode === 'mutate-stage') {
  const payload = resolve(stageRoot, 'payload.txt');
  await chmod(payload, 0o644);
  await writeFile(payload, 'mutated during pack\\n');
}
if (mode === 'mutate-toolchain') {
  await writeFile(${JSON.stringify(toolchainPath)}, '{"mutated":true}\\n');
}
if (mode === 'mutate-archived-wasm') {
  await writeFile(${JSON.stringify(resolve(buildRoot, 'wasm/cdr3po.wasm'))}, 'changed archived WASM\\n');
}
if (mode === 'substitute-receipt-parent') {
  const parent = dirname(${JSON.stringify(candidateReceiptPath)});
  await rename(parent, parent + '-original');
  await mkdir(parent);
  await writeFile(resolve(parent, 'sentinel'), 'replacement\\n');
}
if (mode === 'late-receipt') {
  await writeFile(${JSON.stringify(candidateReceiptPath)}, 'independent receipt\\n', { flag: 'wx' });
}
if (${options.receiptParentFile === true}) {
  await writeFile(${JSON.stringify(resolve(workspace, 'receipt-parent'))}, 'blocking file\\n');
}
${options.prepackStdout ? `console.log(${JSON.stringify(options.prepackStdout)});` : ''}
${options.packStderr ? `process.stderr.write(${JSON.stringify(options.packStderr)});` : ''}
if (mode === 'malformed-json') console.log('{not json');
else if (mode === 'trailing-json') console.log(JSON.stringify([record]) + '\\n{}');
else if (mode === 'multiple-records') console.log(JSON.stringify([record, record], null, 2));
else console.log(JSON.stringify([record], null, 2));
if (mode === 'kill-parent-after-success') process.kill(process.ppid, 'SIGKILL');
`,
  );
  await writeFile(
    toolchainPath,
    `${JSON.stringify({
      exact: {
        node: await fixtureExecutableIdentity(nodeExecutable),
        npmCli: await fixtureExecutableIdentity(npmExecutable),
      },
      schema: 'cdr3po.candidate-toolchain/1',
      toolchain,
    }, null, 2)}\n`,
  );

  return {
    actualPackPath,
    archivedRoot,
    buildReceiptPath,
    buildReceiptSha256: sha256(Buffer.from(buildReceiptBytes)),
    candidateDirectory,
    candidateReceiptPath,
    claimMarkerPath,
    claimPath,
    contract,
    contractPath,
    fakeNpmCli,
    filename,
    invocationCountPath,
    invocationLog,
    nodeExecutable,
    npmExecutable,
    productionPreflight,
    sourceRoot,
    stageReceipt,
    stageIdentitySha256,
    stageReceiptPath,
    stageRoot,
    tarballBytes,
    toolchainPath,
    workspace,
  };
}

function candidatePackArguments(fixture, reviewed = fixture.stageReceipt.source, extraArgs = []) {
  return [
    'pack-candidate', ...(fixture.productionPreflight ? [] : ['--fixture']),
    '--stage-root', fixture.stageRoot,
    '--stage-receipt', fixture.stageReceiptPath,
    '--contract', fixture.contractPath,
    '--candidate-directory', fixture.candidateDirectory,
    '--actual-pack-json', fixture.actualPackPath,
    '--candidate-receipt', fixture.candidateReceiptPath,
    '--node', fixture.nodeExecutable,
    '--npm-cli', fixture.npmExecutable,
    '--toolchain', fixture.toolchainPath,
    '--reviewed-commit', reviewed.commit,
    '--reviewed-tree', reviewed.tree,
    '--build-receipt', fixture.buildReceiptPath,
    '--build-receipt-sha256', fixture.buildReceiptSha256,
    ...extraArgs,
  ];
}

function runCandidatePack(fixture, reviewed, extraArgs = []) {
  const args = candidatePackArguments(fixture, reviewed, extraArgs);
  if (fixture.productionPreflight) {
    assert.ok(extraArgs.includes('--preflight'), 'production-shaped tests may only run preflight');
  }
  return execFileAsync(
    process.execPath,
    ['--test', '--test-isolation=none', stageControlledPackage],
    {
      cwd: root,
      env: {
        LC_ALL: 'C',
        TZ: 'UTC',
        CDR3PO_TEST_PACK_ARGS: JSON.stringify(args),
        // Keep test reporting off CLI stdout without changing the fixture's required argv.
        NODE_OPTIONS: '--test-reporter=spec --test-reporter-destination=stderr',
      },
    },
  );
}

async function assertCandidateOutputsAbsent(fixture) {
  assert.equal(await fileExists(fixture.candidateDirectory), false);
  assert.equal(await fileExists(fixture.actualPackPath), false);
  assert.equal(await fileExists(fixture.candidateReceiptPath), false);
  const leftovers = (await readdir(fixture.workspace)).filter((entry) => entry.includes('.candidate.pack-'));
  assert.deepEqual(leftovers, []);
}

async function cleanupCandidatePackFixture(fixture) {
  if (await fileExists(fixture.candidateDirectory)) await chmod(fixture.candidateDirectory, 0o700).catch(() => {});
  await makeStageWritable(dirname(fixture.claimPath));
  await makeStageWritable(fixture.stageRoot);
  await rm(fixture.workspace, { recursive: true, force: true });
}

async function makeStageWritable(path) {
  if (!await fileExists(path)) return;
  await chmod(path, 0o700);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) await makeStageWritable(resolve(path, entry.name));
  }
}

async function fileExists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    throw error;
  }
}

async function waitForFile(path) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await fileExists(path)) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
  }
  assert.fail(`timed out waiting for ${path}`);
}

function npmIntegrity(bytes) {
  return `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
}

function createPackageTarball(files) {
  const blocks = [];
  for (const file of files) {
    const archivePath = `package/${file.path}`;
    const header = Buffer.alloc(512);
    writeTarString(header, 0, 100, archivePath);
    writeTarOctal(header, 100, 8, 0o644);
    writeTarOctal(header, 108, 8, 0);
    writeTarOctal(header, 116, 8, 0);
    writeTarOctal(header, 124, 12, file.bytes.length);
    writeTarOctal(header, 136, 12, 0);
    header.fill(0x20, 148, 156);
    header[156] = 0x30;
    writeTarString(header, 257, 6, 'ustar');
    writeTarString(header, 263, 2, '00');
    writeTarOctal(header, 148, 8, header.reduce((sum, byte) => sum + byte, 0));
    blocks.push(header, file.bytes);
    const padding = (512 - (file.bytes.length % 512)) % 512;
    if (padding > 0) blocks.push(Buffer.alloc(padding));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { mtime: 0 });
}

function writeTarString(buffer, start, length, value) {
  const bytes = Buffer.from(value);
  assert.ok(bytes.length <= length, `tar field is too long: ${value}`);
  bytes.copy(buffer, start);
}

function writeTarOctal(buffer, start, length, value) {
  const encoded = value.toString(8).padStart(length - 1, '0');
  writeTarString(buffer, start, length, `${encoded}\0`);
}

async function fixtureExecutableIdentity(executable) {
  const bytes = await readFile(executable);
  return {
    bytes: bytes.length,
    path: await realpath(executable),
    sha256: sha256(bytes),
  };
}

async function createInventoryFixture(label) {
  const workspace = await mkdtemp(`/data/tmp/opencode/cdr3po-package-inventory-${label}-`);
  const packageRoot = resolve(workspace, 'package');
  const contractPath = resolve(workspace, 'inventory.json');
  await mkdir(packageRoot);
  const payload = Buffer.from('approved payload\n');
  await writeFile(resolve(packageRoot, 'payload.txt'), payload);
  await writeFile(
    resolve(packageRoot, 'package.json'),
    `${JSON.stringify({
      name: '@obenno/inventory-fixture',
      version: '1.0.0',
      license: 'SEE LICENSE IN LICENSES.md',
      cdr3po: {
        researchOnly: true,
        useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
        publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
      },
      files: ['payload.txt'],
    }, null, 2)}\n`,
  );
  await writeFile(
    contractPath,
    `${JSON.stringify({
      schema: 'cdr3po.package-inventory/1',
      package: {
        name: '@obenno/inventory-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        researchOnly: true,
        useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
        publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
      },
      paths: ['package.json', 'payload.txt'],
      controlledPaths: [],
      sha256: { 'payload.txt': sha256(payload) },
    }, null, 2)}\n`,
  );
  return { root: workspace, packageRoot, contractPath };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function canonicalJson(value) {
  return JSON.stringify(sortCanonicalKeys(value), null, 2);
}

function sortCanonicalKeys(value) {
  if (Array.isArray(value)) return value.map(sortCanonicalKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, sortCanonicalKeys(value[key])]),
  );
}
