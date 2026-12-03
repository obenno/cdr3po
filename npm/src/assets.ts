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
  let value: AssetLocation;
  try {
    value = await locateAsset(asset);
  } catch {
    throw assetError(asset, "asset location could not be resolved");
  }
  try {
    return value instanceof URL ? new URL(value.href) : new URL(value, import.meta.url);
  } catch {
    throw assetError(asset, "asset location is not a valid URL");
  }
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
    if (!response.ok) throw new Error("not ok");
    return await readResponseBytes(response, limit);
  } catch (error) {
    if (isCdr3poError(error)) throw error;
    throw assetError(asset, ASSET_BYTES_LOAD_MESSAGE);
  }
}

async function readFileBytes(
  location: URL,
  limit: AssetByteLimit | undefined
): Promise<Uint8Array> {
  if (limit === undefined) {
    const { readFile } = await import("node:fs/promises");
    return new Uint8Array(await readFile(location));
  }

  const sentinel = limit.bytes + 1;
  if (!Number.isSafeInteger(sentinel)) throw resourceLimitError(limit, Number.MAX_SAFE_INTEGER);
  const { open } = await import("node:fs/promises");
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
    if (Number.isSafeInteger(parsed)) enforceAssetLimit(limit, parsed);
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
