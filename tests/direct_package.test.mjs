import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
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
import {
  annotationEnvelopeFor,
  annotationRecordMutants,
  bindingProvenance,
  coordinatedCustomReferenceForgery,
  coordinatedProfileForgery,
  coordinatedQualificationForgery,
  coordinatedRuntimeForgery,
  requestForAnnotationMutant,
  runtimeValidationFor,
} from './support/annotation_record_mutants.mjs';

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
    assert.equal(rootModule.VERSION, '1.3.0');
    assert.equal(rootModule.COMPATIBILITY_PROFILES.length, 2);
    assert.equal(rootModule.COMPATIBILITY_PROFILES[0].revision, 5);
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

test('direct entry re-exports Cdr3poError and isCdr3poError without import side effects', async () => {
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
    const rootModule = await import(rootEntry);
    const directModule = await import(`${directEntry}?direct-reexport=${Date.now()}`);
    assert.strictEqual(directModule.Cdr3poError, rootModule.Cdr3poError);
    assert.strictEqual(directModule.isCdr3poError, rootModule.isCdr3poError);
    const sample = new directModule.Cdr3poError({
      code: 'QUERY_REQUIRED',
      operation: 'annotation.annotate',
      message: 'fixture',
      details: {},
    });
    assert.equal(directModule.isCdr3poError(sample), true);
    assert.equal(rootModule.isCdr3poError(sample), true);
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
    'APPROVED_FOR_PUBLIC_NPM',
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
  const fakeRuntime = fakeRuntimeExports([]);

  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    for (const code of acceptedCodes) {
      fakeRuntime.setReturnedCodes([code]);
      const annotator = await createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      assert.throws(
        () => annotator.annotate('ATGC'),
        (error) => error?.code === code,
        `Direct must accept exported code ${code}`,
      );
      annotator.dispose();
    }
    fakeRuntime.setReturnedCodes(['NOT_A_REAL_CODE']);
    const invalidCodeAnnotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.throws(
      () => invalidCodeAnnotator.annotate('ATGC'),
      (error) => error?.code === 'ANNOTATION_FAILED',
      'Direct must reject codes absent from exported metadata',
    );
    invalidCodeAnnotator.dispose();
    fakeRuntime.setReturnedCodes(['RUNTIME_TERMINATED']);
    const terminatedAnnotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.throws(() => terminatedAnnotator.annotate('ATGC'), (error) => error?.code === 'RUNTIME_TERMINATED');
    assert.throws(() => terminatedAnnotator.annotate('ATGC'), (error) => error?.code === 'RUNTIME_TERMINATED');
    terminatedAnnotator.dispose();
    assert.equal(fakeRuntime.annotateCalls(), acceptedCodes.length + 2);
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct rejects error envelopes with operations outside the closed public contract', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports(['QUERY_INVALID']);
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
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

test('Direct preserves Rust profile-scope locus details', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    fakeRuntime.incrementAnnotateCalls();
    return fakeRuntime.writeJson({
      schema: 'cdr3po.error/1',
      code: 'PROFILE_SCOPE_MISMATCH',
      operation: 'annotation.annotate',
      message: 'query receptor locus is outside the selected compatibility profile',
      details: {
        profile: 'human-bcr',
        organism: 'human',
        locus: 'TRA',
      },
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
      (error) => assert.deepEqual(error?.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'PROFILE_SCOPE_MISMATCH',
        operation: 'annotation.annotate',
        message: 'query receptor locus is outside the selected compatibility profile',
        details: {
          profile: 'human-bcr',
          organism: 'human',
          locus: 'TRA',
        },
      }) === undefined,
    );
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct preserves Rust profile-scope organism details', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    fakeRuntime.incrementAnnotateCalls();
    return fakeRuntime.writeJson({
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
      (error) => assert.deepEqual(error?.toJSON(), {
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
      }) === undefined,
    );
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct validates each request without independently preparing it a second time', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  let standalonePreparationCalls = 0;
  fakeRuntime.exports.cdr3po_prepare_query_binding_json = () => {
    standalonePreparationCalls += 1;
    return fakeRuntime.writeJson({
      schema: 'cdr3po.prepared-query-binding/1',
      queryLength: 4,
      querySha256: '9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c',
      rawQuerySha256: '9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c',
    });
  };
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    fakeRuntime.incrementAnnotateCalls();
    const envelope = annotationEnvelopeFor({});
    fakeRuntime.setPendingResultBinding(envelope.binding);
    return fakeRuntime.writeJson(envelope);
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.equal(annotator.annotate('ATGC').schema, 'cdr3po.annotation/2');
    assert.equal(standalonePreparationCalls, 0);
    assert.equal(fakeRuntime.annotateCalls(), 1);
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct rejects a coordinated record and binding prepared-query forgery', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  const forgedSequence = 'TGCA';
  const forgedDigest = createHash('sha256').update(forgedSequence).digest('hex');
  let disposeAllCalls = 0;
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    fakeRuntime.incrementAnnotateCalls();
    const envelope = annotationEnvelopeFor({});
    envelope.record.result.airr.sequence = forgedSequence;
    envelope.record.result.airr.sequenceAlignment = forgedSequence;
    envelope.record.result.airr.germlineAlignment = forgedSequence;
    envelope.binding.querySha256 = forgedDigest;
    fakeRuntime.setPendingResultBinding(envelope.binding);
    return fakeRuntime.writeJson(envelope);
  };
  fakeRuntime.exports.cdr3po_runtime_dispose_all = () => {
    disposeAllCalls += 1;
    return 1;
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.throws(
      () => annotator.annotate('ATGC'),
      (error) =>
        error?.code === 'RESULT_CONTRACT_VIOLATION' &&
        error?.operation === 'annotation.annotate' &&
        assert.deepEqual(error.details, { path: 'binding', category: 'mismatch' }) === undefined,
    );
    assert.equal(disposeAllCalls, 1);
    assert.throws(() => annotator.annotate('ATGC'), (error) => error?.code === 'RUNTIME_TERMINATED');
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct maps malformed annotation JSON to a terminal contract violation', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  let disposeAllCalls = 0;
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    fakeRuntime.incrementAnnotateCalls();
    const bytes = new TextEncoder().encode('{not-json\0');
    const pointer = fakeRuntime.reserve(bytes.length);
    new Uint8Array(fakeRuntime.exports.memory.buffer, pointer, bytes.length).set(bytes);
    return pointer;
  };
  fakeRuntime.exports.cdr3po_runtime_dispose_all = () => {
    disposeAllCalls += 1;
    return 1;
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.throws(
      () => annotator.annotate('ATGC'),
      (error) => error?.code === 'RESULT_CONTRACT_VIOLATION' &&
        assert.deepEqual(error.details, { path: 'record', category: 'json' }) === undefined,
    );
    assert.equal(disposeAllCalls, 1);
    assert.throws(() => annotator.annotate('ATGC'), (error) => error?.code === 'RUNTIME_TERMINATED');
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct canonicalizes untrusted contract violation envelopes', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => fakeRuntime.writeJson({
    schema: 'cdr3po.error/1',
    code: 'RESULT_CONTRACT_VIOLATION',
    operation: 'reference.load',
    message: 'controlled-sequence-content',
    details: {
      path: 'controlled-sequence-content',
      category: 'controlled-sequence-content',
    },
  });
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.throws(
      () => annotator.annotate('ATGC'),
      (error) => assert.deepEqual(error?.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'RESULT_CONTRACT_VIOLATION',
        operation: 'annotation.annotate',
        message: 'annotation runtime returned an invalid Annotation Record',
        details: { path: 'record', category: 'value' },
      }) === undefined,
    );
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct forwards partial scopes and bound qualification to Rust and allows OUTSIDE_QUALIFIED_SCOPE on qualified contracts', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const { decodeAnnotationRecord } = await import(pathToFileURL(resolve(root, 'npm/dist/record-validation.js')).href);
  const originalInstantiate = WebAssembly.instantiate;
  const { instance: { exports } } = await originalInstantiate(await readFile(wasmUrl), {});
  const fake = fakeRuntimeExports([]);
  const profile = 'human-bcr';
  let currentScope = { kind: 'unspecified' };
  let currentEnvelope = annotationEnvelopeFor({ profile, scope: currentScope });
  fake.exports.cdr3po_runtime_annotate_bound_json = () => {
    fake.setPendingResultBinding(currentEnvelope.binding);
    return fake.writeJson(currentEnvelope);
  };
  fake.exports.cdr3po_validate_annotation_record_json = (ptr, len) => {
    const input = exports.cdr3po_alloc(len);
    new Uint8Array(exports.memory.buffer, input, len).set(new Uint8Array(fake.exports.memory.buffer, ptr, len));
    const output = exports.cdr3po_validate_annotation_record_json(input, len);
    try {
      const bytes = new Uint8Array(exports.memory.buffer, output);
      return fake.writeJson(JSON.parse(new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)))));
    } finally {
      exports.cdr3po_free_string(output);
      exports.cdr3po_dealloc(input, len);
    }
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
  let annotator;
  try {
    annotator = await createDirectAnnotator({
      reference: { kind: 'profile', profile },
      locateAsset: asset => asset === 'wasm' ? wasmUrl : fixtureUrl,
    });
    for (const scope of [
      { kind: 'unspecified' },
      { kind: 'known', organism: 'human' },
      { kind: 'known', locus: 'IGH' },
      { kind: 'known', organism: 'human', locus: 'IGH' },
    ]) {
      currentScope = scope;
      currentEnvelope = annotationEnvelopeFor({ profile, scope });
      const actual = annotator.annotate({ sequence: 'ATGC', scope });
      assert.deepEqual(actual.provenance.qualification, {
        status: 'unqualified',
        evidenceId: null,
        reason: 'PROFILE_NOT_QUALIFIED',
      });
    }
    for (const invalidScope of [
      { kind: 'known' },
      { kind: 'unspecified', organism: 'mouse' },
      { kind: 'unspecified', locus: 'TRA' },
    ]) {
      assert.throws(
        () => annotator.annotate({ sequence: 'ATGC', scope: invalidScope }),
        (error) => error.code === 'QUERY_INVALID' && error.details.field === 'scope',
      );
    }
    currentScope = { kind: 'known', organism: 'human', locus: 'IGH' };
    currentEnvelope = annotationEnvelopeFor({ profile, scope: currentScope });
    currentEnvelope.record.provenance.qualification = {
      status: 'unqualified',
      evidenceId: null,
      reason: 'OUTSIDE_QUALIFIED_SCOPE',
    };
    currentEnvelope.binding.provenance = bindingProvenance(currentEnvelope.record.provenance);
    assert.throws(() => annotator.annotate({ sequence: 'ATGC', scope: currentScope }), {
      code: 'RESULT_CONTRACT_VIOLATION',
    });
  } finally {
    annotator?.dispose();
    WebAssembly.instantiate = originalInstantiate;
  }

  for (const scope of [
    { kind: 'unspecified' },
    { kind: 'known', organism: 'human' },
    { kind: 'known', locus: 'IGH' },
    { kind: 'known', organism: 'human', locus: 'IGH' },
  ]) {
    const runtime = runtimeValidationFor({ profile });
    runtime.qualification = { status: 'qualified', evidenceId: 'synthetic-evidence', reason: null };
    const envelope = annotationEnvelopeFor({ profile, scope });
    envelope.record.result.revComp = 'T';
    envelope.record.provenance.qualification = {
      status: 'unqualified',
      evidenceId: null,
      reason: 'OUTSIDE_QUALIFIED_SCOPE',
    };
    envelope.binding.provenance = bindingProvenance(envelope.record.provenance);
    const decoded = decodeAnnotationRecord(
      envelope.record,
      {
        binding: envelope.binding,
        preparedQueryBinding: {
          schema: 'cdr3po.prepared-query-binding/1',
          queryLength: envelope.binding.queryLength,
          querySha256: envelope.binding.querySha256,
          rawQuerySha256: envelope.binding.rawQuerySha256,
        },
        runtime,
      },
      { sequence: 'ATGC', scope },
    );
    assert.equal(decoded.provenance.qualification.reason, 'OUTSIDE_QUALIFIED_SCOPE');
  }
});

for (const mutant of annotationRecordMutants()) {
  test(`Direct rejects independent ${mutant.name} Annotation Record mutant and retires the runtime`, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const originalInstantiate = WebAssembly.instantiate;
    const fakeRuntime = fakeRuntimeExports([]);
    let disposeAllCalls = 0;
    fakeRuntime.exports.cdr3po_validate_annotation_record_json = () => {
      throw new Error(`shared TypeScript validator did not reject ${mutant.name}`);
    };
    fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
      fakeRuntime.incrementAnnotateCalls();
      const envelope = annotationEnvelopeFor(mutant);
      mutant.mutate(envelope);
      fakeRuntime.setPendingResultBinding(mutant.independentBinding === true
        ? annotationEnvelopeFor(mutant).binding
        : envelope.binding);
      return fakeRuntime.writeJson(envelope);
    };
    fakeRuntime.exports.cdr3po_runtime_dispose_all = () => {
      disposeAllCalls += 1;
      return 1;
    };
    WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

    try {
      const annotator = await createDirectAnnotator({
        reference: mutant.profile === undefined
          ? { kind: 'custom', bytes: fixture }
          : { kind: 'profile', profile: mutant.profile },
        locateAsset: (asset) => asset === 'wasm' ? wasmUrl : fixtureUrl,
      });
      assert.throws(
        () => annotator.annotate(requestForAnnotationMutant(mutant)),
        (error) =>
          error?.code === 'RESULT_CONTRACT_VIOLATION' &&
          error?.operation === 'annotation.annotate' &&
          assert.deepEqual(error.details, mutant.details) === undefined,
        mutant.name,
      );
      assert.equal(disposeAllCalls, 1, mutant.name);
      assert.throws(
        () => annotator.annotate('ATGC'),
        (error) => error?.code === 'RUNTIME_TERMINATED' && error?.operation === 'runtime.lifecycle',
        `${mutant.name} future work`,
      );
      assert.equal(fakeRuntime.annotateCalls(), 1, mutant.name);
      annotator.dispose();
    } finally {
      WebAssembly.instantiate = originalInstantiate;
    }
  });
}

for (const mutant of annotationRecordMutants().filter((candidate) => candidate.rustRecord === true)) {
  test(`Direct real Rust validator rejects independent ${mutant.name} mutant`, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const originalInstantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = async (...args) => {
      const instantiated = await originalInstantiate(...args);
      const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
      const exports = instance.exports;
      const originalValidateRecord = exports.cdr3po_validate_annotation_record_json;
      const originalFreeString = exports.cdr3po_free_string;
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const encoder = new TextEncoder();
      let mutateValidationInput = false;
      const wrappedExports = Object.create(exports);
      Object.defineProperty(wrappedExports, 'cdr3po_runtime_annotate_bound_json', {
        enumerable: true,
        value(...callArgs) {
          mutateValidationInput = true;
          return exports.cdr3po_runtime_annotate_bound_json(...callArgs);
        },
      });
      Object.defineProperty(wrappedExports, 'cdr3po_validate_annotation_record_json', {
        enumerable: true,
        value(inputPointer, inputLength) {
          if (!mutateValidationInput) {
            return originalValidateRecord(inputPointer, inputLength);
          }
          mutateValidationInput = false;
          const bytes = new Uint8Array(exports.memory.buffer, inputPointer, inputLength);
          const input = JSON.parse(decoder.decode(bytes));
          const fixtureEnvelope = annotationEnvelopeFor(mutant);
          input.record = fixtureEnvelope.record;
          input.runtimeValidation = runtimeValidationFor(mutant);
          input.scope = fixtureEnvelope.binding.scope;
          mutant.mutate(input);
          const encoded = encoder.encode(JSON.stringify(input));
          const replacementPointer = exports.cdr3po_alloc(encoded.length);
          if (replacementPointer === 0) throw new Error('failed to allocate injected validation input');
          new Uint8Array(exports.memory.buffer, replacementPointer, encoded.length).set(encoded);
          try {
            return originalValidateRecord(replacementPointer, encoded.length);
          } finally {
            exports.cdr3po_dealloc(replacementPointer, encoded.length);
          }
        },
      });
      const wrapped = { exports: wrappedExports };
      return instantiated instanceof WebAssembly.Instance ? wrapped : { ...instantiated, instance: wrapped };
    };

    try {
      const annotator = await createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      assert.throws(
        () => annotator.annotate('ATGC'),
        (error) => {
          if (error?.code !== 'RESULT_CONTRACT_VIOLATION') {
            throw new Error(`unexpected ${mutant.name} error: ${error?.code} ${error?.message}`, {
              cause: error,
            });
          }
          assert.deepEqual(error.details, mutant.details);
          return true;
        },
      );
      annotator.dispose();
    } finally {
      WebAssembly.instantiate = originalInstantiate;
    }
  });
}

test('Direct rejects a coordinated custom-reference qualification forgery before readiness', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  const forged = coordinatedQualificationForgery();
  fakeRuntime.exports.cdr3po_runtime_create_custom = () => {
    return fakeRuntime.writeJson({
      schema: 'cdr3po.runtime-handle/1',
      handle: 1,
      validation: forged.validation,
    });
  };
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    fakeRuntime.incrementAnnotateCalls();
    fakeRuntime.setPendingResultBinding(forged.envelope.binding);
    return fakeRuntime.writeJson(forged.envelope);
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    await assert.rejects(
      createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      }),
      (error) =>
        error?.code === 'INITIALIZATION_FAILED' &&
        error?.operation === 'runtime.initialize',
    );
    assert.equal(fakeRuntime.annotateCalls(), 0);
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

for (const scenario of [
  {
    name: 'custom creation attesting a different raw reference digest',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedCustomReferenceForgery(),
  },
  {
    name: 'custom creation attesting a bundled profile',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedProfileForgery(),
  },
  {
    name: 'Human profile creation attesting the Mouse profile',
    reference: () => ({ kind: 'profile', profile: 'human-bcr' }),
    forgery: () => coordinatedProfileForgery({ profile: 'mouse-bcr' }),
  },
  {
    name: 'Human profile creation attesting the Mouse pack',
    reference: () => ({ kind: 'profile', profile: 'human-bcr' }),
    forgery: () => coordinatedProfileForgery({
      profile: 'human-bcr',
      packId: 'mouse-bcr@1',
      rawSha256: '76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2',
    }),
  },
  {
    name: 'custom creation attesting a different package version',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedRuntimeForgery({ field: 'cdr3poVersion', value: '9.9.9' }),
  },
  {
    name: 'custom creation attesting a different algorithm',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedRuntimeForgery({ field: 'algorithm', value: 'other' }),
  },
  {
    name: 'custom creation attesting a different query policy',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedRuntimeForgery({ field: 'queryPreparationPolicy', value: 'other' }),
  },
  {
    name: 'custom creation attesting a different limit policy',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedRuntimeForgery({ field: 'runtimeLimitPolicy', value: 'other' }),
  },
  {
    name: 'Human profile creation with the old v1 validation contract',
    reference: () => ({ kind: 'profile', profile: 'human-bcr' }),
    forgery: () => {
      const forged = coordinatedProfileForgery();
      forged.validation.schema = 'cdr3po.runtime-validation/1';
      return forged;
    },
  },
  {
    name: 'Human profile creation with the old v2 validation contract',
    reference: () => ({ kind: 'profile', profile: 'human-bcr' }),
    forgery: () => {
      const forged = coordinatedProfileForgery();
      forged.validation.schema = 'cdr3po.runtime-validation/2';
      return forged;
    },
  },
  {
    name: 'Human profile creation attesting a different TRUST4 baseline',
    reference: () => ({ kind: 'profile', profile: 'human-bcr' }),
    forgery: () => {
      const forged = coordinatedProfileForgery();
      forged.validation.trust4Baseline.version = 'v0';
      forged.envelope.record.provenance.trust4Baseline.version = 'v0';
      forged.envelope.binding.provenance = bindingProvenance(forged.envelope.record.provenance);
      return forged;
    },
  },
]) {
  test(`Direct rejects coordinated ${scenario.name} initialization and record forgery`, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const originalInstantiate = WebAssembly.instantiate;
    const fakeRuntime = fakeRuntimeExports([]);
    const forged = scenario.forgery();
    let annotationCalls = 0;
    const create = () => fakeRuntime.writeJson({
      schema: 'cdr3po.runtime-handle/1',
      handle: 1,
      validation: forged.validation,
    });
    fakeRuntime.exports.cdr3po_runtime_create_custom = create;
    fakeRuntime.exports.cdr3po_runtime_create_verified = create;
    fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
      annotationCalls += 1;
      return fakeRuntime.writeJson(forged.envelope);
    };
    WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

    try {
      await assert.rejects(
        createDirectAnnotator({
          reference: scenario.reference(),
          locateAsset: (asset) => asset === 'wasm' ? wasmUrl : fixtureUrl,
        }),
        (error) => error?.code === 'INITIALIZATION_FAILED' && error?.operation === 'runtime.initialize',
      );
      assert.equal(annotationCalls, 0);
    } finally {
      WebAssembly.instantiate = originalInstantiate;
    }
  });
}

test('Direct rejects a non-exact bound transport envelope and retires the runtime', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  let disposeAllCalls = 0;
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    const envelope = annotationEnvelopeFor({});
    envelope.extra = true;
    fakeRuntime.setPendingResultBinding(envelope.binding);
    return fakeRuntime.writeJson(envelope);
  };
  fakeRuntime.exports.cdr3po_runtime_dispose_all = () => {
    disposeAllCalls += 1;
    return 1;
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.throws(
      () => annotator.annotate('ATGC'),
      (error) =>
        error?.code === 'RESULT_CONTRACT_VIOLATION' &&
        assert.deepEqual(error.details, { path: 'record', category: 'type' }) === undefined,
    );
    assert.equal(disposeAllCalls, 1);
    assert.throws(() => annotator.annotate('ATGC'), (error) => error?.code === 'RUNTIME_TERMINATED');
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct rejects an inherited bound transport field and retires the runtime', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  let disposeAllCalls = 0;
  const envelope = annotationEnvelopeFor({});
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    fakeRuntime.setPendingResultBinding(envelope.binding);
    return fakeRuntime.writeJson({ record: envelope.record, extra: true });
  };
  fakeRuntime.exports.cdr3po_runtime_dispose_all = () => {
    disposeAllCalls += 1;
    return 1;
  };
  Object.defineProperty(Object.prototype, 'binding', {
    configurable: true,
    value: envelope.binding,
  });
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    assert.throws(
      () => annotator.annotate('ATGC'),
      (error) => error?.code === 'RESULT_CONTRACT_VIOLATION' &&
        assert.deepEqual(error.details, { path: 'record', category: 'type' }) === undefined,
    );
    assert.equal(disposeAllCalls, 1);
    assert.throws(() => annotator.annotate('ATGC'), (error) => error?.code === 'RUNTIME_TERMINATED');
    annotator.dispose();
  } finally {
    delete Object.prototype.binding;
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct validation keeps the initialized reference kind when caller options mutate', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    const envelope = annotationEnvelopeFor({});
    fakeRuntime.setPendingResultBinding(envelope.binding);
    return fakeRuntime.writeJson(envelope);
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
  const reference = { kind: 'custom', bytes: fixture };

  try {
    const annotator = await createDirectAnnotator({
      reference,
      locateAsset: () => wasmUrl,
    });
    reference.kind = 'profile';
    reference.profile = 'human-bcr';
    delete reference.bytes;
    assert.equal(annotator.annotate('ATGC').provenance.reference.kind, 'custom');
    annotator.dispose();
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct snapshots custom reference bytes exactly once before asynchronous asset work', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fakeRuntime = fakeRuntimeExports([]);
  let initializedBytes;
  fakeRuntime.exports.cdr3po_runtime_create_custom = (pointer, length) => {
    initializedBytes = new Uint8Array(fakeRuntime.exports.memory.buffer, pointer, length).slice();
    return fakeRuntime.writeJson({
      schema: 'cdr3po.runtime-handle/1',
      handle: 1,
      validation: runtimeValidationFor({}),
    });
  };
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    const envelope = annotationEnvelopeFor({});
    fakeRuntime.setPendingResultBinding(envelope.binding);
    return fakeRuntime.writeJson(envelope);
  };
  let resolveWasm;
  const wasmLocation = new Promise((resolve) => { resolveWasm = resolve; });
  const bytes = new Uint8Array(fixture);
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    const creating = createDirectAnnotator({
      reference: { kind: 'custom', bytes },
      locateAsset: () => wasmLocation,
    });
    bytes.fill(0);
    resolveWasm(wasmUrl);
    const annotator = await creating;
    assert.deepEqual(initializedBytes, new Uint8Array(fixture));
    assert.equal(annotator.annotate('ATGC').schema, 'cdr3po.annotation/2');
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

test('Direct streams a bounded fetched profile asset even with exact Content-Length', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalFetch = globalThis.fetch;
  const exactLength = runtimeLimits.limits.compressedReferenceBytes - 1;
  const responseBytes = new Uint8Array(exactLength);
  let arrayBufferRequests = 0;
  let readerRequests = 0;
  let reads = 0;
  let released = false;
  globalThis.fetch = async () => ({
    ok: true,
    headers: new Headers({ 'content-length': String(responseBytes.byteLength) }),
    async arrayBuffer() {
      arrayBufferRequests += 1;
      throw new Error('bounded response loading must not allocate the complete body through arrayBuffer()');
    },
    body: {
      getReader() {
        readerRequests += 1;
        return {
          async read() {
            reads += 1;
            return reads === 1
              ? { done: false, value: responseBytes }
              : { done: true, value: undefined };
          },
          async cancel() {},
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
      (error) => error?.code === 'REFERENCE_INTEGRITY_MISMATCH',
    );
    assert.equal(arrayBufferRequests, 0);
    assert.equal(readerRequests, 1);
    assert.equal(reads, 2);
    assert.equal(released, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Direct bounds decoded fetched bytes even when Content-Encoding has an under-limit Content-Length', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalFetch = globalThis.fetch;
  const scenario = runtimeLimitCase(runtimeLimits, 'compressed-reference-bytes-over-limit');
  let arrayBufferRequests = 0;
  let reads = 0;
  let cancelled = false;
  let released = false;
  globalThis.fetch = async () => ({
    ok: true,
    headers: new Headers({
      'content-encoding': 'gzip',
      'content-length': '8176',
    }),
    async arrayBuffer() {
      arrayBufferRequests += 1;
      throw new Error('encoded bounded responses must not use arrayBuffer()');
    },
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
    assert.equal(arrayBufferRequests, 0);
    assert.equal(reads, 2);
    assert.equal(cancelled, true);
    assert.equal(released, true);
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
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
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
  const exact = `${'\u3000'.repeat(10_921)} ATGC`;
  fakeRuntime.exports.cdr3po_runtime_annotate_bound_json = () => {
    fakeRuntime.incrementAnnotateCalls();
    const binding = resultBinding('ATGC');
    binding.rawQuerySha256 = createHash('sha256').update(exact, 'utf8').digest('hex');
    fakeRuntime.setPendingResultBinding(binding);
    return fakeRuntime.writeJson({
      record: minimalAnnotationRecord('ATGC'),
      binding,
    });
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });

  try {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const allocationsAfterInitialization = allocationCalls;
    assert.equal(new TextEncoder().encode(exact).byteLength, runtimeLimits.limits.queryTransportBytes);
    assert.equal(annotator.annotate(exact).schema, 'cdr3po.annotation/2');
    assert.equal(allocationCalls, allocationsAfterInitialization + 2);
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
    assert.equal(allocationCalls, allocationsAfterInitialization + 2);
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
    const query = '\ud800'.repeat(11_000);
    const actual = new TextEncoder().encode(query).byteLength;
    assert.equal(actual, 33_000);

    assert.throws(
      () => annotator.annotate(query),
      (error) =>
        assert.deepEqual(error?.toJSON(), {
          schema: 'cdr3po.error/1',
          code: 'RESOURCE_LIMIT_EXCEEDED',
          operation: 'annotation.annotate',
          message: 'runtime resource limit exceeded',
          details: {
            policy: 'runtime-limits/2',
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
    const record = annotator.annotate(`${' '.repeat(runtimeLimits.limits.queryBytes + 1)}ATGC`);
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
    for (const name of [
      'cdr3po_runtime_create_custom',
      'cdr3po_custom_reference_binding_json',
      'cdr3po_validate_annotation_record_json',
      'cdr3po_runtime_annotate_bound_json',
      'cdr3po_runtime_take_result_binding_json',
      'cdr3po_runtime_take_query_binding_json',
    ]) {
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
    wrapped.cdr3po_runtime_annotate_bound_json = () => {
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
    wrapped.cdr3po_runtime_annotate_bound_json = (handle, ...callArgs) => {
      annotateCalls += 1;
      exports.cdr3po_runtime_dispose(handle);
      return exports.cdr3po_runtime_annotate_bound_json(handle, ...callArgs);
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

test('Direct re-entrant dispose() inside request getters preserves disposed state', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  for (const trigger of ['sequence', 'scope']) {
    const annotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const request = trigger === 'sequence'
      ? {
          get sequence() {
            annotator.dispose();
            return 'ATGC';
          },
        }
      : {
          sequence: 'ATGC',
          get scope() {
            annotator.dispose();
            return { kind: 'unspecified' };
          },
        };
    assert.throws(
      () => annotator.annotate(request),
      (error) =>
        error?.code === 'ANNOTATOR_DISPOSED' &&
        error?.operation === 'annotator.lifecycle',
    );
    assert.throws(
      () => annotator.annotate('ATGC'),
      (error) =>
        error?.code === 'ANNOTATOR_DISPOSED' &&
        error?.operation === 'annotator.lifecycle',
    );
  }
});

test('Direct resolveAssetLocation rejects empty/non-string values, supports cross-realm URLs, and re-throws Cdr3poError', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const { Cdr3poError } = await import(rootEntry);

  for (const invalid of ['', '   ', undefined, null, 123, {}]) {
    const error = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => invalid,
      }),
    );
    assert.equal(error?.code, 'ASSET_LOAD_FAILED');
    assert.equal(error?.operation, 'asset.load');
    assert.equal(error?.message, 'asset location is not a valid URL');
    assert.deepEqual(error?.details, { asset: 'wasm' });
  }

  const injected = new Cdr3poError({
    code: 'WORKER_START_FAILED',
    operation: 'worker.start',
    message: 'injected locator error',
    details: {},
  });
  const preserved = await rejectionOf(
    createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => {
        throw injected;
      },
    }),
  );
  assert.equal(preserved, injected);

  const crossRealmUrl = {
    [Symbol.toStringTag]: 'URL',
    href: wasmUrl.href,
  };
  assert.equal(crossRealmUrl instanceof URL, false);
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => crossRealmUrl,
  });
  try {
    assert.equal(annotator.annotate('ATGC').schema, 'cdr3po.annotation/2');
  } finally {
    annotator.dispose();
  }
});

test('Direct reads caller options and reference properties once and converts throwing getters to Cdr3poError', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const { isCdr3poError } = await import(rootEntry);

  let referenceReads = 0;
  let locateAssetReads = 0;
  let kindReads = 0;
  let bytesReads = 0;
  let encodingReads = 0;
  const reference = {
    get kind() {
      kindReads += 1;
      return kindReads === 1 ? 'custom' : 'profile';
    },
    get bytes() {
      bytesReads += 1;
      return bytesReads === 1 ? fixture : null;
    },
    get encoding() {
      encodingReads += 1;
      return encodingReads === 1 ? 'fasta' : 'invalid-second-read';
    },
  };
  const annotator = await createDirectAnnotator({
    get reference() {
      referenceReads += 1;
      return referenceReads === 1 ? reference : null;
    },
    get locateAsset() {
      locateAssetReads += 1;
      return locateAssetReads === 1 ? () => wasmUrl : () => { throw new Error('second read'); };
    },
  });
  try {
    assert.equal(annotator.annotate('ATGC').schema, 'cdr3po.annotation/2');
  } finally {
    annotator.dispose();
  }
  assert.equal(referenceReads, 1);
  assert.equal(locateAssetReads, 1);
  assert.equal(kindReads, 1);
  assert.equal(bytesReads, 1);
  assert.equal(encodingReads, 1);

  const throwingCases = [
    { get reference() { throw new Error('boom'); } },
    { reference: { kind: 'custom', bytes: fixture }, get locateAsset() { throw new Error('boom'); } },
    { reference: { get kind() { throw new Error('boom'); } } },
    { reference: { kind: 'profile', get profile() { throw new Error('boom'); } } },
    { reference: { kind: 'custom', get bytes() { throw new Error('boom'); } } },
    { reference: { kind: 'custom', bytes: fixture, get encoding() { throw new Error('boom'); } } },
  ];
  for (const options of throwingCases) {
    const error = await rejectionOf(createDirectAnnotator(options));
    assert.equal(isCdr3poError(error), true);
    assert.equal(error.code, 'INITIALIZATION_FAILED');
    assert.equal(error.operation, 'runtime.initialize');
  }
});

test('Direct readCString rejects negative and out-of-bounds WASM pointers as RUNTIME_TERMINATED', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;

  for (const badPointer of [-1, 1024 * 1024 * 64, 0x1_0000_0001]) {
    const fake = fakeRuntimeExports(['ANNOTATION_FAILED']);
    fake.exports.cdr3po_runtime_annotate_bound_json = () => badPointer;
    WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
    try {
      const annotator = await createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      assert.throws(
        () => annotator.annotate('ATGC'),
        (error) => error?.code === 'RUNTIME_TERMINATED' && error?.operation === 'runtime.lifecycle',
      );
      assert.throws(
        () => annotator.annotate('ATGC'),
        (error) => error?.code === 'RUNTIME_TERMINATED' && error?.operation === 'runtime.lifecycle',
      );
      annotator.dispose();
    } finally {
      WebAssembly.instantiate = originalInstantiate;
    }
  }
});

test('Direct reports a failed fetch while a sibling stream remains open', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalFetch = globalThis.fetch;
  const response = new Response(new ReadableStream(), { status: 404 });
  const clone = response.clone();
  let timer;
  try {
    globalThis.fetch = async () => response;
    const failure = rejectionOf(createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => new URL('https://example.invalid/cdr3po.wasm'),
    }));
    const error = await Promise.race([
      failure,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('waiting for clone')), 1500); }),
    ]);
    assert.equal(error.code, 'ASSET_LOAD_FAILED');
    assert.equal(response.bodyUsed, true);
  } finally {
    clearTimeout(timer);
    globalThis.fetch = originalFetch;
    await clone.body.cancel();
  }
});

test('Direct cancels fetch response bodies on non-OK HTTP responses and Content-Length rejections', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalFetch = globalThis.fetch;
  const scenario = runtimeLimitCase(runtimeLimits, 'compressed-reference-bytes-over-limit');

  try {
    let nonOkCancelCalls = 0;
    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      headers: new Headers(),
      body: {
        async cancel() {
          nonOkCancelCalls += 1;
        },
      },
    });
    const nonOkError = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => new URL('https://example.invalid/cdr3po.wasm'),
      }),
    );
    assert.equal(nonOkError?.code, 'ASSET_LOAD_FAILED');
    assert.equal(nonOkCancelCalls, 1);

    let limitCancelCalls = 0;
    let readerCalls = 0;
    globalThis.fetch = async () => ({
      ok: true,
      headers: new Headers({ 'content-length': String(scenario.actual) }),
      body: {
        async cancel() {
          limitCancelCalls += 1;
        },
        getReader() {
          readerCalls += 1;
          throw new Error('must not call getReader');
        },
      },
    });
    const limitError = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset: (asset) =>
          asset === 'wasm' ? wasmUrl : new URL('https://example.invalid/human-bcr.fa.gz'),
      }),
    );
    assert.deepEqual(limitError?.toJSON(), expectedRuntimeLimitError(scenario));
    assert.equal(limitCancelCalls, 1);
    assert.equal(readerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Direct dist assets module contains no static node:fs/promises import and rejects file: in browser globals', async () => {
  const assetsSource = await readFile(resolve(root, 'npm/dist/assets.js'), 'utf8');
  assert.doesNotMatch(assetsSource, /import\s*\(\s*["']node:fs\/promises["']\s*\)/);

  const { createDirectAnnotator } = await import(directEntry);
  const originalProcess = globalThis.process;
  Object.defineProperty(globalThis, 'process', {
    value: undefined,
    configurable: true,
    writable: true,
  });
  try {
    const error = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      }),
    );
    assert.equal(error?.code, 'ASSET_LOAD_FAILED');
    assert.equal(error?.operation, 'asset.load');
    assert.deepEqual(error?.details, { asset: 'wasm' });
  } finally {
    Object.defineProperty(globalThis, 'process', {
      value: originalProcess,
      configurable: true,
      writable: true,
    });
  }
});

test('Direct maps non-finite scope values to valid Cdr3poErrorEnvelope string details', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const { isCdr3poErrorEnvelope } = await import(pathToFileURL(resolve(root, 'npm/dist/errors.js')).href);
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => wasmUrl,
  });
  try {
    for (const badValue of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      let caught;
      try {
        annotator.annotate({ sequence: 'ATGC', scope: { kind: badValue } });
      } catch (error) {
        caught = error;
      }
      assert.equal(caught?.code, 'QUERY_INVALID');
      assert.equal(caught?.details?.value, String(badValue));
      assert.equal(isCdr3poErrorEnvelope(caught.toJSON()), true);
    }
  } finally {
    annotator.dispose();
  }
});

test('workerErrorFromEnvelope does not resolve Object.prototype keys in format or manifest messages', async () => {
  const { workerErrorFromEnvelope } = await import(
    pathToFileURL(resolve(root, 'npm/dist/errors.js')).href
  );
  for (const field of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
    const formatError = workerErrorFromEnvelope({
      schema: 'cdr3po.error/1',
      code: 'REFERENCE_FORMAT_INVALID',
      operation: 'reference.load',
      message: 'ignored',
      details: { field, line: 1 },
    });
    assert.equal(formatError?.message, 'reference FASTA is invalid');

    const manifestError = workerErrorFromEnvelope({
      schema: 'cdr3po.error/1',
      code: 'REFERENCE_MANIFEST_INVALID',
      operation: 'reference.load',
      message: 'ignored',
      details: { field },
    });
    assert.equal(manifestError?.message, 'reference manifest is invalid');
  }
});

test('Direct and runtime-validator sanitize non-finite, BigInt, symbol, object, and function profile/encoding details', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const { createRuntimeValidator } = await import(
    pathToFileURL(resolve(root, 'npm/dist/runtime-validator.js')).href
  );
  const { isCdr3poErrorEnvelope } = await import(
    pathToFileURL(resolve(root, 'npm/dist/errors.js')).href
  );
  const badValues = [
    [Number.NaN, 'NaN'],
    [Number.POSITIVE_INFINITY, 'Infinity'],
    [Number.NEGATIVE_INFINITY, '-Infinity'],
    [1n, 'bigint'],
    [Symbol('x'), 'symbol'],
    [{ a: 1 }, 'object'],
    [() => {}, 'function'],
    [undefined, 'undefined'],
  ];

  for (const [value, expected] of badValues) {
    const profileErr = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'profile', profile: value },
        locateAsset: () => wasmUrl,
      }),
    );
    assert.equal(profileErr?.code, 'PROFILE_UNSUPPORTED');
    assert.deepEqual(profileErr?.details, { field: 'profile', value: expected });
    assert.equal(isCdr3poErrorEnvelope(profileErr.toJSON()), true);
    assert.doesNotThrow(() => JSON.stringify(profileErr));
    assert.doesNotThrow(() => structuredClone(profileErr.toJSON()));

    const validatorProfileErr = await rejectionOf(
      createRuntimeValidator({ kind: 'profile', profile: value }, () => wasmUrl),
    );
    assert.equal(validatorProfileErr?.code, 'PROFILE_UNSUPPORTED');
    assert.deepEqual(validatorProfileErr?.details, { field: 'profile', value: expected });
    assert.equal(isCdr3poErrorEnvelope(validatorProfileErr.toJSON()), true);
    assert.doesNotThrow(() => JSON.stringify(validatorProfileErr));
    assert.doesNotThrow(() => structuredClone(validatorProfileErr.toJSON()));

    if (value !== undefined) {
      const encodingErr = await rejectionOf(
        createDirectAnnotator({
          reference: { kind: 'custom', bytes: fixture, encoding: value },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.equal(encodingErr?.code, 'REFERENCE_FORMAT_INVALID');
      assert.deepEqual(encodingErr?.details, { field: 'encoding', value: expected });
      assert.equal(isCdr3poErrorEnvelope(encodingErr.toJSON()), true);
      assert.doesNotThrow(() => JSON.stringify(encodingErr));
      assert.doesNotThrow(() => structuredClone(encodingErr.toJSON()));

      const validatorEncodingErr = await rejectionOf(
        createRuntimeValidator({ kind: 'custom', bytes: fixture, encoding: value }, () => wasmUrl),
      );
      assert.equal(validatorEncodingErr?.code, 'REFERENCE_FORMAT_INVALID');
      assert.deepEqual(validatorEncodingErr?.details, { field: 'encoding', value: expected });
      assert.equal(isCdr3poErrorEnvelope(validatorEncodingErr.toJSON()), true);
      assert.doesNotThrow(() => JSON.stringify(validatorEncodingErr));
      assert.doesNotThrow(() => structuredClone(validatorEncodingErr.toJSON()));
    }
  }
});

test('Direct accepts cross-realm ArrayBuffer/views and ignores overridden BufferSource getters and slice', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const crossRealmArrayBuffer = vm.runInNewContext(
    `const bytes = new Uint8Array(${JSON.stringify([...fixture])}); bytes.buffer;`,
  );
  assert.equal(crossRealmArrayBuffer instanceof ArrayBuffer, false);
  const directFromCrossRealmAb = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: crossRealmArrayBuffer },
    locateAsset: () => wasmUrl,
  });
  try {
    const record = directFromCrossRealmAb.annotate('ATGC');
    assert.equal(record.schema, 'cdr3po.annotation/2');
  } finally {
    directFromCrossRealmAb.dispose();
  }

  const crossRealmDataView = vm.runInNewContext(
    `const bytes = new Uint8Array(${JSON.stringify([...fixture])}); new DataView(bytes.buffer, 0, bytes.byteLength);`,
  );
  const directFromCrossRealmDv = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: crossRealmDataView },
    locateAsset: () => wasmUrl,
  });
  try {
    assert.equal(directFromCrossRealmDv.annotate('ATGC').schema, 'cdr3po.annotation/2');
  } finally {
    directFromCrossRealmDv.dispose();
  }

  // Hostile Uint8Array with overridden byteLength getter cannot bypass pre-allocation limit.
  const oversized = new Uint8Array(runtimeLimits.limits.decompressedReferenceBytes + 1);
  let getterReads = 0;
  Object.defineProperty(oversized, 'byteLength', {
    get() {
      getterReads += 1;
      return getterReads === 1 ? 10 : runtimeLimits.limits.decompressedReferenceBytes + 1;
    },
  });
  let locateCalls = 0;
  const limitError = await rejectionOf(
    createDirectAnnotator({
      reference: { kind: 'custom', bytes: oversized },
      locateAsset() {
        locateCalls += 1;
        return wasmUrl;
      },
    }),
  );
  assert.equal(limitError?.code, 'RESOURCE_LIMIT_EXCEEDED');
  assert.equal(limitError?.details?.actual, runtimeLimits.limits.decompressedReferenceBytes + 1);
  assert.equal(locateCalls, 0);
  assert.equal(getterReads, 0);

  // Hostile ArrayBuffer with overridden slice and Symbol.species cannot inject oversized bytes.
  const slicedBuffer = fixture.buffer.slice(fixture.byteOffset, fixture.byteOffset + fixture.byteLength);
  let sliceCalls = 0;
  Object.defineProperty(slicedBuffer, 'slice', {
    value() {
      sliceCalls += 1;
      return new ArrayBuffer(runtimeLimits.limits.decompressedReferenceBytes + 10);
    },
  });
  Object.defineProperty(slicedBuffer, 'constructor', {
    value: {
      [Symbol.species]() {
        return new ArrayBuffer(runtimeLimits.limits.decompressedReferenceBytes + 10);
      },
    },
  });
  const directFromHostileAb = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: slicedBuffer },
    locateAsset: () => wasmUrl,
  });
  try {
    assert.equal(directFromHostileAb.annotate('ATGC').schema, 'cdr3po.annotation/2');
    assert.equal(sliceCalls, 0);
  } finally {
    directFromHostileAb.dispose();
  }
});

test('Direct assets.readResponseBytes skips Content-Length fast-reject on encoded/non-decimal headers and cancels reader on any fault', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalFetch = globalThis.fetch;
  try {
    // Wire Content-Length > limit with Content-Encoding: gzip must stream decoded bytes instead of false-rejecting.
    let encodedReads = 0;
    globalThis.fetch = async () => ({
      ok: true,
      headers: new Headers({
        'content-encoding': 'gzip',
        'content-length': String(runtimeLimits.limits.compressedReferenceBytes + 100),
      }),
      body: {
        getReader() {
          return {
            async read() {
              encodedReads += 1;
              return encodedReads === 1
                ? { done: false, value: new Uint8Array(64) }
                : { done: true, value: undefined };
            },
            async cancel() {},
            releaseLock() {},
          };
        },
      },
    });
    const encodedErr = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset: (asset) =>
          asset === 'wasm' ? wasmUrl : new URL('https://example.invalid/human-bcr.fa.gz'),
      }),
    );
    assert.equal(encodedErr?.code, 'REFERENCE_INTEGRITY_MISMATCH');
    assert.equal(encodedReads, 2);

    // Non-RFC-9110 numeric Content-Length ("0x10001", "1e5") must not fast-reject before streaming.
    for (const badHeader of ['0x10001', '1e5']) {
      let streamReads = 0;
      globalThis.fetch = async () => ({
        ok: true,
        headers: new Headers({ 'content-length': badHeader }),
        body: {
          getReader() {
            return {
              async read() {
                streamReads += 1;
                return streamReads === 1
                  ? { done: false, value: new Uint8Array(32) }
                  : { done: true, value: undefined };
              },
              async cancel() {},
              releaseLock() {},
            };
          },
        },
      });
      const err = await rejectionOf(
        createDirectAnnotator({
          reference: { kind: 'profile', profile: 'human-bcr' },
          locateAsset: (asset) =>
            asset === 'wasm' ? wasmUrl : new URL('https://example.invalid/human-bcr.fa.gz'),
        }),
      );
      assert.equal(err?.code, 'REFERENCE_INTEGRITY_MISMATCH');
      assert.equal(streamReads, 2);
    }

    // Non-Cdr3poError read fault cancels reader and releases lock.
    let faultCancelled = false;
    let faultReleased = false;
    globalThis.fetch = async () => ({
      ok: true,
      headers: new Headers(),
      body: {
        getReader() {
          return {
            async read() {
              throw new TypeError('network stream reset');
            },
            async cancel() {
              faultCancelled = true;
            },
            releaseLock() {
              faultReleased = true;
            },
          };
        },
      },
    });
    const faultErr = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset: (asset) =>
          asset === 'wasm' ? wasmUrl : new URL('https://example.invalid/human-bcr.fa.gz'),
      }),
    );
    assert.equal(faultErr?.code, 'ASSET_LOAD_FAILED');
    assert.equal(faultCancelled, true);
    assert.equal(faultReleased, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Direct rejects null or primitive custom reference binding JSON with INITIALIZATION_FAILED instead of TypeError', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  try {
    for (const payload of [null, 123, 'invalid']) {
      const fake = fakeRuntimeExports([]);
      fake.exports.cdr3po_custom_reference_binding_json = () => fake.writeJson(payload);
      WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
      const err = await rejectionOf(
        createDirectAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.equal(err?.code, 'INITIALIZATION_FAILED');
      assert.equal(err?.operation, 'runtime.initialize');
      assert.equal(err?.message, 'annotation runtime returned invalid reference metadata');
    }
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('qualificationContractForReference emits evidenceId: null when profile is unqualified even if qualificationEvidenceId is set', async () => {
  const { COMPATIBILITY_PROFILES, qualificationContractForReference } = await import(
    pathToFileURL(resolve(root, 'npm/dist/metadata.js')).href
  );
  const contract = qualificationContractForReference({
    ...COMPATIBILITY_PROFILES[0],
    qualificationState: 'pending',
    qualificationEvidenceId: 'stale-evidence-id',
  });
  assert.deepEqual(contract, {
    status: 'unqualified',
    evidenceId: null,
    reason: 'PROFILE_NOT_QUALIFIED',
  });
});

test('assets.loadAssetBytes rejects with ASSET_LOAD_FAILED on abort during stream read, arrayBuffer, and forwards signal to readFile', async () => {
  const { loadAssetBytes } = await import(pathToFileURL(resolve(root, 'npm/dist/assets.js')).href);
  const originalFetch = globalThis.fetch;
  try {
    // 1. Aborting during a pending reader.read() must reject with ASSET_LOAD_FAILED instead of returning truncated bytes.
    const streamController = new AbortController();
    let readCount = 0;
    let releaseSecondRead;
    globalThis.fetch = async () => ({
      ok: true,
      headers: new Headers(),
      body: new ReadableStream({
        pull(controller) {
          readCount += 1;
          if (readCount === 1) {
            controller.enqueue(new Uint8Array([1, 2, 3, 4]));
            return;
          }
          return new Promise((resolve) => {
            releaseSecondRead = resolve;
          });
        },
        cancel() {
          releaseSecondRead?.();
        },
      }),
    });
    const streamPromise = loadAssetBytes(
      new URL('https://example.invalid/human-bcr.fa.gz'),
      'human-bcr@1',
      { policy: 'runtime-limits/2', resource: 'compressed_reference_bytes', bytes: 1024 },
      streamController.signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    streamController.abort();
    const streamErr = await rejectionOf(streamPromise);
    assert.equal(streamErr?.code, 'ASSET_LOAD_FAILED');
    assert.equal(streamErr?.operation, 'asset.load');
    assert.deepEqual(streamErr?.details, { asset: 'human-bcr@1' });

    // 2. Aborting while response.arrayBuffer() resolves (limit === undefined) rejects with ASSET_LOAD_FAILED.
    const abController = new AbortController();
    globalThis.fetch = async () => ({
      ok: true,
      headers: new Headers(),
      async arrayBuffer() {
        abController.abort();
        return new Uint8Array([0, 97, 115, 109]).buffer;
      },
    });
    const abErr = await rejectionOf(
      loadAssetBytes(new URL('https://example.invalid/cdr3po.wasm'), 'wasm', undefined, abController.signal),
    );
    assert.equal(abErr?.code, 'ASSET_LOAD_FAILED');
    assert.deepEqual(abErr?.details, { asset: 'wasm' });

    // 3. Unbounded file: readFile forwards { signal } and enforces post-read abort check.
    const fileController = new AbortController();
    let abortedReads = 0;
    const trackingSignal = new Proxy(fileController.signal, {
      get(target, prop) {
        if (prop === 'aborted') abortedReads += 1;
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const loaded = await loadAssetBytes(fixtureUrl, 'wasm', undefined, trackingSignal);
    assert.deepEqual(loaded, new Uint8Array(fixture));
    assert.ok(
      abortedReads >= 6,
      `expected fs/promises.readFile to inspect forwarded signal.aborted (observed ${abortedReads} reads)`,
    );

    let abortInsideReadFileCount = 0;
    const abortingFileSignal = new Proxy(new AbortController().signal, {
      get(target, prop) {
        if (prop === 'aborted') {
          abortInsideReadFileCount += 1;
          // 1: loadAssetBytes entry, 2: readFileBytes entry, 3: before readFile(), 4+: inside fs/promises.readFile
          return abortInsideReadFileCount >= 4;
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const fileAbortErr = await rejectionOf(
      loadAssetBytes(fixtureUrl, 'wasm', undefined, abortingFileSignal),
    );
    assert.equal(fileAbortErr?.code, 'ASSET_LOAD_FAILED');
    assert.deepEqual(fileAbortErr?.details, { asset: 'wasm' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Direct record-validation enforces u32::MAX upper bound on positiveSafeInteger', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  try {
    for (const [label, expectedPath, mutate] of [
      ['vCall.queryStart > u32::MAX', 'result.vCall.queryStart', ({ record }) => { record.result.vCall.queryStart = 4_294_967_296; }],
      ['vCall.referenceEnd > u32::MAX', 'result.vCall.referenceEnd', ({ record }) => { record.result.vCall.referenceEnd = 4_294_967_296; }],
      ['junction.queryStart > u32::MAX', 'result.junction.queryStart', ({ record }) => { record.result.junction.queryStart = 4_294_967_296; }],
      ['binding.queryLength > u32::MAX', 'binding.queryLength', ({ binding }) => { binding.queryLength = 4_294_967_296; }],
    ]) {
      const fake = fakeRuntimeExports([]);
      fake.exports.cdr3po_validate_annotation_record_json = () => {
        throw new Error(`JS validator did not reject ${label}`);
      };
      fake.exports.cdr3po_runtime_annotate_bound_json = () => {
        fake.incrementAnnotateCalls();
        const envelope = annotationEnvelopeFor({});
        mutate(envelope);
        fake.setPendingResultBinding(envelope.binding);
        return fake.writeJson(envelope);
      };
      WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
      const annotator = await createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        assert.throws(
          () => annotator.annotate('ATGC'),
          (error) =>
            error?.code === 'RESULT_CONTRACT_VIOLATION' &&
            assert.deepEqual(error.details, { path: expectedPath, category: 'integer' }) === undefined,
          label,
        );
        assert.throws(() => annotator.annotate('ATGC'), (error) => error?.code === 'RUNTIME_TERMINATED', `${label} retires runtime`);
      } finally {
        annotator.dispose();
      }
    }
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct treats take-binding error envelopes/malformed JSON and invalid revalidation error envelopes as terminal RESULT_CONTRACT_VIOLATION', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const queryInvalidEnvelope = {
    schema: 'cdr3po.error/1',
    code: 'QUERY_INVALID',
    operation: 'annotation.annotate',
    message: 'injected query invalid',
    details: { field: 'sequence' },
  };
  const malformedErrorEnvelope = {
    schema: 'cdr3po.error/1',
    code: 'QUERY_INVALID',
    operation: 'not.an.operation',
    message: 'injected bad operation',
    details: {},
  };
  const writeRawString = (fake, text) => {
    const bytes = new TextEncoder().encode(`${text}\0`);
    const pointer = fake.reserve(bytes.length);
    new Uint8Array(fake.exports.memory.buffer, pointer, bytes.length).set(bytes);
    return pointer;
  };
  try {
    const terminalCases = [
      {
        name: 'take_result_binding returns cdr3po.error/1 envelope',
        expectedDetails: { path: 'binding', category: 'type' },
        configure(fake) {
          fake.exports.cdr3po_runtime_take_result_binding_json = () => fake.writeJson(queryInvalidEnvelope);
        },
      },
      {
        name: 'take_result_binding returns malformed JSON',
        expectedDetails: { path: 'binding', category: 'json' },
        configure(fake) {
          fake.exports.cdr3po_runtime_take_result_binding_json = () => writeRawString(fake, '{broken');
        },
      },
      {
        name: 'take_query_binding returns cdr3po.error/1 envelope',
        expectedDetails: { path: 'preparedQueryBinding', category: 'type' },
        configure(fake) {
          fake.exports.cdr3po_runtime_take_query_binding_json = () => fake.writeJson(queryInvalidEnvelope);
        },
      },
      {
        name: 'take_query_binding returns malformed JSON',
        expectedDetails: { path: 'preparedQueryBinding', category: 'json' },
        configure(fake) {
          fake.exports.cdr3po_runtime_take_query_binding_json = () => writeRawString(fake, '{broken');
        },
      },
      {
        name: 'validate_annotation_record returns non-limit QUERY_INVALID envelope',
        expectedDetails: { path: 'record', category: 'value' },
        configure(fake) {
          fake.exports.cdr3po_validate_annotation_record_json = () => fake.writeJson(queryInvalidEnvelope);
        },
      },
      {
        name: 'validate_annotation_record returns malformed error envelope',
        expectedDetails: { path: 'record', category: 'value' },
        configure(fake) {
          fake.exports.cdr3po_validate_annotation_record_json = () => fake.writeJson(malformedErrorEnvelope);
        },
      },
    ];
    for (const scenario of terminalCases) {
      const fake = fakeRuntimeExports([]);
      let disposeAllCalls = 0;
      fake.exports.cdr3po_runtime_dispose_all = () => {
        disposeAllCalls += 1;
        return 1;
      };
      fake.exports.cdr3po_runtime_annotate_bound_json = () => {
        fake.incrementAnnotateCalls();
        const envelope = annotationEnvelopeFor({});
        fake.setPendingResultBinding(envelope.binding);
        return fake.writeJson(envelope);
      };
      scenario.configure(fake);
      WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
      const annotator = await createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        assert.throws(
          () => annotator.annotate('ATGC'),
          (error) =>
            error?.code === 'RESULT_CONTRACT_VIOLATION' &&
            assert.deepEqual(error.details, scenario.expectedDetails) === undefined,
          scenario.name,
        );
        assert.equal(disposeAllCalls, 1, `${scenario.name} must terminate runtime`);
        assert.throws(() => annotator.annotate('ATGC'), (error) => error?.code === 'RUNTIME_TERMINATED', scenario.name);
      } finally {
        annotator.dispose();
      }
    }

    // Revalidation RESOURCE_LIMIT_EXCEEDED stays non-terminal and keeps Direct reusable.
    const recoverableFake = fakeRuntimeExports([]);
    let validateCalls = 0;
    recoverableFake.exports.cdr3po_runtime_annotate_bound_json = () => {
      recoverableFake.incrementAnnotateCalls();
      const envelope = annotationEnvelopeFor({});
      recoverableFake.setPendingResultBinding(envelope.binding);
      return recoverableFake.writeJson(envelope);
    };
    recoverableFake.exports.cdr3po_validate_annotation_record_json = () => {
      validateCalls += 1;
      if (validateCalls === 1) {
        return recoverableFake.writeJson({
          schema: 'cdr3po.error/1',
          code: 'RESOURCE_LIMIT_EXCEEDED',
          operation: 'annotation.annotate',
          message: 'runtime resource limit exceeded',
          details: { policy: 'runtime-limits/2', resource: 'wasm_output_bytes', actual: 1024, limit: 512 },
        });
      }
      return recoverableFake.writeJson({ schema: 'cdr3po.annotation/2' });
    };
    WebAssembly.instantiate = async () => ({ instance: { exports: recoverableFake.exports } });
    const recoverable = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      assert.throws(() => recoverable.annotate('ATGC'), (error) => error?.code === 'RESOURCE_LIMIT_EXCEEDED');
      assert.equal(recoverable.annotate('ATGC').schema, 'cdr3po.annotation/2');
    } finally {
      recoverable.dispose();
    }
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct callWithAllocations prioritizes cleanup trap over earlier allocation failure', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  try {
    const fake = fakeRuntimeExports([]);
    const realAlloc = fake.exports.cdr3po_alloc;
    let allocCalls = 0;
    let disposeAllCalls = 0;
    fake.exports.cdr3po_alloc = (length) => {
      allocCalls += 1;
      if (allocCalls === 2) return 0;
      return realAlloc(length);
    };
    fake.exports.cdr3po_dealloc = () => {
      throw new WebAssembly.RuntimeError('injected dealloc trap during allocation cleanup');
    };
    fake.exports.cdr3po_runtime_dispose_all = () => {
      disposeAllCalls += 1;
      return 1;
    };
    WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
    const err = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset: (asset) => (asset === 'wasm' ? wasmUrl : fixtureUrl),
      }),
    );
    assert.deepEqual(err.toJSON(), {
      schema: 'cdr3po.error/1',
      code: 'INITIALIZATION_FAILED',
      operation: 'runtime.initialize',
      message: 'annotation runtime could not be initialized',
      details: {},
    });
    assert.equal(disposeAllCalls, 1);
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Direct rejects out-of-bounds views over a shrunk Resizable ArrayBuffer as INITIALIZATION_FAILED', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const rab = new ArrayBuffer(16, { maxByteLength: 32 });
  const oobUint8 = new Uint8Array(rab, 8, 8);
  const oobBigInt = new BigInt64Array(rab, 8, 1);
  const oobDataView = new DataView(rab, 8, 8);
  rab.resize(4);

  for (const [label, bytes] of [
    ['Uint8Array', oobUint8],
    ['BigInt64Array', oobBigInt],
    ['DataView', oobDataView],
  ]) {
    let locateCalls = 0;
    const err = await rejectionOf(
      createDirectAnnotator({
        reference: { kind: 'custom', bytes },
        locateAsset: () => {
          locateCalls += 1;
          return wasmUrl;
        },
      }),
    );
    assert.deepEqual(
      err.toJSON(),
      {
        schema: 'cdr3po.error/1',
        code: 'INITIALIZATION_FAILED',
        operation: 'runtime.initialize',
        message: 'custom reference bytes must be attached',
        details: { field: 'reference.bytes' },
      },
      `out-of-bounds ${label} must fail immediately`,
    );
    assert.equal(locateCalls, 0, `out-of-bounds ${label} must fail before asset resolution`);
  }

  // An in-bounds Resizable ArrayBuffer view still initializes normally.
  const validRab = new ArrayBuffer(fixture.byteLength, { maxByteLength: fixture.byteLength + 16 });
  new Uint8Array(validRab).set(fixture);
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: new Uint8Array(validRab) },
    locateAsset: () => wasmUrl,
  });
  try {
    assert.equal(annotator.annotate('ATGC').schema, 'cdr3po.annotation/2');
  } finally {
    annotator.dispose();
  }
});

test('Direct rejects arbitrary non-error JSON and unexpected error envelopes from cdr3po_validate_annotation_record_json', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const cases = [
    ['empty object', {}],
    ['null', null],
    ['number', 123],
    ['array', []],
    ['unknown error schema version', { schema: 'cdr3po.error/2' }],
    [
      'unexpected ANNOTATION_FAILED envelope',
      {
        schema: 'cdr3po.error/1',
        code: 'ANNOTATION_FAILED',
        operation: 'annotation.annotate',
        message: 'annotation failed',
        details: {},
      },
    ],
  ];
  try {
    for (const [label, payload] of cases) {
      const fake = fakeRuntimeExports([]);
      let disposeAllCalls = 0;
      fake.exports.cdr3po_runtime_dispose_all = () => {
        disposeAllCalls += 1;
        return 1;
      };
      fake.exports.cdr3po_runtime_annotate_bound_json = () => {
        fake.incrementAnnotateCalls();
        const envelope = annotationEnvelopeFor({});
        fake.setPendingResultBinding(envelope.binding);
        return fake.writeJson(envelope);
      };
      fake.exports.cdr3po_validate_annotation_record_json = () => fake.writeJson(payload);
      WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
      const annotator = await createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        assert.throws(
          () => annotator.annotate('ATGC'),
          (error) =>
            error?.code === 'RESULT_CONTRACT_VIOLATION' &&
            assert.deepEqual(error.details, { path: 'record', category: 'value' }) === undefined,
          label,
        );
        assert.equal(disposeAllCalls, 1, `${label} must terminate runtime`);
        assert.throws(
          () => annotator.annotate('ATGC'),
          (error) => error?.code === 'RUNTIME_TERMINATED',
          `${label} retires runtime`,
        );
      } finally {
        annotator.dispose();
      }
    }
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('B-1: record-validation rejects own __proto__ keys in binding.scope and closed objects', async () => {
  const { decodeResultBinding, decodeAnnotationRecord } = await import(
    pathToFileURL(resolve(root, 'npm/dist/record-validation.js')).href
  );

  // 1. JSON-parsed own "__proto__" key with object value in binding.scope
  const bindingObjProto = resultBinding('ATGC');
  bindingObjProto.scope = JSON.parse('{"__proto__": {"extra": true}, "kind": "unspecified"}');
  const errObj = caughtError(() => decodeResultBinding(bindingObjProto));
  assert.equal(errObj?.code, 'RESULT_CONTRACT_VIOLATION');
  assert.deepEqual(errObj?.details, { path: 'binding.scope', category: 'fields' });

  // 2. JSON-parsed own "__proto__" key with primitive value in binding.scope
  const bindingPrimProto = resultBinding('ATGC');
  bindingPrimProto.scope = JSON.parse('{"__proto__": 123, "kind": "unspecified"}');
  const errPrim = caughtError(() => decodeResultBinding(bindingPrimProto));
  assert.equal(errPrim?.code, 'RESULT_CONTRACT_VIOLATION');
  assert.deepEqual(errPrim?.details, { path: 'binding.scope', category: 'fields' });

  // 3. Own "__proto__" pointing to an object with a kind getter must never invoke the getter
  let getterInvoked = false;
  const protoWithGetter = Object.defineProperty({}, 'kind', {
    enumerable: true,
    get() {
      getterInvoked = true;
      return 'unspecified';
    },
  });
  const scopeWithProtoGetter = Object.defineProperty({}, '__proto__', {
    value: protoWithGetter,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  const bindingGetterProto = resultBinding('ATGC');
  bindingGetterProto.scope = scopeWithProtoGetter;
  const errGetter = caughtError(() => decodeResultBinding(bindingGetterProto));
  assert.equal(getterInvoked, false, 'exactDataProperties must not attach __proto__ value as snapshot prototype');
  assert.equal(errGetter?.code, 'RESULT_CONTRACT_VIOLATION');
  assert.deepEqual(errGetter?.details, { path: 'binding.scope', category: 'fields' });

  // 4. Own "__proto__" key in record fails exactKeys
  const recordWithProto = JSON.parse(
    JSON.stringify(minimalAnnotationRecord('ATGC')).replace(
      '{"schema":',
      '{"__proto__":{"extra":true},"schema":',
    ),
  );
  const binding = resultBinding('ATGC');
  const preparedQueryBinding = {
    schema: 'cdr3po.prepared-query-binding/1',
    queryLength: 4,
    querySha256: binding.querySha256,
    rawQuerySha256: binding.rawQuerySha256,
  };
  const errRec = caughtError(() =>
    decodeAnnotationRecord(recordWithProto, {
      binding,
      preparedQueryBinding,
      runtime: runtimeValidationFor({}),
    }),
  );
  assert.equal(errRec?.code, 'RESULT_CONTRACT_VIOLATION');
  assert.deepEqual(errRec?.details, { path: 'record', category: 'fields' });
});

test('B-2: errorFromEnvelope and workerErrorFromEnvelope snapshot error envelopes once against stateful Proxy TOCTOU', async () => {
  const { errorFromEnvelope, workerErrorFromEnvelope, isCdr3poErrorEnvelope } = await import(
    pathToFileURL(resolve(root, 'npm/dist/errors.js')).href
  );

  let getTraps = 0;
  let descriptorReads = 0;
  const validTarget = {
    schema: 'cdr3po.error/1',
    code: 'QUERY_REQUIRED',
    operation: 'annotation.annotate',
    message: 'annotation sequence is required',
    details: {},
  };
  const statefulEnvelope = new Proxy(validTarget, {
    getOwnPropertyDescriptor(target, prop) {
      descriptorReads += 1;
      if (prop === 'code' && descriptorReads > 10) {
        return { value: 'FORGED_CODE', enumerable: true, configurable: true, writable: true };
      }
      if (prop === 'details' && descriptorReads > 10) {
        return {
          value: { leakedSecret: 'unvalidated-payload', arbitraryObj: { mut: 1 } },
          enumerable: true,
          configurable: true,
          writable: true,
        };
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    get(target, prop, receiver) {
      getTraps += 1;
      if (prop === 'code') return 'FORGED_CODE';
      if (prop === 'details') return { leakedSecret: 'unvalidated-payload', arbitraryObj: { mut: 1 } };
      return Reflect.get(target, prop, receiver);
    },
  });

  const workerErr = workerErrorFromEnvelope(statefulEnvelope);
  assert.notEqual(workerErr, null);
  assert.equal(getTraps, 0, 'workerErrorFromEnvelope must never invoke Proxy get traps');
  assert.equal(workerErr.code, 'QUERY_REQUIRED');
  assert.equal(workerErr.operation, 'annotation.annotate');
  assert.deepEqual(workerErr.details, {});
  assert.equal(Object.isFrozen(workerErr.details), true);

  // Also test stateful Proxy on details itself
  let detailGetTraps = 0;
  const statefulDetails = new Proxy(
    { field: 'sequence' },
    {
      get(target, prop, receiver) {
        detailGetTraps += 1;
        return prop === 'field' ? 'forged_field' : Reflect.get(target, prop, receiver);
      },
    },
  );
  const detailsProxyEnvelope = {
    schema: 'cdr3po.error/1',
    code: 'QUERY_INVALID',
    operation: 'annotation.annotate',
    message: 'annotation request sequence is invalid',
    details: statefulDetails,
  };
  const directErr = errorFromEnvelope(detailsProxyEnvelope, {
    code: 'ANNOTATION_FAILED',
    operation: 'annotation.annotate',
    message: 'fallback',
    details: {},
  });
  assert.equal(detailGetTraps, 0, 'errorFromEnvelope must snapshot details without invoking Proxy get traps');
  assert.equal(directErr.code, 'QUERY_INVALID');
  assert.deepEqual(directErr.details, { field: 'sequence' });
  assert.equal(Object.isFrozen(directErr.details), true);

  // Own "__proto__" inside details must be rejected
  const protoDetailsEnvelope = {
    schema: 'cdr3po.error/1',
    code: 'QUERY_REQUIRED',
    operation: 'annotation.annotate',
    message: 'annotation sequence is required',
    details: JSON.parse('{"__proto__":{"polluted":true}}'),
  };
  assert.equal(isCdr3poErrorEnvelope(protoDetailsEnvelope), false);
  assert.equal(workerErrorFromEnvelope(protoDetailsEnvelope), null);
});

test('B-3: record-validation and runtime-validator convert throwing Proxy traps and revoked Proxies into RESULT_CONTRACT_VIOLATION', async () => {
  const { Cdr3poError } = await import(pathToFileURL(resolve(root, 'npm/dist/errors.js')).href);
  const { decodeAnnotationRecord } = await import(
    pathToFileURL(resolve(root, 'npm/dist/record-validation.js')).href
  );
  const { createRuntimeValidator } = await import(
    pathToFileURL(resolve(root, 'npm/dist/runtime-validator.js')).href
  );

  const forgedAnnotationFailed = new Cdr3poError({
    code: 'ANNOTATION_FAILED',
    operation: 'annotation.annotate',
    message: 'forged from proxy trap',
    details: { field: 'forged' },
  });
  const forgedRecoverableLimit = new Cdr3poError({
    code: 'RESOURCE_LIMIT_EXCEEDED',
    operation: 'annotation.annotate',
    message: 'forged limit',
    details: { resource: 'query_bytes', actual: 1, limit: 1, policy: 'runtime-limits/2' },
  });

  const baseBinding = resultBinding('ATGC');
  const preparedQueryBinding = {
    schema: 'cdr3po.prepared-query-binding/1',
    queryLength: 4,
    querySha256: baseBinding.querySha256,
    rawQuerySha256: baseBinding.rawQuerySha256,
  };
  const runtime = runtimeValidationFor({});
  const request = { sequence: 'ATGC', scope: { kind: 'unspecified' } };

  const revokedObj = Proxy.revocable({}, {});
  revokedObj.revoke();
  const revokedArr = Proxy.revocable([], {});
  revokedArr.revoke();

  const trapCases = [
    {
      name: 'revoked Proxy as record',
      make: () => ({ record: revokedObj.proxy, binding: resultBinding('ATGC') }),
      path: 'record',
      category: 'type',
    },
    {
      name: 'getPrototypeOf throwing plain Error on record',
      make: () => ({
        record: new Proxy({}, { getPrototypeOf() { throw new Error('boom'); } }),
        binding: resultBinding('ATGC'),
      }),
      path: 'record',
      category: 'type',
    },
    {
      name: 'ownKeys throwing forged Cdr3poError on record',
      make: () => ({
        record: new Proxy({}, { ownKeys() { throw forgedAnnotationFailed; } }),
        binding: resultBinding('ATGC'),
      }),
      path: 'record',
      category: 'fields',
    },
    {
      name: 'getOwnPropertyDescriptor throwing forged RESOURCE_LIMIT_EXCEEDED on binding.scope',
      make: () => {
        const binding = resultBinding('ATGC');
        binding.scope = new Proxy({ kind: 'unspecified' }, {
          getOwnPropertyDescriptor() {
            throw forgedRecoverableLimit;
          },
        });
        return { record: minimalAnnotationRecord('ATGC'), binding };
      },
      path: 'binding.scope',
      category: 'fields',
    },
    {
      name: 'revoked Proxy as result.warnings',
      make: () => {
        const record = minimalAnnotationRecord('ATGC');
        record.result.warnings = revokedArr.proxy;
        return { record, binding: resultBinding('ATGC') };
      },
      path: 'result.warnings',
      category: 'type',
    },
    {
      name: 'ownKeys throwing plain Error on result.warnings array Proxy',
      make: () => {
        const record = minimalAnnotationRecord('ATGC');
        record.result.warnings = new Proxy([], {
          ownKeys() {
            throw new Error('warnings ownKeys boom');
          },
        });
        return { record, binding: resultBinding('ATGC') };
      },
      path: 'result.warnings',
      category: 'fields',
    },
  ];

  for (const tc of trapCases) {
    const { record, binding } = tc.make();
    const err = caughtError(() =>
      decodeAnnotationRecord(record, { binding, preparedQueryBinding, runtime }, request),
    );
    assert.equal(err?.code, 'RESULT_CONTRACT_VIOLATION', tc.name);
    assert.deepEqual(err?.details, { path: tc.path, category: tc.category }, tc.name);
  }

  // Verify runtime-validator isolates decodeAnnotationRecord so throwing traps never become RUNTIME_TERMINATED or forged Cdr3poError
  for (const tc of trapCases.slice(0, 4)) {
    const validator = await createRuntimeValidator(
      { kind: 'custom', bytes: fixture },
      () => wasmUrl,
    );
    try {
      const { record, binding } = tc.make();
      const err = caughtError(() =>
        validator.validateRecord(record, binding, preparedQueryBinding, validator.runtimeValidation, request),
      );
      assert.equal(err?.code, 'RESULT_CONTRACT_VIOLATION', `validator: ${tc.name}`);
      assert.deepEqual(err?.details, { path: tc.path, category: tc.category }, `validator: ${tc.name}`);
      // Validator must be terminated after RESULT_CONTRACT_VIOLATION
      const nextErr = caughtError(() => validator.prepareQueryBinding(request));
      assert.equal(nextErr?.code, 'RUNTIME_TERMINATED', `validator terminated after ${tc.name}`);
    } finally {
      validator.dispose();
    }
  }
});

test('B-4: Direct rejects explicit locateAsset: null instead of silently falling back to defaultLocateAsset', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const err = await rejectionOf(
    createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: null,
    }),
  );
  assert.equal(err?.code, 'ASSET_LOAD_FAILED');
  assert.equal(err?.operation, 'asset.load');
  assert.deepEqual(err?.details, { asset: 'wasm' });
});

test('Review 6 H-1: Object.prototype.schema pollution does not break DirectAnnotator or RuntimeValidator on valid WASM responses', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const { createRuntimeValidator } = await import(
    pathToFileURL(resolve(root, 'npm/dist/runtime-validator.js')).href
  );
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => wasmUrl,
  });
  const validator = await createRuntimeValidator(
    { kind: 'custom', bytes: fixture },
    () => wasmUrl,
  );
  Object.defineProperty(Object.prototype, 'schema', {
    value: 'cdr3po.error/1',
    configurable: true,
    writable: true,
    enumerable: true,
  });
  try {
    const record = annotator.annotate('ATGC');
    assert.equal(record.schema, 'cdr3po.annotation/2');
    assert.equal(record.result.airr.sequence, 'ATGC');

    const prepared = validator.prepareQueryBinding({
      sequence: 'ATGC',
      scope: { kind: 'unspecified' },
    });
    assert.equal(prepared.schema, 'cdr3po.prepared-query-binding/1');
    assert.equal(prepared.queryLength, 4);

    // Genuine own error envelope is still parsed as an error.
    const err = caughtError(() => annotator.annotate('   '));
    assert.equal(err?.code, 'QUERY_REQUIRED');
  } finally {
    delete Object.prototype.schema;
    annotator.dispose();
    validator.dispose();
  }
});

test('Review 6 H-2: safeDetailValue collapses unsafe or >64-char strings to "string" and preserves workerErrorFromEnvelope symmetry', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const { safeDetailValue, workerErrorFromEnvelope } = await import(
    pathToFileURL(resolve(root, 'npm/dist/errors.js')).href
  );

  // Safe short tokens are preserved.
  for (const token of ['rat', 'IGM', 'other', 'a'.repeat(64), 'foo_bar.1@2-3', '']) {
    assert.equal(safeDetailValue(token), token, `safe token preserved: ${token}`);
  }
  // Unsafe or >64-char strings collapse to "string".
  const unsafeStrings = [
    'a'.repeat(65),
    '/private/patient/ACGT' + 'X'.repeat(1000),
    'has space',
    'IGH\nleaked-sequence',
    '../secret/path',
    'tab\tchar',
  ];
  for (const unsafe of unsafeStrings) {
    assert.equal(safeDetailValue(unsafe), 'string', `unsafe string collapsed: ${JSON.stringify(unsafe.slice(0, 32))}`);
  }

  // End-to-end DirectAnnotator error envelopes round-trip symmetrically through workerErrorFromEnvelope.
  const annotator = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => wasmUrl,
  });
  try {
    const scopeErr = caughtError(() =>
      annotator.annotate({
        sequence: 'ATGC',
        scope: { kind: 'known', organism: `/private/patient/${'A'.repeat(200)}`, locus: 'IGH' },
      }),
    );
    assert.equal(scopeErr?.code, 'QUERY_INVALID');
    assert.deepEqual(scopeErr?.details, { field: 'scope.organism', value: 'string' });
    const roundTrippedScope = workerErrorFromEnvelope(scopeErr.toJSON());
    assert.notEqual(roundTrippedScope, null);
    assert.equal(roundTrippedScope?.code, scopeErr.code);
    assert.equal(roundTrippedScope?.operation, scopeErr.operation);
    assert.deepEqual(roundTrippedScope?.details, scopeErr.details);

    const locusErr = caughtError(() =>
      annotator.annotate({
        sequence: 'ATGC',
        scope: { kind: 'known', organism: 'human', locus: 'IGH\nnewline' },
      }),
    );
    assert.equal(locusErr?.code, 'QUERY_INVALID');
    assert.deepEqual(locusErr?.details, { field: 'scope.locus', value: 'string' });
    const roundTrippedLocus = workerErrorFromEnvelope(locusErr.toJSON());
    assert.notEqual(roundTrippedLocus, null);
    assert.equal(roundTrippedLocus?.code, locusErr.code);
    assert.equal(roundTrippedLocus?.operation, locusErr.operation);
    assert.deepEqual(roundTrippedLocus?.details, locusErr.details);
  } finally {
    annotator.dispose();
  }

  const profileErr = await rejectionOf(
    createDirectAnnotator({
      reference: { kind: 'profile', profile: '/etc/passwd' },
      locateAsset: () => wasmUrl,
    }),
  );
  assert.equal(profileErr?.code, 'PROFILE_UNSUPPORTED');
  assert.deepEqual(profileErr?.details, { field: 'profile', value: 'string' });
  const roundTrippedProfile = workerErrorFromEnvelope(profileErr.toJSON());
  assert.notEqual(roundTrippedProfile, null);
  assert.deepEqual(roundTrippedProfile?.toJSON(), profileErr.toJSON());

  const encodingErr = await rejectionOf(
    createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture, encoding: 'x'.repeat(65) },
      locateAsset: () => wasmUrl,
    }),
  );
  assert.equal(encodingErr?.code, 'REFERENCE_FORMAT_INVALID');
  assert.deepEqual(encodingErr?.details, { field: 'encoding', value: 'string' });
  const roundTrippedEncoding = workerErrorFromEnvelope(encodingErr.toJSON());
  assert.notEqual(roundTrippedEncoding, null);
  assert.deepEqual(roundTrippedEncoding?.toJSON(), encodingErr.toJSON());
});

test('Review 6 M-1: bounded readFileBytes honors pre-aborted and mid-read AbortSignal without hanging', async () => {
  const { loadAssetBytes } = await import(pathToFileURL(resolve(root, 'npm/dist/assets.js')).href);
  const limit = { policy: 'runtime-limits/2', resource: 'compressed_reference_bytes', bytes: 65_536 };

  // 1. Pre-aborted signal rejects immediately with ASSET_LOAD_FAILED.
  const preAborted = new AbortController();
  preAborted.abort();
  const preErr = await rejectionOf(loadAssetBytes(fixtureUrl, 'human-bcr@1', limit, preAborted.signal));
  assert.equal(preErr?.code, 'ASSET_LOAD_FAILED');
  assert.equal(preErr?.operation, 'asset.load');
  assert.deepEqual(preErr?.details, { asset: 'human-bcr@1' });

  // 2. Stalled FIFO read rejects immediately when AbortSignal fires.
  const dir = await mkdtemp(resolve(tmpdir(), 'cdr3po-m1-fifo-'));
  const fifoPath = resolve(dir, 'stalled.fa.gz');
  let writer;
  try {
    execFileSync('mkfifo', [fifoPath]);
    writer = await open(fifoPath, 'w+');
    const controller = new AbortController();
    const pendingRead = loadAssetBytes(pathToFileURL(fifoPath), 'human-bcr@1', limit, controller.signal);
    setTimeout(() => controller.abort(), 25);
    const stalledErr = await rejectionOf(pendingRead);
    assert.equal(stalledErr?.code, 'ASSET_LOAD_FAILED');
    assert.equal(stalledErr?.operation, 'asset.load');
    assert.deepEqual(stalledErr?.details, { asset: 'human-bcr@1' });
  } finally {
    await writer?.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

test('Review 6 M-2: createDirectAnnotator and createRuntimeValidator normalize non-initialization error codes during init to INITIALIZATION_FAILED', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const { createRuntimeValidator } = await import(
    pathToFileURL(resolve(root, 'npm/dist/runtime-validator.js')).href
  );
  const originalInstantiate = WebAssembly.instantiate;
  const unexpectedEnvelopes = [
    {
      schema: 'cdr3po.error/1',
      code: 'RESULT_CONTRACT_VIOLATION',
      operation: 'annotation.annotate',
      message: 'annotation runtime returned an invalid Annotation Record',
      details: { path: 'record', category: 'value' },
    },
    {
      schema: 'cdr3po.error/1',
      code: 'QUERY_REQUIRED',
      operation: 'annotation.annotate',
      message: 'annotation sequence is required',
      details: {},
    },
    {
      schema: 'cdr3po.error/1',
      code: 'ANNOTATION_FAILED',
      operation: 'annotation.annotate',
      message: 'annotation failed',
      details: {},
    },
    {
      schema: 'cdr3po.error/1',
      code: 'RESOURCE_LIMIT_EXCEEDED',
      operation: 'annotation.annotate',
      message: 'runtime resource limit exceeded',
      details: { policy: 'runtime-limits/2', resource: 'query_bytes', actual: 1025, limit: 1024 },
    },
  ];
  try {
    for (const envelope of unexpectedEnvelopes) {
      for (const exportName of ['cdr3po_runtime_create_custom', 'cdr3po_custom_reference_binding_json']) {
        const fake = fakeRuntimeExports([]);
        let disposeAllCalls = 0;
        fake.exports.cdr3po_runtime_dispose_all = () => {
          disposeAllCalls += 1;
          return 1;
        };
        fake.exports[exportName] = () => fake.writeJson(envelope);
        WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });

        const err = await rejectionOf(
          createDirectAnnotator({
            reference: { kind: 'custom', bytes: fixture },
            locateAsset: () => wasmUrl,
          }),
        );
        assert.equal(err?.code, 'INITIALIZATION_FAILED', `direct ${exportName} ${envelope.code}`);
        assert.equal(err?.operation, 'runtime.initialize', `direct ${exportName} ${envelope.code}`);
        assert.equal(disposeAllCalls, 1, `direct ${exportName} ${envelope.code} terminates runtime`);
      }

      const validatorFake = fakeRuntimeExports([]);
      validatorFake.exports.cdr3po_prepare_scoped_query_binding_json = () => 0;
      validatorFake.exports.cdr3po_runtime_validation_custom_json = () => validatorFake.writeJson(envelope);
      validatorFake.exports.cdr3po_runtime_validation_verified_json = () => validatorFake.writeJson(envelope);
      WebAssembly.instantiate = async () => ({ instance: { exports: validatorFake.exports } });

      const validatorErr = await rejectionOf(
        createRuntimeValidator({ kind: 'custom', bytes: fixture }, () => wasmUrl),
      );
      assert.equal(validatorErr?.code, 'INITIALIZATION_FAILED', `validator ${envelope.code}`);
      assert.equal(validatorErr?.operation, 'runtime.initialize', `validator ${envelope.code}`);
    }
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Review 6 M-3: qualificationContractForReference enforces ALGORITHM_BASELINE_MISMATCH and non-empty qualificationEvidenceId', async () => {
  const { COMPATIBILITY_PROFILES, qualificationContractForReference } = await import(metadataEntry);
  const baseProfile = structuredClone(COMPATIBILITY_PROFILES[0]);

  // Empty qualificationEvidenceId with qualificationState: "qualified" must remain PROFILE_NOT_QUALIFIED.
  const emptyEvidence = qualificationContractForReference({
    ...baseProfile,
    qualificationState: 'qualified',
    qualificationEvidenceId: '',
  });
  assert.deepEqual(emptyEvidence, {
    status: 'unqualified',
    evidenceId: null,
    reason: 'PROFILE_NOT_QUALIFIED',
  });

  // Version mismatch takes precedence and returns ALGORITHM_BASELINE_MISMATCH.
  const versionMismatch = qualificationContractForReference({
    ...baseProfile,
    trust4Baseline: { ...baseProfile.trust4Baseline, version: 'v9.9.9' },
    qualificationState: 'qualified',
    qualificationEvidenceId: 'evidence-1',
  });
  assert.deepEqual(versionMismatch, {
    status: 'unqualified',
    evidenceId: null,
    reason: 'ALGORITHM_BASELINE_MISMATCH',
  });

  // Commit mismatch takes precedence and returns ALGORITHM_BASELINE_MISMATCH.
  const commitMismatch = qualificationContractForReference({
    ...baseProfile,
    trust4Baseline: { ...baseProfile.trust4Baseline, commit: '0'.repeat(40) },
    qualificationState: 'qualified',
    qualificationEvidenceId: 'evidence-1',
  });
  assert.deepEqual(commitMismatch, {
    status: 'unqualified',
    evidenceId: null,
    reason: 'ALGORITHM_BASELINE_MISMATCH',
  });

  // Matching baseline + qualified + non-empty evidenceId produces qualified provenance.
  const qualified = qualificationContractForReference({
    ...baseProfile,
    qualificationState: 'qualified',
    qualificationEvidenceId: 'evidence-1',
  });
  assert.deepEqual(qualified, {
    status: 'qualified',
    evidenceId: 'evidence-1',
    reason: null,
  });
});

test('Review 6 M-4: readResponseBytes rejects Content-Length > Number.MAX_SAFE_INTEGER immediately and cancels stream', async () => {
  const { loadAssetBytes } = await import(pathToFileURL(resolve(root, 'npm/dist/assets.js')).href);
  const { workerErrorFromEnvelope } = await import(pathToFileURL(resolve(root, 'npm/dist/errors.js')).href);
  const limit = { policy: 'runtime-limits/2', resource: 'compressed_reference_bytes', bytes: 65_536 };
  const originalFetch = globalThis.fetch;
  try {
    for (const declared of ['9007199254740992', '18446744073709551615', '999999999999999999999999999999']) {
      let pulled = false;
      let canceled = false;
      const body = new ReadableStream(
        {
          pull() {
            pulled = true;
          },
          cancel() {
            canceled = true;
          },
        },
        { highWaterMark: 0 },
      );
      globalThis.fetch = async () =>
        new Response(body, {
          status: 200,
          headers: { 'content-length': declared },
        });
      const err = await rejectionOf(
        loadAssetBytes(new URL('https://example.invalid/human-bcr@1.fa.gz'), 'human-bcr@1', limit),
      );
      assert.equal(err?.code, 'RESOURCE_LIMIT_EXCEEDED', declared);
      assert.equal(err?.operation, 'reference.load', declared);
      assert.deepEqual(
        err?.details,
        {
          policy: 'runtime-limits/2',
          resource: 'compressed_reference_bytes',
          actual: Number.MAX_SAFE_INTEGER,
          limit: 65_536,
        },
        declared,
      );
      assert.equal(pulled, false, `stream must not be pulled for Content-Length: ${declared}`);
      assert.equal(canceled, true, `stream must be canceled for Content-Length: ${declared}`);
      assert.notEqual(workerErrorFromEnvelope(err.toJSON()), null, `envelope round-trips for ${declared}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Review 6 M-5 & L-4: invalid/out-of-bounds WASM pointers do not invoke cdr3po_free_string and binding-string free traps are caught', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const { createRuntimeValidator } = await import(
    pathToFileURL(resolve(root, 'npm/dist/runtime-validator.js')).href
  );
  const originalInstantiate = WebAssembly.instantiate;
  try {
    // 1. Out-of-bounds, signed-negative-out-of-bounds (-1, -0x80000000), out-of-range, and non-integer result pointers never call cdr3po_free_string.
    const badPointers = [-1, -0x8000_0000, -0x8000_0001, 0x1_0000_0000, 1.5, 999_999_999];
    for (const badPointer of badPointers) {
      const fake = fakeRuntimeExports([]);
      let freeCalls = 0;
      fake.exports.cdr3po_free_string = () => {
        freeCalls += 1;
      };
      WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
      const annotator = await createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      freeCalls = 0;
      fake.exports.cdr3po_runtime_annotate_bound_json = () => badPointer;
      try {
        const err = caughtError(() => annotator.annotate('ATGC'));
        assert.equal(err?.code, 'RUNTIME_TERMINATED', `direct annotate ptr=${badPointer}`);
        assert.equal(freeCalls, 0, `direct annotate must not free invalid ptr=${badPointer}`);
      } finally {
        annotator.dispose();
      }

      // Also test binding pointer paths in DirectAnnotator.
      const fakeBinding = fakeRuntimeExports([]);
      let bindingFreeCalls = 0;
      fakeBinding.exports.cdr3po_free_string = () => {
        bindingFreeCalls += 1;
      };
      WebAssembly.instantiate = async () => ({ instance: { exports: fakeBinding.exports } });
      const bindingAnnotator = await createDirectAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      bindingFreeCalls = 0;
      fakeBinding.exports.cdr3po_runtime_annotate_bound_json = () => {
        const envelope = annotationEnvelopeFor({});
        fakeBinding.setPendingResultBinding(envelope.binding);
        return fakeBinding.writeJson(envelope);
      };
      fakeBinding.exports.cdr3po_runtime_take_result_binding_json = () => badPointer;
      try {
        const err = caughtError(() => bindingAnnotator.annotate('ATGC'));
        assert.equal(err?.code, 'RUNTIME_TERMINATED', `direct binding ptr=${badPointer}`);
        assert.equal(bindingFreeCalls, 1, `only annotate output string freed, never invalid binding ptr=${badPointer}`);
      } finally {
        bindingAnnotator.dispose();
      }

      // Also test RuntimeValidator.
      const vFake = fakeRuntimeExports([]);
      let vFreeCalls = 0;
      vFake.exports.cdr3po_free_string = () => {
        vFreeCalls += 1;
      };
      vFake.exports.cdr3po_runtime_validation_custom_json = () => vFake.writeJson(runtimeValidationFor({}));
      vFake.exports.cdr3po_runtime_validation_verified_json = () => vFake.writeJson(runtimeValidationFor({}));
      vFake.exports.cdr3po_prepare_scoped_query_binding_json = () => badPointer;
      WebAssembly.instantiate = async () => ({ instance: { exports: vFake.exports } });
      const validator = await createRuntimeValidator({ kind: 'custom', bytes: fixture }, () => wasmUrl);
      vFreeCalls = 0;
      try {
        const err = caughtError(() =>
          validator.prepareQueryBinding({ sequence: 'ATGC', scope: { kind: 'unspecified' } }),
        );
        assert.equal(err?.code, 'RUNTIME_TERMINATED', `validator ptr=${badPointer}`);
        assert.equal(vFreeCalls, 0, `validator must not free invalid ptr=${badPointer}`);
      } finally {
        validator.dispose();
      }
    }

    // 2. Invalid cdr3po_alloc pointer does not call cdr3po_dealloc.
    const allocFake = fakeRuntimeExports([]);
    let deallocCalls = 0;
    allocFake.exports.cdr3po_dealloc = () => {
      deallocCalls += 1;
    };
    WebAssembly.instantiate = async () => ({ instance: { exports: allocFake.exports } });
    const allocAnnotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    deallocCalls = 0;
    allocFake.exports.cdr3po_alloc = () => -1;
    try {
      const err = caughtError(() => allocAnnotator.annotate('ATGC'));
      assert.equal(err?.code, 'RUNTIME_TERMINATED');
      assert.equal(deallocCalls, 0, 'invalid allocation pointer must not be passed to cdr3po_dealloc');
    } finally {
      allocAnnotator.dispose();
    }

    // 3. Binding-string cdr3po_free_string trap does not mask readCString's specific RUNTIME_TERMINATED diagnostic.
    const trapFake = fakeRuntimeExports([]);
    WebAssembly.instantiate = async () => ({ instance: { exports: trapFake.exports } });
    const trapAnnotator = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const invalidUtf8Ptr = trapFake.reserve(4);
    new Uint8Array(trapFake.exports.memory.buffer, invalidUtf8Ptr, 3).set([0xff, 0xfe, 0x00]);
    trapFake.exports.cdr3po_runtime_annotate_bound_json = () => {
      const envelope = annotationEnvelopeFor({});
      trapFake.setPendingResultBinding(envelope.binding);
      return trapFake.writeJson(envelope);
    };
    trapFake.exports.cdr3po_runtime_take_result_binding_json = () => invalidUtf8Ptr;
    trapFake.exports.cdr3po_free_string = (ptr) => {
      if (ptr === invalidUtf8Ptr) throw new WebAssembly.RuntimeError('unreachable');
    };
    try {
      const err = caughtError(() => trapAnnotator.annotate('ATGC'));
      assert.equal(err?.code, 'RUNTIME_TERMINATED');
      assert.equal(err?.message, 'WebAssembly runtime returned invalid UTF-8');
    } finally {
      trapAnnotator.dispose();
    }
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Review 6 L-5: resolveAssetLocation reads URL-like .href getter once', async () => {
  const { resolveAssetLocation } = await import(pathToFileURL(resolve(root, 'npm/dist/assets.js')).href);
  let hrefReads = 0;
  const statefulUrlLike = {
    [Symbol.toStringTag]: 'URL',
    get href() {
      hrefReads += 1;
      if (hrefReads > 1) throw new Error('second href read must not happen');
      return wasmUrl.href;
    },
  };
  const resolved = await resolveAssetLocation(() => statefulUrlLike, 'wasm');
  assert.equal(hrefReads, 1);
  assert.equal(resolved.href, wasmUrl.href);
});

test('Review 6 L-3: package.json marks worker-runtime.js in sideEffects', async () => {
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.sideEffects, ['./npm/dist/worker-runtime.js']);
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
      revComp: 'F',
      vCall: null,
      dCall: null,
      jCall: null,
      cCall: null,
      junction: null,
      airr: {
        sequence,
        vCigar: '',
        dCigar: '',
        jCigar: '',
        cCigar: '',
        sequenceAlignment: '',
        germlineAlignment: '',
        cdr1: '',
        cdr2: '',
        vIdentity: '',
        jIdentity: '',
        completeVdj: 'F',
      },
      warnings: [],
    },
    provenance: {
      schema: 'cdr3po.annotation-provenance/1',
      cdr3poVersion: '1.3.0',
      algorithm: {
        id: 'trust4-standalone-port',
        sourceBaselineVersion: 'v1.1.10',
        sourceBaselineCommit: '4032f90b82b3cca6d56aaa7645cc7ee51dd3889c',
      },
      queryPreparationPolicy: 'iupac-query-preparation/1',
      runtimeLimitPolicy: 'runtime-limits/2',
      compatibilityProfile: null,
      reference: {
        kind: 'custom',
        packId: null,
        rawSha256: 'ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c',
      },
      trust4Baseline: null,
      qualification: { status: 'unqualified', evidenceId: null, reason: 'CUSTOM_REFERENCE' },
    },
  };
}

function resultBinding(sequence, scope = { kind: 'unspecified' }) {
  if (sequence !== 'ATGC') throw new Error('fixture binding only supports ATGC');
  const provenance = bindingProvenance(minimalAnnotationRecord(sequence).provenance);
  return {
    schema: 'cdr3po.result-binding/1',
    engine: 'trust4-port',
    queryLength: sequence.length,
    querySha256: '9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c',
    rawQuerySha256: '9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c',
    rawReferenceSha256: 'ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c',
    scope,
    provenance,
  };
}

function semanticViolationForRecord(record) {
  const result = record.result;
  if (!['T', 'F', ''].includes(result.revComp)) {
    return { path: 'result.revComp', category: 'value' };
  }
  if (!['T', 'F', ''].includes(result.airr.completeVdj)) {
    return { path: 'result.airr.completeVdj', category: 'value' };
  }
  for (const field of ['vIdentity', 'jIdentity']) {
    const value = result.airr[field];
    if (!/^(?:100\.00|(?:0|[1-9]\d?)\.\d{2})$/.test(value)) {
      const numeric = Number(value);
      return {
        path: `result.airr.${field}`,
        category: Number.isFinite(numeric) && numeric > 100 ? 'range' : 'format',
      };
    }
  }
  const allowedWarnings = new Set([
    'no D segment assigned between V and J calls',
    'no J segment passed the seed threshold',
    'no V segment passed the seed threshold',
  ]);
  const invalidWarning = result.warnings.findIndex((warning) => !allowedWarnings.has(warning));
  if (invalidWarning !== -1) {
    return { path: `result.warnings[${invalidWarning}]`, category: 'value' };
  }
  for (const field of ['vCall', 'dCall', 'jCall', 'cCall']) {
    const call = result[field];
    if (call === null) continue;
    if (
      call.queryStart > call.queryEnd ||
      call.referenceStart > call.referenceEnd ||
      call.queryEnd > result.queryLength
    ) {
      return { path: `result.${field}`, category: 'coordinates' };
    }
  }
  const junction = result.junction;
  if (junction !== null) {
    const oneNull = (junction.queryStart === null) !== (junction.queryEnd === null);
    const invalidRange = junction.queryStart !== null && (
      junction.queryStart > junction.queryEnd || junction.queryEnd > result.queryLength
    );
    if (oneNull || invalidRange) return { path: 'result.junction', category: 'coordinates' };
  }
  return null;
}

function fakeRuntimeExports(returnedCodes) {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const encoder = new TextEncoder();
  let nextPointer = 8;
  let annotateCalls = 0;
  let codes = [...returnedCodes];
  let pendingResultBinding = null;
  let pendingQueryBinding = null;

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
    setReturnedCodes(next) {
      codes = [...next];
    },
    setPendingResultBinding(binding) {
      pendingResultBinding = structuredClone(binding);
      pendingQueryBinding = {
        schema: 'cdr3po.prepared-query-binding/1',
        queryLength: 4,
        querySha256: '9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c',
        rawQuerySha256: binding.rawQuerySha256,
      };
    },
    reserve,
    writeJson,
    exports: {
      memory,
      cdr3po_alloc: reserve,
      cdr3po_dealloc() {},
      cdr3po_free_string() {},
      cdr3po_runtime_create_custom: () =>
        writeJson({
          schema: 'cdr3po.runtime-handle/1',
          handle: 1,
          validation: runtimeValidationFor({}),
        }),
      cdr3po_runtime_create_verified: () =>
        writeJson({
          schema: 'cdr3po.runtime-handle/1',
          handle: 1,
          validation: runtimeValidationFor({ profile: 'human-bcr' }),
        }),
      cdr3po_custom_reference_binding_json: () =>
        writeJson({
          schema: 'cdr3po.custom-reference-binding/1',
          rawSha256: 'ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c',
        }),
      cdr3po_validate_annotation_record_json: () => writeJson({ schema: 'cdr3po.annotation/2' }),
      cdr3po_runtime_annotate_json: () => {
        const code = codes[0];
        return writeJson({
          schema: 'cdr3po.error/1',
          code,
          operation: 'annotation.annotate',
          message: `injected ${code}`,
          details: {},
        });
      },
      cdr3po_runtime_annotate_bound_json: () => {
        const code = codes[0];
        annotateCalls += 1;
        return writeJson({
          schema: 'cdr3po.error/1',
          code,
          operation: 'annotation.annotate',
          message: `injected ${code}`,
          details: {},
        });
      },
      cdr3po_runtime_take_result_binding_json: () => {
        if (pendingResultBinding === null) return 0;
        const binding = pendingResultBinding;
        pendingResultBinding = null;
        return writeJson(binding);
      },
      cdr3po_runtime_take_query_binding_json: () => {
        if (pendingQueryBinding === null) return 0;
        const binding = pendingQueryBinding;
        pendingQueryBinding = null;
        return writeJson(binding);
      },
      cdr3po_runtime_dispose: () => 1,
      cdr3po_runtime_dispose_all: () => 1,
    },
  };
}
