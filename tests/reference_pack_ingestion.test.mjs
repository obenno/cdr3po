import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { access, chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, '..');
const prepareScript = resolve(root, 'qualification/reference-packs/prepare.mjs');
const manifestScript = resolve(root, 'qualification/reference-packs/write-manifest.mjs');
const fixturePath = resolve(root, 'tests/fixtures/trust4_port_toy.fa');
const FIXED_CHILD_PID = 424_242;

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

test('reference-pack ingestion validates every output path before reading any controlled input', async () => {
  const workspace = await controlledWorkspace('output-preflight');
  try {
    const fixture = await readFile(fixturePath);
    const unreadable = resolve(workspace, 'unreadable.fa');
    const second = resolve(workspace, 'second.fa');
    const output = resolve(workspace, 'output');
    const contract = resolve(workspace, 'contract.json');
    await writeFile(unreadable, fixture, { mode: 0o000 });
    await writeFile(second, fixture);
    const preflightContract = repositoryFixtureContract();
    preflightContract.packs.push({
      ...structuredClone(preflightContract.packs[0]),
      id: 'repository-test-bcr@2',
      output: '../escaped-second.fa.gz',
    });
    await writeFile(contract, `${JSON.stringify(preflightContract, null, 2)}\n`);

    await assert.rejects(
      execFileAsync(process.execPath, [
        prepareScript,
        '--contract',
        contract,
        '--input',
        `repository-test-bcr@1=${unreadable}`,
        '--input',
        `repository-test-bcr@2=${second}`,
        '--output',
        output,
      ]),
      (error) => {
        assert.match(error.stderr, /pack output must be a safe relative path/);
        return true;
      },
    );
    await assert.rejects(stat(output));
  } finally {
    await chmod(resolve(workspace, 'unreadable.fa'), 0o600).catch(() => {});
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion reserves its receipt and requires pairwise-disjoint pack outputs', async () => {
  for (const layout of ['receipt', 'duplicate', 'normalized', 'ancestor']) {
    const workspace = await controlledWorkspace(`output-layout-${layout}`);
    try {
      const output = resolve(workspace, 'output');
      const staging = resolve(dirname(output), `.${basename(output)}.staging-${FIXED_CHILD_PID}`);
      const fixedPidHook = resolve(workspace, 'fixed-pid.mjs');
      const contractPath = resolve(workspace, 'contract.json');
      const contract = repositoryFixtureContract();
      if (layout === 'receipt') {
        contract.packs[0].output = 'ingestion-receipt.json';
      } else {
        contract.packs.push({
          ...structuredClone(contract.packs[0]),
          id: 'repository-test-bcr@2',
          output: layout === 'duplicate'
            ? contract.packs[0].output
            : layout === 'normalized'
              ? `./${contract.packs[0].output}`
              : `${contract.packs[0].output}/nested.fa.gz`,
        });
      }
      await mkdir(staging, { recursive: true });
      const sentinel = resolve(staging, 'sentinel.txt');
      await writeFile(sentinel, `${layout} sentinel\n`);
      await writeFile(contractPath, `${JSON.stringify(contract, null, 2)}\n`);
      await writeFile(fixedPidHook, `Object.defineProperty(process, 'pid', { value: ${FIXED_CHILD_PID} });\n`);

      await assert.rejects(
        execFileAsync(
          process.execPath,
          ['--import', pathToFileURL(fixedPidHook).href, prepareScript, '--contract', contractPath, '--output', output],
          { cwd: root },
        ),
        (error) => {
          assert.match(
            error.stderr,
            layout === 'receipt'
              ? /output must not overlap ingestion receipt/
              : layout === 'normalized'
                ? /pack output must be a safe relative path/
                : /output must not overlap .* output/,
          );
          return true;
        },
        layout,
      );
      assert.equal(await readFile(sentinel, 'utf8'), `${layout} sentinel\n`);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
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
        assert.match(error.stderr, /output must not overlap repository-test-bcr@1 input|output must not contain symbolic links/);
        return true;
      },
    );
    assert.deepEqual(await readFile(input), raw, 'the controlled input must remain untouched');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion refuses an output that contains its ingestion contract', async () => {
  const workspace = await controlledWorkspace('output-contract-overlap');
  try {
    const output = resolve(workspace, 'output');
    const contract = resolve(output, 'contract.json');
    const input = resolve(workspace, 'input.fa');
    await mkdir(output, { recursive: true });
    await writeFile(input, await readFile(fixturePath));
    const contractBytes = `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`;
    await writeFile(contract, contractBytes);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${input}`, '--output', output],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /output must not overlap ingestion contract/);
        return true;
      },
    );
    assert.equal(await readFile(contract, 'utf8'), contractBytes);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion refuses canonical output overlap through a symlinked parent', async () => {
  const workspace = await controlledWorkspace('canonical-output-overlap');
  try {
    const protectedRoot = resolve(workspace, 'protected');
    const alias = resolve(workspace, 'alias');
    const input = resolve(protectedRoot, 'input.fa');
    const sentinel = resolve(protectedRoot, 'sentinel.txt');
    const contract = resolve(workspace, 'contract.json');
    await mkdir(protectedRoot, { recursive: true });
    await writeFile(input, await readFile(fixturePath));
    await writeFile(sentinel, 'controlled input sentinel\n');
    await symlink(workspace, alias, 'dir');
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          prepareScript,
          '--contract', contract,
          '--input', `repository-test-bcr@1=${input}`,
          '--output', resolve(alias, 'protected'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(
          error.stderr,
          /output must not overlap repository-test-bcr@1 input|output must not contain symbolic links/,
        );
        return true;
      },
    );
    assert.equal(await readFile(sentinel, 'utf8'), 'controlled input sentinel\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion protects every input from colliding with temporary staging', async () => {
  for (const protectedPath of ['output', 'input', 'contract']) {
    const workspace = await controlledWorkspace(`derived-staging-${protectedPath}`);
    try {
      const output = resolve(workspace, 'output');
      const collidingDir = resolve(dirname(output), `.${basename(output)}.staging-${FIXED_CHILD_PID}`);
      let input = resolve(workspace, 'input.fa');
      let contract = resolve(workspace, 'contract.json');
      const fixedPidHook = resolve(workspace, 'fixed-pid.mjs');
      if (protectedPath === 'input') input = resolve(collidingDir, 'input.fa');
      if (protectedPath === 'contract') contract = resolve(collidingDir, 'contract.json');
      await mkdir(collidingDir, { recursive: true });
      await mkdir(dirname(input), { recursive: true });
      await mkdir(dirname(contract), { recursive: true });
      await writeFile(input, await readFile(fixturePath));
      await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);
      const sentinel = resolve(collidingDir, 'sentinel.txt');
      await writeFile(sentinel, `${protectedPath} sentinel\n`);
      await writeFile(
        fixedPidHook,
        `Object.defineProperty(process, 'pid', { value: ${FIXED_CHILD_PID} });\n`,
      );
      if (protectedPath === 'output') {
        await symlink(collidingDir, output, 'dir');
        await assert.rejects(
          execFileAsync(
            process.execPath,
            [
              '--import', pathToFileURL(fixedPidHook).href,
              prepareScript,
              '--contract', contract,
              '--input', `repository-test-bcr@1=${input}`,
              '--output', output,
            ],
            { cwd: root },
          ),
          (error) => {
            assert.match(error.stderr, /output must not contain symbolic links/);
            return true;
          },
          protectedPath,
        );
      } else {
        await execFileAsync(
          process.execPath,
          [
            '--import', pathToFileURL(fixedPidHook).href,
            prepareScript,
            '--contract', contract,
            '--input', `repository-test-bcr@1=${input}`,
            '--output', output,
          ],
          { cwd: root },
        );
      }
      assert.equal(await readFile(sentinel, 'utf8'), `${protectedPath} sentinel\n`);
      assert.deepEqual(await readFile(input), await readFile(fixturePath));
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

test('reference-pack ingestion rejects output symlink leaves and never touches sibling staging symlinks', async () => {
  for (const targetKind of ['output', 'staging']) {
    for (const targetState of ['existing', 'dangling']) {
      const workspace = await controlledWorkspace(`mutation-leaf-${targetKind}-${targetState}`);
      try {
        const output = resolve(workspace, 'output');
        const siblingStaging = resolve(dirname(output), `.${basename(output)}.staging-${FIXED_CHILD_PID}`);
        const mutationPath = targetKind === 'output' ? output : siblingStaging;
        const target = resolve(workspace, `${targetKind}-target`);
        const input = resolve(workspace, 'input.fa');
        const contractPath = resolve(workspace, 'contract.json');
        const fixedPidHook = resolve(workspace, 'fixed-pid.mjs');
        await writeFile(input, await readFile(fixturePath));
        await writeFile(contractPath, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);
        await writeFile(fixedPidHook, `Object.defineProperty(process, 'pid', { value: ${FIXED_CHILD_PID} });\n`);
        if (targetState === 'existing') {
          await mkdir(target, { recursive: true });
          await writeFile(resolve(target, 'sentinel.txt'), `${targetKind} target sentinel\n`);
        }
        await symlink(target, mutationPath, 'dir');

        if (targetKind === 'output') {
          await assert.rejects(
            execFileAsync(
              process.execPath,
              [
                '--import', pathToFileURL(fixedPidHook).href,
                prepareScript,
                '--contract', contractPath,
                '--input', `repository-test-bcr@1=${input}`,
                '--output', output,
              ],
              { cwd: root },
            ),
            (error) => {
              assert.match(error.stderr, /must not contain symbolic links/);
              return true;
            },
            `${targetKind}-${targetState}`,
          );
        } else {
          await execFileAsync(
            process.execPath,
            [
              '--import', pathToFileURL(fixedPidHook).href,
              prepareScript,
              '--contract', contractPath,
              '--input', `repository-test-bcr@1=${input}`,
              '--output', output,
            ],
            { cwd: root },
          );
        }
        assert.equal((await lstat(mutationPath)).isSymbolicLink(), true);
        if (targetState === 'existing') {
          assert.equal(
            await readFile(resolve(target, 'sentinel.txt'), 'utf8'),
            `${targetKind} target sentinel\n`,
          );
        } else {
          await assert.rejects(lstat(target), (error) => error?.code === 'ENOENT');
        }
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    }
  }
});

test('reference-pack ingestion refuses non-empty output directories without deleting contents', async () => {
  const workspace = await controlledWorkspace('nonempty-output');
  try {
    const output = resolve(workspace, 'output');
    const sentinel = resolve(output, 'keep.txt');
    const contract = resolve(workspace, 'contract.json');
    await mkdir(output, { recursive: true });
    await writeFile(sentinel, 'preserve me\n');
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${fixturePath}`, '--output', output],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /output directory must be empty/);
        return true;
      },
    );
    assert.equal(await readFile(sentinel, 'utf8'), 'preserve me\n');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference manifest writer refuses to overwrite an existing output file', async () => {
  const workspace = await controlledWorkspace('manifest-existing');
  try {
    const output = resolve(workspace, 'manifest.json');
    await writeFile(output, 'existing-content\n');

    await assert.rejects(
      execFileAsync(process.execPath, [manifestScript, '--output', output], { cwd: root }),
      (error) => {
        assert.match(error.stderr, /manifest output must not already exist/);
        return true;
      },
    );
    assert.equal(await readFile(output, 'utf8'), 'existing-content\n');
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
    assert.equal(manifest.package.version, '1.0.0');
    assert.equal(manifest.publication.status, 'PUBLICATION_BLOCKED_PENDING_QUALIFICATION');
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
      assert.equal(pack.rightsDecision, 'APPROVED_FOR_PUBLIC_NPM');
      assert.equal(pack.researchOnly, true);
      assert.equal(pack.qualificationCorpus, 'qualification-natural-v1');
      assert.deepEqual(pack.notices, manifest.notices);
      assert.deepEqual(pack.rightsEvidenceIds, ['trust4-npm-rights-review-2026-12-03']);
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

test('reference manifest writer rejects uncontrolled and symlinked output paths', async () => {
  for (const pathKind of ['existing-leaf', 'dangling-leaf', 'parent', 'external']) {
    const workspace = await controlledWorkspace(`manifest-path-${pathKind}`);
    const external = resolve('/data/tmp', `cdr3po-manifest-${process.pid}-${Date.now()}.json`);
    try {
      const target = resolve(workspace, 'target');
      let output;
      if (pathKind === 'external') {
        output = external;
      } else if (pathKind === 'parent') {
        await mkdir(target, { recursive: true });
        const alias = resolve(workspace, 'alias');
        await symlink(target, alias, 'dir');
        output = resolve(alias, 'manifest.json');
      } else {
        output = resolve(workspace, 'manifest-link.json');
        if (pathKind === 'existing-leaf') await writeFile(target, 'manifest target sentinel\n');
        await symlink(target, output, 'file');
      }

      await assert.rejects(
        execFileAsync(process.execPath, [manifestScript, '--output', output], { cwd: root }),
        (error) => {
          assert.match(
            error.stderr,
            pathKind === 'external'
              ? /manifest output must be under \/data\/tmp\/opencode/
              : /manifest output must not contain symbolic links/,
          );
          return true;
        },
        pathKind,
      );
      if (pathKind === 'existing-leaf') {
        assert.equal(await readFile(target, 'utf8'), 'manifest target sentinel\n');
      } else if (pathKind === 'dangling-leaf' || pathKind === 'parent') {
        await assert.rejects(readFile(resolve(target, 'manifest.json')), (error) => error?.code === 'ENOENT');
      } else {
        await assert.rejects(readFile(external), (error) => error?.code === 'ENOENT');
      }
    } finally {
      await rm(external, { force: true });
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

test('reference-pack ingestion rejects dot-segment and trailing-slash output paths at preflight', async () => {
  for (const unsafeOutput of ['./', 'foo/.', 'foo/bar/', 'foo//bar']) {
    const workspace = await controlledWorkspace('unsafe-relative-segment');
    try {
      const output = resolve(workspace, 'output');
      const contract = resolve(workspace, 'contract.json');
      const mutated = repositoryFixtureContract();
      mutated.packs[0].output = unsafeOutput;
      await writeFile(contract, `${JSON.stringify(mutated, null, 2)}\n`);

      await assert.rejects(
        execFileAsync(
          process.execPath,
          [
            prepareScript,
            '--contract', contract,
            '--input', `repository-test-bcr@1=${resolve(workspace, 'missing-input.fa')}`,
            '--output', output,
          ],
          { cwd: root },
        ),
        (error) => {
          assert.match(error.stderr, /must be a safe relative path/);
          return true;
        },
        unsafeOutput,
      );
      await assert.rejects(readFile(resolve(output, 'ingestion-receipt.json')), (error) => error?.code === 'ENOENT');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});

test('H12: reference-pack ingestion and manifest writer handle ..-prefixed path components properly', async () => {
  const workspace = await controlledWorkspace('dotdot-prefix');
  try {
    // 1. Output containing a ..-prefixed input file must be rejected as overlapping.
    const output = resolve(workspace, 'out');
    const nestedInput = resolve(output, '..input.fa');
    const contract = resolve(workspace, 'contract.json');
    await mkdir(output, { recursive: true });
    await writeFile(nestedInput, await readFile(fixturePath));
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${nestedInput}`, '--output', output],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /output must not overlap repository-test-bcr@1 input/);
        return true;
      },
    );

    // 2. Pack outputs 'dir' and 'dir/..sub' must be rejected as overlapping.
    const overlapContract = resolve(workspace, 'overlap-contract.json');
    const basePack = repositoryFixtureContract().packs[0];
    await writeFile(
      overlapContract,
      `${JSON.stringify({
        schema: 'cdr3po.reference-ingestion-contract/1',
        controlledOnly: false,
        packs: [
          { ...basePack, id: 'pack-a@1', output: 'dir' },
          { ...basePack, id: 'pack-b@1', output: 'dir/..sub' },
        ],
      }, null, 2)}\n`,
    );
    const cleanInput = resolve(workspace, 'clean-input.fa');
    await writeFile(cleanInput, await readFile(fixturePath));
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          prepareScript,
          '--contract', overlapContract,
          '--input', `pack-a@1=${cleanInput}`,
          '--input', `pack-b@1=${cleanInput}`,
          '--output', resolve(workspace, 'overlap-out'),
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /pack-a@1 output must not overlap pack-b@1 output/);
        return true;
      },
    );

    // 3. Legitimate ..-prefixed directory under /data/tmp/opencode is accepted by prepare.mjs and write-manifest.mjs.
    const dotDotOutput = resolve(workspace, '..prepared-out');
    await execFileAsync(
      process.execPath,
      [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${cleanInput}`, '--output', dotDotOutput],
      { cwd: root },
    );
    const receipt = JSON.parse(await readFile(resolve(dotDotOutput, 'ingestion-receipt.json'), 'utf8'));
    assert.equal(receipt.packs.length, 1);

    const dotDotManifest = resolve(workspace, '..manifest.json');
    await execFileAsync(
      process.execPath,
      [resolve(root, 'qualification/reference-packs/write-manifest.mjs'), '--output', dotDotManifest],
      { cwd: root },
    );
    const writtenManifest = JSON.parse(await readFile(dotDotManifest, 'utf8'));
    assert.equal(writtenManifest.schema, 'cdr3po.reference-manifest/1');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion atomically replaces a pre-existing empty output directory without rmdir', async () => {
  const workspace = await controlledWorkspace('existing-empty-output');
  try {
    const output = resolve(workspace, 'output');
    const contract = resolve(workspace, 'contract.json');
    await mkdir(output, { mode: 0o700 });
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);

    await execFileAsync(
      process.execPath,
      [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${fixturePath}`, '--output', output],
      { cwd: root },
    );

    const approved = await readFile(resolve(root, 'tests/fixtures/trust4_port_toy.fa.gz'));
    assert.deepEqual(await readFile(resolve(output, 'repository-test-bcr@1.fa.gz')), approved);
    const receipt = JSON.parse(await readFile(resolve(output, 'ingestion-receipt.json'), 'utf8'));
    assert.equal(receipt.packs.length, 1);
    const workspaceEntries = await readdir(workspace);
    assert.deepEqual(
      workspaceEntries.filter((entry) => entry.includes('.staging-')),
      [],
      'no temporary staging directory may remain after publication',
    );

    const prepareSource = await readFile(prepareScript, 'utf8');
    assert.doesNotMatch(prepareSource, /\brmdir\s*\(/u);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion preserves output and cleans staging if output becomes non-empty before rename', async () => {
  const workspace = await controlledWorkspace('race-nonempty-output');
  try {
    const output = resolve(workspace, 'output');
    const contract = resolve(workspace, 'contract.json');
    const hook = resolve(workspace, 'populate-output-before-rename.mjs');
    const lateSentinel = resolve(output, 'late-arrival.txt');
    await mkdir(output, { mode: 0o700 });
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);
    await writeFile(
      hook,
      [
        `import fs from 'node:fs';`,
        `import { syncBuiltinESMExports } from 'node:module';`,
        `const originalWriteFile = fs.promises.writeFile;`,
        `fs.promises.writeFile = async function wrappedWriteFile(target, ...rest) {`,
        `  const result = await originalWriteFile.call(this, target, ...rest);`,
        `  if (typeof target === 'string' && target.endsWith('/ingestion-receipt.json')) {`,
        `    fs.writeFileSync(${JSON.stringify(lateSentinel)}, 'arrived before rename\\n');`,
        `  }`,
        `  return result;`,
        `};`,
        `syncBuiltinESMExports();`,
      ].join('\n') + '\n',
    );

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          '--import', pathToFileURL(hook).href,
          prepareScript,
          '--contract', contract,
          '--input', `repository-test-bcr@1=${fixturePath}`,
          '--output', output,
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /ENOTEMPTY|EEXIST/u);
        return true;
      },
    );

    assert.equal(await readFile(lateSentinel, 'utf8'), 'arrived before rename\n');
    const workspaceEntries = await readdir(workspace);
    assert.deepEqual(
      workspaceEntries.filter((entry) => entry.includes('.staging-')),
      [],
      'staging directory must be removed after failed rename',
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion cleans staging if chmod fails and does not mask root error if cleanup rm fails', async () => {
  const workspace = await controlledWorkspace('chmod-cleanup-guard');
  try {
    const output = resolve(workspace, 'output');
    const contract = resolve(workspace, 'contract.json');
    const chmodFailHook = resolve(workspace, 'chmod-fail.mjs');
    const chmodAndRmFailHook = resolve(workspace, 'chmod-and-rm-fail.mjs');
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);

    await writeFile(
      chmodFailHook,
      [
        `import fs from 'node:fs';`,
        `import { syncBuiltinESMExports } from 'node:module';`,
        `fs.promises.chmod = async () => { throw new Error('injected staging chmod failure'); };`,
        `syncBuiltinESMExports();`,
      ].join('\n') + '\n',
    );
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          '--import', pathToFileURL(chmodFailHook).href,
          prepareScript,
          '--contract', contract,
          '--input', `repository-test-bcr@1=${fixturePath}`,
          '--output', output,
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /injected staging chmod failure/u);
        return true;
      },
    );
    assert.deepEqual(
      (await readdir(workspace)).filter((entry) => entry.includes('.staging-')),
      [],
      'staging directory must be cleaned up when chmod fails',
    );

    await writeFile(
      chmodAndRmFailHook,
      [
        `import fs from 'node:fs';`,
        `import { syncBuiltinESMExports } from 'node:module';`,
        `fs.promises.chmod = async () => { throw new Error('root staging chmod error'); };`,
        `fs.promises.rm = async () => { throw new Error('secondary cleanup rm error'); };`,
        `syncBuiltinESMExports();`,
      ].join('\n') + '\n',
    );
    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          '--import', pathToFileURL(chmodAndRmFailHook).href,
          prepareScript,
          '--contract', contract,
          '--input', `repository-test-bcr@1=${fixturePath}`,
          '--output', output,
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /root staging chmod error/u);
        assert.doesNotMatch(error.stderr, /secondary cleanup rm error/u);
        return true;
      },
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion and manifest writer format invalid CLI arguments cleanly without stack traces', async () => {
  for (const [script, expected] of [
    [prepareScript, /unknown argument: --bogus/u],
    [manifestScript, /usage: write-manifest\.mjs --output PATH/u],
  ]) {
    await assert.rejects(
      execFileAsync(process.execPath, [script, '--bogus'], { cwd: root }),
      (error) => {
        assert.match(error.stderr, expected);
        assert.doesNotMatch(error.stderr, /AssertionError|^\s+at /mu);
        return true;
      },
      script,
    );
  }
});

test('reference-pack ingestion fails fast on FIFO inputs and rejects symlinked controlled inputs', async () => {
  const workspace = await controlledWorkspace('fifo-and-symlink-input');
  try {
    const contract = resolve(workspace, 'contract.json');
    const output = resolve(workspace, 'output');
    const realInput = resolve(workspace, 'real.fa');
    const linkInput = resolve(workspace, 'link.fa');
    await writeFile(realInput, await readFile(fixturePath));
    await symlink(realInput, linkInput);
    const controlledContract = repositoryFixtureContract();
    controlledContract.controlledOnly = true;
    await writeFile(contract, `${JSON.stringify(controlledContract, null, 2)}\n`);

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${linkInput}`, '--output', output],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /must not contain symbolic links|ELOOP/u);
        return true;
      },
    );

    const mkfifoResult = await execFileAsync('which', ['mkfifo']).catch(() => null);
    if (mkfifoResult !== null) {
      const fifoInput = resolve(workspace, 'input.fifo');
      await execFileAsync('mkfifo', [fifoInput]);
      await assert.rejects(
        execFileAsync(
          process.execPath,
          [prepareScript, '--contract', contract, '--input', `repository-test-bcr@1=${fifoInput}`, '--output', output],
          { cwd: root, timeout: 3_000 },
        ),
        (error) => {
          assert.equal(error.killed, false);
          assert.match(error.stderr, /must be a regular file/u);
          return true;
        },
      );
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('reference-pack ingestion refuses to overwrite a racing empty output directory created after preflight', async () => {
  const workspace = await controlledWorkspace('race-appearing-output');
  try {
    const output = resolve(workspace, 'output');
    const contract = resolve(workspace, 'contract.json');
    const hook = resolve(workspace, 'create-output-before-promote.mjs');
    await writeFile(contract, `${JSON.stringify(repositoryFixtureContract(), null, 2)}\n`);
    await writeFile(
      hook,
      [
        `import fs from 'node:fs';`,
        `import { syncBuiltinESMExports } from 'node:module';`,
        `const originalWriteFile = fs.promises.writeFile;`,
        `fs.promises.writeFile = async function wrappedWriteFile(target, ...rest) {`,
        `  const result = await originalWriteFile.call(this, target, ...rest);`,
        `  if (typeof target === 'string' && target.endsWith('/ingestion-receipt.json')) {`,
        `    fs.mkdirSync(${JSON.stringify(output)}, { mode: 0o700 });`,
        `  }`,
        `  return result;`,
        `};`,
        `syncBuiltinESMExports();`,
      ].join('\n') + '\n',
    );

    await assert.rejects(
      execFileAsync(
        process.execPath,
        [
          '--import', pathToFileURL(hook).href,
          prepareScript,
          '--contract', contract,
          '--input', `repository-test-bcr@1=${fixturePath}`,
          '--output', output,
        ],
        { cwd: root },
      ),
      (error) => {
        assert.match(error.stderr, /exclusive evidence promotion failed/u);
        return true;
      },
    );
    assert.equal((await lstat(output)).isDirectory(), true);
    assert.deepEqual(await readdir(output), []);
    assert.deepEqual(
      (await readdir(workspace)).filter((entry) => entry.includes('.staging-')),
      [],
      'staging directory must be cleaned up after failed exclusive promotion',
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
