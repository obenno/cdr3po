# Direct Annotator

`@axonflux/cdr3po-wasm/direct` is the in-process WebAssembly adapter for singleton V(D)J
annotation. Its factory is asynchronous; after successful initialization,
`annotate()` is synchronous and reuses one Rust-owned Annotation Runtime.

This package is for research use only and is not validated for clinical diagnosis or treatment.

## Install and import

Starting in 1.4.0, all six npm packages publish under the `@axonflux` scope:
install `@axonflux/cdr3po-wasm` for the JavaScript/TypeScript SDK and
`@axonflux/cdr3po` for the native CLI launcher (previously `@obenno/cdr3po-wasm`
and `@obenno/cdr3po` in 1.3.0; `@obenno/cdr3po@1.2.0` for pre-split SDK imports).

With Node.js ≥22, run `npm install --save-exact @axonflux/cdr3po-wasm@1.4.0`.
For Bun ≥1.4, use
`bun add --exact @axonflux/cdr3po-wasm@1.4.0`. The SDK is ESM-only. Importing
the root loads no WebAssembly, references, network resources or workers.

All closed metadata exported from the root is recursively frozen at runtime,
including nested profile, corpus, reference, limit, compared-field, and error-
code values. Its TypeScript declarations are readonly as well, so one importer
cannot mutate package semantics observed by another importer or by error
validation.

```js
import {
  COMPATIBILITY_PROFILES,
  REFERENCE_PACKS,
  Cdr3poError,
  isCdr3poError,
} from "@axonflux/cdr3po-wasm";
import { createDirectAnnotator } from "@axonflux/cdr3po-wasm/direct";
```

The `/direct` entry point also exports the error helpers and core request
and result types, as it did in the 1.2.0 SDK. Version 1.1.0 requires the
root error exports.

## Built-in exact profiles

The SDK contains `human-bcr@1` and `mouse-bcr@1`.
Select them by profile; Rust performs the Reference Pack integrity and profile
checks before the factory resolves:

```js
const annotator = await createDirectAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
});

try {
  const sequence = "CAGGTGCAGCTGGTGGAGTCTGGG";
  const record = annotator.annotate(sequence);
  console.log(record.result.vCall?.id, record.provenance.reference.packId); // IGHV3-11*01 human-bcr@1
} finally {
  annotator.dispose();
}
```

Both built-in profiles use `cdr3po.compatibility-profile/2` revision 5 and
`runtime-limits/2`. `cdr3po.annotation-provenance/2` records the software,
policies, profile, TRUST4 baseline, and reference identity. Qualification
tests the release against saved TRUST4 output. You assess sequence quality,
select the reference and interpret the result.

## Custom references

Supply authorized FASTA or gzip bytes when a built-in profile is not
appropriate. This browser example assumes your server provides a combined
FASTA at `/authorized-reference.fa`:

```js
const referenceBytes = await fetch("/authorized-reference.fa").then((response) => {
  if (!response.ok) throw new Error("reference fetch failed");
  return response.arrayBuffer();
});

const annotator = await createDirectAnnotator({
  reference: {
    kind: "custom",
    bytes: referenceBytes,
    encoding: "fasta",
  },
});

try {
  const record = annotator.annotate({ sequence: "ATGC" });
  console.log(record.result, record.provenance);
} finally {
  annotator.dispose();
}
```

For a custom FASTA, `provenance.reference.kind` is `"custom"` and
`provenance.reference.rawSha256` identifies the uncompressed bytes.
`provenance.reference.packId`, `provenance.compatibilityProfile` and
`provenance.trust4Baseline` are `null`. The `algorithm` field still identifies
the source baseline used by the port.

## Lifecycle

- `createDirectAnnotator()` resolves assets, instantiates WebAssembly, transfers
  reference bytes, and creates one retained Rust runtime before resolving.
- Malformed or detached custom-reference `BufferSource` values fail before asset
  resolution with typed `INITIALIZATION_FAILED` details for `reference.bytes`.
- `annotate(request | sequence)` is synchronous after creation. It performs no
  filesystem or network I/O and returns one checked `cdr3po.annotation/3`
  record.
- Before returning a record, the adapter applies one shared deep validator to
  the Rust-produced result and provenance. It requires exact nested fields and
  types, one-based bounded coordinates, canonical two-decimal AIRR identities
  from `0.00` through `100.00`,
  request/result correlation, initialized reference/profile identity, and the
  closed warning policy. It then asks the same Rust/WASM core to revalidate the
  record against the initialization contract and prepared query. Keep the SDK
  modules and WASM together: both must use the private
  `cdr3po.runtime-validation/4` protocol.
- The adapter computes the complete raw UTF-8 query length and rejects values
  above 32,768 bytes before WASM allocation. It does not remove whitespace or
  enforce the 8,192-byte prepared-query ceiling; the Rust Annotation Runtime is
  the sole owner of Query Preparation Policy and reports prepared-query errors.
- The runtime's `iupac-query-preparation/1` policy removes exact ECMAScript
  whitespace, preserves uppercase `ACGTRYSWKMBDHVN`, and maps each other
  non-whitespace Unicode scalar to one `N`. Preserved ambiguity symbols follow
  pinned TRUST4 behavior and are not general IUPAC wildcards.
- `dispose()` is synchronous and idempotent.
- Calling `annotate()` after disposal throws `Cdr3poError` with code
  `ANNOTATOR_DISPOSED` without touching WebAssembly memory.
- A failed factory exposes no partial annotator and releases temporary
  allocations/results.
- An unexpected WASM exception or `RUNTIME_TERMINATED` result permanently
  terminates that annotator. The adapter performs best-effort retained-runtime
  cleanup, returns `RUNTIME_TERMINATED`, and never reuses the instance.
- An invalid Rust/WASM result returns `RESULT_CONTRACT_VIOLATION` with only safe
  `{ path, category }` details, retires the runtime, and makes future calls fail
  with `RUNTIME_TERMINATED`.

Direct annotation runs on the caller's thread. Use it only when synchronous work
is acceptable. For asynchronous FIFO work off the UI thread, use
[`@axonflux/cdr3po-wasm/worker`](worker-annotator.md), which owns one Direct Annotator
inside a browser module worker and uses the same exact profiles and asset seam.

## Asset resolution

`locateAsset` is the only public relocation seam:

```ts
type LocateAsset = (
  asset: "wasm" | "human-bcr@1" | "mouse-bcr@1",
) => string | URL | Promise<string | URL>;
```

Copy assets from `node_modules/@axonflux/cdr3po-wasm/`. Keep `npm/dist/cdr3po.wasm`
beside the modules and `references/*.fa.gz` at the SDK root. Relative strings
resolve against `npm/dist/assets.js`. The adapter uses absolute strings and
`URL` values as supplied. A bundler or static host may
relocate assets explicitly:

```js
const annotator = await createDirectAnnotator({
  reference: { kind: "custom", bytes: referenceBytes },
  locateAsset(asset) {
    if (asset === "wasm") return new URL("/assets/cdr3po.wasm", location.href);
    return new URL(`/assets/${asset}.fa.gz`, location.href);
  },
});
```

`file:` assets are supported in Node.js and Bun. Browsers use `fetch`, so the
host must serve `cdr3po.wasm` and Reference Pack assets with successful binary
responses and CSP/network policy that permits the requests. The default Reference Pack locations are package-relative; a consumer may
relocate both exact sidecars through the same seam while preserving the required
`NOTICE` and `LICENSES.md` attribution.

## Errors

Failures throw `Cdr3poError`, which has stable `schema`, `code`, `operation`,
`message`, and safe deterministic `details`. Branch on `code`, not message text:

```js
try {
  annotator.annotate("");
} catch (error) {
  if (error instanceof Cdr3poError && error.code === "QUERY_REQUIRED") {
    // Ask the caller for a nonempty sequence.
  } else {
    throw error;
  }
}
```

The closed code set covers asset loading and initialization, reference loading
and integrity, profile mismatch, malformed/empty/oversized queries,
annotation/allocation/contract failures, terminated runtimes, and disposed annotators.
Unknown low-level profile wire values retain `PROFILE_UNSUPPORTED` but report
the actual rejected numeric value as safe `reference.load` details; no supported
profile name is invented. Runtime-invalid profile identifiers use the same
`reference.load` classification and report the supplied identifier without
substituting a supported profile.
Error details exclude query/reference content, private paths, arbitrary causes,
debug output, and stack traces.
