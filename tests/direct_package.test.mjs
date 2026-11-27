import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { strictFastaCases } from './support/strict_fasta_cases.mjs';
import {
  expectedRuntimeLimitError,
  materializeRuntimeLimitCase,
  runtimeLimitCase,
  runtimeLimitFixture,
} from './support/runtime_limit_cases.mjs';
import {
  emptyAfterQueryPreparation,
  expandedQueryPreparationSuccessCases,
  queryLimitCases,
} from './support/query_preparation_cases.mjs';

const root = resolve(import.meta.dirname, '..');
const rootEntry = pathToFileURL(resolve(root, 'npm/dist/index.js')).href;
const directEntry = pathToFileURL(resolve(root, 'npm/dist/direct.js')).href;
const metadataEntry = pathToFileURL(resolve(root, 'npm/dist/metadata.js')).href;
const wasmUrl = pathToFileURL(resolve(root, 'npm/dist/cdr3po.wasm'));
const fixtureUrl = pathToFileURL(resolve(root, 'tests/fixtures/trust4_port_toy.fa'));
const fixture = await readFile(fixtureUrl);
const query =
  'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';
const runtimeLimits = await runtimeLimitFixture(root);

function caughtError(callback) {
  try {
    callback();
  } catch (error) {
    return error;
  }
  assert.fail('expected callback to throw');
}

test('root import is metadata-only and side-effect-free', async () => {
  const originalInstantiate = WebAssembly.instantiate;
  const originalFetch = globalThis.fetch;
  let instantiations = 0;
  let fetches = 0;
  WebAssembly.instantiate = async (...args) => {
    instantiations += 1;
    return originalInstantiate(...args);
  };
  globalThis.fetch = async (...args) => {
    fetches += 1;
    return originalFetch(...args);
  };
  try {
    const rootModule = await import(`${rootEntry}?root-side-effects=${Date.now()}`);
    assert.equal(rootModule.PACKAGE_NAME, '@obenno/cdr3po');
    assert.equal(rootModule.VERSION, '0.2.0');
    assert.equal(rootModule.COMPATIBILITY_PROFILES.length, 2);
    assert.equal(rootModule.COMPATIBILITY_PROFILES[0].revision, 2);
    assert.equal(
      rootModule.COMPATIBILITY_PROFILES[0].queryPreparationPolicy,
      'iupac-query-preparation/1',
    );
    assert.equal(rootModule.REFERENCE_PACKS.length, 2);
    assert.equal(rootModule.PACKAGE_METADATA.license, 'SEE LICENSE IN LICENSES.md');
    assert.equal(
      rootModule.PACKAGE_METADATA.useLimitation,
      'not-validated-for-clinical-diagnosis-or-treatment',
    );
    assert.equal(rootModule.COMPATIBILITY_PROFILES[0].researchOnly, true);
    assert.equal(
      rootModule.COMPATIBILITY_PROFILES[0].useLimitation,
      'not-validated-for-clinical-diagnosis-or-treatment',
    );
    assert.equal(instantiations, 0);
    assert.equal(fetches, 0);
  } finally {
    WebAssembly.instantiate = originalInstantiate;
    globalThis.fetch = originalFetch;
  }
});

test('root metadata descriptors match the Rust-generated WASM projection', async () => {
  const rootModule = await import(rootEntry);
  const { instance } = await WebAssembly.instantiate(await readFile(wasmUrl), {});
  const exports = instance.exports;
  const pointer = exports.cdr3po_package_metadata_json();
  assert.notEqual(pointer, 0);
  let metadata;
  try {
    const bytes = new Uint8Array(exports.memory.buffer);
    let end = pointer;
    while (end < bytes.length && bytes[end] !== 0) end += 1;
    assert.ok(end < bytes.length);
    metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(pointer, end)));
  } finally {
    exports.cdr3po_free_string(pointer);
  }

  assert.equal(metadata.packageName, rootModule.PACKAGE_NAME);
  assert.equal(metadata.version, rootModule.VERSION);
  assert.equal(metadata.researchOnly, rootModule.RESEARCH_ONLY);
  assert.equal(metadata.license, rootModule.PACKAGE_METADATA.license);
  assert.equal(metadata.useLimitation, rootModule.PACKAGE_METADATA.useLimitation);
  assert.equal(metadata.publicationStatus, rootModule.PUBLICATION_STATUS);
  assert.deepEqual(metadata.comparedFields, rootModule.COMPARED_FIELDS);
  assert.deepEqual(metadata.compatibilityProfiles, rootModule.COMPATIBILITY_PROFILES);
  assert.deepEqual(metadata.runtimeLimits, rootModule.RUNTIME_LIMITS);
  assert.equal(metadata.policies.queryPreparation, 'iupac-query-preparation/1');
  assert.deepEqual(rootModule.RUNTIME_LIMITS, {
    compressedReferenceBytes: runtimeLimits.limits.compressedReferenceBytes,
    decompressedReferenceBytes: runtimeLimits.limits.decompressedReferenceBytes,
    referenceManifestBytes: runtimeLimits.limits.referenceManifestBytes,
    referenceRecords: runtimeLimits.limits.referenceRecords,
    headerBytes: runtimeLimits.limits.headerBytes,
    referenceRecordBases: runtimeLimits.limits.referenceRecordBases,
    totalReferenceBases: runtimeLimits.limits.totalReferenceBases,
    queryBytes: runtimeLimits.limits.queryBytes,
    queryTransportBytes: runtimeLimits.limits.queryTransportBytes,
    publicBatchSize: runtimeLimits.limits.publicBatchSize,
    retainedContextEstimatedBytes: runtimeLimits.limits.retainedContextEstimatedBytes,
  });
});

test('root metadata is deeply immutable against public mutation operations', async () => {
  const rootModule = await import(`${rootEntry}?immutable-mutations=${Date.now()}`);
  const baseline = publicMetadataSnapshot(rootModule);

  for (const value of [
    rootModule.CDR3PO_ERROR_CODES,
    rootModule.COMPARED_FIELDS,
    rootModule.COMPATIBILITY_PROFILES,
    rootModule.PACKAGE_METADATA,
    rootModule.REFERENCE_PACKS,
    rootModule.RUNTIME_LIMITS,
  ]) {
    assertDeepFrozen(value);
  }

  const mutations = [
    ['error-code push', () => rootModule.CDR3PO_ERROR_CODES.push('NOT_A_REAL_CODE')],
    ['error-code splice', () => rootModule.CDR3PO_ERROR_CODES.splice(0, 1)],
    ['error-code index assignment', () => (rootModule.CDR3PO_ERROR_CODES[0] = 'NOT_A_REAL_CODE')],
    ['compared-field push', () => rootModule.COMPARED_FIELDS.push('not_a_real_field')],
    ['compared-field splice', () => rootModule.COMPARED_FIELDS.splice(0, 1)],
    ['compared-field index assignment', () => (rootModule.COMPARED_FIELDS[0] = 'not_a_real_field')],
    [
      'profile push',
      () => rootModule.COMPATIBILITY_PROFILES.push(rootModule.COMPATIBILITY_PROFILES[0]),
    ],
    ['profile splice', () => rootModule.COMPATIBILITY_PROFILES.splice(0, 1)],
    [
      'profile index assignment',
      () => (rootModule.COMPATIBILITY_PROFILES[0] = rootModule.COMPATIBILITY_PROFILES[1]),
    ],
    ['profile property replacement', () => (rootModule.COMPATIBILITY_PROFILES[0].id = 'mouse-bcr')],
    ['nested loci mutation', () => rootModule.COMPATIBILITY_PROFILES[0].loci.push('TRA')],
    [
      'nested baseline mutation',
      () => (rootModule.COMPATIBILITY_PROFILES[0].trust4Baseline.commit = 'mutated'),
    ],
    [
      'nested corpus mutation',
      () =>
        (rootModule.COMPATIBILITY_PROFILES[0].qualificationCorpus.fastaFiles[0].path =
          'mutated.fa'),
    ],
    [
      'nested reference mutation',
      () => (rootModule.COMPATIBILITY_PROFILES[0].referencePack.rawSha256 = 'mutated'),
    ],
    ['reference splice', () => rootModule.REFERENCE_PACKS.splice(0, 1)],
    ['reference property replacement', () => (rootModule.REFERENCE_PACKS[0].asset = 'mutated.fa.gz')],
    ['limit property replacement', () => (rootModule.RUNTIME_LIMITS.queryBytes = 0)],
    ['package property replacement', () => (rootModule.PACKAGE_METADATA.version = '9.9.9')],
    [
      'property redefinition',
      () => Object.defineProperty(rootModule.PACKAGE_METADATA, 'version', { value: '9.9.9' }),
    ],
    [
      'profile property redefinition',
      () => Object.defineProperty(rootModule.COMPATIBILITY_PROFILES[0], 'id', { value: 'mouse-bcr' }),
    ],
    [
      'reference property redefinition',
      () => Object.defineProperty(rootModule.REFERENCE_PACKS[0], 'asset', { value: 'mutated.fa.gz' }),
    ],
  ];
  for (const [label, mutate] of mutations) assert.throws(mutate, TypeError, label);

  assert.deepEqual(publicMetadataSnapshot(rootModule), baseline);
});

test('Direct internal manifest metadata is deeply immutable', async () => {
  const { INTERNAL_REFERENCE_MANIFEST } = await import(
    `${metadataEntry}?immutable-internal=${Date.now()}`
  );
  const baseline = structuredClone(INTERNAL_REFERENCE_MANIFEST);

  assertDeepFrozen(INTERNAL_REFERENCE_MANIFEST);
  assert.throws(() => INTERNAL_REFERENCE_MANIFEST.packs.splice(0, 1), TypeError);
  assert.throws(
    () => (INTERNAL_REFERENCE_MANIFEST.packs[0].componentRights[0].status = 'mutated'),
    TypeError,
  );
  assert.throws(
    () => Object.defineProperty(INTERNAL_REFERENCE_MANIFEST.packs[0], 'asset', { value: 'mutated' }),
    TypeError,
  );
  assert.deepEqual(INTERNAL_REFERENCE_MANIFEST, baseline);
});

test('Direct internal manifest exactly matches the tracked canonical package manifest', async () => {
  const { INTERNAL_REFERENCE_MANIFEST } = await import(metadataEntry);
  const tracked = JSON.parse(await readFile(resolve(root, 'references/manifest.json'), 'utf8'));
  assert.deepEqual(INTERNAL_REFERENCE_MANIFEST, tracked);
  assert.equal(
    INTERNAL_REFERENCE_MANIFEST.publication.status,
    'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
  );
});

test('root metadata stays stable across repeated and distinct importers', async () => {
  const firstImporter = await import(`${rootEntry}?immutable-first=${Date.now()}`);
  const secondImporter = await import(`${rootEntry}?immutable-second=${Date.now()}`);
  const baseline = publicMetadataSnapshot(firstImporter);

  assert.deepEqual(publicMetadataSnapshot(secondImporter), baseline);
  assert.strictEqual(secondImporter.CDR3PO_ERROR_CODES, firstImporter.CDR3PO_ERROR_CODES);
  assert.strictEqual(secondImporter.COMPARED_FIELDS, firstImporter.COMPARED_FIELDS);
  assert.strictEqual(secondImporter.COMPATIBILITY_PROFILES, firstImporter.COMPATIBILITY_PROFILES);
  assert.strictEqual(secondImporter.REFERENCE_PACKS, firstImporter.REFERENCE_PACKS);
  assert.strictEqual(secondImporter.PACKAGE_METADATA, firstImporter.PACKAGE_METADATA);
  assert.strictEqual(secondImporter.RUNTIME_LIMITS, firstImporter.RUNTIME_LIMITS);
});

test('root error-code metadata exactly matches Direct envelope validation', async () => {
  const rootModule = await import(rootEntry);
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const acceptedCodes = rootModule.CDR3PO_ERROR_CODES.filter((code) => code !== 'RUNTIME_TERMINATED');
  const returnedCodes = [...acceptedCodes, 'NOT_A_REAL_CODE', 'RUNTIME_TERMINATED'];
  const fakeRuntime = fakeRuntimeExports(returnedCodes);

  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    for (const code of acceptedCodes) {
      assert.throws(
        () => annotator.annotate('ATGC'),
        (error) => error?.code === code,
        `Direct must accept exported code ${code}`,
      );
    }
    assert.throws(
      () => annotator.annotate('ATGC'),
      (error) => error?.code === 'ANNOTATION_FAILED',
      'Direct must reject codes absent from exported metadata',
    );
    assert.throws(() => annotator.annotate('ATGC'), (error) => error?.code === 'RUNTIME_TERMINATED');
    assert.throws(() => annotator.annotate('ATGC'), (error) => error?.code === 'RUNTIME_TERMINATED');
    assert.equal(fakeRuntime.annotateCalls(), returnedCodes.length);
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct rejects error envelopes with operations outside the closed public contract', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports(['QUERY_INVALID']);
  fakeRuntime.exports.cdr3po_runtime_annotate_json = () => {
    fakeRuntime.incrementAnnotateCalls();
    return fakeRuntime.writeJson({
      schema: 'cdr3po.error/1',
      code: 'QUERY_INVALID',
      operation: 'not.an.operation',
      message: 'injected invalid operation',
      details: {},
    });
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.throws(
      () => annotator.annotate('ATGC'),
      (error) => error?.code === 'ANNOTATION_FAILED' && error?.operation === 'annotation.annotate',
    );
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('direct annotator initializes asynchronously and annotates synchronously', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const seen = [];
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture, encoding: 'fasta' },
    locateAsset(asset) {
      seen.push(asset);
      assert.equal(asset, 'wasm');
      return Promise.resolve(wasmUrl);
    },
  });

  assert.deepEqual(seen, ['wasm']);
  const first = annotator.annotate(query);
  assert.equal(first.schema, 'cdr3po.annotation/2');
  assert.equal(first.result.airr.sequence, query);
  assert.equal(first.provenance.qualification.reason, 'CUSTOM_REFERENCE');
  assert.equal(first.provenance.reference.packId, null);
  assert.equal(first.provenance.reference.rawSha256, 'ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c');

  const unrelated = annotator.annotate('ATGC');
  assert.notEqual(unrelated.result.airr.sequence, query);
  assert.deepEqual(annotator.annotate({ sequence: query }), first);

  annotator.dispose();
  annotator.dispose();
  assert.throws(
    () => annotator.annotate(query),
    (error) => error?.code === 'ANNOTATOR_DISPOSED' && error?.operation === 'annotator.lifecycle',
  );
});

test('direct annotator delegates the preserving IUPAC query policy to Rust', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture, encoding: 'fasta' },
    locateAsset: () => wasmUrl,
  });

  const record = annotator.annotate(' acgtryswkmbdhvn-5\u0085é\n');
  assert.equal(record.result.airr.sequence, 'ACGTRYSWKMBDHVNNNNN');
  assert.equal(record.provenance.queryPreparationPolicy, 'iupac-query-preparation/1');

  annotator.dispose();
});

test('direct annotator applies the shared query preparation matrix repeatedly', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture, encoding: 'fasta' },
    locateAsset: () => wasmUrl,
  });

  try {
    for (const caseData of expandedQueryPreparationSuccessCases) {
      for (let run = 0; run < 2; run += 1) {
        const record = annotator.annotate(caseData.raw);
        assert.equal(record.result.airr.sequence, caseData.prepared, caseData.id);
        assert.equal(record.result.queryLength, caseData.prepared.length, caseData.id);
      }
    }
    assert.throws(
      () => annotator.annotate(emptyAfterQueryPreparation),
      (error) => error?.code === 'QUERY_REQUIRED',
    );
  } finally {
    annotator.dispose();
  }
});

test('Direct shared matrix matches complete records and typed errors', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture, encoding: 'fasta' },
    locateAsset: () => wasmUrl,
  });

  try {
    for (const caseData of expandedQueryPreparationSuccessCases) {
      const expected = annotator.annotate(caseData.prepared);
      for (let run = 0; run < 2; run += 1) {
        assert.deepEqual(annotator.annotate(caseData.raw), expected, `${caseData.id} run ${run}`);
      }
    }

    const expectedError = caughtError(() => annotator.annotate(''));
    for (let run = 0; run < 2; run += 1) {
      assert.deepEqual(
        caughtError(() => annotator.annotate(emptyAfterQueryPreparation)).toJSON(),
        expectedError.toJSON(),
        `formatting-only run ${run}`,
      );
    }
  } finally {
    annotator.dispose();
  }
});

test('relative string asset locations resolve against the direct module', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => './cdr3po.wasm',
  });
  assert.equal(annotator.annotate('ATGC').schema, 'cdr3po.annotation/2');
  annotator.dispose();
});

test('built-in profile initialization requests the matching Reference Pack through locateAsset', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  for (const [profile, pack] of [
    ['human-bcr', 'human-bcr@1'],
    ['mouse-bcr', 'mouse-bcr@1'],
  ]) {
    const seen = [];
    await assert.rejects(
      createDirectAnnotator({
        reference: { kind: 'profile', profile },
        locateAsset(asset) {
          seen.push(asset);
          return asset === 'wasm' ? wasmUrl : new URL(`file:///definitely/missing/${asset}.fa.gz`);
        },
      }),
      (error) => error?.code === 'ASSET_LOAD_FAILED' && error?.details?.asset === pack,
    );
    assert.deepEqual(seen, ['wasm', pack]);
  }
});

test('Direct bounds file profile assets before reading or allocating the complete payload', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const scenario = runtimeLimitCase(runtimeLimits, 'compressed-reference-bytes-over-limit');
  const directory = await mkdtemp(resolve(tmpdir(), 'cdr3po-direct-profile-limit-'));
  const oversized = resolve(directory, 'profile.fa.gz');
  await writeFile(oversized, materializeRuntimeLimitCase(scenario));
  try {
    await assert.rejects(
      createDirectAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset: (asset) => (asset === 'wasm' ? wasmUrl : pathToFileURL(oversized)),
      }),
      (error) => assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario)) === undefined,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Direct bounds fetched profile assets by Content-Length before consuming a body', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalFetch = globalThis.fetch;
  const scenario = runtimeLimitCase(runtimeLimits, 'compressed-reference-bytes-over-limit');
  let readerRequests = 0;
  globalThis.fetch = async () => ({
    ok: true,
    headers: new Headers({ 'content-length': String(scenario.actual) }),
    body: {
      getReader() {
        readerRequests += 1;
        throw new Error('oversized Content-Length must be rejected before body consumption');
      },
    },
  });
  try {
    await assert.rejects(
      createDirectAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset: (asset) =>
          asset === 'wasm' ? wasmUrl : new URL('https://example.invalid/human-bcr.fa.gz'),
      }),
      (error) => assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario)) === undefined,
    );
    assert.equal(readerRequests, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Direct cancels fetched profile streams at the first byte over the ceiling', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalFetch = globalThis.fetch;
  const scenario = runtimeLimitCase(runtimeLimits, 'compressed-reference-bytes-over-limit');
  let reads = 0;
  let cancelled = false;
  let released = false;
  globalThis.fetch = async () => ({
    ok: true,
    headers: new Headers(),
    body: {
      getReader() {
        return {
          async read() {
            reads += 1;
            return {
              done: false,
              value: new Uint8Array(reads === 1 ? scenario.limit : scenario.actual - scenario.limit),
            };
          },
          async cancel() {
            cancelled = true;
          },
          releaseLock() {
            released = true;
          },
        };
      },
    },
  });
  try {
    await assert.rejects(
      createDirectAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset: (asset) =>
          asset === 'wasm' ? wasmUrl : new URL('https://example.invalid/human-bcr.fa.gz'),
      }),
      (error) => assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario)) === undefined,
    );
    assert.equal(reads, 2);
    assert.equal(cancelled, true);
    assert.equal(released, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('direct annotator returns stable typed initialization and query failures', async () => {
  const { createDirectAnnotator } = await import(directEntry);

  await assert.rejects(
    createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => new URL('file:///definitely/missing/cdr3po.wasm'),
    }),
    (error) => error?.code === 'ASSET_LOAD_FAILED' && error?.details?.asset === 'wasm',
  );

  await assert.rejects(
    createDirectAnnotator({
      reference: { kind: 'custom', bytes: new TextEncoder().encode('>not-a-gene\nACGT\n') },
      locateAsset: () => wasmUrl.href,
    }),
    (error) => error?.code === 'REFERENCE_FORMAT_INVALID' && error?.operation === 'reference.load',
  );

  await assert.rejects(
    createDirectAnnotator({
      reference: { kind: 'custom', bytes: new Uint8Array(0) },
      locateAsset: () => wasmUrl,
    }),
    (error) => error?.code === 'REFERENCE_FORMAT_INVALID' && error?.operation === 'reference.load',
  );

  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => wasmUrl,
  });
  assert.throws(
    () => annotator.annotate('\uFEFF \n\t'),
    (error) => error?.code === 'QUERY_REQUIRED' && error?.operation === 'annotation.annotate',
  );
  assert.throws(
    () => annotator.annotate(''),
    (error) => error?.code === 'QUERY_REQUIRED' && error?.operation === 'annotation.annotate',
  );
  assert.throws(
    () => annotator.annotate({ sequence: query, scope: { kind: 'known', organism: 'human', locus: 'BAD' } }),
    (error) => error?.code === 'QUERY_INVALID',
  );
  const queryLimit = runtimeLimitCase(runtimeLimits, 'query-bytes-over-limit');
  assert.throws(
    () => annotator.annotate(new TextDecoder().decode(materializeRuntimeLimitCase(queryLimit))),
    (error) => assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(queryLimit)) === undefined,
  );
  annotator.dispose();
});

test('Direct applies every shared query limit case by ID through the real runtime', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => wasmUrl,
  });

  try {
    for (const caseData of queryLimitCases(runtimeLimits.limits)) {
      if (caseData.expected.kind === 'success') {
        assert.deepEqual(
          annotator.annotate(caseData.raw),
          annotator.annotate(caseData.expected.prepared),
          caseData.id,
        );
      } else {
        const error = caughtError(() => annotator.annotate(caseData.raw));
        assert.deepEqual(
          error.toJSON(),
          expectedRuntimeLimitError({
            operation: 'annotation.annotate',
            ...caseData.expected,
          }),
          caseData.id,
        );
      }
    }
  } finally {
    annotator.dispose();
  }
});

test('Direct rejects oversized custom references before asset lookup or WASM instantiation', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  let assetCalls = 0;
  let instantiations = 0;
  WebAssembly.instantiate = async (...args) => {
    instantiations += 1;
    return originalInstantiate(...args);
  };

  try {
    for (const scenario of [
      {
        encoding: 'fasta',
        case: runtimeLimitCase(runtimeLimits, 'decompressed-reference-bytes-over-limit'),
      },
      {
        encoding: 'gzip',
        case: runtimeLimitCase(runtimeLimits, 'compressed-reference-bytes-over-limit'),
      },
    ]) {
      await assert.rejects(
        createDirectAnnotator({
          reference: {
            kind: 'custom',
            bytes: materializeRuntimeLimitCase(scenario.case),
            encoding: scenario.encoding,
          },
          locateAsset: () => {
            assetCalls += 1;
            return wasmUrl;
          },
        }),
        (error) =>
          assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario.case)) === undefined,
      );
    }
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }

  assert.equal(assetCalls, 0);
  assert.equal(instantiations, 0);
});

test('Direct delegates prepared query limit enforcement to the Rust runtime', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  let allocationCalls = 0;
  fakeRuntime.exports.cdr3po_alloc = (length) => {
    allocationCalls += 1;
    return fakeRuntime.reserve(length);
  };
  const scenario = runtimeLimitCase(runtimeLimits, 'query-bytes-over-limit');
  fakeRuntime.exports.cdr3po_runtime_annotate_json = () => {
    fakeRuntime.incrementAnnotateCalls();
    return fakeRuntime.writeJson(expectedRuntimeLimitError(scenario));
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const allocationsAfterInitialization = allocationCalls;

    const queryBytes = materializeRuntimeLimitCase(scenario);
    assert.throws(
      () => annotator.annotate(` ${new TextDecoder().decode(queryBytes)} `),
      (error) => assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario)) === undefined,
    );
    assert.equal(allocationCalls, allocationsAfterInitialization + 1);
    assert.equal(fakeRuntime.annotateCalls(), 1);
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct enforces the raw UTF-8 query transport boundary before WASM allocation', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  let allocationCalls = 0;
  fakeRuntime.exports.cdr3po_alloc = (length) => {
    allocationCalls += 1;
    return fakeRuntime.reserve(length);
  };
  fakeRuntime.exports.cdr3po_runtime_annotate_json = () => {
    fakeRuntime.incrementAnnotateCalls();
    return fakeRuntime.writeJson(minimalAnnotationRecord('ATGC'));
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const allocationsAfterInitialization = allocationCalls;
    const exact = `${'\u3000'.repeat(1_364)}ATGC`;
    assert.equal(new TextEncoder().encode(exact).byteLength, runtimeLimits.limits.queryTransportBytes);
    assert.equal(annotator.annotate(exact).schema, 'cdr3po.annotation/2');
    assert.equal(allocationCalls, allocationsAfterInitialization + 1);
    assert.equal(fakeRuntime.annotateCalls(), 1);

    const scenario = runtimeLimitCase(runtimeLimits, 'query-transport-bytes-over-limit');
    const justOver = `${exact}A`;
    const justOverActual = new TextEncoder().encode(justOver).byteLength;
    assert.equal(justOverActual, runtimeLimits.limits.queryTransportBytes + 1);
    const hostileRequest = {
      sequence: justOver,
      get scope() {
        throw new Error('scope must not be read before raw transport validation');
      },
    };
    assert.throws(
      () => annotator.annotate(hostileRequest),
      (error) =>
        assert.deepEqual(
          error?.toJSON(),
          expectedRuntimeLimitError({ ...scenario, actual: justOverActual }),
        ) === undefined,
    );

    const over = 'A'.repeat(scenario.actual);
    const actual = new TextEncoder().encode(over).byteLength;
    assert.equal(actual, scenario.actual);
    assert.throws(
      () => annotator.annotate(over),
      (error) =>
        assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario)) === undefined,
    );
    assert.equal(allocationCalls, allocationsAfterInitialization + 1);
    assert.equal(fakeRuntime.annotateCalls(), 1);
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct counts complete UTF-8 length for unpaired surrogate input', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  let allocationCalls = 0;
  fakeRuntime.exports.cdr3po_alloc = (length) => {
    allocationCalls += 1;
    return fakeRuntime.reserve(length);
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const allocationsAfterInitialization = allocationCalls;
    const query = '\ud800'.repeat(1_667);
    const actual = new TextEncoder().encode(query).byteLength;
    assert.equal(actual, 5_001);

    assert.throws(
      () => annotator.annotate(query),
      (error) =>
        assert.deepEqual(error?.toJSON(), {
          schema: 'cdr3po.error/1',
          code: 'RESOURCE_LIMIT_EXCEEDED',
          operation: 'annotation.annotate',
          message: 'runtime resource limit exceeded',
          details: {
            policy: 'runtime-limits/1',
            resource: 'query_transport_bytes',
            actual,
            limit: runtimeLimits.limits.queryTransportBytes,
          },
        }) === undefined,
    );
    assert.equal(allocationCalls, allocationsAfterInitialization);
    assert.equal(fakeRuntime.annotateCalls(), 0);
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct preserves raw whitespace beyond the prepared query ceiling', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => wasmUrl,
  });
  try {
    const record = annotator.annotate(`${' '.repeat(1_025)}ATGC`);
    assert.equal(record.result.queryLength, 4);
    assert.equal(record.result.airr.sequence, 'ATGC');
  } finally {
    annotator.dispose();
  }
});

test('Direct uses the generated runtime limit fixture across custom-reference parser limits', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  for (const id of [
    'reference-records-over-limit',
    'header-bytes-over-limit',
    'reference-record-bases-over-limit',
    'total-reference-bases-over-limit',
  ]) {
    const scenario = runtimeLimitCase(runtimeLimits, id);
    const error = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'custom', bytes: materializeRuntimeLimitCase(scenario) },
        locateAsset: () => wasmUrl,
      }),
    );
    assert.deepEqual(error.toJSON(), expectedRuntimeLimitError(scenario), id);
  }
});

test('Direct loads every shared malformed FASTA case through its public initialization seam', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  for (const scenario of await strictFastaCases(root)) {
    const error = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'custom', bytes: scenario.bytes },
        locateAsset: () => wasmUrl,
      }),
    );
    assert.deepEqual(error.toJSON(), scenario.expected, scenario.id);
  }
});

test('direct rejects malformed and detached custom reference bytes with typed initialization failures', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const detached = new ArrayBuffer(4);
  structuredClone(detached, { transfer: [detached] });

  for (const bytes of [undefined, {}, detached]) {
    await assert.rejects(
      createDirectAnnotator({
        reference: { kind: 'custom', bytes },
        locateAsset: () => wasmUrl,
      }),
      (error) =>
        error?.code === 'INITIALIZATION_FAILED' &&
        error?.operation === 'runtime.initialize' &&
        error?.details?.field === 'reference.bytes',
    );
  }
});

test('direct profile initialization preserves invalid profile wire details', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;

  WebAssembly.instantiate = async (...args) => {
    const instantiated = await originalInstantiate(...args);
    const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    const exports = instance.exports;
    const wrapped = Object.create(null);
    Object.assign(wrapped, exports);
    wrapped.cdr3po_runtime_create_verified = (
      compressedPointer,
      compressedLength,
      manifestPointer,
      manifestLength,
    ) =>
      exports.cdr3po_runtime_create_verified(
        compressedPointer,
        compressedLength,
        manifestPointer,
        manifestLength,
        99,
      );
    return { module: instantiated.module, instance: { exports: wrapped } };
  };

  try {
    await assert.rejects(
      createDirectAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset: (asset) => (asset === 'wasm' ? wasmUrl : fixtureUrl),
      }),
      (error) =>
        error?.code === 'PROFILE_UNSUPPORTED' &&
        error?.operation === 'reference.load' &&
        assert.deepEqual(error.details, { field: 'profile', value: 99 }) === undefined,
    );
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('direct rejects an invalid runtime profile string with truthful reference details', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  await assert.rejects(
    createDirectAnnotator({
      reference: { kind: 'profile', profile: 'not-a-profile' },
      locateAsset: () => wasmUrl,
    }),
    (error) =>
      error?.code === 'PROFILE_UNSUPPORTED' &&
      error?.operation === 'reference.load' &&
      assert.deepEqual(error.details, { field: 'profile', value: 'not-a-profile' }) === undefined,
  );
});

test('direct rejects an invalid runtime encoding without fabricating gzip', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  await assert.rejects(
    createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture, encoding: 'zip' },
      locateAsset: () => wasmUrl,
    }),
    (error) =>
      error?.code === 'REFERENCE_FORMAT_INVALID' &&
      error?.operation === 'reference.load' &&
      assert.deepEqual(error.details, { field: 'encoding', value: 'zip' }) === undefined,
  );
});

test('direct rejects invalid runtime scope strings with truthful query details', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => wasmUrl,
  });

  try {
    assert.throws(
      () =>
        annotator.annotate({
          sequence: query,
          scope: { kind: 'known', organism: 'rat', locus: 'IGH' },
        }),
      (error) =>
        error?.code === 'QUERY_INVALID' &&
        error?.operation === 'annotation.annotate' &&
        assert.deepEqual(error.details, { field: 'scope.organism', value: 'rat' }) === undefined,
    );
    assert.throws(
      () =>
        annotator.annotate({
          sequence: query,
          scope: { kind: 'known', organism: 'human', locus: 'IGM' },
        }),
      (error) =>
        error?.code === 'QUERY_INVALID' &&
        error?.operation === 'annotation.annotate' &&
        assert.deepEqual(error.details, { field: 'scope.locus', value: 'IGM' }) === undefined,
    );
    assert.throws(
      () => annotator.annotate({ sequence: query, scope: null }),
      (error) =>
        error?.code === 'QUERY_INVALID' &&
        error?.operation === 'annotation.annotate' &&
        assert.deepEqual(error.details, { field: 'scope' }) === undefined,
    );
    assert.throws(
      () =>
        annotator.annotate({
          sequence: query,
          scope: { kind: 'known', organism: () => 'human', locus: 'IGH' },
        }),
      (error) =>
        error?.code === 'QUERY_INVALID' &&
        error?.operation === 'annotation.annotate' &&
        assert.deepEqual(error.details, { field: 'scope.organism', value: 'function' }) === undefined,
    );
  } finally {
    annotator.dispose();
  }
});

test('direct adapter reacquires memory views after growth and balances ownership', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  let allocations = 0;
  let deallocations = 0;
  let returnedStrings = 0;
  let freedStrings = 0;
  let grew = false;

  WebAssembly.instantiate = async (...args) => {
    const instantiated = await originalInstantiate(...args);
    const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    const exports = instance.exports;
    const wrapped = Object.create(null);
    Object.assign(wrapped, exports);
    wrapped.cdr3po_alloc = (length) => {
      const pointer = exports.cdr3po_alloc(length);
      allocations += 1;
      if (!grew && pointer !== 0) {
        exports.memory.grow(1);
        grew = true;
      }
      return pointer;
    };
    wrapped.cdr3po_dealloc = (pointer, length) => {
      deallocations += 1;
      return exports.cdr3po_dealloc(pointer, length);
    };
    for (const name of ['cdr3po_runtime_create_custom', 'cdr3po_runtime_annotate_json']) {
      wrapped[name] = (...callArgs) => {
        const pointer = exports[name](...callArgs);
        if (pointer !== 0) returnedStrings += 1;
        return pointer;
      };
    }
    wrapped.cdr3po_free_string = (pointer) => {
      freedStrings += 1;
      return exports.cdr3po_free_string(pointer);
    };
    return { module: instantiated.module, instance: { exports: wrapped } };
  };

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    for (let index = 0; index < 32; index += 1) {
      assert.equal(annotator.annotate(index % 2 === 0 ? query : 'ATGC').schema, 'cdr3po.annotation/2');
    }
    assert.throws(() => annotator.annotate('\uFEFF \n\t'), (error) => error?.code === 'QUERY_REQUIRED');
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }

  assert.equal(grew, true);
  assert.equal(allocations, deallocations, 'every input allocation must be released exactly once');
  assert.equal(returnedStrings, freedStrings, 'every returned string must be released exactly once');
});

test('unexpected WASM failures terminate the direct annotator', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  let annotateCalls = 0;
  let disposeAllCalls = 0;

  WebAssembly.instantiate = async (...args) => {
    const instantiated = await originalInstantiate(...args);
    const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    const exports = instance.exports;
    const wrapped = Object.create(null);
    Object.assign(wrapped, exports);
    wrapped.cdr3po_runtime_annotate_json = () => {
      annotateCalls += 1;
      throw new WebAssembly.RuntimeError('injected trap');
    };
    wrapped.cdr3po_runtime_dispose_all = () => {
      disposeAllCalls += 1;
      return exports.cdr3po_runtime_dispose_all();
    };
    return { module: instantiated.module, instance: { exports: wrapped } };
  };

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.throws(
      () => annotator.annotate(query),
      (error) => error?.code === 'RUNTIME_TERMINATED' && error?.operation === 'runtime.lifecycle',
    );
    assert.equal(annotateCalls, 1);
    assert.equal(disposeAllCalls, 1, 'the retained runtime must be dropped after a trap');
    assert.throws(
      () => annotator.annotate(query),
      (error) => error?.code === 'RUNTIME_TERMINATED' && error?.operation === 'runtime.lifecycle',
    );
    assert.equal(annotateCalls, 1, 'a trapped WASM instance must never be reused');
    annotator.dispose();
    assert.equal(disposeAllCalls, 1, 'terminal cleanup must remain idempotent');
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('runtime-terminated envelopes make the direct annotator terminal', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  let annotateCalls = 0;
  let disposeAllCalls = 0;

  WebAssembly.instantiate = async (...args) => {
    const instantiated = await originalInstantiate(...args);
    const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    const exports = instance.exports;
    const wrapped = Object.create(null);
    Object.assign(wrapped, exports);
    wrapped.cdr3po_runtime_annotate_json = (handle, ...callArgs) => {
      annotateCalls += 1;
      exports.cdr3po_runtime_dispose(handle);
      return exports.cdr3po_runtime_annotate_json(handle, ...callArgs);
    };
    wrapped.cdr3po_runtime_dispose_all = () => {
      disposeAllCalls += 1;
      return exports.cdr3po_runtime_dispose_all();
    };
    return { module: instantiated.module, instance: { exports: wrapped } };
  };

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.throws(() => annotator.annotate(query), (error) => error?.code === 'RUNTIME_TERMINATED');
    assert.equal(annotateCalls, 1);
    assert.equal(disposeAllCalls, 1);
    assert.throws(() => annotator.annotate(query), (error) => error?.code === 'RUNTIME_TERMINATED');
    assert.equal(annotateCalls, 1);
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('query allocation failure is typed and leaves the retained runtime usable', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  let allocationCalls = 0;
  let failNextAllocation = false;

  WebAssembly.instantiate = async (...args) => {
    const instantiated = await originalInstantiate(...args);
    const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    const exports = instance.exports;
    const wrapped = Object.create(null);
    Object.assign(wrapped, exports);
    wrapped.cdr3po_alloc = (length) => {
      allocationCalls += 1;
      if (failNextAllocation) {
        failNextAllocation = false;
        return 0;
      }
      return exports.cdr3po_alloc(length);
    };
    return { module: instantiated.module, instance: { exports: wrapped } };
  };

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    failNextAllocation = true;
    assert.throws(
      () => annotator.annotate(query),
      (error) => error?.code === 'ANNOTATION_FAILED' && error?.operation === 'annotation.annotate',
    );
    assert.equal(annotator.annotate('ATGC').schema, 'cdr3po.annotation/2');
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
  assert.ok(allocationCalls >= 3);
});

test('failed construction releases the instantiated runtime state', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  let disposeAllCalls = 0;

  WebAssembly.instantiate = async (...args) => {
    const instantiated = await originalInstantiate(...args);
    const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    const exports = instance.exports;
    const wrapped = Object.create(null);
    Object.assign(wrapped, exports);
    wrapped.cdr3po_runtime_dispose_all = () => {
      disposeAllCalls += 1;
      return exports.cdr3po_runtime_dispose_all();
    };
    return { module: instantiated.module, instance: { exports: wrapped } };
  };

  try {
    await assert.rejects(
      createDirectAnnotator({
        reference: { kind: 'custom', bytes: new TextEncoder().encode('>not-a-gene\nACGT\n') },
        locateAsset: () => wasmUrl,
      }),
      (error) => error?.code === 'REFERENCE_FORMAT_INVALID',
    );
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
  assert.equal(disposeAllCalls, 1);
});

function publicMetadataSnapshot(module) {
  return structuredClone({
    errorCodes: module.CDR3PO_ERROR_CODES,
    comparedFields: module.COMPARED_FIELDS,
    compatibilityProfiles: module.COMPATIBILITY_PROFILES,
    packageMetadata: module.PACKAGE_METADATA,
    referencePacks: module.REFERENCE_PACKS,
    runtimeLimits: module.RUNTIME_LIMITS,
  });
}

async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail('expected promise to reject');
}

function assertDeepFrozen(value, seen = new WeakSet()) {
  if (typeof value !== 'object' || value === null || seen.has(value)) return;
  seen.add(value);
  assert.equal(Object.isFrozen(value), true);
  for (const child of Object.values(value)) assertDeepFrozen(child, seen);
}

function minimalAnnotationRecord(sequence) {
  return {
    schema: 'cdr3po.annotation/2',
    result: {
      engine: 'trust4-port',
      queryLength: sequence.length,
      reverseComplemented: false,
      vCall: null,
      dCall: null,
      jCall: null,
      cCall: null,
      junction: null,
      airr: {
        sequence,
        revComp: 'F',
        vCall: '',
        dCall: '',
        jCall: '',
        cCall: '',
        vCigar: '',
        dCigar: '',
        jCigar: '',
        cCigar: '',
        sequenceAlignment: '',
        germlineAlignment: '',
        cdr1: '',
        cdr2: '',
        junction: '',
        junctionAa: '',
        productive: 'F',
        vIdentity: '',
        jIdentity: '',
        completeVdj: 'F',
      },
      warnings: [],
    },
    provenance: {
      schema: 'cdr3po.annotation-provenance/1',
      cdr3poVersion: '0.2.0',
      algorithm: {
        id: 'trust4-standalone-port',
        sourceBaselineVersion: 'v1.1.10',
        sourceBaselineCommit: '4032f90b82b3cca6d56aaa7645cc7ee51dd3889c',
      },
      queryPreparationPolicy: 'iupac-query-preparation/1',
      runtimeLimitPolicy: 'runtime-limits/1',
      profileId: null,
      reference: { packId: null, rawSha256: 'fixture' },
      qualification: { state: 'unqualified', evidenceId: null, reason: 'CUSTOM_REFERENCE' },
      researchOnly: true,
    },
  };
}

function fakeRuntimeExports(returnedCodes) {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const encoder = new TextEncoder();
  let nextPointer = 8;
  let annotateCalls = 0;

  const reserve = (length) => {
    const pointer = nextPointer;
    nextPointer += Math.max(length, 1) + 8;
    while (nextPointer > memory.buffer.byteLength) memory.grow(1);
    return pointer;
  };
  const writeJson = (value) => {
    const bytes = encoder.encode(`${JSON.stringify(value)}\0`);
    const pointer = reserve(bytes.length);
    new Uint8Array(memory.buffer, pointer, bytes.length).set(bytes);
    return pointer;
  };

  return {
    annotateCalls: () => annotateCalls,
    incrementAnnotateCalls: () => {
      annotateCalls += 1;
    },
    reserve,
    writeJson,
    exports: {
      memory,
      cdr3po_alloc: reserve,
      cdr3po_dealloc() {},
      cdr3po_free_string() {},
      cdr3po_runtime_create_custom: () =>
        writeJson({ schema: 'cdr3po.runtime-handle/1', handle: 1 }),
      cdr3po_runtime_create_verified: () =>
        writeJson({ schema: 'cdr3po.runtime-handle/1', handle: 1 }),
      cdr3po_runtime_annotate_json: () => {
        const code = returnedCodes[annotateCalls];
        annotateCalls += 1;
        return writeJson({
          schema: 'cdr3po.error/1',
          code,
          operation: 'annotation.annotate',
          message: `injected ${code}`,
          details: { code },
        });
      },
      cdr3po_runtime_dispose: () => 1,
      cdr3po_runtime_dispose_all: () => 1,
    },
  };
}
