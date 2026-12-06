---
title: Direct Annotator (JS/WASM)
description: Asynchronous WASM initialization, synchronous singleton annotation, asset resolution, and disposal via @obenno/cdr3po/direct.
---

`@obenno/cdr3po/direct` creates an in-process annotator backed by a single retained Rust/WASM `AnnotationRuntime`.

- **Initialization:** Asynchronous (`Promise<DirectAnnotator>`).
- **Annotation:** **Synchronous** after initialization (`annotate()` returns `AnnotationRecord` immediately).
- **Disposal:** Synchronous and idempotent (`dispose()`).
- **Best for:** Node.js `>= 22`, Bun `>= 1.4`, CLI tools, server workers, or small browser workloads where blocking the current thread is acceptable. For interactive browser UIs, use [`@obenno/cdr3po/worker`](/cdr3po/guides/worker-annotator/).

## API Surface

```ts
import {
  createDirectAnnotator,
  type AssetId,
  type AssetLocation,
  type CreateDirectAnnotatorOptions,
  type CustomReferenceSource,
  type DirectAnnotator,
  type DirectReferenceSource,
  type LocateAsset,
  type ProfileReferenceSource,
  type ReferenceEncoding,
} from "@obenno/cdr3po/direct";
```

### Options

```ts
type AssetId = "wasm" | "human-bcr@1" | "mouse-bcr@1";
type AssetLocation = string | URL;
type LocateAsset = (asset: AssetId) => AssetLocation | Promise<AssetLocation>;

type DirectReferenceSource =
  | { readonly kind: "profile"; readonly profile: "human-bcr" | "mouse-bcr" }
  | {
      readonly kind: "custom";
      readonly bytes: ArrayBuffer | ArrayBufferView;
      readonly encoding?: "fasta" | "gzip"; // defaults to "fasta"
    };

interface CreateDirectAnnotatorOptions {
  readonly reference: DirectReferenceSource;
  readonly locateAsset?: LocateAsset;
}
```

> Note: TypeScript declarations use ES2022 `ArrayBuffer | ArrayBufferView` rather than DOM `BufferSource`, keeping `@obenno/cdr3po` strictly compatible with non-DOM Node.js and Bun `tsconfig` targets.

## Initializing with Built-in Profiles

```ts
import { createDirectAnnotator } from "@obenno/cdr3po/direct";

const annotator = await createDirectAnnotator({
  reference: { kind: "profile", profile: "mouse-bcr" },
});
```

By default, `locateAsset` resolves:

- `"wasm"` → `./cdr3po.wasm` (relative to `npm/dist/assets.js`)
- `"human-bcr@1"` → `../../references/human-bcr@1.fa.gz`
- `"mouse-bcr@1"` → `../../references/mouse-bcr@1.fa.gz`

Under Node.js and Bun, `file:` URLs are read bounded from disk via `node:fs/promises`; HTTP(S) URLs use `fetch()` with streaming byte-ceiling enforcement (never trusting `Content-Length`).

## Initializing with a Custom Reference

Custom references accept strict combined V/D/J/C FASTA (`encoding: "fasta"`, default) or gzip-compressed FASTA (`encoding: "gzip"`):

```ts
const bytes = new TextEncoder().encode(combinedFastaString);

const annotator = await createDirectAnnotator({
  reference: {
    kind: "custom",
    bytes,
    encoding: "fasta",
  },
});
```

Custom references pass the same Rust strict FASTA validation (`strict-custom-reference-fasta/1`) and `runtime-limits/2` ceilings, and always produce `qualification.status = "unqualified"` with `reason = "CUSTOM_REFERENCE"`.

## Custom Asset Relocation (`locateAsset`)

Supply `locateAsset` when hosting `cdr3po.wasm` or reference packs at custom static URLs:

```ts
const annotator = await createDirectAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
  locateAsset: (asset) => {
    if (asset === "wasm") return new URL("/static/cdr3po/cdr3po.wasm", window.location.origin);
    return new URL(`/static/cdr3po/references/${asset}.fa.gz`, window.location.origin);
  },
});
```

- A `URL` instance is used exactly as supplied.
- A relative string resolves against the package's `assets.js` module URL (so prefer `new URL(..., import.meta.url)` or absolute `https://` URLs in application code).

## Annotating Sequences

`annotate()` accepts either an `AnnotationRequest` object or a bare sequence string (shorthand for `{ sequence, scope: { kind: "unspecified" } }`):

```ts
// Qualified call (known organism + locus matching the loaded profile)
const qualified = annotator.annotate({
  sequence: querySequence,
  scope: { kind: "known", organism: "human", locus: "IGH" },
});

// Unspecified scope shorthand -> qualification.reason === "SCOPE_UNVERIFIED"
const unverified = annotator.annotate(querySequence);
```

### Transport & Validation Guarantees

1. **Pre-allocation UTF-8 guard:** Raw UTF-8 byte length is checked against `RUNTIME_LIMITS.queryTransportBytes` (`32,768` B) before WASM memory allocation.
2. **Rust-owned preparation:** Rust strips ECMAScript whitespace, normalizes under `iupac-query-preparation/1`, rejects empty queries (`QUERY_REQUIRED`), and enforces the `8,192`-byte prepared limit (`RESOURCE_LIMIT_EXCEEDED`).
3. **Double contract check:** Every returned record is checked by both the JS deep validator and the Rust/WASM `cdr3po_validate_annotation_record_json` verifier against the initialization contract, prepared-query binding, and scope.

## Disposal & Terminal Errors

```ts
annotator.dispose(); // synchronous, idempotent
```

- Calling `annotate()` after `dispose()` throws `Cdr3poError` with `code: "ANNOTATOR_DISPOSED"`.
- If the WASM instance traps unexpectedly or hits `RUNTIME_TERMINATED` or `RESULT_CONTRACT_VIOLATION`, the annotator enters a **permanently terminated** state; all future `annotate()` calls throw `RUNTIME_TERMINATED` until a new annotator is created.
- Branch on `isCdr3poError(err)` and `err.code` — never parse `err.message`. See [Contracts, Limits & Errors](/cdr3po/reference/contracts-and-limits/).
