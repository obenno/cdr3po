import type { AssetId, AssetLocation, LocateAsset } from "./contracts.js";
import { ASSET_BYTES_LOAD_MESSAGE, Cdr3poError, isCdr3poError } from "./errors.js";

export type { AssetId, AssetLocation, LocateAsset } from "./contracts.js";

export interface AssetByteLimit {
  readonly policy: "runtime-limits/1";
  readonly resource: "compressed_reference_bytes";
  readonly bytes: number;
}

export function defaultLocateAsset(asset: AssetId): URL {
  switch (asset) {
    case "wasm":
      return new URL("./cdr3po.wasm", import.meta.url);
    case "human-bcr@1":
      return new URL("../../references/human-bcr@1.fa.gz", import.meta.url);
    case "mouse-bcr@1":
      return new URL("../../references/mouse-bcr@1.fa.gz", import.meta.url);
  }
}

export async function resolveAssetLocation(locateAsset: LocateAsset, asset: AssetId): Promise<URL> {
  let value: unknown;
  try {
    value = await locateAsset(asset);
  } catch (error) {
    if (isCdr3poError(error)) throw error;
    throw assetError(asset, "asset location could not be resolved");
  }
  try {
    const urlHref = readUrlLikeHref(value);
    if (urlHref !== null) return new URL(urlHref);
    if (typeof value === "string" && value.trim().length > 0) {
      return new URL(value, import.meta.url);
    }
  } catch {
    throw assetError(asset, "asset location is not a valid URL");
  }
  throw assetError(asset, "asset location is not a valid URL");
}

function readUrlLikeHref(value: unknown): string | null {
  if (value instanceof URL) return value.href;
  if (
    typeof value === "object" &&
    value !== null &&
    Object.prototype.toString.call(value) === "[object URL]"
  ) {
    const href = (value as { readonly href?: unknown }).href;
    if (typeof href === "string") return href;
  }
  return null;
}

export async function loadAssetBytes(
  location: URL,
  asset: AssetId,
  limit?: AssetByteLimit,
  signal?: AbortSignal
): Promise<Uint8Array> {
  try {
    if (signal?.aborted) throw new Error("aborted");
    if (location.protocol === "file:") {
      return await readFileBytes(location, limit, signal);
    }
    const response = signal === undefined ? await fetch(location) : await fetch(location, { signal });
    if (!response.ok) {
      await cancelResponseBody(response);
      throw new Error("not ok");
    }
    return await readResponseBytes(response, limit, signal);
  } catch (error) {
    if (isCdr3poError(error)) throw error;
    throw assetError(asset, ASSET_BYTES_LOAD_MESSAGE);
  }
}

interface NodeFsPromises {
  readFile(path: URL, options?: { readonly signal?: AbortSignal }): Promise<Uint8Array>;
  open(path: URL, flags: "r"): Promise<{
    read(options: {
      buffer: Uint8Array;
      offset: number;
      length: number;
      position: null;
    }): Promise<{ bytesRead: number; buffer: Uint8Array }>;
    close(): Promise<void>;
  }>;
}

async function loadNodeFsPromises(): Promise<NodeFsPromises> {
  const runtime = (
    globalThis as { readonly process?: { readonly versions?: { readonly node?: unknown } } }
  ).process;
  if (typeof runtime?.versions?.node !== "string") {
    throw new Error("file: asset loading is unavailable in browser runtimes");
  }
  const specifier = ["node", "fs/promises"].join(":");
  return (await import(/* @vite-ignore */ /* webpackIgnore: true */ specifier)) as NodeFsPromises;
}

async function readFileBytes(
  location: URL,
  limit: AssetByteLimit | undefined,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (signal?.aborted) throw new Error("aborted");
  if (limit === undefined) {
    const { readFile } = await loadNodeFsPromises();
    if (signal?.aborted) throw new Error("aborted");
    const bytes = await (signal === undefined ? readFile(location) : readFile(location, { signal }));
    if (signal?.aborted) throw new Error("aborted");
    return new Uint8Array(bytes);
  }

  const sentinel = limit.bytes + 1;
  if (!Number.isSafeInteger(sentinel)) throw resourceLimitError(limit, Number.MAX_SAFE_INTEGER);
  const { open } = await loadNodeFsPromises();
  if (signal?.aborted) throw new Error("aborted");
  const file = await open(location, "r");
  let closed = false;
  const closeFile = (): Promise<void> => {
    if (closed) return Promise.resolve();
    closed = true;
    return file.close();
  };
  let rejectOnAbort: ((reason: Error) => void) | undefined;
  const onAbort = (): void => {
    void closeFile().catch(() => {});
    rejectOnAbort?.(new Error("aborted"));
  };
  const abortPromise =
    signal === undefined
      ? undefined
      : new Promise<never>((_, reject) => {
          rejectOnAbort = reject;
        });
  abortPromise?.catch(() => {});
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) throw new Error("aborted");
    const bytes = new Uint8Array(sentinel);
    let offset = 0;
    while (offset < sentinel) {
      if (signal?.aborted) throw new Error("aborted");
      const readPromise = file.read({
        buffer: bytes,
        offset,
        length: sentinel - offset,
        position: null
      });
      if (abortPromise !== undefined) readPromise.catch(() => {});
      const { bytesRead } = await (abortPromise === undefined
        ? readPromise
        : Promise.race([readPromise, abortPromise]));
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (signal?.aborted) throw new Error("aborted");
    enforceAssetLimit(limit, offset);
    return bytes.slice(0, offset);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await closeFile();
  }
}

async function readResponseBytes(
  response: Response,
  limit: AssetByteLimit | undefined,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (signal?.aborted) {
    await cancelResponseBody(response);
    throw new Error("aborted");
  }
  if (limit === undefined) {
    const buffer = await response.arrayBuffer();
    if (signal?.aborted) throw new Error("aborted");
    return new Uint8Array(buffer);
  }

  const contentEncoding = response.headers.get("content-encoding");
  const isIdentityEncoding =
    contentEncoding === null || contentEncoding.trim().toLowerCase() === "identity";
  const contentLength = response.headers.get("content-length");
  if (isIdentityEncoding && contentLength !== null) {
    const trimmed = contentLength.trim();
    if (/^\d+$/.test(trimmed)) {
      const normalized = trimmed.replace(/^0+/, "") || "0";
      const exceedsMaxSafe = normalized.length > 16;
      if (exceedsMaxSafe || BigInt(normalized) > BigInt(limit.bytes)) {
        await cancelResponseBody(response);
        const parsed = exceedsMaxSafe ? Number.MAX_SAFE_INTEGER : Number(normalized);
        const actual = Number.isSafeInteger(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
        throw resourceLimitError(limit, actual);
      }
    }
  }
  if (response.body === null) return new Uint8Array(0);

  const reader = response.body.getReader();
  const onAbort = (): void => {
    void reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) throw new Error("aborted");
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength === 0) continue;
      total += value.byteLength;
      enforceAssetLimit(limit, total);
      chunks.push(value.slice());
    }
    if (signal?.aborted) throw new Error("aborted");
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch (error) {
    try {
      await reader.cancel(error);
    } catch {
      // Best-effort cancellation; the load or resource-limit error remains authoritative.
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel?.();
  } catch {
    // Best-effort cancellation; the load or resource-limit error remains authoritative.
  }
}

function enforceAssetLimit(limit: AssetByteLimit, actual: number): void {
  if (actual <= limit.bytes) return;
  throw resourceLimitError(limit, actual);
}

function resourceLimitError(limit: AssetByteLimit, actual: number): Cdr3poError {
  return new Cdr3poError({
    code: "RESOURCE_LIMIT_EXCEEDED",
    operation: "reference.load",
    message: "runtime resource limit exceeded",
    details: Object.freeze({
      policy: limit.policy,
      resource: limit.resource,
      actual,
      limit: limit.bytes
    })
  });
}

export function assetError(asset: AssetId, message: string): Cdr3poError {
  return new Cdr3poError({
    code: "ASSET_LOAD_FAILED",
    operation: "asset.load",
    message,
    details: Object.freeze({ asset })
  });
}

const arrayBufferByteLength = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  "byteLength"
)?.get;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, "buffer")?.get;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")?.get;
const typedArrayByteOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteOffset")?.get;
const typedArrayAt = Object.getOwnPropertyDescriptor(typedArrayPrototype, "at")?.value as
  | ((index: number) => unknown)
  | undefined;
const dataViewBuffer = Object.getOwnPropertyDescriptor(DataView.prototype, "buffer")?.get;
const dataViewByteLength = Object.getOwnPropertyDescriptor(DataView.prototype, "byteLength")?.get;
const dataViewByteOffset = Object.getOwnPropertyDescriptor(DataView.prototype, "byteOffset")?.get;

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  if (typeof value !== "object" || value === null || arrayBufferByteLength === undefined) {
    return false;
  }
  try {
    arrayBufferByteLength.call(value);
    return true;
  } catch {
    return false;
  }
}

export function isBufferSource(value: unknown): value is ArrayBuffer | ArrayBufferView {
  return isArrayBuffer(value) || ArrayBuffer.isView(value);
}

function readArrayBufferView(view: ArrayBufferView): {
  readonly buffer: ArrayBufferLike;
  readonly byteOffset: number;
  readonly byteLength: number;
} {
  try {
    return {
      buffer: dataViewBuffer!.call(view) as ArrayBufferLike,
      byteOffset: dataViewByteOffset!.call(view) as number,
      byteLength: dataViewByteLength!.call(view) as number
    };
  } catch {
    const buffer = typedArrayBuffer!.call(view) as ArrayBufferLike;
    typedArrayAt!.call(view, 0);
    return {
      buffer,
      byteOffset: typedArrayByteOffset!.call(view) as number,
      byteLength: typedArrayByteLength!.call(view) as number
    };
  }
}

export function assertAttachedBufferSource(source: ArrayBuffer | ArrayBufferView): void {
  if (isArrayBuffer(source)) {
    new Uint8Array(source, 0, 0);
    return;
  }
  const view = readArrayBufferView(source);
  if (isArrayBuffer(view.buffer)) {
    new Uint8Array(view.buffer, 0, 0);
  }
}

export function copyBufferSource(
  source: ArrayBuffer | ArrayBufferView,
  resource: string,
  limit: number,
  detachedError: () => Cdr3poError
): Uint8Array<ArrayBuffer> {
  try {
    let buffer: ArrayBufferLike;
    let offset: number;
    let length: number;
    if (isArrayBuffer(source)) {
      buffer = source;
      offset = 0;
      length = arrayBufferByteLength!.call(source) as number;
      new Uint8Array(source, 0, 0);
    } else {
      const view = readArrayBufferView(source);
      buffer = view.buffer;
      offset = view.byteOffset;
      length = view.byteLength;
      if (isArrayBuffer(buffer)) {
        new Uint8Array(buffer, 0, 0);
      }
    }
    if (length > limit) {
      throw referenceLimitError(resource, length, limit);
    }
    const copy = new Uint8Array(length);
    copy.set(new Uint8Array(buffer, offset, length));
    if (copy.byteLength > limit) {
      throw referenceLimitError(resource, copy.byteLength, limit);
    }
    return copy;
  } catch (error) {
    if (isCdr3poError(error)) throw error;
    throw detachedError();
  }
}

function referenceLimitError(resource: string, actual: number, limit: number): Cdr3poError {
  return new Cdr3poError({
    code: "RESOURCE_LIMIT_EXCEEDED",
    operation: "reference.load",
    message: "runtime resource limit exceeded",
    details: Object.freeze({
      policy: "runtime-limits/1",
      resource,
      actual,
      limit
    })
  });
}
