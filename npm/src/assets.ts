import type { ReferencePackId } from "./contracts.js";
import { Cdr3poError } from "./errors.js";

export type AssetId = "wasm" | ReferencePackId;
export type AssetLocation = string | URL;
export type LocateAsset = (asset: AssetId) => AssetLocation | Promise<AssetLocation>;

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

export async function loadAssetBytes(location: URL, asset: AssetId): Promise<Uint8Array> {
  try {
    if (location.protocol === "file:") {
      const { readFile } = await import("node:fs/promises");
      return new Uint8Array(await readFile(location));
    }
    const response = await fetch(location);
    if (!response.ok) throw new Error("not ok");
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    throw assetError(asset, "asset bytes could not be loaded");
  }
}

export function assetError(asset: AssetId, message: string): Cdr3poError {
  return new Cdr3poError({
    code: "ASSET_LOAD_FAILED",
    operation: "asset.load",
    message,
    details: Object.freeze({ asset })
  });
}
