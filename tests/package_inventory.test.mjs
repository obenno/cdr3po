import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const checker = resolve(root, 'scripts/check-package-inventory.mjs');
const stageControlledPackage = resolve(root, 'scripts/stage-controlled-package.mjs');
const smokeExactProfiles = resolve(root, 'scripts/smoke-exact-profiles.mjs');
const smokePackedConsumer = resolve(root, 'scripts/smoke-packed-consumer.mjs');
const buildPackage = resolve(root, 'scripts/build-package.mjs');
const workerBrowserSmoke = resolve(root, 'tests/worker_browser_smoke.mjs');
const FIXED_CHILD_PID = 424_242;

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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
    await mkdir(resolve(assetsRoot, 'references'), { recursive: true });
    await mkdir(sourceRoot, { recursive: true });
    const payload = Buffer.from('approved software payload\n');
    const stagingHelper = Buffer.from('approved staging helper\n');
    const sidecar = Buffer.from('approved controlled sidecar\n');
    await writeFile(resolve(sourceRoot, 'payload.txt'), payload);
    await writeFile(resolve(sourceRoot, 'staging-helper.txt'), stagingHelper);
    await writeFile(resolve(assetsRoot, 'references/test.fa.gz'), sidecar);
    await writeFile(
      resolve(sourceRoot, 'package.json'),
      `${JSON.stringify({
        name: '@obenno/stage-fixture',
        version: '1.0.0',
        license: 'SEE LICENSE IN LICENSES.md',
        cdr3po: {
          researchOnly: true,
          useLimitation: 'not-validated-for-clinical-diagnosis-or-treatment',
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
        },
        files: ['payload.txt', 'references/**'],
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
    assert.equal(stageReceipt.schema, 'cdr3po.controlled-package-stage/1');
    assert.deepEqual(stageReceipt.paths, ['package.json', 'payload.txt', 'references/test.fa.gz']);
    assert.deepEqual(stageReceipt.stagingPaths, ['staging-helper.txt']);

    const { stdout } = await execFileAsync(
      'npm',
      ['pack', '--dry-run', '--json', '--ignore-scripts'],
      { cwd: output },
    );
    assert.deepEqual(
      JSON.parse(stdout)[0].files.map(({ path }) => path).sort(),
      ['package.json', 'payload.txt', 'references/test.fa.gz'],
    );

    await writeFile(resolve(sourceRoot, 'payload.txt'), 'mutated approved software payload\n');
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
    await rm(workspace, { recursive: true, force: true });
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
    const publicationStatus = 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION';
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
        assert.match(error.stderr, /escapes source root/);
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
        publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
        publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
        publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
        publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
        publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
        publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
            publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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

test('package inventory checker protects every input from its derived workspace cleanup', async () => {
  for (const protectedPath of ['package', 'contract', 'report', 'tarball']) {
    const fixture = await createInventoryFixture(`workspace-${protectedPath}`);
    try {
      const tarball = resolve(fixture.root, 'candidate.tgz');
      const inventoryWorkspace = resolve(dirname(tarball), `.inventory-${FIXED_CHILD_PID}`);
      const fixedPidHook = resolve(fixture.root, 'fixed-pid.mjs');
      let packageRoot = fixture.packageRoot;
      let contractPath = fixture.contractPath;
      let report = resolve(fixture.root, 'report.json');
      let candidate = tarball;
      await mkdir(inventoryWorkspace, { recursive: true });
      const sentinel = resolve(inventoryWorkspace, 'sentinel.txt');
      await writeFile(sentinel, `${protectedPath} sentinel\n`);
      await writeFile(fixedPidHook, `Object.defineProperty(process, 'pid', { value: ${FIXED_CHILD_PID} });\n`);
      if (protectedPath === 'package') packageRoot = inventoryWorkspace;
      if (protectedPath === 'contract') contractPath = resolve(inventoryWorkspace, 'inventory.json');
      if (protectedPath === 'report') report = resolve(inventoryWorkspace, 'report.json');
      if (protectedPath === 'tarball') candidate = inventoryWorkspace;

      await assert.rejects(
        execFileAsync(
          process.execPath,
          [
            '--import', pathToFileURL(fixedPidHook).href,
            checker,
            '--package-root', packageRoot,
            '--contract', contractPath,
            '--report', report,
            '--tarball', candidate,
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
              publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
                publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
            const fixedPidHook = resolve(fixture.root, 'fixed-pid.mjs');
            mutationPath = resolve(dirname(tarball), `.inventory-${FIXED_CHILD_PID}`);
            await writeFile(tarball, 'candidate sentinel\n');
            await writeFile(fixedPidHook, `Object.defineProperty(process, 'pid', { value: ${FIXED_CHILD_PID} });\n`);
            await symlink(target, mutationPath, 'dir');
            command = [
              '--import', pathToFileURL(fixedPidHook).href,
              checker,
              '--package-root', fixture.packageRoot,
              '--contract', fixture.contractPath,
              '--tarball', tarball,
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
        publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
        publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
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
