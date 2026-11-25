# Local browser example

This is the tracked source template for the cdr3po localhost browser validation.
It does not contain the package tarball, WebAssembly, exact Reference Packs,
controlled queries, `node_modules`, or built output.

Run it through the repository-controlled setup so the project is created under
`/data/tmp/opencode`, installs the exact sealed local `.tgz`, and copies browser
assets only from that installed package:

```bash
pixi run browser-example-validate
```

The controlled run:

1. verifies the candidate SHA-256 and qualification-receipt binding;
2. creates a clean project from this template;
3. installs `@obenno/cdr3po` from the exact absolute local tarball path with
   package scripts disabled;
4. verifies every installed file digest;
5. copies the installed ESM graph, WASM, and exact gzip Reference Packs into
   package-relative and relocated static layouts;
6. builds with Vite while externalizing all three public package entry points;
7. checks that copied asset bytes still match the installed tarball and that the
   build contains no external URL;
8. serves only on `127.0.0.1` with explicit JavaScript, WebAssembly, gzip, and
   FASTA MIME types plus a restrictive CSP; and
9. runs automated Chromium checks for Direct, Worker, profiles, relocation,
   provenance, errors, FIFO/backpressure, disposal, console, network, and basic
   accessibility semantics.

Do not run any preview on `0.0.0.0`, deploy `dist/`, upload the candidate,
or copy generated `public/` assets into Git. The exact Reference Packs remain
under the Publication Gate.

See [`../../docs/browser-example.md`](../../docs/browser-example.md) for the
integration contract and manual controlled commands.
