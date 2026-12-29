import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  assertDisjointPaths,
  assertNoSymlinkComponents,
  requireControlledReadPath,
  sha256File,
  verifyCandidateBinding,
} from '../scripts/browser-validation-lib.mjs';
import {
  copyInstalledPackageForBrowser,
  setupBrowserExample,
  verifyInstalledPackageInventory,
} from '../scripts/setup-browser-example.mjs';
import { verifyBrowserBuild } from '../scripts/browser-build-contract.mjs';
import {
  browserValidationOptions,
  materializeRetainedNetworkTraces,
  prepareBrowserProjectLock,
  runBrowserValidation,
  seedBrowserNpmCache,
  spawnBuffered,
  stageBrowserFixtureAndTooling,
  verifyInstalledCandidateBinding,
} from '../scripts/run-browser-example-validation.mjs';
import { retainNetworkTraceFiles } from '../qualification/distribution/network-confinement.mjs';
import {
  createBrowserExampleServer,
  contentSecurityPolicyForHtml,
  contentTypeForPath,
} from '../scripts/serve-browser-example.mjs';

const controlledRoot = '/data/tmp/opencode';
const sdkImports = Object.freeze({
  '@axonflux/cdr3po-wasm': './vendor/cdr3po/npm/dist/index.js',
  '@axonflux/cdr3po-wasm/direct': './vendor/cdr3po/npm/dist/direct.js',
  '@axonflux/cdr3po-wasm/worker': './vendor/cdr3po/npm/dist/worker.js',
});
const importMapScript = `<script type="importmap">${JSON.stringify({ imports: sdkImports })}</script>`;

test('browser validation requires explicit replacement candidate inputs', () => {
  const options = browserValidationOptions();

  assert.equal(options.candidatePath, undefined);
  assert.equal(options.receiptPath, undefined);
  assert.equal(options.contractPath, undefined);
  assert.equal(options.inventoryPath, undefined);
  assert.equal(options.workspace, undefined);
  assert.equal(options.queryRoot, undefined);
  assert.equal(options.fixturePath, undefined);
  assert.throws(
    () => browserValidationOptions({ candidatePath: '/data/tmp/opencode/candidate.tgz' }),
    /candidate receipt path is required/,
  );
  assert.throws(
    () =>
      browserValidationOptions({
        candidatePath: '/data/tmp/opencode/candidate.tgz',
        receiptPath: '/data/tmp/opencode/receipt.json',
      }),
    /candidate contract path is required/,
  );
});

test('Pixi browser validation task forwards all controlled input paths', async () => {
  const pixi = await readFile(resolve(import.meta.dirname, '../pixi.toml'), 'utf8');

  assert.match(
    pixi,
    /\[feature\.browser\.tasks\.browser-example-validate\][\s\S]*args\s*=\s*\["candidate",\s*"receipt",\s*"contract",\s*"inventory",\s*"workspace",\s*"query_root",\s*"fixture"\][\s\S]*cmd\s*=\s*\["node",\s*"scripts\/run-browser-example-validation\.mjs",\s*"\{\{ candidate \}\}",\s*"\{\{ receipt \}\}",\s*"\{\{ contract \}\}",\s*"\{\{ inventory \}\}",\s*"\{\{ workspace \}\}",\s*"\{\{ query_root \}\}",\s*"\{\{ fixture \}\}"\]/u,
  );
});

test('browser documentation supplies offline flags, controlled inputs, and the tooling directory', async () => {
  for (const relative of ['../docs/browser-example.md', '../examples/browser/README.md']) {
    const documentation = await readFile(resolve(import.meta.dirname, relative), 'utf8');
    const commands = documentation.replaceAll(/\\\r?\n[ \t]*/gu, ' ')
      .split(/\r?\n/u)
      .map((line) => line.trim().split(/\s+/u))
      .filter(([program, subcommand, ...args]) =>
        program === 'pixi' && subcommand === 'run' && args.includes('browser-example-validate'));
    assert.ok(commands.length > 0, `${relative}: no standalone browser validation command`);
    for (const args of commands) {
      const taskIndex = args.lastIndexOf('browser-example-validate');
      const inputs = args.slice(taskIndex + 1, -2);
      assert.equal(inputs.length, 7, `${relative}: expected seven controlled inputs`);
      assert.ok(inputs.every((path) => path.startsWith(`${controlledRoot}/`)), relative);
      assert.match(inputs[2], /\/browser-candidate-contract\.json$/u, relative);
      assert.match(inputs[3], /\/browser-installed-inventory\.json$/u, relative);
      assert.deepEqual(args.slice(-2), ['--', '"$BROWSER_TOOLING_ROOT"'], relative);
      const flags = args.slice(2, taskIndex);
      for (const flag of ['--offline', '--locked', '--no-install']) {
        assert.ok(flags.includes(flag), `${relative}: missing Pixi flag ${flag}`);
      }
    }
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

  for (const relative of ['../docs/browser-example.md', '../examples/browser/README.md']) {
    const documentation = await readFile(resolve(import.meta.dirname, relative), 'utf8');
    assert.match(documentation, /historical.*0\.2\.0/is, relative);
    assert.doesNotMatch(
      documentation,
      /tracked browser contract and installed-package inventory bind that exact `1\.0\.0` tarball/iu,
      relative,
    );
  }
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
          publicationStatus: 'APPROVED_FOR_PUBLIC_NPM',
        },
      });

    const verified = await verifyCandidateBinding({ candidatePath: candidate, receiptPath, contract });
    assert.equal(verified.candidateSha256, candidateSha256);
    assert.equal(verified.receiptSha256, receiptSha256);

    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    const cli = { ...receipt.artifact, package: '@axonflux/cdr3po' };
    await writeFile(receiptPath, JSON.stringify({ ...receipt, artifact: cli }));
    await assert.rejects(verifyCandidateBinding({ candidatePath: candidate, receiptPath, contract: {
      ...contract,
      candidate: { ...contract.candidate, package: cli.package },
      receipt: { ...contract.receipt, sha256: await sha256File(receiptPath) },
    } }), /browser candidate package name mismatch/u);

    const falseIntegrity = `sha512-${Buffer.alloc(64).toString('base64')}`;
    receipt.artifact.integrity = falseIntegrity;
    await writeFile(receiptPath, JSON.stringify(receipt));
    await assert.rejects(verifyCandidateBinding({ candidatePath: candidate, receiptPath, contract: {
      ...contract,
      candidate: { ...contract.candidate, integrity: falseIntegrity },
      receipt: { ...contract.receipt, sha256: await sha256File(receiptPath) },
    } }), /candidate npm integrity mismatch/u);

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

test('localhost revalidates only canonical example pack routes and never stores other responses', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-server-length-${process.pid}`);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  const payload = Buffer.from('binary asset bytes\n');
  const packs = [
    'vendor/cdr3po/references/human-bcr@1.fa.gz',
    'vendor/cdr3po/references/mouse-bcr@1.fa.gz',
    'assets/cdr3po/references/human-bcr@1.fa.gz',
    'assets/cdr3po/references/mouse-bcr@1.fa.gz',
    'failures/human-bcr@1-integrity-mutant.fa.gz',
  ];
  const otherFiles = ['queries/query.fa.gz', 'query.fa', 'archive.gz', 'queries/human-bcr@1.fa.gz'];
  for (const path of [...packs, ...otherFiles]) {
    const file = resolve(workspace, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, payload);
  }
  await symlink(resolve(workspace, packs[1]), resolve(workspace, 'alias.fa.gz'));
  const server = await createBrowserExampleServer(workspace);
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', resolveListen);
    });
    const address = server.address();
    assert.equal(typeof address, 'object');
    const origin = `http://127.0.0.1:${address.port}`;
    for (const path of packs) {
      const response = await fetch(`${origin}/${path}`);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('cache-control'), 'private, no-cache', path);
      assert.equal(response.headers.get('content-length'), String(payload.length), path);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), payload, path);
    }
    // A reviewed URL resolving to a different file is no longer a reviewed resource.
    await rm(resolve(workspace, packs[0]));
    await symlink(resolve(workspace, otherFiles[0]), resolve(workspace, packs[0]));
    for (const path of [...otherFiles, 'alias.fa.gz', packs[0], `${packs[1]}?extra=1`]) {
      const other = await fetch(`${origin}/${path}`);
      assert.equal(other.status, 200, path);
      assert.equal(other.headers.get('cache-control'), 'no-store', path);
      await other.arrayBuffer();
    }
    await rm(resolve(workspace, packs[4]));
    const missing = await fetch(`${origin}/${packs[4]}`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
    await missing.text();
  } finally {
    await new Promise((resolveClose, rejectClose) => {
      server.close((error) => (error ? rejectClose(error) : resolveClose()));
    });
    await rm(workspace, { recursive: true, force: true });
  }
});

test('localhost CSP authorizes only the exact generated inline import map', () => {
  const source = JSON.stringify({ imports: sdkImports });
  const html = `<script type="importmap">${source}</script>`;
  const digest = createHash('sha256').update(source).digest('base64');
  const policy = contentSecurityPolicyForHtml(html);
  assert.ok(policy.includes(`script-src 'self' 'wasm-unsafe-eval' 'sha256-${digest}'`));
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
        dependencies: { '@axonflux/cdr3po-wasm': `file:${candidatePath}` },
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
            dependencies: { '@axonflux/cdr3po-wasm': 'file:__CDR3PO_CANDIDATE__' },
            devDependencies: { vite: '8.3.5' },
          },
          'node_modules/@axonflux/cdr3po-wasm': {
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
      candidateVersion: '1.4.0',
    });
    const lock = JSON.parse(await readFile(resolve(projectRoot, 'package-lock.json'), 'utf8'));
    assert.equal(lock.packages[''].dependencies['@axonflux/cdr3po-wasm'], `file:${candidatePath}`);
    assert.equal(lock.packages['node_modules/@axonflux/cdr3po-wasm'].resolved, `file:${candidatePath}`);
    assert.equal(lock.packages['node_modules/@axonflux/cdr3po-wasm'].integrity, candidateIntegrity);
    assert.equal(lock.packages['node_modules/@axonflux/cdr3po-wasm'].version, '1.4.0');
    assert.equal(lock.packages['node_modules/vite'].integrity, 'sha512-vite');
    assert.equal(result.candidateSpecifier, `file:${candidatePath}`);
    assert.equal(result.candidateIntegrity, candidateIntegrity);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser npm cache seed copies only lock-derived current-platform entries', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-cache-seed-${process.pid}`);
  const cacheRoot = resolve(workspace, 'cache');
  const sourceCacheRoot = resolve(workspace, 'source-cache');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    const lockPath = resolve(workspace, 'package-lock.json');
    const resolvedTarball = 'https://registry.npmjs.org/vite/-/vite-8.3.5.tgz';
    const content = Buffer.from('fixture Vite archive bytes');
    const contentDigest = createHash('sha512').update(content).digest('hex');
    const integrity = `sha512-${createHash('sha512').update(content).digest('base64')}`;
    const cacheKey = `make-fetch-happen:request-cache:${resolvedTarball}`;
    const cacheKeyDigest = createHash('sha256').update(cacheKey).digest('hex');
    const indexPath = resolve(
      sourceCacheRoot,
      `index-v5/${cacheKeyDigest.slice(0, 2)}/${cacheKeyDigest.slice(2, 4)}/${cacheKeyDigest.slice(4)}`,
    );
    const contentPath = resolve(
      sourceCacheRoot,
      `content-v2/sha512/${contentDigest.slice(0, 2)}/${contentDigest.slice(2, 4)}/${contentDigest.slice(4)}`,
    );
    const indexEntry = JSON.stringify({
      key: cacheKey,
      integrity,
      time: 1,
      size: content.length,
      metadata: {
        time: 1,
        url: resolvedTarball,
        reqHeaders: {},
        resHeaders: { 'cache-control': 'public, immutable, max-age=31557600' },
        options: { compress: true },
      },
    });
    const indexLine = `\n${createHash('sha1').update(indexEntry).digest('hex')}\t${indexEntry}`;
    await mkdir(resolve(indexPath, '..'), { recursive: true, mode: 0o700 });
    await mkdir(resolve(contentPath, '..'), { recursive: true, mode: 0o700 });
    await writeFile(indexPath, indexLine);
    await writeFile(contentPath, content);
    await writeFile(
      lockPath,
      `${JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { devDependencies: { vite: '8.3.5' } },
          'node_modules/vite': {
            version: '8.3.5',
            resolved: resolvedTarball,
            integrity,
          },
          'node_modules/fsevents': {
            version: '2.3.3',
            resolved: 'https://registry.npmjs.org/fsevents/-/fsevents-2.3.3.tgz',
            integrity: 'sha512-5xoDfX+fL7faATnagmWPpbFtwh/R77WmMMqqHGS65C3vvB0YHrgF+B1YmZ3441tMj5n63k0212XNoJwzlhffQw==',
            os: ['darwin'],
          },
        },
      }, null, 2)}\n`,
    );

    const seed = await seedBrowserNpmCache({ lockPath, cacheRoot, sourceCacheRoot });
    assert.equal(seed.schema, 'cdr3po.browser-npm-cache-seed/1');
    assert.equal(seed.entryCount, 1);
    assert.equal(seed.fileCount, 2);
    assert.deepEqual(seed.entries.map((entry) => entry.packagePath), ['node_modules/vite']);
    assert.deepEqual(seed.entries[0].content, {
      path: `_cacache/content-v2/sha512/${contentDigest.slice(0, 2)}/${contentDigest.slice(2, 4)}/${contentDigest.slice(4)}`,
      bytes: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
    });
    assert.deepEqual(seed.entries[0].index, {
      path: `_cacache/index-v5/${cacheKeyDigest.slice(0, 2)}/${cacheKeyDigest.slice(2, 4)}/${cacheKeyDigest.slice(4)}`,
      bytes: Buffer.byteLength(indexLine),
      sha256: createHash('sha256').update(indexLine).digest('hex'),
    });
    assert.equal(seed.bytes, Buffer.byteLength(indexLine) + content.length);
    const files = [];
    async function visit(directory) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const absolute = resolve(directory, entry.name);
        if (entry.isDirectory()) await visit(absolute);
        else files.push(absolute);
      }
    }
    await visit(cacheRoot);
    assert.equal(files.length, 2);
    assert.ok(files.every((file) => file.includes('/_cacache/')));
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
      'npm/dist/index.js': 'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";\n',
      'npm/dist/direct.js': 'export const direct = true;\n',
      'npm/dist/errors.js': 'export const error = true;\n',
      'npm/dist/metadata.js': 'export const metadata = true;\n',
      'npm/dist/worker.js': 'export const worker = true;\n',
      'npm/dist/worker-protocol.js': 'export const protocol = true;\n',
      'npm/dist/worker-runtime.js': 'post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record, binding });\n',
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
      `${importMapScript}<script type="module" src="./assets/app.js"></script>`,
    );
    await mkdir(resolve(distRoot, 'assets'), { recursive: true });
    await writeFile(
      resolve(distRoot, 'assets/app.js'),
      'import "@axonflux/cdr3po-wasm"; import "@axonflux/cdr3po-wasm/direct"; import "@axonflux/cdr3po-wasm/worker";\n',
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
  const installedRoot = resolve(workspace, 'node_modules/@axonflux/cdr3po-wasm');
  const publicRoot = resolve(workspace, 'public');
  await rm(workspace, { recursive: true, force: true });
  try {
    const files = {
      'npm/dist/index.js': 'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";\n',
      'npm/dist/direct.js': 'export const direct = true;\n',
      'npm/dist/worker.js': 'export const worker = true;\n',
      'npm/dist/worker-runtime.js': 'post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record, binding });\n',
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
      package: '@axonflux/cdr3po-wasm',
      version: '1.4.0',
      candidateSha256: 'test-candidate',
      paths: Object.keys(files).sort(),
      sha256: Object.fromEntries(
        await Promise.all(
          Object.keys(files).map(async (path) => [path, await sha256File(resolve(installedRoot, path))]),
        ),
      ),
    };

    const verified = await verifyInstalledPackageInventory(installedRoot, inventory, '1.4.0');
    assert.deepEqual(verified.paths, inventory.paths);
    await assert.rejects(
      verifyInstalledPackageInventory(installedRoot, { ...inventory, package: '@axonflux/cdr3po' }, '1.4.0'),
      /installed package name mismatch/,
    );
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
      verifyInstalledPackageInventory(installedRoot, inventory, '1.4.0'),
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
  const { candidate, receiptPath, contractPath, inventoryPath } = await createCandidateFixture(fixtureRoot);
  await symlink(protectedRoot, workspaceLink);

  try {
    await assert.rejects(
      setupBrowserExample({
        candidatePath: candidate,
        receiptPath,
        contractPath,
        inventoryPath,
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
  const oldTraceRoot = resolve(fixtureRoot, '.queries-smoke-network-audit');
  await rm(fixtureRoot, { recursive: true, force: true });
  await mkdir(queryRoot, { recursive: true });
  await mkdir(oldTraceRoot);
  await writeFile(resolve(oldTraceRoot, 'previous-run.txt'), 'keep previous trace');
  const { candidate, receiptPath, contractPath, inventoryPath } = await createCandidateFixture(fixtureRoot);
  try {
    await assert.rejects(
      runBrowserValidation({
        candidatePath: candidate,
        receiptPath,
        contractPath,
        inventoryPath,
        workspace: queryRoot,
        queryRoot,
        fixturePath: candidate,
      }),
      /browser validation workspace must not overlap a protected input/,
    );
    assert.equal(await readFile(resolve(oldTraceRoot, 'previous-run.txt'), 'utf8'), 'keep previous trace');
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('controlled browser setup rejects malformed UTF-8 even inside a JSON string', async () => {
  const fixtureRoot = resolve(controlledRoot, `cdr3po-browser-utf8-test-${process.pid}`);
  const workspace = resolve(fixtureRoot, 'workspace');
  const { candidate, receiptPath, contractPath, inventoryPath } = await createCandidateFixture(fixtureRoot);
  try {
    const valid = (await readFile(contractPath, 'utf8')).trimEnd();
    await writeFile(contractPath, Buffer.concat([
      Buffer.from(`${valid.slice(0, -1)},"note":"`), Buffer.from([0xff]), Buffer.from('"}\n'),
    ]));
    await assert.rejects(
      setupBrowserExample({ candidatePath: candidate, receiptPath, contractPath, inventoryPath, workspace }),
      /browser candidate contract contains invalid UTF-8/,
    );
    await assert.rejects(() => readdir(workspace), { code: 'ENOENT' });
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('standalone CLI accepts explicit controlled browser tooling and leaves preflight outputs untouched', async () => {
  const fixtureRoot = resolve(controlledRoot, `cdr3po-browser-cli-test-${process.pid}`);
  const workspace = resolve(fixtureRoot, 'workspace');
  const toolingRoot = resolve(fixtureRoot, 'tooling');
  const queryRoot = resolve(fixtureRoot, 'queries');
  const { candidate, receiptPath, contractPath, inventoryPath } = await createCandidateFixture(fixtureRoot);
  try {
    await mkdir(toolingRoot);
    await mkdir(queryRoot);
    for (const file of ['browser_example_smoke.mjs', 'serve-browser-example.mjs', 'browser_example_playwright.py']) {
      await writeFile(resolve(toolingRoot, file), 'synthetic tooling fixture\n');
    }
    // A valid path set reaches inventory validation without launching any tool.
    await writeFile(inventoryPath, Buffer.from([0x22, 0xff, 0x22]));
    const command = resolve(import.meta.dirname, '../scripts/run-browser-example-validation.mjs');
    const paths = [candidate, receiptPath, contractPath, inventoryPath, workspace, queryRoot, candidate];
    const runCli = (...args) => spawnSync(process.execPath, [command, ...paths, ...args], { encoding: 'utf8' });
    const supplied = runCli(toolingRoot);
    assert.equal(supplied.status, 1, supplied.stderr);
    assert.match(supplied.stderr, /browser installed-package inventory contains invalid UTF-8/u);
    const defaulted = runCli();
    assert.equal(defaulted.status, 1, defaulted.stderr);
    assert.match(defaulted.stderr, /browser tooling .* must be below/u);
    await assert.rejects(() => readdir(workspace), { code: 'ENOENT' });
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('path disjointness rejects ..-prefixed children while containment accepts them', async () => {
  const fixtureRoot = resolve(controlledRoot, `cdr3po-browser-dotdot-test-${process.pid}`);
  const workspace = resolve(fixtureRoot, 'ws');
  const dotDotChild = resolve(workspace, '..candidate.tgz');
  const dotDotSibling = resolve(fixtureRoot, '..sibling.tgz');
  await rm(fixtureRoot, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    await writeFile(dotDotChild, 'protected child\n', { mode: 0o600 });
    await writeFile(dotDotSibling, 'disjoint sibling\n', { mode: 0o600 });

    await requireControlledReadPath(dotDotChild, 'dot-dot child');
    await assertNoSymlinkComponents(workspace, dotDotChild, 'dot-dot child');
    await assertDisjointPaths(workspace, dotDotSibling, 'sibling must be disjoint');

    await assert.rejects(
      assertDisjointPaths(workspace, dotDotChild, 'must reject ..-prefixed child'),
      /must reject \.\.-prefixed child/,
    );
    await assert.rejects(
      assertDisjointPaths(dotDotChild, workspace, 'must reject parent of ..-prefixed child'),
      /must reject parent of \.\.-prefixed child/,
    );
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('localhost server enforces GET/HEAD methods, handles HEAD without body, serves ..-prefixed files, and sets CORP on errors', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-server-methods-${process.pid}`);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  const html = '<!doctype html><script type="importmap">{"imports":{}}</script>\n';
  const dotDotPayload = Buffer.from('dot-dot asset\n');
  await writeFile(resolve(workspace, 'index.html'), html);
  await writeFile(resolve(workspace, '..dot-asset.txt'), dotDotPayload);
  const server = await createBrowserExampleServer(workspace);
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', resolveListen);
    });
    const { port } = server.address();
    const origin = `http://127.0.0.1:${port}`;

    for (const method of ['POST', 'PUT', 'DELETE']) {
      const rejected = await fetch(`${origin}/index.html`, { method });
      assert.equal(rejected.status, 405, method);
      assert.equal(rejected.headers.get('allow'), 'GET, HEAD', method);
      assert.equal(rejected.headers.get('cross-origin-resource-policy'), 'same-origin', method);
      assert.equal(await rejected.text(), 'method not allowed', method);
    }

    const headHtml = await fetch(`${origin}/index.html`, { method: 'HEAD' });
    assert.equal(headHtml.status, 200);
    assert.equal(headHtml.headers.get('content-length'), String(Buffer.byteLength(html)));
    assert.ok(headHtml.headers.get('content-security-policy')?.includes('sha256-'));
    assert.equal(await headHtml.text(), '');

    const dotDotResponse = await fetch(`${origin}/..dot-asset.txt`);
    assert.equal(dotDotResponse.status, 200);
    assert.deepEqual(Buffer.from(await dotDotResponse.arrayBuffer()), dotDotPayload);

    const missing = await fetch(`${origin}/missing.txt`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cross-origin-resource-policy'), 'same-origin');
    await missing.text();

    const headMissing = await fetch(`${origin}/missing.txt`, { method: 'HEAD' });
    assert.equal(headMissing.status, 404);
    assert.equal(headMissing.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(await headMissing.text(), '');
  } finally {
    await new Promise((resolveClose, rejectClose) => {
      server.close((error) => (error ? rejectClose(error) : resolveClose()));
    });
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser setup cleans up mkdtemp staging on failure and accepts dot-prefixed workspaces', async () => {
  const fixtureRoot = resolve(controlledRoot, `cdr3po-browser-setup-staging-${process.pid}`);
  const workspace = resolve(fixtureRoot, '.hidden-workspace');
  const brokenExample = resolve(fixtureRoot, 'broken-example');
  const validExample = resolve(fixtureRoot, 'valid-example');
  await rm(fixtureRoot, { recursive: true, force: true });
  await mkdir(brokenExample, { recursive: true, mode: 0o700 });
  await mkdir(validExample, { recursive: true, mode: 0o700 });
  try {
    const { candidate, receiptPath, contractPath, inventoryPath } = await createCandidateFixture(fixtureRoot);
    await writeFile(resolve(brokenExample, 'package.json'), '{ invalid json');
    await writeFile(resolve(validExample, 'package.json'), '{"name":"valid","dependencies":{}}\n');

    await assert.rejects(
      setupBrowserExample({
        candidatePath: candidate,
        receiptPath,
        contractPath,
        inventoryPath,
        workspace,
        exampleRoot: brokenExample,
      }),
      /browser package manifest must be valid JSON/,
    );
    const afterFailureEntries = await readdir(fixtureRoot);
    assert.ok(
      !afterFailureEntries.some((name) => name.includes('staging')),
      `leaked staging directory: ${afterFailureEntries.join(', ')}`,
    );

    const result = await setupBrowserExample({
      candidatePath: candidate,
      receiptPath,
      contractPath,
      inventoryPath,
      workspace,
      exampleRoot: validExample,
    });
    assert.equal(result.projectRoot, resolve(workspace, 'project'));
    const manifest = JSON.parse(await readFile(resolve(result.projectRoot, 'package.json'), 'utf8'));
    assert.deepEqual(manifest.dependencies, { '@axonflux/cdr3po-wasm': `file:${candidate}` });
    const afterSuccessEntries = await readdir(fixtureRoot);
    assert.ok(!afterSuccessEntries.some((name) => name.includes('staging')));
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('browser npm cache seed deduplicates duplicate lock entries and writes verified bytes with 0o600', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-cache-dedupe-${process.pid}`);
  const cacheRoot = resolve(workspace, 'cache');
  const sourceCacheRoot = resolve(workspace, 'source-cache');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    const lockPath = resolve(workspace, 'package-lock.json');
    const resolvedTarball = 'https://registry.npmjs.org/dup/-/dup-1.0.0.tgz';
    const content = Buffer.from('duplicate package archive bytes');
    const contentDigest = createHash('sha512').update(content).digest('hex');
    const integrity = `sha512-${createHash('sha512').update(content).digest('base64')}`;
    const cacheKey = `make-fetch-happen:request-cache:${resolvedTarball}`;
    const cacheKeyDigest = createHash('sha256').update(cacheKey).digest('hex');
    const indexPath = resolve(
      sourceCacheRoot,
      `index-v5/${cacheKeyDigest.slice(0, 2)}/${cacheKeyDigest.slice(2, 4)}/${cacheKeyDigest.slice(4)}`,
    );
    const contentPath = resolve(
      sourceCacheRoot,
      `content-v2/sha512/${contentDigest.slice(0, 2)}/${contentDigest.slice(2, 4)}/${contentDigest.slice(4)}`,
    );
    const indexEntry = JSON.stringify({
      key: cacheKey,
      integrity,
      time: 1,
      size: content.length,
      metadata: { time: 1, url: resolvedTarball, reqHeaders: {}, resHeaders: {}, options: { compress: true } },
    });
    const indexLine = `\n${createHash('sha1').update(indexEntry).digest('hex')}\t${indexEntry}`;
    await mkdir(dirname(indexPath), { recursive: true, mode: 0o700 });
    await mkdir(dirname(contentPath), { recursive: true, mode: 0o700 });
    await writeFile(indexPath, indexLine, { mode: 0o644 });
    await writeFile(contentPath, content, { mode: 0o644 });
    await writeFile(
      lockPath,
      `${JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { devDependencies: { dup: '1.0.0' } },
          'node_modules/dup': { version: '1.0.0', resolved: resolvedTarball, integrity },
          'node_modules/nested/node_modules/dup': { version: '1.0.0', resolved: resolvedTarball, integrity },
        },
      }, null, 2)}\n`,
    );

    const seed = await seedBrowserNpmCache({ lockPath, cacheRoot, sourceCacheRoot });
    assert.equal(seed.entryCount, 1);
    assert.equal(seed.fileCount, 2);
    const { stat } = await import('node:fs/promises');
    const seededContentPath = resolve(cacheRoot, seed.entries[0].content.path);
    assert.equal((await stat(seededContentPath)).mode & 0o777, 0o600);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser build contract scans .mjs, .cjs, .svg, and .map files case-insensitively', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-build-ext-test-${process.pid}`);
  const installedRoot = resolve(workspace, 'installed');
  const distRoot = resolve(workspace, 'dist');
  await rm(workspace, { recursive: true, force: true });
  try {
    const files = {
      'npm/dist/index.js': 'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";\n',
      'npm/dist/cdr3po.wasm': Buffer.from([0, 97, 115, 109]),
      'references/human-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 1]),
      'references/mouse-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 2]),
    };
    for (const [path, bytes] of Object.entries(files)) {
      await mkdir(dirname(resolve(installedRoot, path)), { recursive: true });
      await writeFile(resolve(installedRoot, path), bytes);
      await mkdir(dirname(resolve(distRoot, 'vendor/cdr3po', path)), { recursive: true });
      await writeFile(resolve(distRoot, 'vendor/cdr3po', path), bytes);
    }
    await mkdir(resolve(distRoot, 'assets/cdr3po/references'), { recursive: true });
    await writeFile(resolve(distRoot, 'assets/cdr3po/cdr3po.wasm'), files['npm/dist/cdr3po.wasm']);
    await writeFile(resolve(distRoot, 'assets/cdr3po/references/human-bcr@1.fa.gz'), files['references/human-bcr@1.fa.gz']);
    await writeFile(resolve(distRoot, 'assets/cdr3po/references/mouse-bcr@1.fa.gz'), files['references/mouse-bcr@1.fa.gz']);
    await writeFile(
      resolve(distRoot, 'index.html'),
      `${importMapScript}<script type="module" src="./assets/app.mjs"></script>`,
    );

    for (const filename of ['assets/chunk.mjs', 'assets/helper.cjs', 'assets/icon.svg', 'assets/app.js.map', 'assets/UPPER.MJS']) {
      const target = resolve(distRoot, filename);
      await writeFile(target, 'https://cdn.example/leak\n');
      await assert.rejects(
        verifyBrowserBuild({ distRoot, installedRoot }),
        /browser build contains an external URL/,
        filename,
      );
      await rm(target);
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('spawnBuffered kills process-group grandchildren and waits for close on timeout and maxBuffer overflow', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-spawn-buffered-${process.pid}`);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    const pidFile = resolve(workspace, 'grandchild.pid');
    await assert.rejects(
      spawnBuffered(
        process.execPath,
        [
          '-e',
          `const { spawn } = require('node:child_process');
           const fs = require('node:fs');
           const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
           fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
           setInterval(() => {}, 1000);`,
        ],
        { cwd: workspace, env: process.env, maxBuffer: 1024 * 1024, timeout: 400 },
      ),
      /timed out/,
    );
    const grandchildPid = Number(await readFile(pidFile, 'utf8'));
    assert.ok(Number.isSafeInteger(grandchildPid) && grandchildPid > 0);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    assert.throws(() => process.kill(grandchildPid, 0), { code: 'ESRCH' });

    await assert.rejects(
      spawnBuffered(
        process.execPath,
        ['-e', 'process.stdout.write("A".repeat(4096)); setInterval(() => {}, 1000);'],
        { cwd: workspace, env: process.env, maxBuffer: 512, timeout: 5_000 },
      ),
      /output exceeded the configured byte limit/,
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser example CSS and DOM meet WCAG AA failure contrast and keyboard/non-color accessibility contracts', async () => {
  const html = await readFile(resolve(import.meta.dirname, '../examples/browser/index.html'), 'utf8');
  const css = await readFile(resolve(import.meta.dirname, '../examples/browser/src/style.css'), 'utf8');
  const mainJs = await readFile(resolve(import.meta.dirname, '../examples/browser/src/main.js'), 'utf8');
  assert.match(html, /<meta name="color-scheme" content="dark" \/>/u);
  assert.match(css, /#overall-status\.failed\s*\{[^}]*background:\s*#b32634/u);
  assert.doesNotMatch(css, /#d85b65/u);
  assert.match(css, /:focus-visible\s*\{[^}]*outline:/u);
  assert.match(mainJs, /pre\.tabIndex\s*=\s*0;/u);
  assert.match(mainJs, /pre\.setAttribute\('role',\s*'region'\);/u);
  assert.match(mainJs, /pre\.setAttribute\('aria-label',/u);
  assert.match(mainJs, /window\.addEventListener\('pagehide',\s*\(\)\s*=>\s*\{\s*disposeAll\(\);\s*\}\);/u);
  assert.match(mainJs, /status === 'passed' \? 'PASS' : 'FAIL'/u);
});

test('browser verification rejects symlinked installed root, extra vendor dist files, non-origin targets, and relative receipt artifact paths', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-review2-${process.pid}`);
  const installedRoot = resolve(workspace, 'installed');
  const installedLink = resolve(workspace, 'installed-link');
  const distRoot = resolve(workspace, 'dist');
  await rm(workspace, { recursive: true, force: true });
  try {
    const files = {
      'npm/dist/index.js': 'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";\n',
      'npm/dist/cdr3po.wasm': Buffer.from([0, 97, 115, 109]),
      'references/human-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 1]),
      'references/mouse-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 2]),
    };
    for (const [path, bytes] of Object.entries(files)) {
      await mkdir(dirname(resolve(installedRoot, path)), { recursive: true });
      await writeFile(resolve(installedRoot, path), bytes);
      await mkdir(dirname(resolve(distRoot, 'vendor/cdr3po', path)), { recursive: true });
      await writeFile(resolve(distRoot, 'vendor/cdr3po', path), bytes);
    }
    await symlink(installedRoot, installedLink, 'dir');
    const inventory = {
      schema: 'cdr3po.browser-installed-inventory/1',
      package: '@axonflux/cdr3po-wasm',
      version: '1.4.0',
      candidateSha256: 'test-candidate',
      paths: Object.keys(files).sort(),
      sha256: Object.fromEntries(
        await Promise.all(
          Object.keys(files).map(async (path) => [path, await sha256File(resolve(installedRoot, path))]),
        ),
      ),
    };
    await assert.rejects(
      verifyInstalledPackageInventory(installedLink, inventory, '1.4.0'),
      /installed package root must be a directory/,
    );

    await mkdir(resolve(distRoot, 'assets/cdr3po/references'), { recursive: true });
    await writeFile(resolve(distRoot, 'assets/cdr3po/cdr3po.wasm'), files['npm/dist/cdr3po.wasm']);
    await writeFile(resolve(distRoot, 'assets/cdr3po/references/human-bcr@1.fa.gz'), files['references/human-bcr@1.fa.gz']);
    await writeFile(resolve(distRoot, 'assets/cdr3po/references/mouse-bcr@1.fa.gz'), files['references/mouse-bcr@1.fa.gz']);
    await writeFile(
      resolve(distRoot, 'index.html'),
      `${importMapScript}<script type="module" src="./assets/app.js"></script>`,
    );
    await writeFile(resolve(distRoot, 'vendor/cdr3po/npm/dist/unapproved.wasm'), Buffer.from([0, 97, 115, 109]));
    await assert.rejects(
      verifyBrowserBuild({ distRoot, installedRoot }),
      /browser build vendor\/cdr3po\/npm\/dist inventory mismatch/,
    );
    await rm(resolve(distRoot, 'vendor/cdr3po/npm/dist/unapproved.wasm'));

    await writeFile(
      resolve(distRoot, 'index.html'),
      `<script type="importmap">${JSON.stringify({ imports: { ...sdkImports, extra: './extra.js' } })}</script>` +
        '<script type="module" src="./assets/app.js"></script>',
    );
    await assert.rejects(
      verifyBrowserBuild({ distRoot, installedRoot }),
      /browser import map contains unexpected entries/,
    );

    const { candidate, receiptPath, contract } = await createCandidateFixture(resolve(workspace, 'relative-receipt'));
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    receipt.artifact.path = 'relative/candidate.tgz';
    await writeFile(receiptPath, `${JSON.stringify(receipt)}\n`);
    await assert.rejects(
      verifyCandidateBinding({
        candidatePath: candidate,
        receiptPath,
        contract: { ...contract, receipt: { ...contract.receipt, sha256: await sha256File(receiptPath) } },
      }),
      /receipt artifact path must be absolute/,
    );

    const server = await createBrowserExampleServer(distRoot);
    try {
      await new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(0, '127.0.0.1', resolveListen);
      });
      const { port } = server.address();
      const { createConnection } = await import('node:net');
      const rawStatus = await new Promise((resolveStatus, rejectStatus) => {
        const socket = createConnection({ host: '127.0.0.1', port });
        let responseText = '';
        socket.once('connect', () => {
          socket.write('GET //evil.example/index.html HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
        });
        socket.setEncoding('utf8');
        socket.on('data', (chunk) => {
          responseText += chunk;
        });
        socket.once('end', () => resolveStatus(responseText.split('\r\n')[0]));
        socket.once('error', rejectStatus);
      });
      assert.match(rawStatus, /^HTTP\/1\.1 400 /u);
    } finally {
      await new Promise((resolveClose, rejectClose) => {
        server.close((error) => (error ? rejectClose(error) : resolveClose()));
      });
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('serve-browser-example CLI binds ephemeral port 0 and reports actual loopback URL', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-server-port0-${process.pid}`);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  const { spawn } = await import('node:child_process');
  try {
    await writeFile(resolve(workspace, 'index.html'), '<!doctype html><p>ok</p>\n');
    const serverScript = resolve(import.meta.dirname, '../scripts/serve-browser-example.mjs');
    const child = spawn(process.execPath, [serverScript, workspace, '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      const url = await new Promise((resolveUrl, rejectUrl) => {
        let buffer = '';
        const timeout = setTimeout(() => rejectUrl(new Error('server timed out')), 5_000);
        child.stdout.setEncoding('utf8').on('data', (chunk) => {
          buffer += chunk;
          const match = buffer.match(/^cdr3po browser example: (http:\/\/127\.0\.0\.1:(\d+)\/)/mu);
          if (match !== null) {
            clearTimeout(timeout);
            resolveUrl(match[1]);
          }
        });
        child.once('exit', (code, signal) => {
          clearTimeout(timeout);
          rejectUrl(new Error(`server exited early (${code}, ${signal})`));
        });
        child.once('error', (error) => {
          clearTimeout(timeout);
          rejectUrl(error);
        });
      });
      const parsed = new URL(url);
      assert.ok(Number(parsed.port) > 0);
      const response = await fetch(url);
      assert.equal(response.status, 200);
      assert.equal(await response.text(), '<!doctype html><p>ok</p>\n');
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise((resolveExit) => {
          child.once('exit', resolveExit);
          child.kill('SIGTERM');
        });
      }
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('serve-browser-example CLI rejects empty and whitespace PORT arguments', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-server-invalid-port-${process.pid}`);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    await writeFile(resolve(workspace, 'index.html'), '<!doctype html><p>ok</p>\n');
    const serverScript = resolve(import.meta.dirname, '../scripts/serve-browser-example.mjs');
    for (const invalidPort of ['', '   ', ' 4173 ']) {
      const result = spawnSync(process.execPath, [serverScript, workspace, invalidPort], {
        encoding: 'utf8',
        timeout: 5_000,
      });
      assert.equal(result.status, 1, JSON.stringify(invalidPort));
      assert.equal(result.stdout, '', JSON.stringify(invalidPort));
      assert.match(result.stderr, /PORT must be valid/u, JSON.stringify(invalidPort));
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('stageBrowserFixtureAndTooling copies symlinked controlled inputs as regular files', async () => {
  const rootDir = resolve(controlledRoot, `cdr3po-browser-stage-symlinks-${process.pid}`);
  const targetsDir = resolve(rootDir, 'targets');
  const linksDir = resolve(rootDir, 'links');
  const workspaceRoot = resolve(rootDir, 'workspace');
  const projectRoot = resolve(workspaceRoot, 'project');
  await rm(rootDir, { recursive: true, force: true });
  await mkdir(targetsDir, { recursive: true, mode: 0o700 });
  await mkdir(linksDir, { recursive: true, mode: 0o700 });
  await mkdir(projectRoot, { recursive: true, mode: 0o700 });
  try {
    const repoRoot = resolve(import.meta.dirname, '..');
    const fixtureTarget = resolve(targetsDir, 'trust4_port_toy.fa');
    const fixtureLink = resolve(linksDir, 'trust4_port_toy.fa');
    await copyFile(resolve(repoRoot, 'tests/fixtures/trust4_port_toy.fa'), fixtureTarget);
    await symlink(fixtureTarget, fixtureLink);

    const toolingFiles = {
      smoke: 'tests/browser_example_smoke.mjs',
      server: 'scripts/serve-browser-example.mjs',
      playwright: 'tests/browser_example_playwright.py',
    };
    const toolingPaths = {};
    for (const [key, relPath] of Object.entries(toolingFiles)) {
      const filename = relPath.split('/').at(-1);
      const target = resolve(targetsDir, filename);
      const link = resolve(linksDir, filename);
      await copyFile(resolve(repoRoot, relPath), target);
      await symlink(target, link);
      toolingPaths[key] = key === 'server' ? `${linksDir}/sub/../${filename}` : link;
    }

    const toolingRoot = await stageBrowserFixtureAndTooling({
      fixturePath: fixtureLink,
      toolingPaths,
      projectRoot,
      workspaceRoot,
    });
    const stagedFixture = resolve(projectRoot, 'public/fixtures/trust4_port_toy.fa');
    const stagedFiles = [
      stagedFixture,
      resolve(toolingRoot, 'browser_example_smoke.mjs'),
      resolve(toolingRoot, 'serve-browser-example.mjs'),
      resolve(toolingRoot, 'browser_example_playwright.py'),
    ];
    for (const staged of stagedFiles) {
      const info = await lstat(staged);
      assert.equal(info.isSymbolicLink(), false, `${staged} must not be a symlink`);
      assert.equal(info.isFile(), true, `${staged} must be a regular file`);
    }

    // Removing original targets/links must not break the staged copies.
    await rm(targetsDir, { recursive: true, force: true });
    await rm(linksDir, { recursive: true, force: true });
    assert.equal(
      await sha256File(stagedFixture),
      await sha256File(resolve(repoRoot, 'tests/fixtures/trust4_port_toy.fa')),
    );
    for (const relPath of Object.values(toolingFiles)) {
      const filename = relPath.split('/').at(-1);
      assert.equal(
        await sha256File(resolve(toolingRoot, filename)),
        await sha256File(resolve(repoRoot, relPath)),
      );
    }

    const validationScript = await readFile(
      resolve(repoRoot, 'scripts/run-browser-example-validation.mjs'),
      'utf8',
    );
    assert.doesNotMatch(validationScript, /\bcp\s*\(/u);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('materializeRetainedNetworkTraces populates recorded evidenceRoot trace paths while preserving retained physicalPath files', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-materialize-traces-${process.pid}`);
  const evidenceRoot = resolve(workspace, 'browser-evidence');
  const rawTraceDir = resolve(workspace, 'raw-traces');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(rawTraceDir, { recursive: true, mode: 0o700 });
  try {
    const phases = [
      ['install', 'node-install-1', { 'trace.101': Buffer.from('execve("/bin/node")\n'), 'trace.102': Buffer.from('') }],
      ['build', 'node-build-2', { 'trace.201': Buffer.from('execve("/bin/vite")\n') }],
      ['smoke', 'node-smoke-3', { 'trace.301': Buffer.from('connect(127.0.0.1)\n') }],
    ];
    const retainedByPhase = {};
    for (const [phase, traceId, files] of phases) {
      const entries = [];
      for (const [name, bytes] of Object.entries(files)) {
        const rawPath = resolve(rawTraceDir, `${phase}-${name}`);
        await writeFile(rawPath, bytes, { mode: 0o600 });
        entries.push({ file: rawPath, bytes });
      }
      retainedByPhase[phase] = retainNetworkTraceFiles(
        resolve(rawTraceDir, phase),
        resolve(workspace, 'retained-network-traces', phase, traceId),
        entries,
        resolve(evidenceRoot, 'network-traces', phase, traceId),
      );
    }

    // Before materialization (after smoke resets evidenceRoot), recorded paths do not exist yet,
    // while physicalPath files live under retained-network-traces/.
    await rm(evidenceRoot, { recursive: true, force: true });
    await mkdir(resolve(evidenceRoot, 'playwright'), { recursive: true, mode: 0o700 });
    for (const retained of Object.values(retainedByPhase)) {
      for (const trace of retained.files) {
        await assert.rejects(() => lstat(trace.path), { code: 'ENOENT' });
        const physicalInfo = await lstat(trace.physicalPath);
        assert.equal(physicalInfo.isFile(), true);
      }
    }

    const materialized = await materializeRetainedNetworkTraces(
      [retainedByPhase.install, retainedByPhase.build, retainedByPhase.smoke],
      { evidenceRoot },
    );
    assert.equal(materialized.length, 4);

    // Simulate serialized browser-validation-evidence.json (enumerable properties only)
    // and verify every recorded path exists on disk with matching bytes & SHA-256,
    // while retained-network-traces/ physicalPath files remain intact for qualify.mjs.
    const serialized = JSON.parse(JSON.stringify(retainedByPhase));
    for (const phase of ['install', 'build', 'smoke']) {
      assert.equal(serialized[phase].files.length, retainedByPhase[phase].files.length);
      for (let index = 0; index < serialized[phase].files.length; index += 1) {
        const recorded = serialized[phase].files[index];
        const live = retainedByPhase[phase].files[index];
        assert.equal('physicalPath' in recorded, false);
        const destInfo = await lstat(recorded.path);
        assert.equal(destInfo.isSymbolicLink(), false);
        assert.equal(destInfo.isFile(), true);
        assert.equal(destInfo.mode & 0o777, 0o600);
        assert.equal((await lstat(dirname(recorded.path))).mode & 0o777, 0o700);
        const destBytes = await readFile(recorded.path);
        assert.equal(destBytes.length, recorded.bytes);
        assert.equal(createHash('sha256').update(destBytes).digest('hex'), recorded.sha256);

        const physicalBytes = await readFile(live.physicalPath);
        assert.deepEqual(physicalBytes, destBytes);
        assert.equal(createHash('sha256').update(physicalBytes).digest('hex'), live.sha256);
      }
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('materializeRetainedNetworkTraces rejects symlinks, existing destinations, and drifted trace bytes', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-materialize-guards-${process.pid}`);
  const evidenceRoot = resolve(workspace, 'browser-evidence');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    const content = Buffer.from('trace-payload\n');
    const digest = createHash('sha256').update(content).digest('hex');
    const makeRetained = (phase, physicalPath, recordedName = 'trace.1', bytes = content.length, sha256 = digest) => {
      const rootDir = resolve(evidenceRoot, 'network-traces', phase, 'run-1');
      const identity = {
        path: resolve(rootDir, recordedName),
        bytes,
        sha256,
      };
      Object.defineProperty(identity, 'physicalPath', { enumerable: false, value: physicalPath });
      return Object.freeze({
        schema: 'cdr3po.retained-network-traces/1',
        root: rootDir,
        files: Object.freeze([Object.freeze(identity)]),
      });
    };

    // 1. Symlink source is rejected without writing destination.
    const realSource = resolve(workspace, 'real-source.trace');
    const linkSource = resolve(workspace, 'link-source.trace');
    await writeFile(realSource, content, { mode: 0o600 });
    await symlink(realSource, linkSource);
    const symlinkSourceRetained = makeRetained('symlink-src', linkSource);
    await assert.rejects(
      materializeRetainedNetworkTraces([symlinkSourceRetained], { evidenceRoot }),
      /must not contain symbolic links|ELOOP/u,
    );
    await assert.rejects(() => lstat(symlinkSourceRetained.files[0].path), { code: 'ENOENT' });

    // 2. Drifted source bytes (SHA-256 mismatch) are rejected without creating destination.
    const driftedSource = resolve(workspace, 'drifted-source.trace');
    await writeFile(driftedSource, Buffer.from('drifted-bytes\n'), { mode: 0o600 });
    const driftedRetained = makeRetained('drifted', driftedSource);
    await assert.rejects(
      materializeRetainedNetworkTraces([driftedRetained], { evidenceRoot }),
      /SHA-256 mismatch|byte length mismatch/u,
    );
    await assert.rejects(() => lstat(driftedRetained.files[0].path), { code: 'ENOENT' });

    // 3. Pre-existing destination file is rejected (O_EXCL) without overwriting it.
    const existingRetained = makeRetained('existing-dest', realSource);
    await mkdir(dirname(existingRetained.files[0].path), { recursive: true, mode: 0o700 });
    await writeFile(existingRetained.files[0].path, 'pre-existing\n', { mode: 0o600 });
    await assert.rejects(
      materializeRetainedNetworkTraces([existingRetained], { evidenceRoot }),
      { code: 'EEXIST' },
    );
    assert.equal(await readFile(existingRetained.files[0].path, 'utf8'), 'pre-existing\n');

    // 4. Symlink destination directory is rejected.
    const externalDir = resolve(workspace, 'external-dir');
    await mkdir(externalDir, { recursive: true, mode: 0o700 });
    await mkdir(resolve(evidenceRoot, 'network-traces/symlink-dest'), { recursive: true, mode: 0o700 });
    await symlink(externalDir, resolve(evidenceRoot, 'network-traces/symlink-dest/run-1'));
    const symlinkDestRetained = makeRetained('symlink-dest', realSource);
    await assert.rejects(
      materializeRetainedNetworkTraces([symlinkDestRetained], { evidenceRoot }),
      /must not contain symbolic links/u,
    );
    await assert.rejects(() => lstat(resolve(externalDir, 'trace.1')), { code: 'ENOENT' });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser smoke narrows writablePaths to pre-created evidenceRoot, preserves evidenceRoot inode, and retains error.message on empty stderr', async () => {
  const repoRoot = resolve(import.meta.dirname, '..');
  const validationScript = await readFile(
    resolve(repoRoot, 'scripts/run-browser-example-validation.mjs'),
    'utf8',
  );
  const smokeRunMatch = validationScript.match(/await mkdir\(evidenceRoot,\s*\{\s*recursive:\s*true,\s*mode:\s*0o700\s*\}\);[\s\S]*?const smoke = await run\([\s\S]*?writablePaths:\s*\[([^\]]+)\]/u);
  assert.ok(smokeRunMatch !== null, 'runBrowserValidation must pre-create evidenceRoot before running smoke');
  assert.equal(smokeRunMatch[1].trim(), 'evidenceRoot', 'smoke writablePaths must be narrowed to [evidenceRoot]');

  const workspace = resolve(controlledRoot, `cdr3po-browser-smoke-c1-c7-${process.pid}`);
  const distRoot = resolve(workspace, 'dist');
  const evidenceRoot = resolve(workspace, 'browser-evidence');
  const toolingDir = resolve(workspace, 'tooling');
  const tempRoot = resolve(workspace, 'tmp');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(distRoot, { recursive: true, mode: 0o700 });
  await mkdir(resolve(evidenceRoot, 'stale-dir'), { recursive: true, mode: 0o700 });
  await mkdir(toolingDir, { recursive: true, mode: 0o700 });
  await mkdir(tempRoot, { recursive: true, mode: 0o700 });
  try {
    await writeFile(resolve(distRoot, 'index.html'), '<!doctype html><script type="importmap">{"imports":{}}</script>\n');
    await writeFile(resolve(evidenceRoot, 'stale.txt'), 'remove me\n');
    await writeFile(resolve(evidenceRoot, 'stale-dir/nested.txt'), 'remove me too\n');
    await copyFile(resolve(repoRoot, 'tests/browser_example_smoke.mjs'), resolve(toolingDir, 'browser_example_smoke.mjs'));
    await copyFile(resolve(repoRoot, 'scripts/serve-browser-example.mjs'), resolve(toolingDir, 'serve-browser-example.mjs'));
    await writeFile(resolve(toolingDir, 'browser_example_playwright.py'), '# mock playwright script\n');

    const fakePythonPass = resolve(workspace, 'fake-python-pass.sh');
    const fakePythonFailEmptyStderr = resolve(workspace, 'fake-python-fail.sh');
    await writeFile(fakePythonPass, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    await writeFile(fakePythonFailEmptyStderr, '#!/bin/sh\nexit 17\n', { mode: 0o700 });

    const beforeMeta = await lstat(evidenceRoot, { bigint: true });
    const baseEnv = {
      ...process.env,
      CHROME_PATH: '/opt/google/chrome/chrome',
      BROWSER_NODE_PATH: process.execPath,
      BROWSER_NPM_CLI_PATH: '/usr/bin/npm',
      PLAYWRIGHT_PACKAGE_ROOT: toolingDir,
      BROWSER_TOOLCHAIN_IDENTITY_JSON: '{}',
      TMPDIR: tempRoot,
      PYTHONDONTWRITEBYTECODE: '1',
    };

    const passed = spawnSync(
      process.execPath,
      [resolve(toolingDir, 'browser_example_smoke.mjs'), distRoot, evidenceRoot],
      { encoding: 'utf8', env: { ...baseEnv, BROWSER_PYTHON_PATH: fakePythonPass }, timeout: 10_000 },
    );
    assert.equal(passed.status, 0, passed.stderr);
    const afterMeta = await lstat(evidenceRoot, { bigint: true });
    assert.equal(afterMeta.dev, beforeMeta.dev, 'evidenceRoot must not be unlinked and recreated');
    assert.equal(afterMeta.ino, beforeMeta.ino, 'evidenceRoot must preserve its inode for bind mounts');
    assert.deepEqual(await readdir(evidenceRoot), ['playwright']);

    const failed = spawnSync(
      process.execPath,
      [resolve(toolingDir, 'browser_example_smoke.mjs'), distRoot, evidenceRoot],
      { encoding: 'utf8', env: { ...baseEnv, BROWSER_PYTHON_PATH: fakePythonFailEmptyStderr }, timeout: 10_000 },
    );
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /Error: Command failed:/u, `expected error.message to be preserved when stderr is empty; got:\n${failed.stderr}`);
    assert.match(failed.stderr, /server output:/u);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('materializeRetainedNetworkTraces rolls back created files and directories on mid-batch failure without touching pre-existing files', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-materialize-rollback-${process.pid}`);
  const evidenceRoot = resolve(workspace, 'browser-evidence');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    const content1 = Buffer.from('phase-1-trace\n');
    const digest1 = createHash('sha256').update(content1).digest('hex');
    const content2 = Buffer.from('phase-2-trace\n');
    const digest2 = createHash('sha256').update(content2).digest('hex');
    const source1 = resolve(workspace, 'src-1.trace');
    const source2 = resolve(workspace, 'src-2.trace');
    await writeFile(source1, content1, { mode: 0o600 });
    await writeFile(source2, content2, { mode: 0o600 });

    const makeRetained = (phase, runId, physicalPath, recordedName, bytes, sha256) => {
      const rootDir = resolve(evidenceRoot, 'network-traces', phase, runId);
      const identity = { path: resolve(rootDir, recordedName), bytes, sha256 };
      Object.defineProperty(identity, 'physicalPath', { enumerable: false, value: physicalPath });
      return Object.freeze({
        schema: 'cdr3po.retained-network-traces/1',
        root: rootDir,
        files: Object.freeze([Object.freeze(identity)]),
      });
    };

    // 1. Mid-batch EEXIST on second phase must roll back first phase's created file and directories,
    //    while preserving the pre-existing file that caused EEXIST.
    const phase1 = makeRetained('install', 'run-1', source1, 'trace.1', content1.length, digest1);
    const phase2 = makeRetained('build', 'run-2', source2, 'trace.2', content2.length, digest2);
    await mkdir(dirname(phase2.files[0].path), { recursive: true, mode: 0o700 });
    await writeFile(phase2.files[0].path, 'pre-existing-phase-2\n', { mode: 0o600 });

    await assert.rejects(
      materializeRetainedNetworkTraces([phase1, phase2], { evidenceRoot }),
      { code: 'EEXIST' },
    );
    await assert.rejects(() => lstat(phase1.files[0].path), { code: 'ENOENT' });
    await assert.rejects(() => lstat(dirname(phase1.files[0].path)), { code: 'ENOENT' });
    await assert.rejects(() => lstat(resolve(evidenceRoot, 'network-traces/install')), { code: 'ENOENT' });
    assert.equal(await readFile(phase2.files[0].path, 'utf8'), 'pre-existing-phase-2\n');

    // 2. Drifted source in second phase must leave zero files or directories from first phase.
    const driftedPhase2 = makeRetained('drifted', 'run-3', source2, 'trace.3', content2.length, digest1);
    await assert.rejects(
      materializeRetainedNetworkTraces([phase1, driftedPhase2], { evidenceRoot }),
      /SHA-256 mismatch/u,
    );
    await assert.rejects(() => lstat(resolve(evidenceRoot, 'network-traces/install')), { code: 'ENOENT' });

    // 3. Duplicate destination path within the same batch is rejected before writing.
    const dupA = makeRetained('dup', 'run-4', source1, 'trace.dup', content1.length, digest1);
    const dupB = makeRetained('dup', 'run-4', source2, 'trace.dup', content2.length, digest2);
    await assert.rejects(
      materializeRetainedNetworkTraces([dupA, dupB], { evidenceRoot }),
      /duplicate materialized network trace destination/u,
    );
    await assert.rejects(() => lstat(resolve(evidenceRoot, 'network-traces/dup')), { code: 'ENOENT' });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('openPinnedFile fails fast on FIFO paths without blocking', async (t) => {
  const mkfifoCheck = spawnSync('which', ['mkfifo'], { encoding: 'utf8' });
  if (mkfifoCheck.status !== 0) {
    t.skip('mkfifo is unavailable');
    return;
  }
  const workspace = resolve(controlledRoot, `cdr3po-open-pinned-fifo-${process.pid}`);
  const fifoPath = resolve(workspace, 'chrome.fifo');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    const mk = spawnSync('mkfifo', [fifoPath], { encoding: 'utf8' });
    assert.equal(mk.status, 0, mk.stderr);
    const moduleUrl = pathToFileURL(resolve(import.meta.dirname, '../scripts/run-browser-example-validation.mjs')).href;
    const probe = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { openPinnedFile } from ${JSON.stringify(moduleUrl)};
         await openPinnedFile(${JSON.stringify(fifoPath)}, 'pinned browser Chrome executable', { kind: 'chrome' });`,
      ],
      { encoding: 'utf8', timeout: 3_000 },
    );
    assert.equal(probe.signal, null, 'openPinnedFile must fail fast on FIFO instead of timing out');
    assert.notEqual(probe.status, 0);
    assert.match(probe.stderr, /pinned browser Chrome executable is missing/u);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser build contract rejects extra top-level importmap keys and symlinked roots', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-build-c6-${process.pid}`);
  const installedRoot = resolve(workspace, 'installed');
  const distRoot = resolve(workspace, 'dist');
  await rm(workspace, { recursive: true, force: true });
  try {
    const files = {
      'npm/dist/index.js': 'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";\n',
      'npm/dist/cdr3po.wasm': Buffer.from([0, 97, 115, 109]),
      'references/human-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 1]),
      'references/mouse-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 2]),
    };
    for (const [path, bytes] of Object.entries(files)) {
      await mkdir(dirname(resolve(installedRoot, path)), { recursive: true });
      await writeFile(resolve(installedRoot, path), bytes);
      await mkdir(dirname(resolve(distRoot, 'vendor/cdr3po', path)), { recursive: true });
      await writeFile(resolve(distRoot, 'vendor/cdr3po', path), bytes);
    }
    await mkdir(resolve(distRoot, 'assets/cdr3po/references'), { recursive: true });
    await writeFile(resolve(distRoot, 'assets/cdr3po/cdr3po.wasm'), files['npm/dist/cdr3po.wasm']);
    await writeFile(resolve(distRoot, 'assets/cdr3po/references/human-bcr@1.fa.gz'), files['references/human-bcr@1.fa.gz']);
    await writeFile(resolve(distRoot, 'assets/cdr3po/references/mouse-bcr@1.fa.gz'), files['references/mouse-bcr@1.fa.gz']);
    const validIndexHtml =
      `${importMapScript}<script type="module" src="./assets/app.js"></script>`;
    await writeFile(resolve(distRoot, 'index.html'), validIndexHtml);

    await verifyBrowserBuild({ distRoot, installedRoot });

    // 1. Extra top-level importmap key (e.g. scopes) must be rejected.
    await writeFile(
      resolve(distRoot, 'index.html'),
      `<script type="importmap">${JSON.stringify({
        imports: sdkImports,
        scopes: { './': { '@axonflux/cdr3po-wasm': './other.js' } },
      })}</script><script type="module" src="./assets/app.js"></script>`,
    );
    await assert.rejects(
      verifyBrowserBuild({ distRoot, installedRoot }),
      /browser import map contains unexpected top-level keys/u,
    );
    await writeFile(resolve(distRoot, 'index.html'), validIndexHtml);

    // 2. Symlinked distRoot must be rejected.
    const distLink = resolve(workspace, 'dist-link');
    await symlink(distRoot, distLink, 'dir');
    await assert.rejects(
      verifyBrowserBuild({ distRoot: distLink, installedRoot }),
      /browser dist root must be a directory/u,
    );

    // 3. Symlinked installedRoot must be rejected.
    const installedLink = resolve(workspace, 'installed-link');
    await symlink(installedRoot, installedLink, 'dir');
    await assert.rejects(
      verifyBrowserBuild({ distRoot, installedRoot: installedLink }),
      /installed package root must be a directory/u,
    );

    // 4. Symlinked installedRoot/npm/dist must be rejected.
    const relocatedDist = resolve(workspace, 'relocated-npm-dist');
    await rename(resolve(installedRoot, 'npm/dist'), relocatedDist);
    await symlink(relocatedDist, resolve(installedRoot, 'npm/dist'), 'dir');
    await assert.rejects(
      verifyBrowserBuild({ distRoot, installedRoot }),
      /installed package dist root must be a directory/u,
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('localhost server attaches strict worker CSP to JS, validates root dir, sets 405 content-length, and streams non-HTML', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-server-r6-${process.pid}`);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  try {
    const fileRoot = resolve(workspace, 'not-a-dir.txt');
    await writeFile(fileRoot, 'regular file\n');
    await assert.rejects(createBrowserExampleServer(fileRoot), { code: 'ENOTDIR' });

    const dirRoot = resolve(workspace, 'site');
    await mkdir(resolve(dirRoot, 'nested'), { recursive: true, mode: 0o700 });
    const jsBody = 'export const ok = true;\n';
    const largeBinary = Buffer.alloc(196 * 1024, 0x5a);
    await writeFile(resolve(dirRoot, 'nested/worker.js'), jsBody);
    await writeFile(resolve(dirRoot, 'large.bin'), largeBinary);

    const commentedHtml = [
      '<!-- <script type="importmap">{"imports":{"evil":"./evil.js"}}</script> -->',
      '<script data-note="a>b" type=importmap>{"imports":{"@axonflux/cdr3po-wasm":"./vendor/cdr3po/npm/dist/index.js"}}</script>',
    ].join('\n');
    const expectedHash = createHash('sha256')
      .update('{"imports":{"@axonflux/cdr3po-wasm":"./vendor/cdr3po/npm/dist/index.js"}}')
      .digest('base64');
    const evilHash = createHash('sha256')
      .update('{"imports":{"evil":"./evil.js"}}')
      .digest('base64');
    const htmlCsp = contentSecurityPolicyForHtml(commentedHtml);
    assert.ok(htmlCsp.includes(`'sha256-${expectedHash}'`));
    assert.ok(!htmlCsp.includes(`'sha256-${evilHash}'`));

    const server = await createBrowserExampleServer(dirRoot);
    assert.ok(server.requestTimeout > 0);
    assert.ok(server.headersTimeout > 0);
    assert.ok(server.keepAliveTimeout > 0);
    try {
      await new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(0, '127.0.0.1', resolveListen);
      });
      const { port } = server.address();
      const origin = `http://127.0.0.1:${port}`;

      const jsResponse = await fetch(`${origin}/nested/worker.js`);
      assert.equal(jsResponse.status, 200);
      assert.equal(
        jsResponse.headers.get('content-security-policy'),
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; object-src 'none'",
      );
      assert.equal(await jsResponse.text(), jsBody);

      const postRejected = await fetch(`${origin}/nested/worker.js`, { method: 'POST', body: 'ignored' });
      assert.equal(postRejected.status, 405);
      assert.equal(postRejected.headers.get('content-length'), String(Buffer.byteLength('method not allowed')));
      assert.equal(await postRejected.text(), 'method not allowed');

      const largeResponse = await fetch(`${origin}/large.bin`);
      assert.equal(largeResponse.status, 200);
      assert.equal(largeResponse.headers.get('content-length'), String(largeBinary.length));
      assert.deepEqual(Buffer.from(await largeResponse.arrayBuffer()), largeBinary);
    } finally {
      await new Promise((resolveClose, rejectClose) => {
        server.close((error) => (error ? rejectClose(error) : resolveClose()));
      });
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser build contract strips HTML comments and detects ws/protocol-relative/escaped URLs and template-literal source imports', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-build-r6-${process.pid}`);
  const installedRoot = resolve(workspace, 'installed');
  const distRoot = resolve(workspace, 'dist');
  await rm(workspace, { recursive: true, force: true });
  try {
    const files = {
      'npm/dist/index.js': 'export const PACKAGE_NAME = "@axonflux/cdr3po-wasm";\n',
      'npm/dist/cdr3po.wasm': Buffer.from([0, 97, 115, 109]),
      'references/human-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 1]),
      'references/mouse-bcr@1.fa.gz': Buffer.from([31, 139, 8, 0, 2]),
    };
    for (const [path, bytes] of Object.entries(files)) {
      await mkdir(dirname(resolve(installedRoot, path)), { recursive: true });
      await writeFile(resolve(installedRoot, path), bytes);
      await mkdir(dirname(resolve(distRoot, 'vendor/cdr3po', path)), { recursive: true });
      await writeFile(resolve(distRoot, 'vendor/cdr3po', path), bytes);
    }
    await mkdir(resolve(distRoot, 'assets/cdr3po/references'), { recursive: true });
    await writeFile(resolve(distRoot, 'assets/cdr3po/cdr3po.wasm'), files['npm/dist/cdr3po.wasm']);
    await writeFile(resolve(distRoot, 'assets/cdr3po/references/human-bcr@1.fa.gz'), files['references/human-bcr@1.fa.gz']);
    await writeFile(resolve(distRoot, 'assets/cdr3po/references/mouse-bcr@1.fa.gz'), files['references/mouse-bcr@1.fa.gz']);
    const validIndexHtml = [
      '<!-- <script type="importmap">{"imports":{"evil":"./evil.js"}}</script> -->',
      `<script data-note="x>y" type=importmap>${JSON.stringify({ imports: sdkImports })}</script>`,
      '<script type=module src="./assets/app.js"></script>',
    ].join('\n');
    await writeFile(resolve(distRoot, 'index.html'), validIndexHtml);
    await writeFile(resolve(distRoot, 'assets/app.js'), '// safe comment with foo.bar\nexport const ok = true;\n');

    await verifyBrowserBuild({ distRoot, installedRoot });

    for (const badContent of [
      'new WebSocket("wss://evil.example/ws");\n',
      'fetch("//cdn.example/ref.fa.gz");\n',
      'const u = "https:\\/\\/cdn.example\\/ref.fa.gz";\n',
    ]) {
      await writeFile(resolve(distRoot, 'assets/app.js'), badContent);
      await assert.rejects(
        verifyBrowserBuild({ distRoot, installedRoot }),
        /browser build contains an external URL/u,
        badContent,
      );
    }

    await writeFile(resolve(distRoot, 'assets/app.js'), 'await import(`../../npm/src/direct.ts`);\n');
    await assert.rejects(
      verifyBrowserBuild({ distRoot, installedRoot }),
      /browser build contains a package-source import/u,
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('setupBrowserExample validates inventoryPath and copyInstalledPackageForBrowser preserves publicRoot on invalid installedRoot', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-setup-r6-${process.pid}`);
  const publicRoot = resolve(workspace, 'public');
  const sentinel = resolve(publicRoot, 'keep.txt');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(publicRoot, { recursive: true, mode: 0o700 });
  await writeFile(sentinel, 'preserve existing public\n');
  try {
    const { candidate, receiptPath, contractPath, inventoryPath } = await createCandidateFixture(resolve(workspace, 'fixture'));
    const exampleRoot = resolve(workspace, 'example');
    await mkdir(exampleRoot, { recursive: true, mode: 0o700 });
    await writeFile(resolve(exampleRoot, 'package.json'), '{"name":"example","dependencies":{}}\n');

    await assert.rejects(
      setupBrowserExample({
        candidatePath: candidate,
        receiptPath,
        contractPath,
        inventoryPath: resolve(workspace, 'missing-inventory.json'),
        workspace: resolve(workspace, 'out-missing'),
        exampleRoot,
      }),
      { code: 'ENOENT' },
    );

    const driftedInventory = JSON.parse(await readFile(inventoryPath, 'utf8'));
    driftedInventory.candidateSha256 = '0'.repeat(64);
    const driftedInventoryPath = resolve(workspace, 'drifted-inventory.json');
    await writeFile(driftedInventoryPath, `${JSON.stringify(driftedInventory)}\n`);
    await assert.rejects(
      setupBrowserExample({
        candidatePath: candidate,
        receiptPath,
        contractPath,
        inventoryPath: driftedInventoryPath,
        workspace: resolve(workspace, 'out-drifted'),
        exampleRoot,
      }),
      /installed-package inventory is not bound to the candidate/u,
    );

    await assert.rejects(
      copyInstalledPackageForBrowser({
        installedRoot: resolve(workspace, 'nonexistent-installed'),
        publicRoot,
      }),
      { code: 'ENOENT' },
    );
    assert.equal(await readFile(sentinel, 'utf8'), 'preserve existing public\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('verifyCandidateBinding rejects symlinked candidate and receipt files', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-binding-symlink-r6-${process.pid}`);
  await rm(workspace, { recursive: true, force: true });
  try {
    const { candidate, receiptPath, contract } = await createCandidateFixture(workspace);
    const candidateLink = resolve(workspace, 'candidate-link.tgz');
    const receiptLink = resolve(workspace, 'receipt-link.json');
    await symlink(candidate, candidateLink);
    await symlink(receiptPath, receiptLink);

    await assert.rejects(
      verifyCandidateBinding({ candidatePath: candidateLink, receiptPath, contract }),
      { code: 'ELOOP' },
    );
    await assert.rejects(
      verifyCandidateBinding({ candidatePath: candidate, receiptPath: receiptLink, contract }),
      { code: 'ELOOP' },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('seedBrowserNpmCache works when cwd equals HOME, rejects empty HOME, and materializeRetainedNetworkTraces enforces byte cap', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-browser-m4-r6-${process.pid}`);
  const fakeHome = resolve(workspace, 'home');
  const cacheRoot = resolve(workspace, 'cache');
  const sourceCacheRoot = resolve(fakeHome, '.npm/_cacache');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(fakeHome, { recursive: true, mode: 0o700 });
  try {
    const lockPath = resolve(workspace, 'package-lock.json');
    const resolvedTarball = 'https://registry.npmjs.org/home-cwd/-/home-cwd-1.0.0.tgz';
    const content = Buffer.from('home cwd cache bytes');
    const contentDigest = createHash('sha512').update(content).digest('hex');
    const integrity = `sha512-${createHash('sha512').update(content).digest('base64')}`;
    const cacheKey = `make-fetch-happen:request-cache:${resolvedTarball}`;
    const cacheKeyDigest = createHash('sha256').update(cacheKey).digest('hex');
    const indexPath = resolve(
      sourceCacheRoot,
      `index-v5/${cacheKeyDigest.slice(0, 2)}/${cacheKeyDigest.slice(2, 4)}/${cacheKeyDigest.slice(4)}`,
    );
    const contentPath = resolve(
      sourceCacheRoot,
      `content-v2/sha512/${contentDigest.slice(0, 2)}/${contentDigest.slice(2, 4)}/${contentDigest.slice(4)}`,
    );
    const indexEntry = JSON.stringify({
      key: cacheKey,
      integrity,
      time: 1,
      size: content.length,
      metadata: { time: 1, url: resolvedTarball, reqHeaders: {}, resHeaders: {}, options: { compress: true } },
    });
    const indexLine = `\n${createHash('sha1').update(indexEntry).digest('hex')}\t${indexEntry}`;
    await mkdir(dirname(indexPath), { recursive: true, mode: 0o700 });
    await mkdir(dirname(contentPath), { recursive: true, mode: 0o700 });
    await writeFile(indexPath, indexLine, { mode: 0o600 });
    await writeFile(contentPath, content, { mode: 0o600 });
    await writeFile(
      lockPath,
      `${JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { devDependencies: { 'home-cwd': '1.0.0' } },
          'node_modules/home-cwd': { version: '1.0.0', resolved: resolvedTarball, integrity },
        },
      }, null, 2)}\n`,
    );

    const validationUrl = pathToFileURL(resolve(import.meta.dirname, '../scripts/run-browser-example-validation.mjs')).href;
    const fromHome = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { seedBrowserNpmCache } from ${JSON.stringify(validationUrl)};
         const seed = await seedBrowserNpmCache({ lockPath: ${JSON.stringify(lockPath)}, cacheRoot: ${JSON.stringify(cacheRoot)} });
         console.log(seed.entryCount);`,
      ],
      { cwd: fakeHome, env: { ...process.env, HOME: fakeHome }, encoding: 'utf8', timeout: 5_000 },
    );
    assert.equal(fromHome.status, 0, fromHome.stderr);
    assert.equal(fromHome.stdout.trim(), '1');

    const emptyHome = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { seedBrowserNpmCache } from ${JSON.stringify(validationUrl)};
         await seedBrowserNpmCache({ lockPath: ${JSON.stringify(lockPath)}, cacheRoot: ${JSON.stringify(resolve(workspace, 'cache-empty'))} });`,
      ],
      { cwd: workspace, env: { ...process.env, HOME: '' }, encoding: 'utf8', timeout: 5_000 },
    );
    assert.notEqual(emptyHome.status, 0);
    assert.match(emptyHome.stderr, /host npm cache root is unavailable/u);

    const evidenceRoot = resolve(workspace, 'evidence');
    const traceRoot = resolve(evidenceRoot, 'network-traces/install/run-big');
    const oversizedEntry = {
      path: resolve(traceRoot, 'trace.big'),
      bytes: 64 * 1024 * 1024 + 1,
      sha256: 'a'.repeat(64),
    };
    Object.defineProperty(oversizedEntry, 'physicalPath', {
      enumerable: false,
      value: resolve(workspace, 'does-not-matter.trace'),
    });
    await assert.rejects(
      materializeRetainedNetworkTraces(
        [{ schema: 'cdr3po.retained-network-traces/1', root: traceRoot, files: [oversizedEntry] }],
        { evidenceRoot },
      ),
      /exceeds maximum byte limit/u,
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('spawnBuffered forwards parent SIGTERM to kill detached child process groups', async () => {
  const workspace = resolve(controlledRoot, `cdr3po-spawn-sigterm-r6-${process.pid}`);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  const { spawn } = await import('node:child_process');
  try {
    const pidFile = resolve(workspace, 'grandchild.pid');
    const validationUrl = pathToFileURL(resolve(import.meta.dirname, '../scripts/run-browser-example-validation.mjs')).href;
    const parent = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { spawnBuffered } from ${JSON.stringify(validationUrl)};
         await spawnBuffered(
           process.execPath,
           ['-e', 'const fs = require("node:fs"); const { spawn } = require("node:child_process"); const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); fs.writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000);'],
           { cwd: ${JSON.stringify(workspace)}, env: process.env, maxBuffer: 1024 * 1024, timeout: 30_000 },
         );`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let grandchildPid;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const text = await readFile(pidFile, 'utf8');
        if (text.trim().length > 0) {
          grandchildPid = Number(text.trim());
          break;
        }
      } catch {}
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
    }
    assert.ok(Number.isSafeInteger(grandchildPid) && grandchildPid > 0, 'grandchild pid file was not written');
    const exitPromise = new Promise((resolveExit) => {
      parent.once('exit', (code, signal) => resolveExit({ code, signal }));
    });
    parent.kill('SIGTERM');
    const exit = await exitPromise;
    assert.ok(exit.code !== 0 || exit.signal !== null);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
    assert.throws(() => process.kill(grandchildPid, 0), { code: 'ESRCH' });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('browser example harness checks dynamic root-import, disposes unexpected async successes, and sets Playwright timeouts', async () => {
  const mainJs = await readFile(resolve(import.meta.dirname, '../examples/browser/src/main.js'), 'utf8');
  const html = await readFile(resolve(import.meta.dirname, '../examples/browser/index.html'), 'utf8');
  const playwrightPy = await readFile(resolve(import.meta.dirname, '../tests/browser_example_playwright.py'), 'utf8');
  const smokeJs = await readFile(resolve(import.meta.dirname, '../tests/browser_example_smoke.mjs'), 'utf8');

  assert.doesNotMatch(mainJs, /^import\s+[\s\S]*?from\s+['"]@axonflux\/cdr3po/mu);
  assert.match(mainJs, /importRootWithoutSideEffects/u);
  assert.match(mainJs, /await import\('@axonflux\/cdr3po-wasm'\)/u);
  assert.match(mainJs, /await import\('@axonflux\/cdr3po-wasm\/direct'\)/u);
  assert.match(mainJs, /await import\('@axonflux\/cdr3po-wasm\/worker'\)/u);
  assert.match(mainJs, /typeof resolved\.dispose === 'function'/u);
  assert.match(html, /<output id="overall-status">Starting…<\/output>/u);
  assert.match(playwrightPy, /wait_until="domcontentloaded",\s*timeout=120_000/u);
  assert.match(playwrightPy, /subprocess\.run\(argv, check=True, capture_output=True, text=True, timeout=30\)/u);
  assert.match(playwrightPy, /assert not canonical\.is_symlink\(\)/u);
  assert.match(smokeJs, /MAX_SERVER_OUTPUT_CHARS/u);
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
  const inventoryPath = resolve(workspace, 'installed-inventory.json');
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
      package: '@axonflux/cdr3po-wasm',
      version: '1.4.0',
      size: 22,
      sha256: candidateSha256,
      integrity: `sha512-${createHash('sha512').update('sealed candidate bytes').digest('base64')}`,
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
  await writeFile(
    inventoryPath,
    `${JSON.stringify({
      schema: 'cdr3po.browser-installed-inventory/1',
      package: receipt.artifact.package,
      version: receipt.artifact.version,
      candidateSha256,
      receiptSha256,
      source: { commit: source.commit, tree: source.tree },
      paths: [],
      sha256: {},
    })}\n`,
    { mode: 0o600 },
  );
  return {
    candidate,
    receiptPath,
    contractPath,
    inventoryPath,
    contract,
    candidateSha256,
    receiptSha256,
  };
}
