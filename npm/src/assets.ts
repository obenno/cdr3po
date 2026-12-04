import type { ReferencePackId } from "./contracts.js";
import { ASSET_BYTES_LOAD_MESSAGE, Cdr3poError, isCdr3poError } from "./errors.js";

export type AssetId = "wasm" | ReferencePackId;
export type AssetLocation = string | URL;
export type LocateAsset = (asset: AssetId) => AssetLocation | Promise<AssetLocation>;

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
    if (isUrlLike(value)) return new URL(value.href);
    if (typeof value === "string" && value.trim().length > 0) {
      return new URL(value, import.meta.url);
    }
  } catch {
    throw assetError(asset, "asset location is not a valid URL");
  }
  throw assetError(asset, "asset location is not a valid URL");
}

function isUrlLike(value: unknown): value is URL {
  if (value instanceof URL) return true;
  return typeof value === "object" &&
    value !== null &&
    Object.prototype.toString.call(value) === "[object URL]" &&
    typeof (value as { readonly href?: unknown }).href === "string";
}

export async function loadAssetBytes(
  location: URL,
  asset: AssetId,
  limit?: AssetByteLimit
): Promise<Uint8Array> {
  try {
    if (location.protocol === "file:") {
      return await readFileBytes(location, limit);
    }
    const response = await fetch(location);
    if (!response.ok) {
      await cancelResponseBody(response);
      throw new Error("not ok");
    }
    return await readResponseBytes(response, limit);
  } catch (error) {
    if (isCdr3poError(error)) throw error;
    throw assetError(asset, ASSET_BYTES_LOAD_MESSAGE);
  }
}

interface NodeFsPromises {
  readFile(path: URL): Promise<Uint8Array>;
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
  limit: AssetByteLimit | undefined
): Promise<Uint8Array> {
  if (limit === undefined) {
    const { readFile } = await loadNodeFsPromises();
    return new Uint8Array(await readFile(location));
  }

  const sentinel = limit.bytes + 1;
  if (!Number.isSafeInteger(sentinel)) throw resourceLimitError(limit, Number.MAX_SAFE_INTEGER);
  const { open } = await loadNodeFsPromises();
  const file = await open(location, "r");
  try {
    const bytes = new Uint8Array(sentinel);
    let offset = 0;
    while (offset < sentinel) {
      const { bytesRead } = await file.read({
        buffer: bytes,
        offset,
        length: sentinel - offset,
        position: null
      });
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    enforceAssetLimit(limit, offset);
    return bytes.slice(0, offset);
  } finally {
    await file.close();
  }
}

async function readResponseBytes(
  response: Response,
  limit: AssetByteLimit | undefined
): Promise<Uint8Array> {
  if (limit === undefined) return new Uint8Array(await response.arrayBuffer());

  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (Number.isSafeInteger(parsed) && parsed > limit.bytes) {
      await cancelResponseBody(response);
      enforceAssetLimit(limit, parsed);
    }
  }
  if (response.body === null) return new Uint8Array(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength === 0) continue;
      total += value.byteLength;
      enforceAssetLimit(limit, total);
      chunks.push(value.slice());
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch (error) {
    if (isCdr3poError(error)) {
      try {
        await reader.cancel(error);
      } catch {
        // The typed resource failure remains authoritative.
      }
    }
    throw error;
  } finally {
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
