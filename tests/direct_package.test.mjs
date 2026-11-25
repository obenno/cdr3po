import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const rootEntry = pathToFileURL(resolve(root, 'npm/dist/index.js')).href;
const directEntry = pathToFileURL(resolve(root, 'npm/dist/direct.js')).href;
const wasmUrl = pathToFileURL(resolve(root, 'npm/dist/cdr3po.wasm'));
const fixture = await readFile(resolve(root, 'tests/fixtures/trust4_port_toy.fa'));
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
  assert.deepEqual(metadata.comparedFields, rootModule.COMPARED_FIELDS);
  assert.deepEqual(metadata.compatibilityProfiles, rootModule.COMPATIBILITY_PROFILES);
  assert.deepEqual(metadata.runtimeLimits, rootModule.RUNTIME_LIMITS);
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
