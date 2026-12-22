#!/usr/bin/env node
/**
 * Offline verifier for the committed compressed 564-row TRUST4 v1.1.10 golden oracle bundle.
 *
 * Verifies:
 *   1. Exact compressed + decompressed SHA-256 digests of every file in qualification/oracle/golden/.
 *   2. Exact FASTA <-> manifest row consistency (300 natural-v1 + 264 ambiguity-v1 = 564 rows).
 *   3. Exact raw + deterministic gzip SHA-256 digests of human-bcr@1 and mouse-bcr@1 reference inputs.
 *   4. Exact 20-field AIRR parity against TRUST4 v1.1.10 across requested surfaces (direct, cli, worker).
 *   5. Exact cross-surface AnnotationRecord parity when multiple surfaces run together.
 *
 * This script performs zero network requests. Supply --references-dir with either
 * {human-bcr@1.fa.gz, mouse-bcr@1.fa.gz} or {human_IMGT+C.fa, mouse_IMGT+C.fa}.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const GOLDEN_ROOT = path.join(REPO_ROOT, 'qualification/oracle/golden');
const MANIFEST_PATH = path.join(REPO_ROOT, 'references/manifest.json');

const COMPARED_FIELDS = Object.freeze([
  'sequence',
  'rev_comp',
  'v_call',
  'd_call',
  'j_call',
  'c_call',
  'v_cigar',
  'd_cigar',
  'j_cigar',
  'c_cigar',
  'sequence_alignment',
  'germline_alignment',
  'cdr1',
  'cdr2',
  'junction',
  'junction_aa',
  'productive',
  'v_identity',
  'j_identity',
  'complete_vdj',
]);

const ALLOWED_WARNINGS = new Set([
  'no D segment assigned between V and J calls',
  'no J segment passed the seed threshold',
  'no V segment passed the seed threshold',
]);

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseArgs(argv) {
  let referencesDir = null;
  let surfaces = ['direct', 'cli'];
  let cliBin = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--references-dir') {
      referencesDir = argv[++i];
    } else if (arg.startsWith('--references-dir=')) {
      referencesDir = arg.slice('--references-dir='.length);
    } else if (arg === '--surfaces') {
      surfaces = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--surfaces=')) {
      surfaces = arg.slice('--surfaces='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg === '--cli-bin') {
      cliBin = argv[++i];
    } else if (arg.startsWith('--cli-bin=')) {
      cliBin = arg.slice('--cli-bin='.length);
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/verify-golden-oracle.mjs --references-dir <dir> [--surfaces direct,cli,worker] [--cli-bin <path>]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!referencesDir) {
    throw new Error('Missing required --references-dir <dir>');
  }
  const validSurfaces = new Set(['direct', 'cli', 'worker']);
  if (surfaces.length === 0 || surfaces.some((s) => !validSurfaces.has(s))) {
    throw new Error(`Invalid --surfaces value: ${surfaces.join(',')} (allowed: direct, cli, worker)`);
  }

  return { referencesDir: path.resolve(referencesDir), surfaces, cliBin: cliBin ? path.resolve(cliBin) : null };
}

function verifyAndGunzip(entry) {
  const fullPath = path.join(GOLDEN_ROOT, entry.path);
  const gz = fs.readFileSync(fullPath);
  assert.equal(gz.length, entry.compressedBytes, `${entry.path} compressedBytes mismatch`);
  assert.equal(sha256(gz), entry.compressedSha256, `${entry.path} compressedSha256 mismatch`);
  const raw = zlib.gunzipSync(gz);
  assert.equal(raw.length, entry.rawBytes, `${entry.path} rawBytes mismatch`);
  assert.equal(sha256(raw), entry.rawSha256, `${entry.path} rawSha256 mismatch`);
  return raw;
}

function parseFasta(text) {
  const rows = [];
  let currentId = null;
  let seqParts = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    if (line.startsWith('>')) {
      if (currentId !== null) {
        rows.push({ id: currentId, sequence: seqParts.join('') });
      }
      currentId = line.slice(1).trim();
      seqParts = [];
    } else {
      seqParts.push(line.trim());
    }
  }
  if (currentId !== null) {
    rows.push({ id: currentId, sequence: seqParts.join('') });
  }
  return rows;
}

function emptyToNull(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  return value;
}

function canonicalDecimal(value) {
  assert.match(value, /^[0-9]+(?:\.[0-9]+)?$/, `Invalid decimal identity value: ${value}`);
  const [intRaw, fracRaw = ''] = value.split('.');
  const intPart = intRaw.replace(/^0+(?=\d)/, '');
  const fracPart = fracRaw.replace(/0+$/, '');
  return fracPart.length > 0 ? `${intPart}.${fracPart}` : intPart;
}

function projectComparatorFields(record) {
  const { result } = record;
  assert.equal(record.schema, 'cdr3po.annotation/2', 'Expected cdr3po.annotation/2 record');
  assert.equal(result.engine, 'trust4-port', 'Expected trust4-port engine');
  for (const w of result.warnings) {
    assert.ok(ALLOWED_WARNINGS.has(w), `Unexpected warning: ${w}`);
  }
  const vIdentity = emptyToNull(result.airr.vIdentity);
  const jIdentity = emptyToNull(result.airr.jIdentity);
  const productive =
    result.junction?.productive === true
      ? 'T'
      : result.junction?.productive === false
        ? 'F'
        : null;

  return {
    sequence: emptyToNull(result.airr.sequence),
    rev_comp: emptyToNull(result.revComp),
    v_call: result.vCall?.id ?? null,
    d_call: result.dCall?.id ?? null,
    j_call: result.jCall?.id ?? null,
    c_call: result.cCall?.id ?? null,
    v_cigar: emptyToNull(result.airr.vCigar),
    d_cigar: emptyToNull(result.airr.dCigar),
    j_cigar: emptyToNull(result.airr.jCigar),
    c_cigar: emptyToNull(result.airr.cCigar),
    sequence_alignment: emptyToNull(result.airr.sequenceAlignment),
    germline_alignment: emptyToNull(result.airr.germlineAlignment),
    cdr1: emptyToNull(result.airr.cdr1),
    cdr2: emptyToNull(result.airr.cdr2),
    junction: result.junction ? emptyToNull(result.junction.sequence) : null,
    junction_aa: result.junction ? emptyToNull(result.junction.aminoAcids) : null,
    productive,
    v_identity: vIdentity === null ? null : { kind: 'decimal', value: canonicalDecimal(vIdentity) },
    j_identity: jIdentity === null ? null : { kind: 'decimal', value: canonicalDecimal(jIdentity) },
    complete_vdj: emptyToNull(result.airr.completeVdj),
  };
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function prepareVerifiedReferences(referencesDir, bundleRefs, tempDir) {
  const resolved = {};
  for (const [packId, meta] of Object.entries(bundleRefs)) {
    const gzCandidate = path.join(referencesDir, `${packId}.fa.gz`);
    const rawCandidate = path.join(referencesDir, path.basename(meta.upstreamPath));
    const nestedRawCandidate = path.join(referencesDir, meta.upstreamPath);

    let gzBytes;
    if (fs.existsSync(gzCandidate)) {
      gzBytes = fs.readFileSync(gzCandidate);
    } else if (fs.existsSync(rawCandidate) || fs.existsSync(nestedRawCandidate)) {
      const rawPath = fs.existsSync(rawCandidate) ? rawCandidate : nestedRawCandidate;
      const rawBytes = fs.readFileSync(rawPath);
      assert.equal(rawBytes.length, meta.rawBytes, `${packId} rawBytes mismatch`);
      assert.equal(sha256(rawBytes), meta.rawSha256, `${packId} rawSha256 mismatch`);
      gzBytes = execFileSync('gzip', ['-n', '-9', '-c'], { input: rawBytes, maxBuffer: 4 * 1024 * 1024 });
    } else {
      throw new Error(
        `Missing reference for ${packId} in ${referencesDir} (expected ${packId}.fa.gz or ${path.basename(meta.upstreamPath)})`,
      );
    }

    assert.equal(gzBytes.length, meta.compressedBytes, `${packId} compressedBytes mismatch`);
    assert.equal(sha256(gzBytes), meta.compressedSha256, `${packId} compressedSha256 mismatch`);
    const decompressed = zlib.gunzipSync(gzBytes);
    assert.equal(decompressed.length, meta.rawBytes, `${packId} decompressed rawBytes mismatch`);
    assert.equal(sha256(decompressed), meta.rawSha256, `${packId} decompressed rawSha256 mismatch`);

    const stagedPath = path.join(tempDir, `${packId}.fa.gz`);
    fs.writeFileSync(stagedPath, gzBytes);
    resolved[packId] = stagedPath;
  }
  return resolved;
}

function loadSuite(suiteName, suiteMeta) {
  // Verify deterministic-identity.json
  const idPath = path.join(GOLDEN_ROOT, suiteMeta.deterministicIdentity.path);
  const idRaw = fs.readFileSync(idPath);
  assert.equal(idRaw.length, suiteMeta.deterministicIdentity.bytes, `${suiteName} identity bytes mismatch`);
  assert.equal(sha256(idRaw), suiteMeta.deterministicIdentity.sha256, `${suiteName} identity sha256 mismatch`);
  const detIdentity = JSON.parse(idRaw.toString('utf8'));
  assert.equal(detIdentity.aggregate.sha256, suiteMeta.aggregate.rawSha256);
  assert.equal(detIdentity.rows, suiteMeta.rows);

  // Verify + parse FASTAs
  const fastaRows = new Map();
  for (const fastaMeta of suiteMeta.fastas) {
    const text = verifyAndGunzip(fastaMeta).toString('utf8');
    for (const row of parseFasta(text)) {
      assert.ok(!fastaRows.has(row.id), `Duplicate FASTA row id ${row.id} in ${suiteName}`);
      fastaRows.set(row.id, row.sequence);
    }
  }
  assert.equal(fastaRows.size, suiteMeta.rows, `${suiteName} FASTA row count mismatch`);

  // Verify + parse corpus manifest
  const manifest = JSON.parse(verifyAndGunzip(suiteMeta.manifest).toString('utf8'));
  assert.equal(manifest.rows.length, suiteMeta.rows, `${suiteName} manifest row count mismatch`);

  // Verify + parse TRUST4 v1.1.10 oracle aggregate.jsonl
  const aggText = verifyAndGunzip(suiteMeta.aggregate).toString('utf8');
  const expectedById = new Map();
  for (const line of aggText.split('\n')) {
    if (!line.trim()) continue;
    const obj = JSON.parse(line);
    assert.equal(obj.schema, 'cdr3po.trust4-oracle-comparator/1');
    expectedById.set(obj.id, obj.fields);
  }
  assert.equal(expectedById.size, suiteMeta.rows, `${suiteName} aggregate row count mismatch`);

  const rows = manifest.rows.map((row) => {
    assert.equal(fastaRows.get(row.id), row.sequence, `${suiteName} FASTA vs manifest mismatch for ${row.id}`);
    const expected = expectedById.get(row.id);
    assert.ok(expected, `${suiteName} missing oracle row for ${row.id}`);
    return {
      suite: suiteName,
      id: row.id,
      organism: row.organism,
      locus: row.locus,
      profile: row.organism === 'human' ? 'human-bcr' : 'mouse-bcr',
      packId: row.organism === 'human' ? 'human-bcr@1' : 'mouse-bcr@1',
      sequence: row.sequence,
      expected,
    };
  });

  return rows;
}

function resolveCliBinary(explicitBin) {
  if (explicitBin) {
    assert.ok(fs.existsSync(explicitBin), `CLI binary not found: ${explicitBin}`);
    return explicitBin;
  }
  const releaseBin = path.join(REPO_ROOT, 'target/release/cdr3po');
  if (fs.existsSync(releaseBin)) return releaseBin;
  const debugBin = path.join(REPO_ROOT, 'target/debug/cdr3po');
  if (fs.existsSync(debugBin)) return debugBin;
  throw new Error('Could not find cdr3po CLI binary in target/release/cdr3po or target/debug/cdr3po');
}

function makeLocateAsset(stagedRefs) {
  const wasmUrl = pathToFileURL(path.join(REPO_ROOT, 'npm/dist/cdr3po.wasm'));
  return (asset) => {
    if (asset === 'wasm') return wasmUrl;
    const refPath = stagedRefs[asset];
    if (!refPath) throw new Error(`Unknown asset requested: ${asset}`);
    return pathToFileURL(refPath);
  };
}

async function runDirectSurface(rows, stagedRefs) {
  const { createDirectAnnotator } = await import(pathToFileURL(path.join(REPO_ROOT, 'npm/dist/direct.js')).href);
  const locateAsset = makeLocateAsset(stagedRefs);
  const annotators = {
    'human-bcr': await createDirectAnnotator({ reference: { kind: 'profile', profile: 'human-bcr' }, locateAsset }),
    'mouse-bcr': await createDirectAnnotator({ reference: { kind: 'profile', profile: 'mouse-bcr' }, locateAsset }),
  };

  const records = new Map();
  try {
    for (const row of rows) {
      const record = annotators[row.profile].annotate({
        sequence: row.sequence,
        scope: { kind: 'known', organism: row.organism, locus: row.locus },
      });
      records.set(`${row.suite}:${row.id}`, record);
    }
  } finally {
    annotators['human-bcr'].dispose();
    annotators['mouse-bcr'].dispose();
  }
  return records;
}

async function runWorkerSurface(rows, stagedRefs) {
  if (typeof globalThis.Worker !== 'function') {
    throw new Error('Worker surface requires a runtime with global Worker (run under Bun or browser)');
  }
  const { createWorkerAnnotator } = await import(pathToFileURL(path.join(REPO_ROOT, 'npm/dist/worker.js')).href);
  const locateAsset = makeLocateAsset(stagedRefs);
  const annotators = {
    'human-bcr': await createWorkerAnnotator({ reference: { kind: 'profile', profile: 'human-bcr' }, locateAsset }),
    'mouse-bcr': await createWorkerAnnotator({ reference: { kind: 'profile', profile: 'mouse-bcr' }, locateAsset }),
  };

  const records = new Map();
  try {
    for (const row of rows) {
      const record = await annotators[row.profile].annotate({
        sequence: row.sequence,
        scope: { kind: 'known', organism: row.organism, locus: row.locus },
      });
      records.set(`${row.suite}:${row.id}`, record);
    }
  } finally {
    annotators['human-bcr'].dispose();
    annotators['mouse-bcr'].dispose();
  }
  return records;
}

function runCliSurface(rows, stagedRefs, cliBin) {
  const records = new Map();
  for (const row of rows) {
    const stdout = execFileSync(
      cliBin,
      [
        '--profile',
        row.profile,
        '--reference-pack',
        stagedRefs[row.packId],
        '--manifest',
        MANIFEST_PATH,
        '--organism',
        row.organism,
        '--locus',
        row.locus,
        '--',
        row.sequence,
      ],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
    );
    records.set(`${row.suite}:${row.id}`, JSON.parse(stdout));
  }
  return records;
}

function verifySurfaceAgainstOracle(surface, rows, records, expectedProfileQualification) {
  let comparisons = 0;
  const mismatches = [];

  for (const row of rows) {
    const key = `${row.suite}:${row.id}`;
    const record = records.get(key);
    assert.ok(record, `${surface}: missing record for ${key}`);
    const expected = expectedProfileQualification.get(row.profile) ?? {
      status: 'unqualified',
      reason: 'PROFILE_NOT_QUALIFIED',
    };
    assert.equal(
      record.provenance?.qualification?.status,
      expected.status,
      `${surface}: expected ${expected.status} provenance for ${key}`,
    );
    assert.equal(
      record.provenance?.qualification?.reason,
      expected.reason,
      `${surface}: expected qualification reason ${expected.reason} for ${key}`,
    );
    if (expected.status === 'unqualified') {
      assert.equal(
        record.provenance?.qualification?.evidenceId,
        null,
        `${surface}: expected null evidenceId for unqualified ${key}`,
      );
    }
    assert.equal(
      record.result?.airr?.sequence,
      row.sequence,
      `${surface}: prepared sequence mismatch for ${key}`,
    );

    const actual = projectComparatorFields(record);
    for (const field of COMPARED_FIELDS) {
      comparisons += 1;
      const actualJson = canonicalJson(actual[field]);
      const expectedJson = canonicalJson(row.expected[field]);
      if (actualJson !== expectedJson) {
        mismatches.push({ surface, key, field, expected: row.expected[field], actual: actual[field] });
      }
    }
  }

  if (mismatches.length > 0) {
    console.error(`Oracle mismatch on surface ${surface} (${mismatches.length} field mismatches):`);
    for (const m of mismatches.slice(0, 10)) {
      console.error(`  ${m.key} [${m.field}]: expected=${JSON.stringify(m.expected)} actual=${JSON.stringify(m.actual)}`);
    }
    process.exit(1);
  }

  return comparisons;
}

async function loadExpectedProfileQualification() {
  const distIndex = path.join(REPO_ROOT, 'npm/dist/index.js');
  if (fs.existsSync(distIndex)) {
    const { COMPATIBILITY_PROFILES } = await import(pathToFileURL(distIndex).href);
    return new Map(
      COMPATIBILITY_PROFILES.map((profile) => [
        profile.id,
        profile.qualificationState === 'qualified'
          ? { status: 'qualified', reason: null }
          : { status: 'unqualified', reason: 'PROFILE_NOT_QUALIFIED' },
      ]),
    );
  }
  const metadataSource = fs.readFileSync(path.join(REPO_ROOT, 'npm/src/metadata.ts'), 'utf8');
  const map = new Map();
  for (const id of ['human-bcr', 'mouse-bcr']) {
    const match = metadataSource.match(
      new RegExp(`id:\\s*"${id}"[\\s\\S]*?qualificationState:\\s*"([^"]+)"`),
    );
    assert.ok(match, `Could not read qualificationState for ${id} from npm/src/metadata.ts`);
    map.set(
      id,
      match[1] === 'qualified'
        ? { status: 'qualified', reason: null }
        : { status: 'unqualified', reason: 'PROFILE_NOT_QUALIFIED' },
    );
  }
  return map;
}

async function main() {
  const { referencesDir, surfaces, cliBin } = parseArgs(process.argv.slice(2));
  const bundleManifest = JSON.parse(
    fs.readFileSync(path.join(GOLDEN_ROOT, 'bundle-manifest.json'), 'utf8'),
  );
  assert.equal(bundleManifest.schema, 'cdr3po.golden-oracle-bundle/1');

  const allRows = [
    ...loadSuite('natural-v1', bundleManifest.suites['natural-v1']),
    ...loadSuite('ambiguity-v1', bundleManifest.suites['ambiguity-v1']),
  ];
  assert.equal(allRows.length, 564);

  const expectedProfileQualification = await loadExpectedProfileQualification();

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdr3po-golden-oracle-'));
  try {
    const stagedRefs = prepareVerifiedReferences(referencesDir, bundleManifest.references, tempDir);
    const recordsBySurface = new Map();
    const summary = {
      schema: 'cdr3po.golden-oracle-verification/1',
      trust4Baseline: bundleManifest.trust4Baseline.version,
      rows: allRows.length,
      fieldsPerRow: COMPARED_FIELDS.length,
      comparedFields: COMPARED_FIELDS,
      surfaces: {},
      crossSurfaceExactMatch: true,
    };

    for (const surface of surfaces) {
      const start = performance.now();
      let records;
      if (surface === 'direct') {
        records = await runDirectSurface(allRows, stagedRefs);
      } else if (surface === 'worker') {
        records = await runWorkerSurface(allRows, stagedRefs);
      } else if (surface === 'cli') {
        records = runCliSurface(allRows, stagedRefs, resolveCliBinary(cliBin));
      }
      const comparisons = verifySurfaceAgainstOracle(surface, allRows, records, expectedProfileQualification);
      const elapsedMs = Math.round(performance.now() - start);
      recordsBySurface.set(surface, records);
      summary.surfaces[surface] = { rows: allRows.length, comparisons, mismatches: 0, elapsedMs };
    }

    // Verify byte-identical AnnotationRecord JSON across all tested surfaces
    if (surfaces.length > 1) {
      const baselineSurface = surfaces[0];
      const baselineRecords = recordsBySurface.get(baselineSurface);
      for (const otherSurface of surfaces.slice(1)) {
        const otherRecords = recordsBySurface.get(otherSurface);
        for (const row of allRows) {
          const key = `${row.suite}:${row.id}`;
          const a = canonicalJson(baselineRecords.get(key));
          const b = canonicalJson(otherRecords.get(key));
          assert.equal(b, a, `Cross-surface AnnotationRecord mismatch (${baselineSurface} vs ${otherSurface}) on ${key}`);
        }
      }
    }

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
