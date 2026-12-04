import { parentPort, workerData } from 'node:worker_threads';
import {
  annotationRecordMutant,
  annotationEnvelopeFor,
  bindingProvenance,
} from './support/annotation_record_mutants.mjs';

if (parentPort === null) throw new Error('browser-worker harness requires a parent port');

const messageListeners = new Set();
const queuedMessages = [];

globalThis.addEventListener = (type, listener) => {
  if (type !== 'message') return;
  messageListeners.add(listener);
  while (queuedMessages.length > 0) listener({ data: queuedMessages.shift() });
};

globalThis.removeEventListener = (type, listener) => {
  if (type === 'message') messageListeners.delete(listener);
};

let resultPostExceptionPending = workerData.workerException === 'result-post';
const throwOnTerminalPost = workerData.workerException === 'terminal-post';

globalThis.postMessage = (message, transfer = []) => {
  if (resultPostExceptionPending && message?.type === 'result') {
    resultPostExceptionPending = false;
    throw new Error('injected unexpected worker result-post exception');
  }
  if (throwOnTerminalPost && (message?.type === 'error' || message?.type === 'terminated')) {
    throw new Error('injected terminal postMessage exception');
  }
  parentPort.postMessage(message, transfer);
};

globalThis.close = () => {
  process.exit(0);
};

const runtimeMutant = typeof workerData.runtimeMutant === 'string'
  ? annotationRecordMutant(workerData.runtimeMutant)
  : null;
const runtimeCreateCounter = workerData.runtimeCreateCounter instanceof SharedArrayBuffer
  ? new Int32Array(workerData.runtimeCreateCounter)
  : null;
const allocFailMode = typeof workerData.allocFailMode === 'string'
  ? workerData.allocFailMode
  : null;
if (runtimeMutant !== null || runtimeCreateCounter !== null || allocFailMode !== null) {
  const originalInstantiate = WebAssembly.instantiate;
  WebAssembly.instantiate = async (...args) => {
    const instantiated = await originalInstantiate(...args);
    const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    const exports = instance.exports;
    const originalAnnotate = exports.cdr3po_runtime_annotate_bound_json;
    const originalTakeBinding = exports.cdr3po_runtime_take_result_binding_json;
    const originalFreeString = exports.cdr3po_free_string;
    const originalAlloc = exports.cdr3po_alloc;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const encoder = new TextEncoder();
    const injectedAllocationLengths = new Map();
    let injectedBinding = null;
    let runtimeCreated = false;
    let failNextAnnotateAlloc = allocFailMode === 'annotate';
    const wrappedExports = Object.create(exports);
    if (runtimeCreateCounter !== null || allocFailMode !== null) {
      for (const name of ['cdr3po_runtime_create_custom', 'cdr3po_runtime_create_verified']) {
        const originalCreate = exports[name];
        Object.defineProperty(wrappedExports, name, {
          enumerable: true,
          value(...callArgs) {
            if (runtimeCreateCounter !== null) Atomics.add(runtimeCreateCounter, 0, 1);
            const result = originalCreate(...callArgs);
            runtimeCreated = true;
            return result;
          },
        });
      }
    }
    if (allocFailMode !== null) {
      Object.defineProperty(wrappedExports, 'cdr3po_alloc', {
        enumerable: true,
        value(length) {
          if (allocFailMode === 'init') return 0;
          if (allocFailMode === 'annotate' && runtimeCreated && failNextAnnotateAlloc) {
            failNextAnnotateAlloc = false;
            return 0;
          }
          return originalAlloc(length);
        },
      });
    }
    if (runtimeMutant === null) {
      const wrapped = { exports: wrappedExports };
      return instantiated instanceof WebAssembly.Instance ? wrapped : { ...instantiated, instance: wrapped };
    }
    Object.defineProperty(wrappedExports, 'cdr3po_runtime_annotate_bound_json', {
      enumerable: true,
      value(...callArgs) {
        const outputPointer = originalAnnotate(...callArgs);
        const bytes = new Uint8Array(exports.memory.buffer);
        let end = outputPointer;
        while (bytes[end] !== 0) end += 1;
        const parsed = JSON.parse(decoder.decode(bytes.subarray(outputPointer, end)));
        exports.cdr3po_free_string(outputPointer);
        const replacement = annotationEnvelopeFor(runtimeMutant);
        replacement.binding = {
          ...parsed.binding,
          provenance: bindingProvenance(replacement.record.provenance),
        };
        runtimeMutant.mutate(replacement);
        injectedBinding = runtimeMutant.independentBinding === true
          ? parsed.binding
          : replacement.binding;
        const encoded = encoder.encode(`${JSON.stringify(replacement)}\0`);
        const replacementPointer = exports.cdr3po_alloc(encoded.length);
        if (replacementPointer === 0) throw new Error('failed to allocate injected worker result');
        new Uint8Array(exports.memory.buffer, replacementPointer, encoded.length).set(encoded);
        injectedAllocationLengths.set(replacementPointer, encoded.length);
        return replacementPointer;
      },
    });
    Object.defineProperty(wrappedExports, 'cdr3po_runtime_take_result_binding_json', {
      enumerable: true,
      value() {
        const originalPointer = originalTakeBinding();
        if (originalPointer !== 0) originalFreeString(originalPointer);
        if (injectedBinding === null) return 0;
        const encoded = encoder.encode(`${JSON.stringify(injectedBinding)}\0`);
        const replacementPointer = exports.cdr3po_alloc(encoded.length);
        if (replacementPointer === 0) throw new Error('failed to allocate injected worker binding');
        new Uint8Array(exports.memory.buffer, replacementPointer, encoded.length).set(encoded);
        injectedAllocationLengths.set(replacementPointer, encoded.length);
        injectedBinding = null;
        return replacementPointer;
      },
    });
    Object.defineProperty(wrappedExports, 'cdr3po_free_string', {
      enumerable: true,
      value(pointer) {
        const length = injectedAllocationLengths.get(pointer);
        if (length === undefined) return originalFreeString(pointer);
        exports.cdr3po_dealloc(pointer, length);
        injectedAllocationLengths.delete(pointer);
      },
    });
    const wrapped = { exports: wrappedExports };
    return instantiated instanceof WebAssembly.Instance ? wrapped : { ...instantiated, instance: wrapped };
  };
}

parentPort.on('message', (message) => {
  if (messageListeners.size === 0) {
    queuedMessages.push(message);
    return;
  }
  for (const listener of messageListeners) listener({ data: message });
});

await import(workerData.moduleUrl);
