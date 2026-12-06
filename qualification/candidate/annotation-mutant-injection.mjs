import { isDeepStrictEqual } from "node:util";

import {
  annotationEnvelopeFor,
  annotationRecordMutant,
  annotationRecordMutants,
  requestForAnnotationMutant,
} from "../../tests/support/annotation_record_mutants.mjs";

const NULLABLE_MUTATION_FIELDS = ["vCall", "dCall", "jCall", "cCall", "junction"];

export function annotationMutantDefinition(mutantName) {
  return annotationRecordMutant(mutantName);
}

export function annotationMutantCount() {
  return annotationRecordMutants().length;
}

export function annotationMutantRequest(mutantName) {
  return requestForAnnotationMutant(annotationRecordMutant(mutantName));
}

function mutateEnvelope(mutant, { record, binding }) {
  if (record?.schema !== "cdr3po.annotation/2" || binding?.schema !== "cdr3po.result-binding/1") {
    throw new Error("annotation mutant source lacked a bound Annotation Record");
  }
  // Clone separately so a record mutation cannot change the binding via an alias.
  const replacement = { record: structuredClone(record), binding: structuredClone(binding) };
  // The short mutation query can have no calls or junction. Populate only the
  // optional subtrees the fixture needs to exercise, preserving runtime identity.
  const needsAllCalls = mutant.name === "forged prepared sequence, length, and binding digest";
  let fixtureResult;
  for (const field of NULLABLE_MUTATION_FIELDS) {
    const fieldPath = `result.${field}`;
    if (
      !needsAllCalls &&
      mutant.details.path !== fieldPath &&
      !mutant.details.path.startsWith(`${fieldPath}.`)
    ) continue;
    const value = replacement.record.result[field];
    if (value === null || (field === "junction" && value?.queryEnd === null)) {
      fixtureResult ??= annotationEnvelopeFor(mutant).record.result;
      replacement.record.result[field] = fixtureResult[field];
    }
  }
  const baseline = structuredClone(replacement);
  mutant.mutate(replacement);
  if (isDeepStrictEqual(replacement, baseline)) throw new Error("annotation mutant did not change its input");
  return replacement;
}

export function createWorkerResultMutation(mutant) {
  let count = 0;
  let failed = false;
  let requests = 0;
  let requestId;
  return {
    get count() { return count; },
    get failed() { return failed; },
    get requests() { return requests; },
    observePost(message) {
      if (message?.type !== "annotate") return;
      requests += 1;
      requestId = message.id;
    },
    receive(message) {
      if (message?.type !== "result") return message;
      try {
        if (
          message.schema !== "cdr3po.worker/1" || Object.keys(message).length !== 5 ||
          !Number.isSafeInteger(message.id) || message.id <= 0 || message.id !== requestId ||
          requests !== 1 || count !== 0
        ) {
          throw new Error("annotation mutant requires one correlated Worker result");
        }
        const replacement = mutateEnvelope(mutant, message);
        count += 1;
        return { ...message, ...replacement };
      } catch {
        // Let the client settle normally, but never credit a failed injection.
        failed = true;
        return message;
      }
    },
  };
}

export function installAnnotationMutantWebAssembly(mutantName) {
  const mutant = annotationRecordMutant(mutantName);
  const originalInstantiate = WebAssembly.instantiate;
  let count = 0;

  WebAssembly.instantiate = async (...args) => {
    const instantiated = await originalInstantiate(...args);
    const instance = instantiated instanceof WebAssembly.Instance
      ? instantiated
      : instantiated.instance;
    const exports = instance.exports;
    const originalAnnotate = exports.cdr3po_runtime_annotate_bound_json;
    const originalTakeBinding = exports.cdr3po_runtime_take_result_binding_json;
    const originalFreeString = exports.cdr3po_free_string;
    if (
      typeof originalAnnotate !== "function" ||
      typeof originalTakeBinding !== "function" ||
      typeof originalFreeString !== "function" ||
      typeof exports.cdr3po_alloc !== "function" ||
      typeof exports.cdr3po_dealloc !== "function" ||
      !(exports.memory instanceof WebAssembly.Memory)
    ) {
      throw new Error("annotation mutant injection requires the retained runtime exports");
    }

    const decoder = new TextDecoder("utf-8", { fatal: true });
    const encoder = new TextEncoder();
    const injectedAllocationLengths = new Map();
    let injectedBinding;
    const wrappedExports = Object.create(exports);

    function allocate(value) {
      const encoded = encoder.encode(`${JSON.stringify(value)}\0`);
      const pointer = exports.cdr3po_alloc(encoded.length);
      if (pointer === 0) throw new Error("failed to allocate injected annotation mutant JSON");
      new Uint8Array(exports.memory.buffer, pointer, encoded.length).set(encoded);
      injectedAllocationLengths.set(pointer, encoded.length);
      return pointer;
    }

    Object.defineProperty(wrappedExports, "cdr3po_runtime_annotate_bound_json", {
      enumerable: true,
      value(...callArgs) {
        injectedBinding = undefined;
        const outputPointer = originalAnnotate(...callArgs);
        if (outputPointer === 0) return outputPointer;
        let returnOriginal = false;
        try {
          const bytes = new Uint8Array(exports.memory.buffer);
          let end = outputPointer;
          while (end < bytes.length && bytes[end] !== 0) end += 1;
          if (end === bytes.length) throw new Error("annotation mutant source output was unterminated");
          const parsed = JSON.parse(decoder.decode(bytes.subarray(outputPointer, end)));
          if (parsed?.schema === "cdr3po.error/1") {
            returnOriginal = true;
            return outputPointer;
          }
          const replacement = mutateEnvelope(mutant, parsed);
          const pointer = allocate(replacement);
          if (!isDeepStrictEqual(parsed.binding, replacement.binding)) {
            // Keep the two result binding copies coordinated. The separate
            // Rust-owned take_query_binding export remains untouched.
            injectedBinding = replacement.binding;
          }
          count += 1;
          return pointer;
        } finally {
          if (!returnOriginal) originalFreeString(outputPointer);
        }
      },
    });

    Object.defineProperty(wrappedExports, "cdr3po_runtime_take_result_binding_json", {
      enumerable: true,
      value() {
        const pending = injectedBinding;
        injectedBinding = undefined;
        const originalPointer = originalTakeBinding();
        if (pending === undefined || originalPointer === 0) return originalPointer;
        try {
          return allocate(pending);
        } finally {
          originalFreeString(originalPointer);
        }
      },
    });

    Object.defineProperty(wrappedExports, "cdr3po_free_string", {
      enumerable: true,
      value(pointer) {
        const length = injectedAllocationLengths.get(pointer);
        if (length === undefined) return originalFreeString(pointer);
        exports.cdr3po_dealloc(pointer, length);
        injectedAllocationLengths.delete(pointer);
      },
    });

    const wrapped = { exports: wrappedExports };
    return instantiated instanceof WebAssembly.Instance
      ? wrapped
      : { ...instantiated, instance: wrapped };
  };

  return Object.freeze({
    mutant,
    get count() { return count; },
    restore() {
      WebAssembly.instantiate = originalInstantiate;
    },
  });
}
