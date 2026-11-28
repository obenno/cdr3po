import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';

import { sha256File, verifyCandidateBinding } from '../scripts/browser-validation-lib.mjs';
import {
  copyInstalledPackageForBrowser,
  setupBrowserExample,
  verifyInstalledPackageInventory,
} from '../scripts/setup-browser-example.mjs';
import { verifyBrowserBuild } from '../scripts/browser-build-contract.mjs';
import {
  browserValidationOptions,
  prepareBrowserProjectLock,
  runBrowserValidation,
  verifyInstalledCandidateBinding,
} from '../scripts/run-browser-example-validation.mjs';
import {
  contentSecurityPolicyForHtml,
  contentTypeForPath,
} from '../scripts/serve-browser-example.mjs';

const controlledRoot = '/data/tmp/opencode';

test('browser validation requires explicit replacement candidate inputs', () => {
  const options = browserValidationOptions();

  assert.equal(options.candidatePath, undefined);
  assert.equal(options.receiptPath, undefined);
  assert.equal(options.workspace, undefined);
  assert.equal(options.contractPath, resolve(import.meta.dirname, '../qualification/browser/candidate.json'));
  assert.equal(options.queryRoot, '/data/tmp/opencode/cdr3po-candidate-natural-v1-762');
  assert.throws(
    () => browserValidationOptions({ candidatePath: '/data/tmp/opencode/candidate.tgz' }),
    /candidate receipt path is required/,
  );
});

test('Pixi browser validation task forwards all controlled input paths', async () => {
  const pixi = await readFile(resolve(import.meta.dirname, '../pixi.toml'), 'utf8');

  assert.match(
    pixi,
    /\[feature\.browser\.tasks\.browser-example-validate\][\s\S]*args\s*=\s*\["candidate",\s*"receipt",\s*"workspace",\s*"query_root"\][\s\S]*cmd\s*=\s*"node scripts\/run-browser-example-validation\.mjs \{\{ candidate \}\} \{\{ receipt \}\} \{\{ workspace \}\} \{\{ query_root \}\}"/u,
  );
});

test('browser documentation never advertises a bare controlled validation task', async () => {
  for (const relative of ['../docs/browser-example.md', '../examples/browser/README.md']) {
    const documentation = await readFile(resolve(import.meta.dirname, relative), 'utf8');
    assert.doesNotMatch(documentation, /^pixi run browser-example-validate\s*$/mu, relative);
    assert.match(
      documentation,
      /pixi run browser-example-validate \\\n\s+\/data\/tmp\/opencode\//u,
      relative,
    );
  }
});

test('browser validation tracks the sealed ticket 19 candidate binding', async () => {
  const contract = JSON.parse(
    await readFile(resolve(import.meta.dirname, '../qualification/browser/candidate.json'), 'utf8'),
  );
  const inventory = JSON.parse(
    await readFile(resolve(import.meta.dirname, '../qualification/browser/installed-inventory.json'), 'utf8'),
  );

  assert.equal(contract.schema, 'cdr3po.browser-candidate-contract/1');
  assert.equal(contract.status, undefined);
  assert.equal(contract.candidate.package, '@obenno/cdr3po');
  assert.equal(contract.candidate.version, '0.2.0');
  assert.equal(contract.candidate.bytes, 339211);
  assert.equal(
    contract.candidate.sha256,
    '42490fd14c79a425d02201984471b65746963f4214af69e72a5f1920e622fa5a',
  );
  assert.equal(
    contract.receipt.sha256,
    '342fb3064777a61e4d586dd3dd2c01002939d5fcc902e583805f05d7f259e2f5',
  );
  assert.equal(contract.source.commit, '6a4aad7b7cdc347d158f514c9b0d729e76a89105');
  assert.equal(contract.source.tree, '6ac9c1b43b09970bdc19d6c332ee24170ab6ddcf');
  assert.equal(inventory.candidateSha256, contract.candidate.sha256);
  assert.equal(inventory.receiptSha256, contract.receipt.sha256);
  assert.deepEqual(inventory.source, {
    commit: contract.source.commit,
    tree: contract.source.tree,
  });
  assert.equal(
    contract.policy.publicationStatus,
    'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
  );
});

test('installed browser inventory binds candidate bytes, receipt, and source', () => {
  const binding = {
    candidateSha256: 'candidate',
    receiptSha256: 'receipt',
    receipt: { source: { commit: 'commit', tree: 'tree' } },
  };
  const inventory = {
    candidateSha256: 'candidate',
    receiptSha256: 'receipt',
    source: { commit: 'commit', tree: 'tree' },
  };

  verifyInstalledCandidateBinding(inventory, binding);
  assert.throws(
    () => verifyInstalledCandidateBinding({ ...inventory, receiptSha256: 'historical' }, binding),
    /installed-package inventory is not bound to the candidate receipt/,
  );
  assert.throws(
    () => verifyInstalledCandidateBinding({ ...inventory, source: { commit: 'historical', tree: 'tree' } }, binding),
    /installed-package inventory is not bound to the candidate source/,
  );
});

test('browser validation rejects an explicitly superseded historical binding', async () => {
  const contract = {
    schema: 'cdr3po.browser-candidate-contract/1',
    status: 'SUPERSEDED_HISTORICAL_CANDIDATE_DO_NOT_USE_FOR_TICKET_19',
  };

  await assert.rejects(
    verifyCandidateBinding({
      candidatePath: resolve(controlledRoot, 'missing-historical-candidate.tgz'),
      receiptPath: resolve(controlledRoot, 'missing-historical-receipt.json'),
      contract,
    }),
    /browser candidate contract is superseded historical evidence/,
  );
});

test('browser validation binds candidate bytes to an exact receipt', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-binding-test-${process.pid}`);

  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    const { candidate, receiptPath, contract, candidateSha256, receiptSha256 } =
      await createCandidateFixture(workspace, {
        source: {
          commit: 'source-commit',
          tree: 'source-tree',
          integrationTip: 'integration-tip',
        },
        policy: {
          researchOnly: true,
          publicationStatus: 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
        },
      });

    const verified = await verifyCandidateBinding({ candidatePath: candidate, receiptPath, contract });
    assert.equal(verified.candidateSha256, candidateSha256);
    assert.equal(verified.receiptSha256, receiptSha256);

    await writeFile(candidate, 'changed candidate bytes');
    await assert.rejects(
      verifyCandidateBinding({ candidatePath: candidate, receiptPath, contract }),
      /candidate SHA-256 mismatch/,
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('localhost server maps WebAssembly, gzip, ESM, and FASTA MIME types explicitly', () => {
  assert.equal(contentTypeForPath('cdr3po.wasm'), 'application/wasm');
  assert.equal(contentTypeForPath('human-bcr@1.fa.gz'), 'application/gzip');
  assert.equal(contentTypeForPath('worker.js'), 'text/javascript; charset=utf-8');
  assert.equal(contentTypeForPath('query.fa'), 'text/plain; charset=utf-8');
});

test('localhost CSP authorizes only the exact generated inline import map', () => {
  const source = '{"imports":{"@obenno/cdr3po":"./vendor/cdr3po/npm/dist/index.js"}}';
  const html = `<script type="importmap">${source}</script>`;
  const digest = createHash('sha256').update(source).digest('base64');
  const policy = contentSecurityPolicyForHtml(html);
  assert.match(policy, new RegExp(`script-src 'self' 'wasm-unsafe-eval' 'sha256-${digest}'`));
  assert.doesNotMatch(policy, /unsafe-inline/u);
  assert.ok(!policy.split(/\s+/u).includes("'unsafe-eval'"));
});

test('controlled install rewrites only the sealed-candidate lock entry for npm ci', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-lock-test-${process.pid}`);
  const projectRoot = resolve(workspace, 'project');
  const candidatePath = resolve(workspace, 'candidate.tgz');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(projectRoot, { recursive: true });
  try {
    await writeFile(candidatePath, 'sealed candidate bytes');
    await writeFile(
      resolve(projectRoot, 'package.json'),
      `${JSON.stringify({
        name: 'fixture',
        version: '0.0.0',
        dependencies: { '@obenno/cdr3po': `file:${candidatePath}` },
        devDependencies: { vite: '8.3.5' },
      }, null, 2)}\n`,
    );
    await writeFile(
      resolve(projectRoot, 'package-lock.json'),
      `${JSON.stringify({
        name: 'fixture',
        version: '0.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: {
          '': {
            name: 'fixture',
            version: '0.0.0',
            dependencies: { '@obenno/cdr3po': 'file:__CDR3PO_CANDIDATE__' },
            devDependencies: { vite: '8.3.5' },
          },
          'node_modules/@obenno/cdr3po': {
            version: '0.1.0',
            resolved: 'file:__CDR3PO_CANDIDATE__',
            integrity: '__CDR3PO_CANDIDATE_INTEGRITY__',
          },
          'node_modules/vite': {
            version: '8.3.5',
            resolved: 'https://registry.npmjs.org/vite/-/vite-8.3.5.tgz',
            integrity: 'sha512-vite',
            dev: true,
          },
        },
      }, null, 2)}\n`,
    );

    const candidateIntegrity = 'sha512-bmV3IGNhbmRpZGF0ZQ==';
    const result = await prepareBrowserProjectLock({
      projectRoot,
      candidatePath,
      candidateIntegrity,
    });
    const lock = JSON.parse(await readFile(resolve(projectRoot, 'package-lock.json'), 'utf8'));
    assert.equal(lock.packages[''].dependencies['@obenno/cdr3po'], `file:${candidatePath}`);
    assert.equal(lock.packages['node_modules/@obenno/cdr3po'].resolved, `file:${candidatePath}`);
    assert.equal(lock.packages['node_modules/@obenno/cdr3po'].integrity, candidateIntegrity);
    assert.equal(lock.packages['node_modules/vite'].integrity, 'sha512-vite');
    assert.equal(result.candidateSpecifier, `file:${candidatePath}`);
    assert.equal(result.candidateIntegrity, candidateIntegrity);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser build contract requires exact copied assets, module graph, and no external references', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-build-test-${process.pid}`);
  const installedRoot = resolve(workspace, 'installed');
  const distRoot = resolve(workspace, 'dist');
  await rm(workspace, { recursive: true, force: true });
  try {
    const files = {
      'npm/dist/assets.js': 'export const asset = true;\n',
      'npm/dist/contracts.js': 'export const contract = true;\n',
      'npm/dist/index.js': 'export const PACKAGE_NAME = "@obenno/cdr3po";\n',
      'npm/dist/direct.js': 'export const direct = true;\n',
      'npm/dist/errors.js': 'export const error = true;\n',
      'npm/dist/metadata.js': 'export const metadata = true;\n',
      'npm/dist/worker.js': 'export const worker = true;\n',
      'npm/dist/worker-protocol.js': 'export const protocol = true;\n',
      'npm/dist/worker-runtime.js': 'export {};\n',
      'npm/dist/cdr3po.wasm': Buffer.from([0, 97, 115, 109]),
      'references/human-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 1]),
      'references/mouse-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 2]),
    };
    for (const [path, bytes] of Object.entries(files)) {
      const installed = resolve(installedRoot, path);
      await mkdir(resolve(installed, '..'), { recursive: true });
      await writeFile(installed, bytes);
      const copied = resolve(distRoot, 'vendor/cdr3po', path);
      await mkdir(resolve(copied, '..'), { recursive: true });
      await writeFile(copied, bytes);
    }
    await mkdir(resolve(distRoot, 'assets/cdr3po/references'), { recursive: true });
    await writeFile(resolve(distRoot, 'assets/cdr3po/cdr3po.wasm'), files['npm/dist/cdr3po.wasm']);
    await writeFile(
      resolve(distRoot, 'assets/cdr3po/references/human-bcr@1.fa.gz'),
      files['references/human-bcr@1.fa.gz'],
    );
    await writeFile(
      resolve(distRoot, 'assets/cdr3po/references/mouse-bcr@1.fa.gz'),
      files['references/mouse-bcr@1.fa.gz'],
    );
    await writeFile(
      resolve(distRoot, 'index.html'),
      '<script type="importmap">{"imports":{"@obenno/cdr3po":"./vendor/cdr3po/npm/dist/index.js","@obenno/cdr3po/direct":"./vendor/cdr3po/npm/dist/direct.js","@obenno/cdr3po/worker":"./vendor/cdr3po/npm/dist/worker.js"}}</script><script type="module" src="./assets/app.js"></script>',
    );
    await mkdir(resolve(distRoot, 'assets'), { recursive: true });
    await writeFile(
      resolve(distRoot, 'assets/app.js'),
      'import "@obenno/cdr3po"; import "@obenno/cdr3po/direct"; import "@obenno/cdr3po/worker";\n',
    );

    const report = await verifyBrowserBuild({ distRoot, installedRoot });
    assert.equal(report.externalUrls.length, 0);
    assert.equal(report.assetDigests.wasm, await sha256File(resolve(installedRoot, 'npm/dist/cdr3po.wasm')));

    await writeFile(resolve(distRoot, 'vendor/cdr3po/npm/dist/errors.js'), 'export const drifted = true;\n');
    await assert.rejects(
      verifyBrowserBuild({ distRoot, installedRoot }),
      /browser build asset drift: vendor\/cdr3po\/npm\/dist\/errors\.js/,
    );
    await writeFile(
      resolve(distRoot, 'vendor/cdr3po/npm/dist/errors.js'),
      files['npm/dist/errors.js'],
    );

    await writeFile(resolve(distRoot, 'assets/app.js'), 'fetch("https://cdn.example/reference.fa.gz");\n');
    await assert.rejects(
      verifyBrowserBuild({ distRoot, installedRoot }),
      /browser build contains an external URL/,
    );

    await writeFile(resolve(distRoot, 'assets/app.js'), 'import "../../npm/src/direct.ts";\n');
    await assert.rejects(
      verifyBrowserBuild({ distRoot, installedRoot }),
      /browser build contains a package-source import/,
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser setup copies only verified installed package assets and creates an integrity mutant', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-copy-test-${process.pid}`);
  const installedRoot = resolve(workspace, 'node_modules/@obenno/cdr3po');
  const publicRoot = resolve(workspace, 'public');
  await rm(workspace, { recursive: true, force: true });
  try {
    const files = {
      'npm/dist/index.js': 'export const PACKAGE_NAME = "@obenno/cdr3po";\n',
      'npm/dist/direct.js': 'export const direct = true;\n',
      'npm/dist/worker.js': 'export const worker = true;\n',
      'npm/dist/worker-runtime.js': 'export {};\n',
      'npm/dist/cdr3po.wasm': Buffer.from([0, 97, 115, 109]),
      'references/human-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 1]),
      'references/mouse-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 2]),
    };
    for (const [path, bytes] of Object.entries(files)) {
      const output = resolve(installedRoot, path);
      await mkdir(resolve(output, '..'), { recursive: true });
      await writeFile(output, bytes);
    }
    const inventory = {
      schema: 'cdr3po.browser-installed-inventory/1',
      package: '@obenno/cdr3po',
      version: '1.0.0',
      candidateSha256: 'test-candidate',
      paths: Object.keys(files).sort(),
      sha256: Object.fromEntries(
        await Promise.all(
          Object.keys(files).map(async (path) => [path, await sha256File(resolve(installedRoot, path))]),
        ),
      ),
    };

    const verified = await verifyInstalledPackageInventory(installedRoot, inventory, '1.0.0');
    assert.deepEqual(verified.paths, inventory.paths);
    const copied = await copyInstalledPackageForBrowser({ installedRoot, publicRoot });

    assert.deepEqual(
      await readFile(resolve(publicRoot, 'vendor/cdr3po/npm/dist/cdr3po.wasm')),
      files['npm/dist/cdr3po.wasm'],
    );
    assert.deepEqual(
      await readFile(resolve(publicRoot, 'assets/cdr3po/references/mouse-bcr@1.fa.gz')),
      files['references/mouse-bcr@1.fa.gz'],
    );
    const exact = await readFile(resolve(publicRoot, 'vendor/cdr3po/references/human-bcr@1.fa.gz'));
    const mutant = await readFile(resolve(publicRoot, 'failures/human-bcr@1-integrity-mutant.fa.gz'));
    assert.equal(mutant.length, exact.length);
    assert.notDeepEqual(mutant, exact);
    assert.equal(
      copied.mutantSourceSha256,
      await sha256File(resolve(installedRoot, 'references/human-bcr@1.fa.gz')),
    );

    await writeFile(resolve(installedRoot, 'unexpected.txt'), 'unexpected');
    await assert.rejects(
      verifyInstalledPackageInventory(installedRoot, inventory, '1.0.0'),
      /installed package inventory mismatch/,
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser setup rejects a workspace symlink escape before deleting protected bytes', async () => {
  const fixtureRoot = resolve(controlledRoot, `cdr3po-browser-symlink-test-${process.pid}`);
  const protectedRoot = resolve(fixtureRoot, 'protected');
  const workspaceLink = resolve(fixtureRoot, 'workspace-link');
  const exampleRoot = resolve(fixtureRoot, 'example');
  const sentinel = resolve(protectedRoot, 'sentinel.txt');
  await rm(fixtureRoot, { recursive: true, force: true });
  await mkdir(protectedRoot, { recursive: true });
  await mkdir(exampleRoot, { recursive: true });
  await writeFile(resolve(exampleRoot, 'package.json'), '{"name":"example"}\n');
  await writeFile(sentinel, 'preserve me');
  const { candidate, receiptPath, contractPath } = await createCandidateFixture(fixtureRoot);
  await symlink(protectedRoot, workspaceLink);

  try {
    await assert.rejects(
      setupBrowserExample({
        candidatePath: candidate,
        receiptPath,
        contractPath,
        workspace: workspaceLink,
        exampleRoot,
      }),
      /browser workspace must not contain symbolic links/,
    );
    assert.equal(await readFile(sentinel, 'utf8'), 'preserve me');
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('controlled validation rejects an overlapping workspace before running npm', async () => {
  const fixtureRoot = resolve(controlledRoot, `cdr3po-browser-overlap-test-${process.pid}`);
  const queryRoot = resolve(fixtureRoot, 'queries');
  await rm(fixtureRoot, { recursive: true, force: true });
  await mkdir(queryRoot, { recursive: true });
  const { candidate, receiptPath, contractPath } = await createCandidateFixture(fixtureRoot);
  try {
    await assert.rejects(
      runBrowserValidation({
        candidatePath: candidate,
        receiptPath,
        contractPath,
        workspace: queryRoot,
        queryRoot,
      }),
      /browser validation workspace must not overlap a protected input/,
    );
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

async function createCandidateFixture(
  workspace,
  {
    source = { commit: 'source', tree: 'tree' },
    policy = { researchOnly: true },
  } = {},
) {
  const candidate = resolve(workspace, 'candidate.tgz');
  const receiptPath = resolve(workspace, 'receipt.json');
  const contractPath = resolve(workspace, 'contract.json');
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  await writeFile(candidate, 'sealed candidate bytes', { mode: 0o600 });
  const candidateSha256 = await sha256File(candidate);
  const receipt = {
    schema: 'cdr3po.ticket8-qualification-receipt/1',
    status: 'QUALIFIED_LOCAL_BYTES_PUBLICATION_BLOCKED',
    source,
    artifact: {
      path: candidate,
      filename: 'candidate.tgz',
      package: '@obenno/cdr3po',
      version: '0.1.0',
      size: 22,
      sha256: candidateSha256,
      integrity: 'sha512-test',
    },
    policy,
  };
  await writeFile(receiptPath, `${JSON.stringify(receipt)}\n`, { mode: 0o600 });
  const receiptSha256 = await sha256File(receiptPath);
  const contract = {
    schema: 'cdr3po.browser-candidate-contract/1',
    candidate: {
      filename: receipt.artifact.filename,
      package: receipt.artifact.package,
      version: receipt.artifact.version,
      bytes: receipt.artifact.size,
      sha256: candidateSha256,
      integrity: receipt.artifact.integrity,
    },
    receipt: {
      sha256: receiptSha256,
      schema: receipt.schema,
      status: receipt.status,
    },
    source,
    policy,
  };
  await writeFile(contractPath, `${JSON.stringify(contract)}\n`, { mode: 0o600 });
  return { candidate, receiptPath, contractPath, contract, candidateSha256, receiptSha256 };
}
