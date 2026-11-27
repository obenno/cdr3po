import type {
  AnnotationRecord,
  AnnotationRequest,
  Organism,
  ProfileId,
  QueryScopeEvidence,
  ReceptorLocus
} from "./contracts.js";
import {
  defaultLocateAsset,
  loadAssetBytes,
  resolveAssetLocation,
  type AssetId,
  type AssetLocation,
  type LocateAsset
} from "./assets.js";
import { Cdr3poError, errorFromEnvelope, isCdr3poError } from "./errors.js";
import { RUNTIME_LIMITS, manifestEntryForProfile, profileDescriptor } from "./metadata.js";

export type { AssetId, AssetLocation, LocateAsset } from "./assets.js";
export type ReferenceEncoding = "fasta" | "gzip";

export interface CustomReferenceSource {
  readonly kind: "custom";
  readonly bytes: BufferSource;
  readonly encoding?: ReferenceEncoding;
}

export interface ProfileReferenceSource {
  readonly kind: "profile";
  readonly profile: ProfileId;
}

export type DirectReferenceSource = CustomReferenceSource | ProfileReferenceSource;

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
  readonly cdr3po_runtime_annotate_json: (
    handle: number,
    queryPointer: number,
    queryLength: number,
    organism: number,
    locus: number
  ) => number;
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

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export async function createDirectAnnotator(
  options: CreateDirectAnnotatorOptions
): Promise<DirectAnnotator> {
  if (typeof options !== "object" || options === null || !("reference" in options)) {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is required");
  }

  validateReferenceSource(options.reference);
  const locateAsset = options.locateAsset ?? defaultLocateAsset;
  const wasmLocation = await resolveAssetLocation(locateAsset, "wasm");
  const wasmBytes = await loadAssetBytes(wasmLocation, "wasm");

  let exports: RuntimeExports;
  try {
    const instantiated = (await WebAssembly.instantiate(
      wasmBytes,
      {}
    )) as unknown as WebAssembly.WebAssemblyInstantiatedSource | WebAssembly.Instance;
    const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
    exports = requireRuntimeExports(instance.exports);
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
  try {
    handle = await createRuntime(exports, options.reference, locateAsset);
  } catch (error) {
    terminateRuntimeInstance(exports);
    if (isCdr3poError(error) && error.code !== "RUNTIME_TERMINATED") throw error;
    throw lifecycleError("INITIALIZATION_FAILED", "annotation runtime could not be initialized");
  }

  let state: "ready" | "terminated" | "disposed" = "ready";

  return Object.freeze({
    annotate(request: AnnotationRequest | string): AnnotationRecord {
      if (state === "disposed") throw disposedError();
      if (state === "terminated") throw runtimeTerminatedError();
      const normalized = normalizeRequest(request);
      enforceRawQueryTransportLimit(normalized.sequence);
      enforcePreparedQueryLimit(normalized.sequence);
      const query = encoder.encode(normalized.sequence);
      const scope = encodeScope(normalized.scope);
      try {
        const output = callWithAllocation(
          exports,
          query,
          (queryAllocation) =>
            exports.cdr3po_runtime_annotate_json(
              handle,
              queryAllocation.pointer,
              queryAllocation.length,
              scope.organism,
              scope.locus
            ),
          annotationAllocationFailure
        );
        return decodeRecord(output);
      } catch (error) {
        if (isCdr3poError(error)) {
          if (error.code !== "RUNTIME_TERMINATED") throw error;
          state = "terminated";
          handle = 0;
          terminateRuntimeInstance(exports);
          throw error;
        }
        state = "terminated";
        handle = 0;
        terminateRuntimeInstance(exports);
        throw runtimeTerminatedError();
      }
    },
    dispose(): void {
      if (state === "disposed") return;
      const liveHandle = handle;
      const wasReady = state === "ready";
      state = "disposed";
      handle = 0;
      if (wasReady && liveHandle !== 0) {
        try {
          exports.cdr3po_runtime_dispose(liveHandle);
        } catch {
          terminateRuntimeInstance(exports);
        }
      }
    }
  });
}

async function createRuntime(
  exports: RuntimeExports,
  reference: DirectReferenceSource,
  locateAsset: LocateAsset
): Promise<number> {
  if (reference.kind === "custom") {
    const encoding = reference.encoding ?? "fasta";
    const encodingWire = referenceEncodingCode(encoding);
    const resource =
      encoding === "gzip" ? "compressed_reference_bytes" : "decompressed_reference_bytes";
    const limit =
      encoding === "gzip"
        ? RUNTIME_LIMITS.compressedReferenceBytes
        : RUNTIME_LIMITS.decompressedReferenceBytes;
    const bytes = copyBufferSource(reference.bytes, resource, limit);
    const output = callWithAllocation(
      exports,
      bytes,
      (allocation) =>
        exports.cdr3po_runtime_create_custom(
          allocation.pointer,
          allocation.length,
          encodingWire
        ),
      initializationAllocationFailure
    );
    return decodeHandle(output);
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
      policy: "runtime-limits/1",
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
    return decodeHandle(output);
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
    details: Object.freeze({ field: "encoding", value: encoding })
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
    details: Object.freeze({ field: "profile", value: profile })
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
    "cdr3po_runtime_annotate_json",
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
  let callInvoked = false;
  try {
    for (const bytes of values) {
      const pointer = bytes.length === 0 ? 0 : exports.cdr3po_alloc(bytes.length);
      if (pointer === 0) {
        if (bytes.length !== 0) {
          throw allocationFailureError(allocationFailure, bytes.length);
        }
      }
      const allocation = { pointer, length: bytes.length };
      allocations.push(allocation);
      // memory.grow can occur in cdr3po_alloc; always acquire the view after the call.
      if (bytes.length !== 0) {
        new Uint8Array(exports.memory.buffer, pointer, bytes.length).set(bytes);
      }
    }
    callInvoked = true;
    resultPointer = call(allocations);
    if (resultPointer === 0) {
      throw new Cdr3poError({
        code: "RUNTIME_TERMINATED",
        operation: "runtime.lifecycle",
        message: "WebAssembly runtime returned no result",
        details: Object.freeze({})
      });
    }
    // The call can grow memory; do not retain an earlier buffer/view.
    output = readCString(exports.memory, resultPointer);
  } catch (error) {
    failed = true;
    failure = error;
  }

  let cleanupFailed = false;
  let cleanupFailure: unknown;
  if (resultPointer !== 0) {
    try {
      exports.cdr3po_free_string(resultPointer);
    } catch (error) {
      cleanupFailed = true;
      cleanupFailure = error;
    }
  }
  for (const allocation of allocations.reverse()) {
    try {
      if (allocation.pointer !== 0) {
        exports.cdr3po_dealloc(allocation.pointer, allocation.length);
      }
    } catch (error) {
      if (!cleanupFailed) {
        cleanupFailed = true;
        cleanupFailure = error;
      }
    }
  }
  if (failed) throw failure;
  if (cleanupFailed) {
    if (callInvoked) throw runtimeTerminatedError();
    if (isCdr3poError(cleanupFailure)) throw cleanupFailure;
    throw allocationFailureError(allocationFailure, 0);
  }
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

function readCString(memory: WebAssembly.Memory, pointer: number): string {
  const bytes = new Uint8Array(memory.buffer);
  let end = pointer;
  while (end < bytes.length && bytes[end] !== 0) end += 1;
  if (end === bytes.length) {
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

function decodeHandle(json: string): number {
  const value = parseOutput(json, {
    code: "INITIALIZATION_FAILED",
    operation: "runtime.initialize",
    message: "annotation runtime initialization failed",
    details: Object.freeze({})
  });
  if (
    typeof value !== "object" ||
    value === null ||
    !("schema" in value) ||
    value.schema !== "cdr3po.runtime-handle/1" ||
    !("handle" in value) ||
    typeof value.handle !== "number" ||
    !Number.isSafeInteger(value.handle) ||
    value.handle <= 0
  ) {
    throw lifecycleError("INITIALIZATION_FAILED", "annotation runtime returned an invalid handle");
  }
  return value.handle;
}

function decodeRecord(json: string): AnnotationRecord {
  const value = parseOutput(json, {
    code: "ANNOTATION_FAILED",
    operation: "annotation.annotate",
    message: "annotation failed",
    details: Object.freeze({})
  });
  if (
    typeof value !== "object" ||
    value === null ||
    !("schema" in value) ||
    value.schema !== "cdr3po.annotation/2"
  ) {
    throw new Cdr3poError({
      code: "RESULT_CONTRACT_VIOLATION",
      operation: "annotation.annotate",
      message: "annotation runtime returned an unsupported result envelope",
      details: Object.freeze({ field: "schema" })
    });
  }
  return value as unknown as AnnotationRecord;
}

function parseOutput(
  json: string,
  fallback: ConstructorParameters<typeof Cdr3poError>[0]
): unknown {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Cdr3poError({
      code: "RUNTIME_TERMINATED",
      operation: "runtime.lifecycle",
      message: "WebAssembly runtime returned malformed JSON",
      details: Object.freeze({})
    });
  }
  if (typeof value === "object" && value !== null && "schema" in value && value.schema === "cdr3po.error/1") {
    throw errorFromEnvelope(value, fallback);
  }
  return value;
}

function normalizeRequest(request: AnnotationRequest | string): Required<AnnotationRequest> {
  if (typeof request === "string") {
    return { sequence: request, scope: { kind: "unspecified" } };
  }
  if (typeof request !== "object" || request === null || typeof request.sequence !== "string") {
    throw new Cdr3poError({
      code: "QUERY_INVALID",
      operation: "annotation.annotate",
      message: "annotation request must contain a string sequence",
      details: Object.freeze({ field: "sequence" })
    });
  }
  return { sequence: request.sequence, scope: request.scope ?? { kind: "unspecified" } };
}

function encodeScope(scope: QueryScopeEvidence): { readonly organism: number; readonly locus: number } {
  if (scope.kind === "unspecified") return { organism: 0, locus: 0 };
  return {
    organism: organismCode(scope.organism),
    locus: locusCode(scope.locus)
  };
}

function organismCode(organism: Organism): number {
  if (organism === "human") return 1;
  if (organism === "mouse") return 2;
  throw new Cdr3poError({
    code: "QUERY_INVALID",
    operation: "annotation.annotate",
    message: "query scope organism is unsupported",
    details: Object.freeze({ field: "scope.organism", value: organism })
  });
}

function locusCode(locus: ReceptorLocus): number {
  const codes: Readonly<Record<ReceptorLocus, number>> = {
    IGH: 1,
    IGK: 2,
    IGL: 3,
    TRA: 4,
    TRB: 5,
    TRD: 6,
    TRG: 7
  };
  const code = codes[locus];
  if (code !== undefined) return code;
  throw new Cdr3poError({
    code: "QUERY_INVALID",
    operation: "annotation.annotate",
    message: "query scope locus is unsupported",
    details: Object.freeze({ field: "scope.locus", value: locus })
  });
}

function copyBufferSource(source: BufferSource, resource: string, limit: number): Uint8Array {
  try {
    const length = source.byteLength;
    enforceResourceLimit(resource, length, limit, "reference.load");
    if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0));
    const copy = new Uint8Array(source.byteLength);
    copy.set(new Uint8Array(source.buffer, source.byteOffset, source.byteLength));
    return copy;
  } catch (error) {
    if (isCdr3poError(error)) throw error;
    throw referenceBytesError("custom reference bytes must be attached");
  }
}

function validateReferenceSource(reference: unknown): asserts reference is DirectReferenceSource {
  if (typeof reference !== "object" || reference === null || !("kind" in reference)) {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is invalid");
  }
  if (reference.kind === "profile") {
    const profile = "profile" in reference ? reference.profile : undefined;
    if (profileDescriptor(profile as ProfileId) === undefined) throw profileUnsupportedError(profile);
    return;
  }
  if (reference.kind !== "custom") {
    throw lifecycleError("INITIALIZATION_FAILED", "direct annotator reference configuration is invalid");
  }
  if (!("bytes" in reference) || !isBufferSource(reference.bytes)) {
    throw referenceBytesError("custom reference bytes must be a BufferSource");
  }
  try {
    if (reference.bytes instanceof ArrayBuffer) reference.bytes.slice(0, 0);
    else reference.bytes.buffer.slice(0, 0);
  } catch {
    throw referenceBytesError("custom reference bytes must be attached");
  }
  const encoding =
    "encoding" in reference && reference.encoding !== undefined
      ? (reference.encoding as ReferenceEncoding)
      : "fasta";
  referenceEncodingCode(encoding);
  const resource =
    encoding === "gzip" ? "compressed_reference_bytes" : "decompressed_reference_bytes";
  const limit =
    encoding === "gzip"
      ? RUNTIME_LIMITS.compressedReferenceBytes
      : RUNTIME_LIMITS.decompressedReferenceBytes;
  enforceResourceLimit(resource, reference.bytes.byteLength, limit, "reference.load");
  if ("encoding" in reference && reference.encoding !== undefined) {
    referenceEncodingCode(reference.encoding as ReferenceEncoding);
  }
}

function isBufferSource(value: unknown): value is BufferSource {
  return value instanceof ArrayBuffer || ArrayBuffer.isView(value);
}

function referenceBytesError(message: string): Cdr3poError {
  return new Cdr3poError({
    code: "INITIALIZATION_FAILED",
    operation: "runtime.initialize",
    message,
    details: Object.freeze({ field: "reference.bytes" })
  });
}

function enforceResourceLimit(
  resource: string,
  actual: number,
  limit: number,
  operation: "reference.load" | "annotation.annotate"
): void {
  if (actual <= limit) return;
  throw new Cdr3poError({
    code: "RESOURCE_LIMIT_EXCEEDED",
    operation,
    message: "runtime resource limit exceeded",
    details: Object.freeze({
      policy: "runtime-limits/1",
      resource,
      actual,
      limit
    })
  });
}

function enforcePreparedQueryLimit(sequence: string): void {
  let preparedBytes = 0;
  for (const character of sequence) {
    if (isEcmascriptWhitespace(character)) continue;
    preparedBytes += 1;
    enforceResourceLimit(
      "query_bytes",
      preparedBytes,
      RUNTIME_LIMITS.queryBytes,
      "annotation.annotate"
    );
  }
}

function enforceRawQueryTransportLimit(sequence: string): void {
  let transportBytes = 0;
  for (const character of sequence) {
    transportBytes += utf8ByteLength(character);
    enforceResourceLimit(
      "query_transport_bytes",
      transportBytes,
      RUNTIME_LIMITS.queryTransportBytes,
      "annotation.annotate"
    );
  }
}

function utf8ByteLength(character: string): number {
  const codePoint = character.codePointAt(0);
  if (codePoint === undefined || codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

function isEcmascriptWhitespace(character: string): boolean {
  const codePoint = character.codePointAt(0);
  return (
    codePoint === 0x0009 ||
    codePoint === 0x000a ||
    codePoint === 0x000b ||
    codePoint === 0x000c ||
    codePoint === 0x000d ||
    codePoint === 0x0020 ||
    codePoint === 0x00a0 ||
    codePoint === 0x1680 ||
    (codePoint !== undefined && codePoint >= 0x2000 && codePoint <= 0x200a) ||
    codePoint === 0x2028 ||
    codePoint === 0x2029 ||
    codePoint === 0x202f ||
    codePoint === 0x205f ||
    codePoint === 0x3000 ||
    codePoint === 0xfeff
  );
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
