# Worker Annotator

`@axonflux/cdr3po-wasm/worker` is the browser module-worker adapter for asynchronous
Singleton Annotation. It owns exactly one Direct Annotator inside one worker,
so reference loading, query preparation, Annotation Records, provenance, and
typed failures still come from the shared Rust/WASM Annotation Runtime.

This package is for research use only and is not validated for clinical diagnosis or treatment.

## Create, annotate, and dispose

Install `@axonflux/cdr3po-wasm@1.4.0` for the SDK.
Version 1.4.0 of `@axonflux/cdr3po` launches the native CLI.
For upgrades, change the package name in runtime imports, type imports,
browser import maps and asset copy paths. See
[SDK installation and the 1.2.0 pin](direct-annotator.md#install-and-import).

The browser example assumes your bundler or import map resolves the SDK
imports and your server provides a combined custom FASTA at
`/authorized-reference.fa` and the SDK's WASM file at `/assets/cdr3po.wasm`.

```js
import { Cdr3poError } from "@axonflux/cdr3po-wasm";
import { createWorkerAnnotator } from "@axonflux/cdr3po-wasm/worker";

const referenceBytes = await fetch("/authorized-reference.fa").then((response) => {
  if (!response.ok) throw new Error("reference fetch failed");
  return response.arrayBuffer();
});

const annotator = await createWorkerAnnotator({
  reference: { kind: "custom", bytes: referenceBytes, encoding: "fasta" },
  maxPending: 64,
  locateAsset(asset) {
    if (asset === "wasm") return new URL("/assets/cdr3po.wasm", location.href);
    return new URL(`/assets/${asset}.fa.gz`, location.href);
  },
});

try {
  const record = await annotator.annotate({ sequence: "ATGC" });
  console.log(record.result, record.provenance);
} catch (error) {
  if (error instanceof Cdr3poError) console.error(error.code, error.details);
  else throw error;
} finally {
  annotator.dispose();
}
```

Creation and every `annotate()` call are asynchronous. Accepted requests execute
strictly FIFO and return the same `cdr3po.annotation/3` records as the
[Direct Annotator](direct-annotator.md). In this example,
`provenance.reference.kind` is `"custom"`, `provenance.reference.packId` is
`null` and `provenance.reference.rawSha256` identifies the FASTA bytes.

## Reference and runtime provenance

The `cdr3po.annotation-provenance/2` object records the runtime version,
algorithm, policies, profile, TRUST4 baseline, and reference identity. Release
qualification checks software agreement with TRUST4. You choose the reference
and interpret the calls.

For `human-bcr` and `mouse-bcr` (`cdr3po.compatibility-profile/2` revision 5),
the Worker host resolves both `wasm` and the selected
Reference Pack location exactly once through the caller's `locateAsset`. The
worker-owned runtime constructs the sole retained annotation context. A
validation-only host WASM instance independently verifies the same fixed bytes
and emits identity/semantic attestations without retaining another annotation
runtime.
For custom references, the host validator obtains the Rust-decoded raw-reference
digest through a separate validation-only binding export before accepting the
runtime identity contract.

## Capacity and lifecycle

- `maxPending` defaults to 64 and may be a positive safe integer no greater than
  65,536.
- Pending means accepted work that has not settled, including the request
  currently executing in the worker.
- Once pending reaches the bound, another call rejects immediately with
  `WORKER_CAPACITY_EXCEEDED`; it is not sent to or queued inside the worker.
- Before capacity admission or `postMessage`, the host computes the complete raw
  UTF-8 query length and rejects values above 32,768 bytes. It then asks the same
  Rust/WASM core in a host-side validator instance to attest the prepared-query
  length and raw/prepared digests. A request rejected by that Rust attestation
  is never posted. Prepared-query whitespace removal and the 8,192-byte
  biological ceiling remain exclusively Rust-owned.
- That runtime applies `iupac-query-preparation/1`: exact ECMAScript whitespace
  is removed, `ACGTRYSWKMBDHVN` is uppercased/preserved, and each unsupported
  non-whitespace scalar maps to one `N`. The worker does not implement or infer
  ambiguity semantics.
- The host posts only the normalized `{ sequence }` request projection;
  undeclared or invalid caller properties cannot cross the Worker boundary.
- The host retains the prepared-query attestation and normalized request by
  Worker ID, then applies the same deep Annotation Record validator and Rust
  semantic revalidation as Direct before resolving it. The private
  `cdr3po.runtime-validation/4` protocol checks the returned record against
  the initialized runtime and the original request. At startup the host and worker
  compare package, algorithm, policy, profile, reference and TRUST4 baseline
  identities. A malformed,
  inconsistent, or incorrectly correlated result rejects its triggering call
  with `WORKER_PROTOCOL_ERROR`, rejects remaining accepted work, terminates the
  worker and host validator, and makes future calls fail with the same terminal
  error object. Safe diagnostics retain only `{ path, category }` when the
  validator supplied them.
- `dispose()` is synchronous and idempotent. It immediately terminates the
  worker and rejects every accepted-unsettled request with the same
  `ANNOTATOR_DISPOSED` envelope.
- Future annotation calls reject deterministically with `ANNOTATOR_DISPOSED`.
- Worker initialization has one 30-second startup deadline beginning before
  asset resolution. If asset resolution, host-validator initialization, module
  startup, or Direct initialization inside the worker does not complete in that
  interval, creation rejects with `WORKER_START_FAILED`; any created worker and
  host validator are terminated.
- Startup, malformed protocol, duplicate/unknown/out-of-order response, worker
  error, and terminal runtime failures settle all affected promises. A failed
  worker is never recovered or reused; create a new annotator explicitly.
- Browsers report uncaught worker failures through the standard `error` event;
  those failures reject accepted work with `WORKER_TERMINATED`. Explicit
  disposal is the deterministic cancellation path. The adapter deliberately
  imposes no wall-clock annotation deadline because host speed varies.

Always dispose during host teardown. Worker termination is immediate, so
accepted work is not allowed to finish after disposal.

## Asset resolution and browser requirements

`locateAsset(asset: "wasm" | ReferencePackId)` is the sole public relocation
seam. The client resolves each required location exactly once before worker
startup. Both the worker-owned runtime and its validation-only host WASM
instance consume those fixed absolute locations; neither calls host policy or
creates a second resolution path.

Default assets are relative to `node_modules/@axonflux/cdr3po-wasm/`: keep
`npm/dist/cdr3po.wasm` beside the modules and the packs in `references/`. A browser
build or static host must:

1. preserve or bundle the emitted ESM worker module graph;
2. serve `cdr3po.wasm` and any authorized Reference Pack assets from reachable
   same-origin or CORS-enabled URLs;
3. allow module workers, ESM imports, and asset fetches under its CSP; and
4. retain the generated worker and Direct support modules in the package output.

`file:` locations are useful for local Bun execution. Browser consumers should
serve assets over HTTP(S). Bun 1.4 can execute this worker surface when its
`Worker` implementation is available. Node.js does not expose a browser-global
`Worker`; ordinary Node consumers should use Direct or provide a compatible
browser-worker host.

## Errors and limitations

Worker transport reconstructs the same serializable `Cdr3poError` envelope and
preserves Direct `code`, `operation`, `message`, and safe structured `details`.
Additional transport codes are `WORKER_START_FAILED`, `WORKER_PROTOCOL_ERROR`,
`WORKER_TERMINATED`, and `WORKER_CAPACITY_EXCEEDED`.

Exact `human-bcr@1` and `mouse-bcr@1` sidecars are part of `@axonflux/cdr3po-wasm`
under the reviewed notices (`NOTICE` and `LICENSES.md`) and remain for research
use only; cdr3po is not validated for clinical diagnosis or treatment.
