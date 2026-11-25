import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const prepareScript = resolve(root, 'qualification/reference-packs/prepare.mjs');
const manifestScript = resolve(root, 'qualification/reference-packs/write-manifest.mjs');
const fixturePath = resolve(root, 'tests/fixtures/trust4_port_toy.fa');

test('reference-pack ingestion rejects raw identity drift before writing output', async () => {
  const workspace = await controlledWorkspace('raw-drift');
  try {
    const fixture = await readFile(fixturePath);
    const drifted = Buffer.from(fixture);
    drifted[drifted.length - 2] ^= 1;
    const input = resolve(workspace, 'drifted.fa');
    const contract = resolve(workspace, 'contract.json');
    const output = resolve(workspace, 'output');
    await writeFile(input, drifted);
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${input}`, '--output', output],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /raw SHA-256 mismatch/);
        return true;
      },
    );
    await assert.rejects(readFile(resolve(output, 'repository-test-bcr@1.fa.gz')));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion rejects contract output paths that escape staging', async () => {
  const workspace = await controlledWorkspace('output-escape');
  try {
    const fixture = await readFile(fixturePath);
    const input = resolve(workspace, 'fixture.fa');
    const output = resolve(workspace, 'output');
    const escaped = resolve(workspace, 'escaped.fa.gz');
    const contract = resolve(workspace, 'contract.json');
    await writeFile(input, fixture);
    const escapingContract = repositoryFixtureContract();
    escapingContract.controlledOnly = true;
    escapingContract.packs[0].output = '../escaped.fa.gz';
    await writeFile(contract, `${JSON.stringify(escapingContract, null, 2)}\n`);

    await assert.rejects(
      execFileAsync(process.execPath, [
        prepareScript,
        '--contract',
        contract,
        '--input',
        `repository-test-bcr@1=${input}`,
        '--output',
        output,
      ]),
      (error) => {
        assert.match(error.stderr, /pack output must be a safe relative path/);
        return true;
      },
    );
    await assert.rejects(access(escaped));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('controlled production ingestion refuses repository or other non-controlled paths', async () => {
  const workspace = await controlledWorkspace('path-guard');
  try {
    const contract = resolve(workspace, 'contract.json');
    const controlled = repositoryFixtureContract();
    controlled.controlledOnly = true;
    await writeFile(contract, `${JSON.stringify(controlled, null, 2)}\n`);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${fixturePath}`, '--output', resolve(workspace, 'output')],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /input must be under \/data\/tmp\/opencode/);
        return true;
      },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion rejects undeclared controlled inputs', async () => {
  const workspace = await controlledWorkspace('unknown-input');
  try {
    const contract = resolve(workspace, 'contract.json');
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          prepareScript,
          '--contract', contract,
          '--input', `repository-test-bcr@1=${fixturePath}`,
          '--input', `undeclared-bcr@1=${fixturePath}`,
          '--output', resolve(workspace, 'output'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /unknown controlled input for undeclared-bcr@1/);
        return true;
      },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion refuses an output that overlaps a controlled input', async () => {
  const workspace = await controlledWorkspace('output-overlap');
  try {
    const contract = resolve(workspace, 'contract.json');
    const input = resolve(workspace, 'input.fa');
    const raw = await readFile(fixturePath);
    await writeFile(input, raw);
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${input}`, '--output', input],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /output must not overlap repository-test-bcr@1 input/);
        return true;
      },
    );
    assert.deepEqual(await readFile(input), raw, 'the controlled input must remain untouched');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion reproduces approved gzip bytes and records verification', async () => {
  const workspace = await controlledWorkspace('deterministic');
  try {
    const contract = resolve(workspace, 'contract.json');
    const outputA = resolve(workspace, 'output-a');
    const outputB = resolve(workspace, 'output-b');
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);

    for (const output of [outputA, outputB]) {
      await execFileAsync(
        process.execPath,
        [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${fixturePath}`, '--output', output],
        { cwd: root },
      );
    }

    const raw = await readFile(fixturePath);
    const approved = await readFile(resolve(root, 'tests/fixtures/trust4_port_toy.fa.gz'));
    const first = await readFile(resolve(outputA, 'repository-test-bcr@1.fa.gz'));
    const second = await readFile(resolve(outputB, 'repository-test-bcr@1.fa.gz'));
    assert.deepEqual(first, approved);
    assert.deepEqual(second, approved);
    assert.deepEqual(gunzipSync(first), raw);
    assert.deepEqual([...first.subarray(0, 10)], [31, 139, 8, 0, 0, 0, 0, 0, 2, 3]);

    const receipt = JSON.parse(await readFile(resolve(outputA, 'ingestion-receipt.json'), 'utf8'));
    assert.deepEqual(receipt, {
      schema: 'cdr3po.reference-ingestion-receipt/1',
      command: 'gzip -n -9',
      packs: [
        {
          id: 'repository-test-bcr@1',
          output: 'repository-test-bcr@1.fa.gz',
          raw: {
            bytes: raw.length,
            records: 3,
            sha256: sha256(raw),
          },
          compressed: {
            bytes: first.length,
            sha256: sha256(first),
          },
          decompressionExact: true,
        },
      ],
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference manifest writer emits canonical blocked component-specific metadata', async () => {
  const workspace = await controlledWorkspace('manifest');
  try {
    const output = resolve(workspace, 'manifest.json');
    await execFileAsync(process.execPath, [manifestScript, '--output', output], { cwd: root });
    const bytes = await readFile(output);
    assert.equal(bytes.at(-1), 0x0a);
    assert.equal(bytes.includes(0x0d), false);
    const text = bytes.toString('utf8');
    const manifest = JSON.parse(text);
    assert.equal(text, `${canonicalJson(manifest)}\n`);
    assert.equal(manifest.schema, 'cdr3po.reference-manifest/1');
    assert.equal(manifest.package.name, '@obenno/cdr3po');
    assert.equal(manifest.package.version, '0.1.0');
    assert.equal(manifest.publication.status, 'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION');
    assert.equal(manifest.publication.researchOnly, true);
    assert.deepEqual(manifest.notices, ['LICENSE', 'LICENSES.md', 'NOTICE', 'README.md']);
    assert.deepEqual(manifest.packs.map((pack) => pack.id), ['human-bcr@1', 'mouse-bcr@1']);
    assert.deepEqual(
      manifest.packs[0].componentRights.map(({ component }) => component),
      ['human-coordinate-derived-c', 'imgt-derived-vdj'],
    );
    assert.deepEqual(
      manifest.packs[1].componentRights.map(({ component }) => component),
      ['imgt-derived-vdj', 'mouse-c'],
    );
    for (const pack of manifest.packs) {
      assert.equal(pack.rightsDecision, manifest.publication.status);
      assert.equal(pack.researchOnly, true);
      assert.equal(pack.qualificationCorpus, 'qualification-natural-v1');
      assert.deepEqual(pack.notices, manifest.notices);
      assert.deepEqual(pack.rightsEvidenceIds, []);
    }
    assert.deepEqual(
      await readFile(resolve(root, 'references/manifest.json')),
      bytes,
      'tracked manifest must remain exactly canonical',
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

function repositoryFixtureContract() {
  return {
    schema: 'cdr3po.reference-ingestion-contract/1',
    controlledOnly: false,
    packs: [
      {
        id: 'repository-test-bcr@1',
        output: 'repository-test-bcr@1.fa.gz',
        raw: {
          bytes: 127,
          records: 3,
          sha256: 'ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c',
        },
        compressed: {
          bytes: 100,
          sha256: '9db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69',
        },
      },
    ],
  };
}

async function controlledWorkspace(label) {
  return mkdtemp(`/data/tmp/opencode/cdr3po-reference-ingestion-${label}-`);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function canonicalJson(value) {
  return JSON.stringify(sortKeys(value), null, 2);
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
}
