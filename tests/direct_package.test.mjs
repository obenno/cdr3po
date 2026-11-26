import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { strictFastaCases } from './support/strict_fasta_cases.mjs';

const root = resolve(import.meta.dirname, '..');
const rootEntry = pathToFileURL(resolve(root, 'npm/dist/index.js')).href;
const directEntry = pathToFileURL(resolve(root, 'npm/dist/direct.js')).href;
const metadataEntry = pathToFileURL(resolve(root, 'npm/dist/metadata.js')).href;
const wasmUrl = pathToFileURL(resolve(root, 'npm/dist/cdr3po.wasm'));
const fixtureUrl = pathToFileURL(resolve(root, 'tests/fixtures/trust4_port_toy.fa'));
const fixture = await readFile(fixtureUrl);
const query =
  'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';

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
    assert.equal(rootModule.VERSION, '0.1.0');
    assert.equal(rootModule.COMPATIBILITY_PROFILES.length, 2);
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
  assert.throws(
    () => annotator.annotate('A'.repeat(1_025)),
    (error) =>
      error?.code === 'RESOURCE_LIMIT_EXCEEDED' &&
      error?.operation === 'annotation.annotate' &&
      error?.details?.resource === 'query_bytes' &&
      error?.details?.limit === 1_024,
  );
  annotator.dispose();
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
