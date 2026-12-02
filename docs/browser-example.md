# Localhost Browser Integration

The runnable browser example validates the sealed local `@obenno/cdr3po`
candidate through its public ESM root, Direct Annotator, and Worker Annotator.
It is for research use only and is not validated for clinical diagnosis or
treatment. The exact Human and Mouse Reference Packs remain publication-blocked;
successful local browser execution does not authorize upload, hosting, preview
deployment, or redistribution.

This document and `examples/browser/README.md` are the post-candidate browser
integration documentation. The sealed candidate's packed `README.md` predates
ticket #10 and remains byte-identical to its qualified inventory, so its older
“browser example remains later work” sentence is not rewritten in place. Treat
this document and the current Product Record as authoritative for the completed
localhost example; changing the packed README would require a new candidate and
full requalification.

## Controlled validation

The tracked `qualification/browser/candidate.json` and
`qualification/browser/installed-inventory.json` files are immutable historical
`0.2.0` ticket #19 evidence. They do not bind, describe, or authorize a final
`1.0.0` candidate. Every final-candidate browser run must receive a newly
generated candidate contract and installed-package inventory from the same
controlled final-#13 evidence lineage as the tarball and receipt.

Required inputs are:

- the current sealed candidate tarball;
- its exact candidate receipt;
- its exact candidate contract;
- its exact installed-package inventory;
- a new controlled validation workspace;
- controlled query root:
  `/data/tmp/opencode/cdr3po-candidate-natural-v1-762`;
- an explicit reviewed fixture path under controlled staging.

Run:

```bash
pixi run browser-example-test
pixi run browser-example-validate \
  /data/tmp/opencode/CONTROLLED/obenno-cdr3po-1.0.0.tgz \
  /data/tmp/opencode/CONTROLLED/candidate-receipt.json \
  /data/tmp/opencode/CONTROLLED/browser-candidate-contract.json \
  /data/tmp/opencode/CONTROLLED/browser-installed-inventory.json \
  /data/tmp/opencode/CONTROLLED/browser-workspace \
  /data/tmp/opencode/cdr3po-candidate-natural-v1-762 \
  /data/tmp/opencode/CONTROLLED/trust4-port-toy.fa
```

The second command is intentionally a controlled check rather than a dependency
of ordinary source validation. It requires the exact local candidate, its
receipt, contract, inventory, the two hash-pinned controlled IGH query files,
and the reviewed fixture copy. It creates and may
replace only its controlled workspace. The candidate, receipt, query root, and
repository template are checked as disjoint protected inputs before any cleanup.
The ordinary `pixi run validate` gate includes the repository-safe contract
tests but not the exact-candidate run, because the retained tarball and controlled
queries are deliberately outside Git. Candidate qualification runs the explicit
seven-argument `pixi run browser-example-validate ...` command as a separate
controlled phase.

All candidate paths are explicit:

```bash
node scripts/run-browser-example-validation.mjs \
  /data/tmp/opencode/CONTROLLED/obenno-cdr3po-1.0.0.tgz \
  /data/tmp/opencode/CONTROLLED/qualification-receipt.json \
  /data/tmp/opencode/CONTROLLED/browser-candidate-contract.json \
  /data/tmp/opencode/CONTROLLED/browser-installed-inventory.json \
  /data/tmp/opencode/CONTROLLED/browser-workspace \
  /data/tmp/opencode/CONTROLLED/query-root \
  /data/tmp/opencode/CONTROLLED/trust4-port-toy.fa
```

The candidate and receipt are rehashed and rebound before and after every major
install, copy, build, and browser check. The workflow never runs `npm pack`, a
package build, `npm publish`, `npm stage publish`, an upload, or a deployment.

## Clean-project and asset model

`examples/browser/` is source only. The setup copies it to a clean controlled
workspace and rewrites only that copy's dependency to the absolute local `.tgz`:

```json
{
  "dependencies": {
    "@obenno/cdr3po": "file:/data/tmp/opencode/.../obenno-cdr3po-1.0.0.tgz"
  }
}
```

The tracked `package-lock.json` freezes Vite `8.3.5` and its complete transitive
graph. Setup rewrites the two `file:__CDR3PO_CANDIDATE__` lock entries to the
absolute controlled tarball path and replaces the reviewed
`__CDR3PO_CANDIDATE_INTEGRITY__` placeholder with the npm integrity from the
verified candidate receipt. It then runs `npm ci` with package scripts, audit,
and funding disabled. All registry dependency integrity values remain unchanged.
Bun consumers can use the same local artifact without rebuilding:

```bash
bun add --ignore-scripts --no-save \
  /data/tmp/opencode/CONTROLLED/obenno-cdr3po-1.0.0.tgz
```

No application module imports `npm/src`, `npm/dist` from the repository, or any
other source-tree package path. Application code uses only:

```js
import { COMPATIBILITY_PROFILES, Cdr3poError } from "@obenno/cdr3po";
import { createDirectAnnotator } from "@obenno/cdr3po/direct";
import { createWorkerAnnotator } from "@obenno/cdr3po/worker";
```

Vite externalizes those three bare specifiers. A generated import map resolves
them to a copied `vendor/cdr3po/` tree whose layout is byte-for-byte derived from
the installed tarball. Preserving `npm/dist/` beside package-root `references/`
allows package-default URLs to work unchanged:

```text
vendor/cdr3po/npm/dist/cdr3po.wasm
vendor/cdr3po/npm/dist/worker-runtime.js
vendor/cdr3po/references/human-bcr@1.fa.gz
vendor/cdr3po/references/mouse-bcr@1.fa.gz
```

The setup also creates an explicit relocated layout:

```text
assets/cdr3po/cdr3po.wasm
assets/cdr3po/references/human-bcr@1.fa.gz
assets/cdr3po/references/mouse-bcr@1.fa.gz
```

and demonstrates the sole relocation seam:

```js
function locateAsset(asset) {
  const path = asset === "wasm" ? "cdr3po.wasm" : `references/${asset}.fa.gz`;
  return new URL(`./assets/cdr3po/${path}`, location.href);
}
```

The build contract compares every copied `npm/dist` file—including transitive
modules such as `assets.js`, `errors.js`, `metadata.js`, and
`worker-protocol.js`—plus all default and relocated WASM/reference copies to
their installed-package digests. It also scans textual output and fails if any
HTTP(S) URL is present, so references cannot silently move to a CDN or external
origin.

## Initialization and annotation

Direct initialization is asynchronous because it resolves and fetches assets,
instantiates WASM, and loads one retained Annotation Runtime. Direct annotation
is synchronous after initialization:

```js
const direct = await createDirectAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
  locateAsset,
});

try {
  const record = direct.annotate({
    sequence,
    scope: { kind: "known", organism: "human", locus: "IGH" },
  });
  console.log(record.provenance);
} finally {
  direct.dispose();
}
```

Worker creation and annotation are asynchronous. The browser adapter starts a
same-origin module worker, runs one Direct Annotator inside it, accepts work in
FIFO order, and rejects excess accepted-unsettled work immediately:

```js
const worker = await createWorkerAnnotator({
  reference: { kind: "profile", profile: "mouse-bcr" },
  maxPending: 64,
});

try {
  const record = await worker.annotate({
    sequence,
    scope: { kind: "known", organism: "mouse", locus: "IGH" },
  });
  console.log(record.provenance);
} finally {
  worker.dispose();
}
```

Always dispose Direct and Worker instances during host teardown. Disposal is
synchronous and idempotent. Worker disposal terminates the module worker and
rejects pending and future work with `ANNOTATOR_DISPOSED`.

The automated page drains its final cleanup stack before publishing `passed`.
Any disposal exception changes the rendered/report status to `failed`; cleanup
is therefore part of the acceptance result rather than best-effort logging.

## Profiles and provenance

The example initializes both immutable descriptors:

- Human BCR Profile → `human-bcr@1`; and
- Mouse BCR Profile → `mouse-bcr@1`.

It renders complete Annotation Provenance but does not render or log query or
reference sequence content. The sealed candidate reports both profiles as
`unqualified` with reason `PROFILE_NOT_QUALIFIED`. That result is expected:
successful initialization and annotation do not make a profile qualified and do
not clear the Publication Gate.

## Typed failures and lifecycle behavior

The page deliberately renders stable `cdr3po.error/1` envelopes for:

| Area | Demonstrated code |
|---|---|
| missing WASM asset | `ASSET_LOAD_FAILED` |
| one-byte Reference Pack transport mutant | `REFERENCE_INTEGRITY_MISMATCH` |
| known organism/profile mismatch | `PROFILE_SCOPE_MISMATCH` |
| injected Worker construction failure | `WORKER_START_FAILED` |
| full accepted-unsettled queue | `WORKER_CAPACITY_EXCEEDED` |
| Direct/Worker pending and future use after cleanup | `ANNOTATOR_DISPOSED` |

Consumer logic must branch on `code`, `operation`, and typed `details`, not on
human message strings. The integrity mutant is created only inside the
controlled generated workspace from the installed gzip asset; neither exact pack
nor mutant is tracked in Git.

## Static hosting, MIME, fetch, and base paths

The production build uses `base: "./"`, so its application files work beneath a
nested localhost path. Public/package assets retain explicit relative URLs; use
`locateAsset` when the host moves them elsewhere.

The static host must return successful binary responses and must not rewrite the
bytes. Recommended MIME types are:

| File | MIME |
|---|---|
| ESM `.js` | `text/javascript; charset=utf-8` |
| WASM `.wasm` | `application/wasm` |
| Reference Pack `.fa.gz` | `application/gzip` |
| controlled query/custom fixture `.fa` | `text/plain; charset=utf-8` |

The Direct adapter fetches non-`file:` assets as bytes. Same-origin hosting is
simplest. Cross-origin hosting would require explicit CORS and CSP permission,
but it is prohibited for these exact sidecars while the Publication Gate is
open. Do not rely on server-side decompression or `Content-Encoding: gzip`; the
`.fa.gz` response body must remain the exact deterministic gzip transport that
Rust verifies and decompresses.

## CSP and module workers

The controlled localhost server binds only `127.0.0.1` and sends a policy with
these effective requirements:

```text
default-src 'self';
script-src 'self' 'wasm-unsafe-eval' <hash-or-nonce-for-inline-import-map>;
worker-src 'self';
connect-src 'self';
style-src 'self';
img-src 'self' data:;
object-src 'none';
base-uri 'none';
frame-ancestors 'none'
```

`wasm-unsafe-eval` permits WebAssembly compilation without enabling general
`unsafe-eval`. If the host emits an inline import map, authorize only its exact
hash or a nonce; do not broadly add `unsafe-inline`. The worker graph must remain
ESM and be reachable under `worker-src` and `script-src`.

## Automated browser evidence

The smoke task runs in a dedicated locked Pixi environment with Node
`22.22.3`, Python `3.14.4`, Playwright/Playwright Python `1.58.0`, and their
resolved package hashes. The browser remains a separately installed system
component, so the harness requires `/opt/google/chrome/chrome` to identify
exactly as Google Chrome `156.0.8078.47` before launch and records that path and
version in evidence. It waits through the rendered DOM rather than string
evaluation, so it works under the restrictive CSP. It checks:

- semantic `main`, heading, note, and live status roles;
- Direct and Worker completion;
- Human/Mouse provenance and pending qualification status;
- default and relocated WASM/gzip fetches;
- FIFO, capacity, pending/future disposal, and worker startup failure;
- successful final cleanup before the page can report `passed`;
- expected MIME types and successful asset responses;
- no external network origin;
- no failed request, browser console error, or warning; and
- a full-page screenshot plus machine-readable report under controlled storage.

No hosted preview, static-hosting bucket, public URL, artifact upload, CDN,
registry action, or external reference fetch is created by this workflow.
