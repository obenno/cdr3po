# Local browser example

This template validates the `@axonflux/cdr3po-wasm` SDK on localhost starting
with `1.4.0`. The root, `/direct`, and `/worker` imports use the same
`vendor/cdr3po/` layout as before.
It does not contain the package tarball, WebAssembly, exact Reference Packs,
controlled queries, `node_modules`, or built output.

cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

For the human and mouse `IGH` cases, compare the `cdr3po.annotation/3` records
from Direct and Worker. The page shows the selected reference identity in
provenance. The release checks cover software behavior. You interpret the calls.

Distribution Qualification (#14) runs this template against the unchanged,
accepted #13 candidate and derives the browser contract and installed inventory
from that binding. The tracked browser contract and inventory are historical
`0.2.0` (#19) evidence and do not apply to the current candidate.

For an authorized standalone check, run from the reviewed checkout with the
pinned browser environment and lock-pinned npm dependencies already provisioned.
Set `$BROWSER_TOOLING_ROOT` to the approved directory of byte-identical runner
scripts described in the [integration guide](../../docs/browser-example.md#standalone-browser-check).
Substitute approved paths below and use a fresh workspace disjoint from the
inputs and checkout.

For the 1.4.0 SDK, use the [standalone browser command](../../docs/browser-example.md#standalone-browser-check)
with the matching tarball and tools. For the `@obenno/cdr3po@1.2.0` archive,
run this command from the repository
root at commit `ebde0b7`. Use the runner files from that same checkout for
`$BROWSER_TOOLING_ROOT`.

```bash
pixi run --offline --locked --no-install browser-example-validate \
  /data/tmp/opencode/CONTROLLED/obenno-cdr3po-1.2.0.tgz \
  /data/tmp/opencode/CONTROLLED/candidate-receipt.json \
  /data/tmp/opencode/CONTROLLED/browser-candidate-contract.json \
  /data/tmp/opencode/CONTROLLED/browser-installed-inventory.json \
  /data/tmp/opencode/CONTROLLED/browser-workspace \
  /data/tmp/opencode/CONTROLLED/query-root \
  /data/tmp/opencode/CONTROLLED/trust4-port-toy.fa \
  -- "$BROWSER_TOOLING_ROOT"
```

The controlled run:

1. verifies the candidate SHA-256 and candidate receipt binding;
2. creates a clean project from this template;
3. binds the local tarball in the copied manifest and lockfile, then uses
   offline `npm ci` with package scripts disabled and registry dependencies
   still integrity-pinned;
4. verifies every installed file digest;
5. copies the installed ESM graph, WASM, and exact gzip Reference Packs into
   package-relative and relocated static layouts;
6. builds with Vite while externalizing all three public package entry points;
7. checks every copied `npm/dist` module plus default/relocated binary asset
   against the installed tarball and rejects every external URL;
8. serves only on `127.0.0.1` with explicit JavaScript, WebAssembly, gzip, and
   FASTA MIME types plus a restrictive CSP; and
9. runs pinned Playwright Python `1.58.0` against attested Google Chrome
   `156.0.8078.47` for Direct, Worker, profiles, relocation,
   provenance, errors, FIFO/backpressure, disposal, console, network, and basic
   accessibility semantics.

Do not bind the server to `0.0.0.0`, deploy `dist/`, upload the candidate,
or copy generated `public/` assets into Git. The exact Reference Packs remain
under the Publication Gate. A standalone pass records browser evidence only.

See [`../../docs/browser-example.md`](../../docs/browser-example.md) for the
integration contract and the full Distribution Qualification workflow.
