import type {
  AnnotationRecord,
  AnnotationRequest,
  AssetId,
  AssetLocation,
  LocateAsset,
  ProfileId,
  QueryScopeEvidence
} from "./contracts.js";
import {
  assertAttachedBufferSource,
  copyBufferSource,
  defaultLocateAsset,
  isBufferSource,
  loadAssetBytes,
  resolveAssetLocation
} from "./assets.js";
import {
  Cdr3poError,
  errorFromEnvelope,
  isCdr3poError,
  safeContractViolationDetails,
  safeDetailValue
} from "./errors.js";
import {
  registerDirectInternalAccess,
  unregisterDirectInternalAccess
} from "./direct-internal.js";
import {
  PACKAGE_METADATA,
  INTERNAL_QUERY_PREPARATION_POLICY_ID,
  INTERNAL_RUNTIME_ALGORITHM,
  INTERNAL_RUNTIME_LIMIT_POLICY_ID,
  RUNTIME_LIMITS,
  manifestEntryForProfile,
  profileDescriptor,
  qualificationContractForReference
} from "./metadata.js";
import { enforceRawQueryTransportLimit } from "./query-transport.js";
import {
  decodeAnnotationRecord,
  decodePreparedQueryBinding,
  decodeResultBinding,
  decodeRuntimeValidationContract,
  parseRecordValidationOutput,
  sameResultBinding,
  type AnnotationReferenceBinding,
  type PreparedQueryBinding,
  type RuntimeValidationContract
} from "./record-validation.js";
import { annotationRequestSequence, encodeScope, normalizeAnnotationRequest } from "./request.js";

export type {
  AnnotationRecord,
  AnnotationRequest,
  AssetId,
  AssetLocation,
  LocateAsset,
  Organism,
  ProfileId,
  QueryScopeEvidence,
  ReceptorLocus
} from "./contracts.js";
export {
  Cdr3poError,
  isCdr3poError,
  type Cdr3poErrorCode,
  type Cdr3poErrorEnvelope,
  type Cdr3poOperation
} from "./errors.js";
export type ReferenceEncoding = "fasta" | "gzip";

export interface CustomReferenceSource {
  readonly kind: "custom";
  readonly bytes: ArrayBuffer | ArrayBufferView;
  readonly encoding?: ReferenceEncoding;
}

export interface ProfileReferenceSource {
  readonly kind: "profile";
  readonly profile: ProfileId;
}

export type DirectReferenceSource = CustomReferenceSource | ProfileReferenceSource;

type DirectReferenceSnapshot =
  | {
      readonly kind: "custom";
      readonly bytes: Uint8Array<ArrayBuffer>;
      readonly encoding: ReferenceEncoding;
    }
  | ProfileReferenceSource;

export interface CreateDirectAnnotatorOptions {
  readonly reference: DirectReferenceSource;
  readonly locateAsset?: LocateAsset;
}

export interface DirectAnnotator {
  annotate(request: AnnotationRequest | string): AnnotationRecord;
  dispose(): void;
}

interface RuntimeExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  readonly cdr3po_alloc: (length: number) => number;
  readonly cdr3po_dealloc: (pointer: number, length: number) => void;
  readonly cdr3po_free_string: (pointer: number) => void;
  readonly cdr3po_runtime_create_custom: (
    referencePointer: number,
    referenceLength: number,
    encoding: number
  ) => number;
  readonly cdr3po_runtime_create_verified: (
    compressedPointer: number,
    compressedLength: number,
    manifestPointer: number,
    manifestLength: number,
    profile: number
  ) => number;
  readonly cdr3po_custom_reference_binding_json: (
    referencePointer: number,
    referenceLength: number,
    encoding: number
  ) => number;
  readonly cdr3po_validate_annotation_record_json: (
    inputPointer: number,
    inputLength: number
  ) => number;
  readonly cdr3po_runtime_annotate_json: (
    handle: number,
    queryPointer: number,
    queryLength: number,
    organism: number,
    locus: number
  ) => number;
  readonly cdr3po_runtime_annotate_bound_json: (
    handle: number,
    queryPointer: number,
    queryLength: number,
    organism: number,
    locus: number
  ) => number;
  readonly cdr3po_runtime_take_result_binding_json: () => number;
  readonly cdr3po_runtime_take_query_binding_json: () => number;
  readonly cdr3po_runtime_dispose: (handle: number) => number;
  readonly cdr3po_runtime_dispose_all: () => number;
}

interface Allocation {
  readonly pointer: number;
  readonly length: number;
}

interface AllocationFailure {
  readonly code: "INITIALIZATION_FAILED" | "ANNOTATION_FAILED";
  readonly operation: "runtime.initialize" | "annotation.annotate";
  readonly message: string;
}

interface RuntimeHandle {
  readonly handle: number;
  readonly validation: RuntimeValidationContract;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
export async function createDirectAnnotator(
  options: CreateDirectAnnotatorOptions
): Promise<DirectAnnotator> {
  const { reference, locateAsset } = snapshotDirectOptions(options);
  const wasmLocation = await resolveAssetLocation(locateAsset, "wasm");
  const wasmBytes = await loadAssetBytes(wasmLocation, "wasm");

  let liveExports: RuntimeExports | null;
  try {
    const instantiated = (await WebAssembly.instantiate(
      wasmBytes,
      {}
    )) as unknown as WebAssembly.WebAssemblyInstantiatedSource | WebAssembly.Instance;
    const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    liveExports = requireRuntimeExports(instance.exports);
  } catch (error) {
    if (isCdr3poError(error)) throw error;
    throw new Cdr3poError({
      code: "INITIALIZATION_FAILED",
      operation: "runtime.initialize",
      message: "WebAssembly runtime could not be initialized",
      details: Object.freeze({ asset: "wasm" })
    });
  }

  let handle = 0;
  let runtimeValidation!: RuntimeValidationContract;
  try {
    const runtime = await createRuntime(liveExports, reference, locateAsset);
    handle = runtime.handle;
    runtimeValidation = runtime.validation;
  } catch (error) {
    terminateRuntimeInstance(liveExports);
    if (isCdr3poError(error) && isInitializationError(error)) throw error;
    throw lifecycleError("INITIALIZATION_FAILED", "annotation runtime could not be initialized");
  }

  let state: "ready" | "terminated" | "disposed" = "ready";
  let workerBindingEnabled = false;
  let pendingBinding: import("./record-validation.js").ResultBinding | null = null;

  function requireReady(): RuntimeExports {
    if (state === "disposed") throw disposedError();
    if (state === "terminated" || liveExports === null) throw runtimeTerminatedError();
    return liveExports;
  }

  function markTerminated(): void {
    if (state !== "disposed") state = "terminated";
    liveExports = null;
  }

  const annotator: DirectAnnotator = {
    annotate(request: AnnotationRequest | string): AnnotationRecord {
      requireReady();
      const sequence = annotationRequestSequence(request);
      enforceRawQueryTransportLimit(sequence);
      const normalized = normalizeAnnotationRequest(request, sequence);
      const exports = requireReady();
      const query = encoder.encode(normalized.sequence);
      const scope = encodeScope(normalized.scope);
      pendingBinding = null;
      try {
        const output = callWithAllocation(
          exports,
          query,
          (queryAllocation) =>
            exports.cdr3po_runtime_annotate_bound_json(
              handle,
              queryAllocation.pointer,
              queryAllocation.length,
              scope.organism,
              scope.locus
            ),
          annotationAllocationFailure
        );
        const bound = parseOutput(output, annotationFailure);
        if (
          typeof bound !== "object" ||
          bound === null ||
          !hasExactDataProperties(bound, ["binding", "record"])
        ) {
          throw new Cdr3poError({
            code: "RESULT_CONTRACT_VIOLATION",
            operation: "annotation.annotate",
            message: "annotation runtime returned an invalid Annotation Record",
            details: Object.freeze({ path: "record", category: "type" })
          });
        }
        const envelope = bound as Record<string, unknown>;
        const returnedBinding = decodeResultBinding(envelope.binding);
        const rawBindingPointer = exports.cdr3po_runtime_take_result_binding_json();
        if (rawBindingPointer === 0) {
          throw new Cdr3poError({
            code: "RESULT_CONTRACT_VIOLATION",
            operation: "annotation.annotate",
            message: "annotation runtime returned an invalid Annotation Record",
            details: Object.freeze({ path: "binding", category: "missing" })
          });
        }
        const bindingJson = readAndFreeOwnedCString(exports, rawBindingPointer);
        const binding = decodeResultBinding(parseBindingJson(bindingJson, "binding"));
        requireSameResultBinding(returnedBinding, binding);
        const preparedQueryBinding = takePreparedQueryBinding(exports);
        const record = decodeAnnotationRecord(envelope.record, {
          binding,
          preparedQueryBinding,
          runtime: runtimeValidation
        }, normalized);
        validateAnnotationRecordInRust(
          exports,
          record,
          preparedQueryBinding,
          runtimeValidation,
          binding.scope
        );
        if (workerBindingEnabled) pendingBinding = binding;
        return record;
      } catch (error) {
        if (isCdr3poError(error)) {
          if (
            error.code !== "RUNTIME_TERMINATED" &&
            error.code !== "RESULT_CONTRACT_VIOLATION" &&
            error.code !== "ASSET_LOAD_FAILED" &&
            error.code !== "INITIALIZATION_FAILED" &&
            error.code !== "ANNOTATOR_DISPOSED" &&
            error.code !== "WORKER_CAPACITY_EXCEEDED" &&
            error.code !== "WORKER_START_FAILED" &&
            error.code !== "WORKER_PROTOCOL_ERROR" &&
            error.code !== "WORKER_TERMINATED"
          ) {
            throw error;
          }
          pendingBinding = null;
          markTerminated();
          handle = 0;
          terminateRuntimeInstance(exports);
          throw error;
        }
        markTerminated();
        pendingBinding = null;
        handle = 0;
        terminateRuntimeInstance(exports);
        throw runtimeTerminatedError();
      }
    },
    dispose(): void {
      if (state === "disposed") return;
      const liveHandle = handle;
      const exports = liveExports;
      liveExports = null;
      state = "disposed";
      handle = 0;
      pendingBinding = null;
      unregisterDirectInternalAccess(annotator);
      if (exports !== null && liveHandle !== 0) {
        try {
          exports.cdr3po_runtime_dispose(liveHandle);
        } catch {
          terminateRuntimeInstance(exports);
        }
      }
    }
  };
  registerDirectInternalAccess(annotator, {
    enableResultBindings() {
      workerBindingEnabled = true;
    },
    takeResultBinding() {
      const binding = pendingBinding;
      pendingBinding = null;
      if (binding === null) throw new Error("annotation result binding is unavailable");
      return binding;
    },
    runtimeValidation() {
      return runtimeValidation;
    }
  });
  return Object.freeze(annotator);
}

function snapshotDirectOptions(options: unknown): {
  readonly reference: DirectReferenceSnapshot;
  readonly locateAsset: LocateAsset;
} {
  if (typeof options !== "object" || options === null) {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is required");
  }
  let hasReference: boolean;
  let rawReference: unknown;
  try {
    hasReference = "reference" in options;
    rawReference = hasReference ? (options as { readonly reference?: unknown }).reference : undefined;
  } catch {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is invalid");
  }
  if (!hasReference) {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is required");
  }
  const reference = snapshotReferenceSource(rawReference);
  let rawLocateAsset: unknown;
  try {
    rawLocateAsset = (options as { readonly locateAsset?: unknown }).locateAsset;
  } catch {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator asset locator could not be read");
  }
  const locateAsset = (rawLocateAsset === undefined ? defaultLocateAsset : rawLocateAsset) as LocateAsset;
  return { reference, locateAsset };
}

function snapshotReferenceSource(reference: unknown): DirectReferenceSnapshot {
  if (typeof reference !== "object" || reference === null) {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is invalid");
  }
  let hasKind: boolean;
  let kind: unknown;
  try {
    hasKind = "kind" in reference;
    kind = hasKind ? (reference as { readonly kind?: unknown }).kind : undefined;
  } catch {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is invalid");
  }
  if (!hasKind) {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is invalid");
  }
  if (kind === "profile") {
    let profile: unknown;
    try {
      profile = "profile" in reference ? (reference as { readonly profile?: unknown }).profile : undefined;
    } catch {
      throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is invalid");
    }
    if (profileDescriptor(profile as ProfileId) === undefined) throw profileUnsupportedError(profile);
    return Object.freeze({ kind: "profile", profile: profile as ProfileId });
  }
  if (kind !== "custom") {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is invalid");
  }
  let hasBytes: boolean;
  let rawBytes: unknown;
  try {
    hasBytes = "bytes" in reference;
    rawBytes = hasBytes ? (reference as { readonly bytes?: unknown }).bytes : undefined;
  } catch {
    throw referenceBytesError("custom reference bytes could not be read");
  }
  if (!hasBytes || !isBufferSource(rawBytes)) {
    throw referenceBytesError("custom reference bytes must be a BufferSource");
  }
  try {
    assertAttachedBufferSource(rawBytes);
  } catch {
    throw referenceBytesError("custom reference bytes must be attached");
  }
  let rawEncoding: unknown;
  try {
    rawEncoding =
      "encoding" in reference ? (reference as { readonly encoding?: unknown }).encoding : undefined;
  } catch {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is invalid");
  }
  const encoding = rawEncoding !== undefined ? (rawEncoding as ReferenceEncoding) : "fasta";
  referenceEncodingCode(encoding);
  const resource =
    encoding === "gzip" ? "compressed_reference_bytes" : "decompressed_reference_bytes";
  const limit =
    encoding === "gzip"
      ? RUNTIME_LIMITS.compressedReferenceBytes
      : RUNTIME_LIMITS.decompressedReferenceBytes;
  return Object.freeze({
    kind: "custom",
    bytes: copyBufferSource(rawBytes, resource, limit, () =>
      referenceBytesError("custom reference bytes must be attached")
    ),
    encoding
  });
}

async function createRuntime(
  exports: RuntimeExports,
  reference: DirectReferenceSnapshot,
  locateAsset: LocateAsset
): Promise<RuntimeHandle> {
  if (reference.kind === "custom") {
    const encoding = reference.encoding;
    const encodingWire = referenceEncodingCode(encoding);
    const referenceBinding = customReferenceBinding(exports, reference.bytes, encodingWire);
    const output = callWithAllocation(
      exports,
      reference.bytes,
      (allocation) =>
        exports.cdr3po_runtime_create_custom(
          allocation.pointer,
          allocation.length,
          encodingWire
        ),
      initializationAllocationFailure
    );
    return decodeHandle(output, {
      kind: "custom",
      rawSha256: referenceBinding.rawSha256,
      cdr3poVersion: PACKAGE_METADATA.version,
      algorithm: INTERNAL_RUNTIME_ALGORITHM,
      queryPreparationPolicy: INTERNAL_QUERY_PREPARATION_POLICY_ID,
      runtimeLimitPolicy: INTERNAL_RUNTIME_LIMIT_POLICY_ID,
      qualification: qualificationContractForReference()
    });
  }

  if (reference.kind === "profile") {
    const profileWire = profileCode(reference.profile);
    const descriptor = profileDescriptor(reference.profile);
    const manifestEntry = manifestEntryForProfile(reference.profile);
    if (descriptor === undefined || manifestEntry === undefined) {
      throw profileUnsupportedError(reference.profile);
    }
    const asset = descriptor.referencePack.id;
    const location = await resolveAssetLocation(locateAsset, asset);
    const compressed = await loadAssetBytes(location, asset, {
      policy: "runtime-limits/2",
      resource: "compressed_reference_bytes",
      bytes: RUNTIME_LIMITS.compressedReferenceBytes
    });
    const manifest = encoder.encode(JSON.stringify(manifestEntry));
    const output = callWithAllocations(
      exports,
      [compressed, manifest],
      ([pack, entry]) =>
        exports.cdr3po_runtime_create_verified(
          pack.pointer,
          pack.length,
          entry.pointer,
          entry.length,
          profileWire
        ),
      initializationAllocationFailure
    );
    return decodeHandle(output, {
      kind: "profile",
      profile: descriptor.id,
      revision: descriptor.revision,
      packId: descriptor.referencePack.id,
      rawSha256: descriptor.referencePack.rawSha256,
      cdr3poVersion: PACKAGE_METADATA.version,
      algorithm: INTERNAL_RUNTIME_ALGORITHM,
      queryPreparationPolicy: descriptor.queryPreparationPolicy,
      runtimeLimitPolicy: descriptor.runtimeLimitPolicy,
      trust4Baseline: descriptor.trust4Baseline,
      qualification: qualificationContractForReference(descriptor)
    });
  }

  throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is invalid");
}

function referenceEncodingCode(encoding: ReferenceEncoding): number {
  if (encoding === "fasta") return 0;
  if (encoding === "gzip") return 1;
  throw new Cdr3poError({
    code: "REFERENCE_FORMAT_INVALID",
    operation: "reference.load",
    message: "reference encoding is unsupported",
    details: Object.freeze({ field: "encoding", value: safeDetailValue(encoding) })
  });
}

function profileCode(profile: ProfileId): number {
  if (profile === "human-bcr") return 1;
  if (profile === "mouse-bcr") return 2;
  throw profileUnsupportedError(profile);
}

function profileUnsupportedError(profile: unknown): Cdr3poError {
  return new Cdr3poError({
    code: "PROFILE_UNSUPPORTED",
    operation: "reference.load",
    message: "compatibility profile is unsupported",
    details: Object.freeze({ field: "profile", value: safeDetailValue(profile) })
  });
}

function requireRuntimeExports(value: WebAssembly.Exports): RuntimeExports {
  const required = [
    "memory",
    "cdr3po_alloc",
    "cdr3po_dealloc",
    "cdr3po_free_string",
    "cdr3po_runtime_create_custom",
    "cdr3po_runtime_create_verified",
    "cdr3po_custom_reference_binding_json",
    "cdr3po_validate_annotation_record_json",
    "cdr3po_runtime_annotate_json",
    "cdr3po_runtime_annotate_bound_json",
    "cdr3po_runtime_take_result_binding_json",
    "cdr3po_runtime_take_query_binding_json",
    "cdr3po_runtime_dispose",
    "cdr3po_runtime_dispose_all"
  ] as const;
  for (const name of required) {
    const expectedType = name === "memory" ? "object" : "function";
    if (!(name in value) || typeof value[name] !== expectedType) {
      throw new Error(`missing WebAssembly export ${name}`);
    }
  }
  return value as RuntimeExports;
}

function takePreparedQueryBinding(exports: RuntimeExports): PreparedQueryBinding {
  const rawPointer = exports.cdr3po_runtime_take_query_binding_json();
  if (rawPointer === 0) throw canonicalContractViolation({ path: "preparedQueryBinding", category: "missing" });
  const json = readAndFreeOwnedCString(exports, rawPointer);
  return decodePreparedQueryBinding(parseBindingJson(json, "preparedQueryBinding"));
}

function readAndFreeOwnedCString(exports: RuntimeExports, rawPointer: number): string {
  const pointer = validateResultPointer(exports.memory, rawPointer);
  let output = "";
  let failed = false;
  let failure: unknown;
  try {
    output = readCString(exports.memory, pointer);
  } catch (error) {
    failed = true;
    failure = error;
  }
  let cleanupFailed = false;
  try {
    exports.cdr3po_free_string(pointer);
  } catch {
    cleanupFailed = true;
  }
  if (cleanupFailed) {
    if (failed && isCdr3poError(failure) && failure.code === "RUNTIME_TERMINATED") {
      throw failure;
    }
    throw runtimeTerminatedError();
  }
  if (failed) throw failure;
  return output;
}

function customReferenceBinding(
  exports: RuntimeExports,
  reference: Uint8Array,
  encoding: number
): { readonly rawSha256: string } {
  const output = callWithAllocation(
    exports,
    reference,
    (allocation) =>
      exports.cdr3po_custom_reference_binding_json(
        allocation.pointer,
        allocation.length,
        encoding
      ),
    initializationAllocationFailure
  );
  const value = parseOutput(output, {
    code: "INITIALIZATION_FAILED",
    operation: "runtime.initialize",
    message: "annotation runtime initialization failed",
    details: Object.freeze({})
  });
  if (!hasExactDataProperties(value, ["rawSha256", "schema"])) {
    throw lifecycleError("INITIALIZATION_FAILED", "annotation runtime returned invalid reference metadata");
  }
  const binding = value;
  if (
    binding.schema !== "cdr3po.custom-reference-binding/1" ||
    typeof binding.rawSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(binding.rawSha256)
  ) {
    throw lifecycleError("INITIALIZATION_FAILED", "annotation runtime returned invalid reference metadata");
  }
  return Object.freeze({ rawSha256: binding.rawSha256 });
}

function validateAnnotationRecordInRust(
  exports: RuntimeExports,
  record: AnnotationRecord,
  preparedQueryBinding: PreparedQueryBinding,
  runtimeValidation: RuntimeValidationContract,
  scope: QueryScopeEvidence
): void {
  const input = encoder.encode(JSON.stringify({
    record,
    preparedQueryBinding,
    runtimeValidation,
    scope
  }));
  const output = callWithAllocation(
    exports,
    input,
    (allocation) =>
      exports.cdr3po_validate_annotation_record_json(allocation.pointer, allocation.length),
    annotationAllocationFailure
  );
  parseRecordValidationOutput(output);
}

function callWithAllocation(
  exports: RuntimeExports,
  bytes: Uint8Array,
  call: (allocation: Allocation) => number,
  allocationFailure: AllocationFailure
): string {
  return callWithAllocations(exports, [bytes], ([allocation]) => call(allocation), allocationFailure);
}

function callWithAllocations(
  exports: RuntimeExports,
  values: readonly Uint8Array[],
  call: (allocations: readonly Allocation[]) => number,
  allocationFailure: AllocationFailure
): string {
  const allocations: Allocation[] = [];
  let resultPointer = 0;
  let output = "";
  let failed = false;
  let failure: unknown;
  try {
    for (const bytes of values) {
      if (bytes.length === 0) {
        allocations.push({ pointer: 0, length: 0 });
        continue;
      }
      const pointer = normalizeWasmPointer(exports.cdr3po_alloc(bytes.length));
      if (pointer === null) {
        throw new Cdr3poError({
          code: "RUNTIME_TERMINATED",
          operation: "runtime.lifecycle",
          message: "WebAssembly runtime returned an invalid allocation pointer",
          details: Object.freeze({})
        });
      }
      if (pointer === 0) {
        throw allocationFailureError(allocationFailure, bytes.length);
      }
      // memory.grow can occur in cdr3po_alloc; always acquire the view after the call.
      const memoryBytes = new Uint8Array(exports.memory.buffer);
      if (pointer > memoryBytes.length || bytes.length > memoryBytes.length - pointer) {
        throw new Cdr3poError({
          code: "RUNTIME_TERMINATED",
          operation: "runtime.lifecycle",
          message: "WebAssembly runtime returned an invalid allocation pointer",
          details: Object.freeze({})
        });
      }
      allocations.push({ pointer, length: bytes.length });
      memoryBytes.set(bytes, pointer);
    }
    const rawResultPointer = call(allocations);
    if (rawResultPointer === 0) {
      throw new Cdr3poError({
        code: "RUNTIME_TERMINATED",
        operation: "runtime.lifecycle",
        message: "WebAssembly runtime returned no result",
        details: Object.freeze({})
      });
    }
    // The call can grow memory; do not retain an earlier buffer/view.
    resultPointer = validateResultPointer(exports.memory, rawResultPointer);
    output = readCString(exports.memory, resultPointer);
  } catch (error) {
    failed = true;
    failure = error;
  }

  let cleanupFailed = false;
  if (resultPointer !== 0) {
    try {
      exports.cdr3po_free_string(resultPointer);
    } catch {
      cleanupFailed = true;
    }
  }
  for (const allocation of allocations.reverse()) {
    try {
      if (allocation.pointer !== 0) {
        exports.cdr3po_dealloc(allocation.pointer, allocation.length);
      }
    } catch {
      cleanupFailed = true;
    }
  }
  if (cleanupFailed) {
    if (failed && isCdr3poError(failure) && failure.code === "RUNTIME_TERMINATED") {
      throw failure;
    }
    throw runtimeTerminatedError();
  }
  if (failed) throw failure;
  return output;
}

const initializationAllocationFailure: AllocationFailure = Object.freeze({
  code: "INITIALIZATION_FAILED",
  operation: "runtime.initialize",
  message: "WebAssembly input allocation failed"
});

const annotationAllocationFailure: AllocationFailure = Object.freeze({
  code: "ANNOTATION_FAILED",
  operation: "annotation.annotate",
  message: "WebAssembly query allocation failed"
});

function allocationFailureError(failure: AllocationFailure, bytes: number): Cdr3poError {
  return new Cdr3poError({
    ...failure,
    details: Object.freeze({ bytes })
  });
}

function normalizeWasmPointer(raw: number): number | null {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < -0x8000_0000 || raw > 0xffff_ffff) {
    return null;
  }
  return raw >>> 0;
}

function validateResultPointer(memory: WebAssembly.Memory, rawPointer: number): number {
  const pointer = normalizeWasmPointer(rawPointer);
  const bytes = new Uint8Array(memory.buffer);
  if (pointer === null || pointer === 0 || pointer >= bytes.length) {
    throw new Cdr3poError({
      code: "RUNTIME_TERMINATED",
      operation: "runtime.lifecycle",
      message: "WebAssembly runtime returned an invalid result pointer",
      details: Object.freeze({})
    });
  }
  return pointer;
}

function readCString(memory: WebAssembly.Memory, rawPointer: number): string {
  const pointer = validateResultPointer(memory, rawPointer);
  const bytes = new Uint8Array(memory.buffer);
  let end = pointer;
  while (end < bytes.length && bytes[end] !== 0) end += 1;
  if (end >= bytes.length) {
    throw new Cdr3poError({
      code: "RUNTIME_TERMINATED",
      operation: "runtime.lifecycle",
      message: "WebAssembly runtime returned an unterminated result",
      details: Object.freeze({})
    });
  }
  try {
    return decoder.decode(bytes.subarray(pointer, end));
  } catch {
    throw new Cdr3poError({
      code: "RUNTIME_TERMINATED",
      operation: "runtime.lifecycle",
      message: "WebAssembly runtime returned invalid UTF-8",
      details: Object.freeze({})
    });
  }
}

function decodeHandle(
  json: string,
  referenceBinding: AnnotationReferenceBinding
): RuntimeHandle {
  const value = parseOutput(json, {
    code: "INITIALIZATION_FAILED",
    operation: "runtime.initialize",
    message: "annotation runtime initialization failed",
    details: Object.freeze({})
  });
  if (
    !hasExactDataProperties(value, ["handle", "schema", "validation"]) ||
    value.schema !== "cdr3po.runtime-handle/1" ||
    typeof value.handle !== "number" ||
    !Number.isSafeInteger(value.handle) ||
    value.handle <= 0
  ) {
    throw lifecycleError("INITIALIZATION_FAILED", "annotation runtime returned an invalid handle");
  }
  let validation: RuntimeValidationContract;
  try {
    validation = decodeRuntimeValidationContract(value.validation, referenceBinding);
  } catch (error) {
    if (isCdr3poError(error) && error.code === "RESULT_CONTRACT_VIOLATION") {
      throw lifecycleError("INITIALIZATION_FAILED", "annotation runtime returned invalid validation metadata");
    }
    throw error;
  }
  return Object.freeze({
    handle: value.handle,
    validation
  });
}

function hasExactDataProperties(
  value: unknown,
  expected: readonly string[]
): value is Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return false;
  }
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some((key) => typeof key !== "string")) return false;
  const actual = (ownKeys as string[]).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length &&
    actual.every((key, index) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return key === sortedExpected[index] &&
        descriptor !== undefined &&
        "value" in descriptor &&
        descriptor.enumerable === true;
    });
}

function requireSameResultBinding(
  returned: import("./record-validation.js").ResultBinding,
  retained: import("./record-validation.js").ResultBinding
): void {
  if (sameResultBinding(returned, retained)) return;
  throw new Cdr3poError({
    code: "RESULT_CONTRACT_VIOLATION",
    operation: "annotation.annotate",
    message: "annotation runtime returned an invalid Annotation Record",
    details: Object.freeze({ path: "binding", category: "mismatch" })
  });
}

const annotationFailure = Object.freeze({
  code: "ANNOTATION_FAILED" as const,
  operation: "annotation.annotate" as const,
  message: "annotation failed",
  details: Object.freeze({})
});

function isErrorEnvelopeObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.hasOwn(value, "schema") &&
    (value as { readonly schema?: unknown }).schema === "cdr3po.error/1"
  );
}

function isInitializationError(error: Cdr3poError): boolean {
  return error.code === "ASSET_LOAD_FAILED" ||
    error.code === "INITIALIZATION_FAILED" ||
    error.code === "REFERENCE_DECOMPRESSION_FAILED" ||
    error.code === "REFERENCE_INTEGRITY_MISMATCH" ||
    error.code === "REFERENCE_FORMAT_INVALID" ||
    error.code === "REFERENCE_MANIFEST_INVALID" ||
    error.code === "REFERENCE_PROFILE_MISMATCH" ||
    error.code === "PROFILE_UNSUPPORTED" ||
    error.code === "CONTEXT_BUILD_FAILED" ||
    (
      error.code === "RESOURCE_LIMIT_EXCEEDED" &&
      (error.operation === "reference.load" || error.operation === "runtime.lifecycle")
    );
}

function parseBindingJson(json: string, path: "binding" | "preparedQueryBinding"): unknown {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw canonicalContractViolation({ path, category: "json" });
  }
  if (isErrorEnvelopeObject(value)) {
    throw canonicalContractViolation({ path, category: "type" });
  }
  return value;
}

function parseOutput(
  json: string,
  fallback: ConstructorParameters<typeof Cdr3poError>[0]
): unknown {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    if (fallback.operation === "annotation.annotate") {
      throw new Cdr3poError({
        code: "RESULT_CONTRACT_VIOLATION",
        operation: "annotation.annotate",
        message: "annotation runtime returned an invalid Annotation Record",
        details: Object.freeze({ path: "record", category: "json" })
      });
    }
    throw lifecycleError("INITIALIZATION_FAILED", "annotation runtime returned malformed JSON");
  }
  if (isErrorEnvelopeObject(value)) {
    const error = errorFromEnvelope(value, fallback);
    if (error.code === "RESULT_CONTRACT_VIOLATION") {
      throw canonicalContractViolation(error.details);
    }
    throw error;
  }
  return value;
}

function canonicalContractViolation(details: Readonly<Record<string, unknown>>): Cdr3poError {
  return new Cdr3poError({
    code: "RESULT_CONTRACT_VIOLATION",
    operation: "annotation.annotate",
    message: "annotation runtime returned an invalid Annotation Record",
    details: safeContractViolationDetails(details)
  });
}

function referenceBytesError(message: string): Cdr3poError {
  return new Cdr3poError({
    code: "INITIALIZATION_FAILED",
    operation: "runtime.initialize",
    message,
    details: Object.freeze({ field: "reference.bytes" })
  });
}

function lifecycleError(
  code: "INITIALIZATION_FAILED" | "ANNOTATOR_DISPOSED",
  message: string
): Cdr3poError {
  return new Cdr3poError({
    code,
    operation: code === "ANNOTATOR_DISPOSED" ? "annotator.lifecycle" : "runtime.initialize",
    message,
    details: Object.freeze({})
  });
}

function disposedError(): Cdr3poError {
  return lifecycleError("ANNOTATOR_DISPOSED", "direct annotator has been disposed");
}

function runtimeTerminatedError(): Cdr3poError {
  return new Cdr3poError({
    code: "RUNTIME_TERMINATED",
    operation: "runtime.lifecycle",
    message: "annotation runtime is not available",
    details: Object.freeze({})
  });
}

function terminateRuntimeInstance(exports: RuntimeExports): void {
  try {
    exports.cdr3po_runtime_dispose_all();
  } catch {
    // A trapped instance is terminal. Cleanup is best-effort and it is never reused.
  }
}
