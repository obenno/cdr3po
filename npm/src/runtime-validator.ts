import type { AnnotationRecord, AnnotationRequest, LocateAsset } from "./contracts.js";
import {
  copyBufferSource,
  loadAssetBytes,
  resolveAssetLocation
} from "./assets.js";
import type {
  DirectReferenceSource,
  ReferenceEncoding
} from "./direct.js";
import {
  Cdr3poError,
  errorFromEnvelope,
  isCdr3poError,
  safeContractViolationDetails,
  safeDetailValue
} from "./errors.js";
import {
  INTERNAL_QUERY_PREPARATION_POLICY_ID,
  INTERNAL_RUNTIME_ALGORITHM,
  INTERNAL_RUNTIME_LIMIT_POLICY_ID,
  PACKAGE_METADATA,
  RUNTIME_LIMITS,
  manifestEntryForProfile,
  profileDescriptor,
  qualificationContractForReference
} from "./metadata.js";
import {
  decodeAnnotationRecord,
  decodePreparedQueryBinding,
  decodeRuntimeValidationContract,
  parseRecordValidationOutput,
  type AnnotationReferenceBinding,
  type PreparedQueryBinding,
  type ResultBinding,
  type RuntimeValidationContract
} from "./record-validation.js";
import { encodeScope } from "./request.js";

interface ValidatorExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  readonly cdr3po_alloc: (length: number) => number;
  readonly cdr3po_dealloc: (pointer: number, length: number) => void;
  readonly cdr3po_free_string: (pointer: number) => void;
  readonly cdr3po_prepare_scoped_query_binding_json: (
    queryPointer: number,
    queryLength: number,
    profile: number,
    organism: number,
    locus: number
  ) => number;
  readonly cdr3po_runtime_validation_custom_json: (
    referencePointer: number,
    referenceLength: number,
    encoding: number
  ) => number;
  readonly cdr3po_runtime_validation_verified_json: (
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

export interface RuntimeValidator {
  readonly runtimeValidation: RuntimeValidationContract;
  prepareQueryBinding(request: Required<AnnotationRequest>): PreparedQueryBinding;
  validateRecord(
    record: unknown,
    binding: ResultBinding,
    preparedQueryBinding: PreparedQueryBinding,
    runtimeValidation: RuntimeValidationContract,
    request: Required<AnnotationRequest>
  ): AnnotationRecord;
  dispose(): void;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export async function createRuntimeValidator(
  reference: DirectReferenceSource,
  locateAsset: LocateAsset,
  signal?: AbortSignal
): Promise<RuntimeValidator> {
  if (signal?.aborted) throw initializationError("annotation runtime validation was aborted");
  const wasmLocation = await resolveAssetLocation(locateAsset, "wasm");
  if (signal?.aborted) throw initializationError("annotation runtime validation was aborted");
  const wasmBytes = await loadAssetBytes(wasmLocation, "wasm", undefined, signal);
  if (signal?.aborted) throw initializationError("annotation runtime validation was aborted");
  let liveExports: ValidatorExports | null;
  try {
    const instantiated = (await WebAssembly.instantiate(
      wasmBytes,
      {}
    )) as unknown as WebAssembly.WebAssemblyInstantiatedSource | WebAssembly.Instance;
    const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    liveExports = requireValidatorExports(instance.exports);
  } catch (error) {
    if (isCdr3poError(error)) throw error;
    throw new Cdr3poError({
      code: "INITIALIZATION_FAILED",
      operation: "runtime.initialize",
      message: "WebAssembly validator could not be initialized",
      details: Object.freeze({ asset: "wasm" })
    });
  }
  if (signal?.aborted) throw initializationError("annotation runtime validation was aborted");

  let runtimeValidation: RuntimeValidationContract;
  try {
    runtimeValidation = await validateReference(liveExports, reference, locateAsset, signal);
  } catch (error) {
    if (isCdr3poError(error) && isValidatorInitializationError(error)) {
      throw error;
    }
    throw initializationError("annotation runtime validation could not be initialized");
  }

  const profile = reference.kind === "custom" ? 0 : profileCode(reference.profile);
  let state: "ready" | "terminated" | "disposed" = "ready";
  return Object.freeze({
    runtimeValidation,
    prepareQueryBinding(request: Required<AnnotationRequest>): PreparedQueryBinding {
      const exports = requireReady(state, liveExports);
      try {
        const query = encoder.encode(request.sequence);
        const { organism, locus } = encodeScope(request.scope);
        const output = callWithAllocation(
          exports,
          query,
          (allocation) =>
            exports.cdr3po_prepare_scoped_query_binding_json(
              allocation.pointer, allocation.length, profile, organism, locus
            ),
          annotationAllocationFailure
        );
        return decodePreparedQueryBinding(parseOutput(output));
      } catch (error) {
        if (isCdr3poError(error)) {
          if (isTerminalValidatorError(error)) state = "terminated";
          throw error;
        }
        state = "terminated";
        throw runtimeTerminatedError();
      }
    },
    validateRecord(
      record: unknown,
      binding: ResultBinding,
      preparedQueryBinding: PreparedQueryBinding,
      validation: RuntimeValidationContract,
      request: Required<AnnotationRequest>
    ): AnnotationRecord {
      const exports = requireReady(state, liveExports);
      let decoded: AnnotationRecord;
      try {
        decoded = decodeAnnotationRecord(record, {
          binding,
          preparedQueryBinding,
          runtime: validation
        }, request);
      } catch (error) {
        state = "terminated";
        if (isCdr3poError(error) && error.code === "RESULT_CONTRACT_VIOLATION") {
          throw new Cdr3poError({
            code: "RESULT_CONTRACT_VIOLATION",
            operation: "annotation.annotate",
            message: "annotation runtime returned an invalid Annotation Record",
            details: safeContractViolationDetails(error.details)
          });
        }
        throw new Cdr3poError({
          code: "RESULT_CONTRACT_VIOLATION",
          operation: "annotation.annotate",
          message: "annotation runtime returned an invalid Annotation Record",
          details: Object.freeze({ path: "record", category: "value" })
        });
      }
      try {
        const input = encoder.encode(JSON.stringify({
          record: decoded,
          preparedQueryBinding,
          runtimeValidation: validation,
          scope: request.scope
        }));
        const output = callWithAllocation(
          exports,
          input,
          (allocation) =>
            exports.cdr3po_validate_annotation_record_json(allocation.pointer, allocation.length),
          annotationAllocationFailure
        );
        parseRecordValidationOutput(output);
        return decoded;
      } catch (error) {
        if (isCdr3poError(error)) {
          if (isTerminalValidatorError(error)) state = "terminated";
          throw error;
        }
        state = "terminated";
        throw runtimeTerminatedError();
      }
    },
    dispose(): void {
      state = "disposed";
      liveExports = null;
    }
  });
}

function requireReady(state: "ready" | "terminated" | "disposed", exports: ValidatorExports | null): ValidatorExports {
  if (state === "disposed") throw disposedError();
  if (state === "terminated" || exports === null) throw runtimeTerminatedError();
  return exports;
}

function isTerminalValidatorError(error: Cdr3poError): boolean {
  return error.code === "RUNTIME_TERMINATED" || error.code === "RESULT_CONTRACT_VIOLATION";
}

async function validateReference(
  exports: ValidatorExports,
  reference: DirectReferenceSource,
  locateAsset: LocateAsset,
  signal?: AbortSignal
): Promise<RuntimeValidationContract> {
  if (signal?.aborted) throw initializationError("annotation runtime validation was aborted");
  if (reference.kind === "custom") {
    const encoding = reference.encoding ?? "fasta";
    const encodingWire = referenceEncodingCode(encoding);
    const resource = encoding === "gzip" ? "compressed_reference_bytes" : "decompressed_reference_bytes";
    const limit = encoding === "gzip"
      ? RUNTIME_LIMITS.compressedReferenceBytes
      : RUNTIME_LIMITS.decompressedReferenceBytes;
    const bytes = copyBufferSource(reference.bytes, resource, limit, () =>
      initializationError("custom reference bytes must be attached")
    );
    const rawSha256 = customReferenceBinding(exports, bytes, encodingWire);
    const output = callWithAllocation(
      exports,
      bytes,
      (allocation) =>
        exports.cdr3po_runtime_validation_custom_json(
          allocation.pointer,
          allocation.length,
          encodingWire
        ),
      initializationAllocationFailure
    );
    return decodeValidation(output, {
      kind: "custom",
      rawSha256,
      cdr3poVersion: PACKAGE_METADATA.version,
      algorithm: INTERNAL_RUNTIME_ALGORITHM,
      queryPreparationPolicy: INTERNAL_QUERY_PREPARATION_POLICY_ID,
      runtimeLimitPolicy: INTERNAL_RUNTIME_LIMIT_POLICY_ID,
      qualification: qualificationContractForReference()
    });
  }

  const descriptor = profileDescriptor(reference.profile);
  const manifestEntry = manifestEntryForProfile(reference.profile);
  if (descriptor === undefined || manifestEntry === undefined) throw profileUnsupportedError(reference.profile);
  const location = await resolveAssetLocation(locateAsset, descriptor.referencePack.id);
  if (signal?.aborted) throw initializationError("annotation runtime validation was aborted");
  const compressed = await loadAssetBytes(location, descriptor.referencePack.id, {
    policy: "runtime-limits/2",
    resource: "compressed_reference_bytes",
    bytes: RUNTIME_LIMITS.compressedReferenceBytes
  }, signal);
  if (signal?.aborted) throw initializationError("annotation runtime validation was aborted");
  const manifest = encoder.encode(JSON.stringify(manifestEntry));
  const output = callWithAllocations(
    exports,
    [compressed, manifest],
    ([pack, entry]) =>
      exports.cdr3po_runtime_validation_verified_json(
        pack.pointer,
        pack.length,
        entry.pointer,
        entry.length,
        profileCode(reference.profile)
      ),
    initializationAllocationFailure
  );
  return decodeValidation(output, {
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

function decodeValidation(
  json: string,
  referenceBinding: AnnotationReferenceBinding
): RuntimeValidationContract {
  const value = parseOutput(json);
  try {
    return decodeRuntimeValidationContract(value, referenceBinding);
  } catch (error) {
    if (isCdr3poError(error) && error.code === "RESULT_CONTRACT_VIOLATION") {
      throw initializationError("annotation runtime returned invalid validation metadata");
    }
    throw error;
  }
}

function requireValidatorExports(value: WebAssembly.Exports): ValidatorExports {
  const required = [
    "memory",
    "cdr3po_alloc",
    "cdr3po_dealloc",
    "cdr3po_free_string",
    "cdr3po_prepare_scoped_query_binding_json",
    "cdr3po_runtime_validation_custom_json",
    "cdr3po_runtime_validation_verified_json",
    "cdr3po_custom_reference_binding_json",
    "cdr3po_validate_annotation_record_json"
  ] as const;
  for (const name of required) {
    const expectedType = name === "memory" ? "object" : "function";
    if (!(name in value) || typeof value[name] !== expectedType) {
      throw new Error(`missing WebAssembly export ${name}`);
    }
  }
  return value as ValidatorExports;
}

function customReferenceBinding(
  exports: ValidatorExports,
  reference: Uint8Array,
  encoding: number
): string {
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
  const value = parseOutput(output);
  if (!isExactDataObject(value, ["rawSha256", "schema"])) {
    throw initializationError("annotation runtime returned invalid reference metadata");
  }
  const binding = value as Record<string, unknown>;
  if (
    binding.schema !== "cdr3po.custom-reference-binding/1" ||
    typeof binding.rawSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(binding.rawSha256)
  ) {
    throw initializationError("annotation runtime returned invalid reference metadata");
  }
  return binding.rawSha256;
}

function isExactDataObject(value: unknown, expected: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Object.prototype) {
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

function callWithAllocation(
  exports: ValidatorExports,
  bytes: Uint8Array,
  call: (allocation: Allocation) => number,
  allocationFailure: AllocationFailure
): string {
  return callWithAllocations(exports, [bytes], ([allocation]) => call(allocation), allocationFailure);
}

function callWithAllocations(
  exports: ValidatorExports,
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
      if (pointer === null) throw runtimeTerminatedError();
      if (pointer === 0) {
        throw allocationFailureError(allocationFailure, bytes.length);
      }
      const memoryBytes = new Uint8Array(exports.memory.buffer);
      if (pointer > memoryBytes.length || bytes.length > memoryBytes.length - pointer) {
        throw runtimeTerminatedError();
      }
      allocations.push({ pointer, length: bytes.length });
      memoryBytes.set(bytes, pointer);
    }
    const rawResultPointer = call(allocations);
    if (rawResultPointer === 0) throw runtimeTerminatedError();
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
      if (allocation.pointer !== 0) exports.cdr3po_dealloc(allocation.pointer, allocation.length);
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

function parseOutput(json: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Cdr3poError({
      code: "RESULT_CONTRACT_VIOLATION",
      operation: "annotation.annotate",
      message: "annotation runtime returned an invalid Annotation Record",
      details: Object.freeze({ path: "record", category: "json" })
    });
  }
  if (isErrorEnvelope(value)) {
    throw errorFromEnvelope(value, runtimeTerminatedError().toJSON());
  }
  return value;
}

function isErrorEnvelope(value: unknown): value is Parameters<typeof errorFromEnvelope>[0] {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.hasOwn(value, "schema") &&
    (value as { readonly schema?: unknown }).schema === "cdr3po.error/1"
  );
}

function isValidatorInitializationError(error: Cdr3poError): boolean {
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
    throw runtimeTerminatedError();
  }
  return pointer;
}

function readCString(memory: WebAssembly.Memory, rawPointer: number): string {
  const pointer = validateResultPointer(memory, rawPointer);
  const bytes = new Uint8Array(memory.buffer);
  let end = pointer;
  while (end < bytes.length && bytes[end] !== 0) end += 1;
  if (end >= bytes.length) throw runtimeTerminatedError();
  try {
    return decoder.decode(bytes.subarray(pointer, end));
  } catch {
    throw runtimeTerminatedError();
  }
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

function profileCode(profile: string): number {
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

function initializationError(message: string): Cdr3poError {
  return new Cdr3poError({
    code: "INITIALIZATION_FAILED",
    operation: "runtime.initialize",
    message,
    details: Object.freeze({})
  });
}

function disposedError(): Cdr3poError {
  return new Cdr3poError({
    code: "ANNOTATOR_DISPOSED",
    operation: "runtime.lifecycle",
    message: "annotator has been disposed",
    details: Object.freeze({})
  });
}

function runtimeTerminatedError(): Cdr3poError {
  return new Cdr3poError({
    code: "RUNTIME_TERMINATED",
    operation: "runtime.lifecycle",
    message: "annotation runtime is not available",
    details: Object.freeze({})
  });
}
