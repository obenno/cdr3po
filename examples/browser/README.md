# Local browser example

This is the tracked source template for the cdr3po localhost browser validation.
It does not contain the package tarball, WebAssembly, exact Reference Packs,
controlled queries, `node_modules`, or built output.

The tracked browser candidate contract and installed inventory are historical
`0.2.0` ticket #19 evidence. A final `1.0.0` run supplies replacement contract
and inventory files explicitly; it must never treat the historical tracked files
as final-candidate evidence.

Run it through the repository-controlled setup so the project is created under
`/data/tmp/opencode`, installs the exact sealed local `.tgz`, and copies browser
assets only from that installed package:

```bash
pixi run browser-example-validate \
  /data/tmp/opencode/CONTROLLED/obenno-cdr3po-1.0.0.tgz \
  /data/tmp/opencode/CONTROLLED/candidate-receipt.json \
  /data/tmp/opencode/CONTROLLED/browser-candidate-contract.json \
  /data/tmp/opencode/CONTROLLED/browser-installed-inventory.json \
  /data/tmp/opencode/CONTROLLED/browser-workspace \
  /data/tmp/opencode/CONTROLLED/query-root \
  /data/tmp/opencode/CONTROLLED/trust4-port-toy.fa
```

The controlled run:

1. verifies the candidate SHA-256 and qualification-receipt binding;
2. creates a clean project from this template;
3. rewrites only the lockfile's sealed-candidate placeholder, then uses `npm ci`
   with package scripts disabled so Vite and every transitive dependency remain
   integrity-pinned;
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

Do not run any preview on `0.0.0.0`, deploy `dist/`, upload the candidate,
or copy generated `public/` assets into Git. The exact Reference Packs remain
under the Publication Gate.

See [`../../docs/browser-example.md`](../../docs/browser-example.md) for the
integration contract and manual controlled commands.
