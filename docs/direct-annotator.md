# Direct Annotator

`@obenno/cdr3po/direct` is the in-process WebAssembly adapter for singleton V(D)J
annotation. Its factory is asynchronous; after successful initialization,
`annotate()` is synchronous and reuses one Rust-owned Annotation Runtime.

This package is for research use only and is not validated for clinical
diagnosis or treatment.

## Install and import

The package is ESM-only. The root import is descriptor/type-only and does not
load WebAssembly, references, the network, or a worker.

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
} from "@obenno/cdr3po";
import { createDirectAnnotator } from "@obenno/cdr3po/direct";
```

Use the root error exports with v1.1.0. Version 1.2.0 also re-exports
the error helpers and core request/result types from `@obenno/cdr3po/direct`.

## Built-in exact profiles

The controlled package candidate contains `human-bcr@1` and `mouse-bcr@1`.
Select them by profile; Rust performs the Reference Pack integrity and profile
checks before the factory resolves:

```js
const annotator = await createDirectAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
});

try {
  // Scope is optional; supply organism, locus, both, or omit scope (unspecified).
  const record = annotator.annotate(query);
  console.log(record.provenance.reference.packId); // human-bcr@1
} finally {
  annotator.dispose();
}
```

The v1.3.0 `human-bcr` and `mouse-bcr` profiles use revision 5 and
`runtime-limits/2` (currently `pending` / `PROFILE_NOT_QUALIFIED` until fresh
v1.3.0 qualification completes). Starting in v1.3.0, `organism` and `locus` no
longer have to be paired and `SCOPE_UNVERIFIED` is retired: once qualified, any
forward pure-ACGT query on a built-in profile reports `qualified` whether scope
is unspecified, organism-only, locus-only, or paired, while any supplied
organism or locus outside the profile still throws `PROFILE_SCOPE_MISMATCH`.
Reverse results and ambiguity without a forward human `IGH` result (`locus: "IGH"`
on `human-bcr` with `revComp: "F"`) report `OUTSIDE_QUALIFIED_SCOPE` with a null
evidence ID.

## Custom references

Supply repository-safe or otherwise authorized FASTA/gzip bytes as a custom
reference when a built-in profile is not appropriate:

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
  const record = annotator.annotate({
    sequence: "ATGC...",
    scope: { kind: "unspecified" },
  });
  console.log(record.result, record.provenance);
} finally {
  annotator.dispose();
}
```

Custom-reference records are deterministic `cdr3po.annotation/2` envelopes, but
their provenance is always `unqualified` with reason `CUSTOM_REFERENCE`. A
custom reference cannot inherit `human-bcr` or `mouse-bcr` qualification.

## Lifecycle

- `createDirectAnnotator()` resolves assets, instantiates WebAssembly, transfers
  reference bytes, and creates one retained Rust runtime before resolving.
- Malformed or detached custom-reference `BufferSource` values fail before asset
  resolution with typed `INITIALIZATION_FAILED` details for `reference.bytes`.
- `annotate(request | sequence)` is synchronous after creation. It performs no
  filesystem or network I/O and returns one checked `cdr3po.annotation/2`
  record.
- Before returning a record, the adapter applies one shared deep validator to
  the Rust-produced result and provenance. It requires exact nested fields and
  types, one-based bounded coordinates, canonical two-decimal AIRR identities
  from `0.00` through `100.00`,
  request/result correlation, initialized reference/profile identity, and the
  closed warning policy. It then asks the same Rust/WASM core to revalidate the
  accepted record against the exact initialization contract, prepared-query
  binding, and selected scope before exposing it.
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
[`@obenno/cdr3po/worker`](worker-annotator.md), which owns one Direct Annotator
inside a browser module worker and uses the same exact profiles and asset seam.

## Asset resolution

`locateAsset` is the only public relocation seam:

```ts
type LocateAsset = (
  asset: "wasm" | "human-bcr@1" | "mouse-bcr@1",
) => string | URL | Promise<string | URL>;
```

The default `"wasm"` location is package-relative to the Direct ESM module; the
default Reference Pack locations resolve from that module to package-root
`references/*.fa.gz`.
String locations may be absolute or relative; relative strings resolve against
that module URL. `URL` values are used as supplied. A bundler or static host may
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
and integrity, profile/scope mismatch, malformed/empty/oversized queries,
annotation/allocation/contract failures, terminated runtimes, and disposed annotators.
Unknown low-level profile wire values retain `PROFILE_UNSUPPORTED` but report
the actual rejected numeric value as safe `reference.load` details; no supported
profile name is invented. Runtime-invalid profile identifiers use the same
`reference.load` classification and report the supplied identifier without
substituting a supported profile.
Error details exclude query/reference content, private paths, arbitrary causes,
debug output, and stack traces.
