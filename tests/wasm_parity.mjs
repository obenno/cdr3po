import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  emptyAfterQueryPreparation,
  expandedQueryPreparationSuccessCases,
  queryLimitCases,
} from './support/query_preparation_cases.mjs';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nativeExecutable = resolve(root, 'target/release/cdr3po');
const wasmPath = resolve(root, 'target/wasm32-unknown-unknown/release/cdr3po.wasm');
const referencePath = resolve(root, 'tests/fixtures/trust4_port_toy.fa');
const runtimeLimits = JSON.parse(
  await readFile(resolve(root, 'tests/fixtures/runtime_limits_v1.json'), 'utf8'),
).limits;
const query =
  'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';

const native = await runNative(query);
const wasm = await runBoundedWasm(query);

assert.deepEqual(wasm, native, 'native and WASM must emit the same complete result');
assert.equal(digest(wasm), digest(native), 'native and WASM result digests must match');
assert.equal(
  digest(native),
  '4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1',
  'the checked fixture digest must remain stable',
);

const mutant = structuredClone(wasm);
mutant.queryLength += 1;
assert.notEqual(digest(mutant), digest(native), 'a deliberate one-field mutant must fail parity');

const queryWithWhitespace = `\uFEFF  ${query.slice(0, 40)}\n${query.slice(40)}\t\uFEFF`;
assert.deepEqual(
  await runNative(queryWithWhitespace),
  native,
  'native query whitespace must not alter the canonical result',
);
assert.deepEqual(
  await runBoundedWasm(queryWithWhitespace),
  wasm,
  'WASM query whitespace must not alter the canonical result',
);
for (const caseData of expandedQueryPreparationSuccessCases) {
  const nativePrepared = await runNative(caseData.raw);
  const wasmPrepared = await runBoundedWasm(caseData.raw);
  const compatibilityPrepared = await runCompatibilityWasm(caseData.raw);
  assert.deepEqual(
    wasmPrepared,
    nativePrepared,
    `native and compiled WASM must agree for ${caseData.id}`,
  );
  assert.deepEqual(
    compatibilityPrepared,
    nativePrepared,
    `native and compiled compatibility WASM must agree for ${caseData.id}`,
  );
  assert.equal(nativePrepared.airr.sequence, caseData.prepared, caseData.id);
}
assert.deepEqual(
  await runNative(emptyAfterQueryPreparation, { expectFailure: true }),
  { error: 'annotation sequence is required' },
  'native must reject a query empty after public normalization',
);
assert.deepEqual(
  await runBoundedWasm(emptyAfterQueryPreparation),
  {
    schema: 'cdr3po.error/1',
    code: 'QUERY_REQUIRED',
    operation: 'annotation.annotate',
    message: 'annotation sequence is required',
    details: {},
  },
  'WASM must reject a query empty after public normalization',
);
assert.deepEqual(
  await runCompatibilityWasm(emptyAfterQueryPreparation),
  { error: 'annotation sequence is required' },
  'compatibility WASM must reject a query empty after public normalization',
);

for (const caseData of queryLimitCases(runtimeLimits)) {
  const nativeResult = await runNative(caseData.raw, {
    expectFailure: caseData.expected.kind === 'error',
  });
  const boundedResult = await runBoundedWasm(caseData.raw);
  if (caseData.expected.kind === 'success') {
    assert.deepEqual(boundedResult, nativeResult, caseData.id);
  } else {
    assert.deepEqual(boundedResult, typedLimitError(caseData.expected), caseData.id);
  }

  if (caseData.id !== 'raw-query-over-limit') {
    const compatibilityResult = await runCompatibilityWasm(caseData.raw);
    if (caseData.expected.kind === 'success') {
      assert.deepEqual(compatibilityResult, nativeResult, caseData.id);
    } else {
      assert.deepEqual(
        compatibilityResult,
        { error: 'runtime resource limit exceeded' },
        caseData.id,
      );
    }
  }
}

const firstNul = await runCompatibilityWasmBytes(
  new TextEncoder().encode(`ATGC\0${'A'.repeat(runtimeLimits.queryBytes + 1)}`),
);
assert.deepEqual(
  firstNul,
  await runCompatibilityWasm('ATGC'),
  'compatibility WASM must stop at the first NUL byte',
);

const invalidUtf8 = await runCompatibilityWasmBytes(new Uint8Array([0xff]));
assert.match(invalidUtf8.error, /^invalid UTF-8 in query:/u);
for (let run = 0; run < 25; run += 1) {
  assert.deepEqual(await runCompatibilityWasm('ATGC'), firstNul, `compatibility repeat ${run}`);
  assert.match((await runCompatibilityWasmBytes(new Uint8Array([0xff]))).error, /^invalid UTF-8 in query:/u);
}

console.log(`native/WASM parity passed: ${digest(native)}`);

async function runNative(sequence, { expectFailure = false } = {}) {
  try {
    const { stdout } = await execFileAsync(nativeExecutable, [sequence, referencePath], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
      maxBuffer: 64 * 1024,
    });
    assert.equal(expectFailure, false, 'native annotation was expected to fail');
    return JSON.parse(stdout);
  } catch (error) {
    if (!expectFailure) throw error;
    assert.equal(error.code, 1, 'failed native annotation must exit with status 1');
    assert.equal(error.stdout, '', 'failed native annotation must not emit a result');
    return { error: error.stderr.trimEnd() };
  }
}

async function runBoundedWasm(sequence) {
  const bytes = await readFile(wasmPath);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const exports = instance.exports;

  for (const name of [
    'memory',
    'cdr3po_alloc',
    'cdr3po_dealloc',
    'cdr3po_annotate_json_bounded',
    'cdr3po_free_string',
  ]) {
    assert.ok(name in exports, `WASM export ${name} is required`);
  }

  const queryPointer = writeBytes(exports, new TextEncoder().encode(sequence));
  const reference = await readFile(referencePath, 'utf8');
  const referencePointer = writeBytes(exports, new TextEncoder().encode(reference));
  const enginePointer = writeBytes(exports, new TextEncoder().encode('trust4-port'));

  try {
    const resultPointer = exports.cdr3po_annotate_json_bounded(
      queryPointer.pointer,
      queryPointer.length,
      referencePointer.pointer,
      referencePointer.length,
      enginePointer.pointer,
      enginePointer.length,
    );
    assert.notEqual(resultPointer, 0, 'WASM annotation must return a result pointer');
    try {
      return JSON.parse(readCString(exports.memory, resultPointer));
    } finally {
      exports.cdr3po_free_string(resultPointer);
    }
  } finally {
    for (const allocation of [queryPointer, referencePointer, enginePointer]) {
      exports.cdr3po_dealloc(allocation.pointer, allocation.length);
    }
  }
}

async function runCompatibilityWasm(sequence) {
  return runCompatibilityWasmBytes(new TextEncoder().encode(sequence));
}

async function runCompatibilityWasmBytes(queryBytes) {
  const bytes = await readFile(wasmPath);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const exports = instance.exports;
  for (const name of [
    'memory',
    'cdr3po_alloc',
    'cdr3po_dealloc',
    'cdr3po_annotate_json',
    'cdr3po_free_string',
  ]) {
    assert.ok(name in exports, `WASM export ${name} is required`);
  }

  const queryPointer = writeCStringBytes(exports, queryBytes);
  const referencePointer = writeCStringBytes(exports, await readFile(referencePath));
  const enginePointer = writeCStringBytes(exports, new TextEncoder().encode('trust4-port'));
  try {
    const resultPointer = exports.cdr3po_annotate_json(
      queryPointer.pointer,
      referencePointer.pointer,
      enginePointer.pointer,
    );
    assert.notEqual(resultPointer, 0, 'compatibility WASM annotation must return a result pointer');
    try {
      return JSON.parse(readCString(exports.memory, resultPointer));
    } finally {
      exports.cdr3po_free_string(resultPointer);
    }
  } finally {
    for (const allocation of [queryPointer, referencePointer, enginePointer]) {
      exports.cdr3po_dealloc(allocation.pointer, allocation.length);
    }
  }
}

function writeBytes(exports, bytes) {
  const pointer = exports.cdr3po_alloc(bytes.length);
  assert.notEqual(pointer, 0, 'WASM allocation must succeed');
  new Uint8Array(exports.memory.buffer, pointer, bytes.length).set(bytes);
  return { pointer, length: bytes.length };
}

function writeCStringBytes(exports, bytes) {
  const allocation = writeBytes(exports, new Uint8Array(bytes.length + 1));
  new Uint8Array(exports.memory.buffer, allocation.pointer, bytes.length).set(bytes);
  return allocation;
}

function typedLimitError(expected) {
  return {
    schema: 'cdr3po.error/1',
    code: 'RESOURCE_LIMIT_EXCEEDED',
    operation: 'annotation.annotate',
    message: 'runtime resource limit exceeded',
    details: {
      policy: 'runtime-limits/1',
      resource: expected.resource,
      actual: expected.actual,
      limit: expected.limit,
    },
  };
}

function readCString(memory, pointer) {
  const bytes = new Uint8Array(memory.buffer);
  let end = pointer;
  while (end < bytes.length && bytes[end] !== 0) end += 1;
  assert.ok(end < bytes.length, 'WASM result must be NUL-terminated');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(pointer, end));
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(',')}}`;
}

function digest(value) {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}
