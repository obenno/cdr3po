# Localhost Browser Integration

The runnable [browser template](../examples/browser/README.md) in the source
repository demonstrates the public ESM root, Direct Annotator, and Worker
Annotator with a sealed local `@axonflux/cdr3po-wasm` tarball. Keep the validation
workspace and candidate on the authorized localhost system.

cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

## Distribution Qualification

The [1.4.0 browser walkthrough](../website/src/content/docs/guides/browser-integration.md) uses `@axonflux/cdr3po-wasm`. Each SDK release requires its own Distribution Qualification. A pass verifies package behavior in the tested environments. You assess sequence quality and interpret the annotations.

**Accepted result: version 1.4.0 passed all distribution checks.** The [accepted archive](reference-publication-gate.md#release-acceptance) from `2865694` passed clean offline npm and Bun installs, the Chrome `156.0.8078.47` browser test, leak audits, and the immutable freeze with all 41 installed files verified and no page or console errors.

- Candidate tarball SHA-256: `eb72f0866b2fbe632cce7d63ef54142e6c1844070d2413ac2ab58c1df3c739e9`
- Verified terminal envelope SHA-256: `f6112986ab6836e7c027ad3d3a148050c36753f6d0ad4d57b17a5c138371736c`

**Historical result: version 1.3.0 passed all distribution checks.** The [accepted archive](reference-publication-gate.md#release-acceptance) from `fa2bcc3` passed clean offline npm and Bun installs, the Chrome `156.0.8078.47` browser test, leak audits, and the immutable freeze with all 41 installed files verified and no page or console errors.

- Candidate tarball SHA-256: `b09515ab74c11abc3b44213684654357e74d9a82ceb081d032ee13d066a86a2b`
- Verified terminal envelope SHA-256: `7fc52c74e7b2be0e3742a639b9f4adc8693d2c0ba7d562eaeb92a91089d5dfd9`

**Historical result: version 1.2.0 passed all 17 distribution checks.** The [accepted archive](reference-publication-gate.md#release-acceptance) from `ebde0b7` passed clean npm and Bun installs, the Chrome 156 browser test, leak checks and the immutable freeze. The [1.2.0 browser walkthrough](https://github.com/obenno/cdr3po/blob/v1.2.0/website/src/content/docs/guides/browser-integration.md) also ran in Chrome against that same archive, with all 41 installed files verified and no page or console errors.

- Candidate tarball SHA-256: `c16314b25cb858c639f196d27a39e141bd395b2af1bebcab94c0b4d7265c5952`
- Verified terminal envelope SHA-256: `fa83369b1d2fe762c8421cfc272de43989a7242e4e3872ba35dec28dad3be685`

**Historical result:** The `1.1.0` candidate from `6ed4c23`
passed formal #13 (564 rows, 90,240 TRUST4 v1.1.10 field comparisons, zero
mismatches; 310 adapter mutation executions, zero survivors) and formal #14
(clean npm and Bun installs, localhost Chrome 156 browser check, leak audits,
and immutable freeze).

- Candidate tarball SHA-256: `7f9b82633c92c538e23d9f60e76884504cb7d83fc6226458dc580b873ec573fb`
- Verified terminal envelope SHA-256: `18acf59fb5447ccf8cc4e50bd6201a0d49448e5680dc66f9246f9c7a4fc7f960`

This evidence covers only the unchanged `1.1.0` archive.

Candidate qualification (#13) supplies the sealed tarball and its
bound evidence. Distribution Qualification (#14) installs those unchanged bytes
in clean npm and Bun consumers and runs the localhost browser template. #14
derives the browser candidate contract and installed-package inventory from the
verified #13 handoff; it does not rebuild or repack the candidate. The tracked
`qualification/browser/candidate.json` and
`qualification/browser/installed-inventory.json` are immutable historical
`0.2.0` (#19) evidence and cannot be used for new releases.

After #13 is accepted, run from the reviewed checkout with the pinned Pixi
environments and offline dependency caches already provisioned. Supply the
eight #13 handoff files at their original bound paths, with the preparation
tree, mutation evidence, and pack claim retained. Keep the handoff files
single-link and read-only (`0444`) in the same local workspace used by #13.
Pass the expected SHA-256 of the digest index from the test input inventory;
the leak audit checks the index against that value. The query root contains the hash-pinned
`human-igh.fa` and `mouse-igh.fa` inputs; the evidence root must be new and
disjoint.

```bash
pixi run --offline --locked --no-install distribution-qualification \
  --candidate "$CANDIDATE" --candidate-receipt "$CANDIDATE_RECEIPT" \
  --stage-receipt "$STAGE_RECEIPT" --actual-pack-json "$ACTUAL_PACK_JSON" \
  --qualification-contract "$QUALIFICATION_CONTRACT" \
  --preparation-receipt "$PREPARATION_RECEIPT" \
  --qualification-report "$QUALIFICATION_REPORT" \
  --qualification-summary "$QUALIFICATION_SUMMARY" \
  --controlled-digest-index "$CONTROLLED_DIGEST_INDEX" \
  --controlled-digest-index-sha256 "$CONTROLLED_DIGEST_INDEX_SHA256" \
  --query-root "$QUERY_ROOT" --evidence-root "$DISTRIBUTION_EVIDENCE_ROOT"
```

Only the verified `terminal-evidence-envelope.json` attests completed
Distribution Qualification. A source test, standalone browser pass, or
historical result does not establish a final `1.4.0` result or clear the
Publication Gate.

## Standalone browser check

`pixi run browser-example-test` checks repository-safe fixtures and is included
in `pixi run validate`. For an authorized standalone check, run from the
reviewed checkout with the pinned browser environment and offline npm cache
already provisioned. Supply the exact tarball and candidate receipt, the browser
contract and inventory for those bytes, a fresh disjoint workspace, the approved
query root, and a controlled copy of the reviewed fixture.

Set `$BROWSER_TOOLING_ROOT` to an approved directory below `/data/tmp/opencode`
containing byte-identical copies of `tests/browser_example_smoke.mjs`,
`scripts/serve-browser-example.mjs`, and `tests/browser_example_playwright.py`
from the reviewed checkout, with their original basenames. The `--` forwards
that directory to the runner after Pixi's seven declared arguments.

For the 1.4.0 candidate, use the matching SDK tarball, inputs and tools from
the reviewed checkout. For the archived `1.2.0` run, follow the
[instructions at `ebde0b7`](https://github.com/obenno/cdr3po/blob/ebde0b7/docs/browser-example.md#standalone-browser-check)
with the runner files from that same checkout.

```bash
pixi run --offline --locked --no-install browser-example-validate \
  /data/tmp/opencode/CONTROLLED/axonflux-cdr3po-wasm-1.4.0.tgz \
  /data/tmp/opencode/CONTROLLED/candidate-receipt.json \
  /data/tmp/opencode/CONTROLLED/browser-candidate-contract.json \
  /data/tmp/opencode/CONTROLLED/browser-installed-inventory.json \
  /data/tmp/opencode/CONTROLLED/browser-workspace \
  /data/tmp/opencode/CONTROLLED/query-root \
  /data/tmp/opencode/CONTROLLED/trust4-port-toy.fa \
  -- "$BROWSER_TOOLING_ROOT"
```

The runner may replace the workspace and uses sibling scratch paths; keep all
of them within approved storage and separate from the checkout and protected
inputs. It rechecks the candidate and receipt through install, build, and
browser execution. A successful standalone run writes
`browser-validation-evidence.json` and retains the Playwright report and
screenshot under the controlled workspace.

## Clean-project and asset model

`examples/browser/` is source only. The setup copies it to a clean controlled
workspace and rewrites only that copy's dependency to the absolute local `.tgz`:

```json
{
  "dependencies": {
    "@axonflux/cdr3po-wasm": "file:/data/tmp/opencode/.../axonflux-cdr3po-wasm-1.4.0.tgz"
  }
}
```

The tracked `package-lock.json` freezes Vite `8.3.5` and its complete transitive
graph. Setup rewrites the two `file:__CDR3PO_CANDIDATE__` lock entries to the
absolute controlled tarball path, sets the package version from the verified
receipt and replaces the reviewed
`__CDR3PO_CANDIDATE_INTEGRITY__` placeholder with the npm integrity from the
verified candidate receipt. It then runs `npm ci --offline --ignore-scripts
--no-audit --no-fund` from a cache seeded with the lock-pinned registry
dependencies already in the local npm cache. Registry integrity values remain
unchanged.
Bun consumers can use the same local artifact without rebuilding:

```bash
bun add --ignore-scripts --no-save \
  /data/tmp/opencode/CONTROLLED/axonflux-cdr3po-wasm-1.4.0.tgz
```

No application module imports `npm/src`, `npm/dist` from the repository, or any
other source-tree package path. Application code uses only:

```js
import { COMPATIBILITY_PROFILES, Cdr3poError } from "@axonflux/cdr3po-wasm";
import { createDirectAnnotator } from "@axonflux/cdr3po-wasm/direct";
import { createWorkerAnnotator } from "@axonflux/cdr3po-wasm/worker";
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

The examples below use the installed SDK's default asset locations. Direct
initialization is asynchronous because it resolves and fetches assets,
instantiates WASM, and loads one retained Annotation Runtime. Calls to
`annotate()` then return synchronously:

```js
import { createDirectAnnotator } from "@axonflux/cdr3po-wasm/direct";

const direct = await createDirectAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
});

try {
  const record = direct.annotate("CAGGTGCAGCTGGTGGAGTCTGGG");
  console.log(record.provenance);
} finally {
  direct.dispose();
}
```

Worker creation and annotation are asynchronous. The browser adapter starts a
same-origin module worker, runs one Direct Annotator inside it, accepts work in
FIFO order, and rejects excess accepted-unsettled work immediately:

```js
import { createWorkerAnnotator } from "@axonflux/cdr3po-wasm/worker";

const worker = await createWorkerAnnotator({
  reference: { kind: "profile", profile: "mouse-bcr" },
  maxPending: 64,
});

try {
  const record = await worker.annotate("ACGT");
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

The example displays Annotation Provenance and omits sequence content from
the page and logs. The calls pass bare sequences, and their
`cdr3po.annotation/3` records identify the packs in `provenance.reference.packId`
and `provenance.reference.rawSha256`. Direct and Worker must agree on the
record in both asset layouts.

**Historical result:** The archived 1.2.0
harness required `qualified`, evidence ID `cdr3po-1.2.0-bcr-qualification-2026-12-20`
and a null reason. Publication requires separate acceptance of the tested archive.

## Typed failures and lifecycle behavior

The page deliberately renders stable `cdr3po.error/1` envelopes for:

| Area | Demonstrated code |
|---|---|
| missing WASM asset | `ASSET_LOAD_FAILED` |
| one-byte Reference Pack transport mutant | `REFERENCE_INTEGRITY_MISMATCH` |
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
simplest. Cross-origin hosting requires explicit CORS and CSP permission.
The controlled browser check permits only the localhost origin. Do not rely
on server-side decompression or `Content-Encoding: gzip`; the
`.fa.gz` response body must remain the exact deterministic gzip transport that
Rust verifies and decompresses.

The tested localhost server sends `Cache-Control: private, no-cache` only for the four built-in Reference Pack routes (default and relocated paths for human and mouse) and `/failures/human-bcr@1-integrity-mutant.fa.gz`.
All other responses use `Cache-Control: no-store`, including query files (even compressed ones), URLs with query strings, path aliases, and errors.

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
- Human/Mouse reference identity in provenance;
- default and relocated WASM/gzip fetches;
- FIFO, capacity, pending/future disposal, and worker startup failure;
- successful final cleanup before the page can report `passed`;
- expected MIME types and successful asset responses;
- no external network origin;
- no failed request, browser console error, or warning; and
- a full-page screenshot plus machine-readable report under controlled storage.

The workflow keeps validation artifacts local and makes no external requests.
