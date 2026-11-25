import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const checker = resolve(root, 'scripts/check-package-inventory.mjs');
const stageControlledPackage = resolve(root, 'scripts/stage-controlled-package.mjs');
const smokeExactProfiles = resolve(root, 'scripts/smoke-exact-profiles.mjs');
const smokePackedConsumer = resolve(root, 'scripts/smoke-packed-consumer.mjs');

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
        assert.match(error.stderr, /staged package output must not overlap controlled assets root/);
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
        assert.match(error.stderr, /staging receipt must remain outside staged package output/);
        return true;
      },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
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
        assert.match(error.stderr, /smoke workspace must not overlap package root/);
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
        assert.match(error.stderr, /consumer workspace must not overlap tarball/);
        return true;
      },
    );
    assert.equal(await readFile(tarball, 'utf8'), 'candidate sentinel\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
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
