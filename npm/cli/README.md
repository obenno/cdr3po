# @obenno/cdr3po — native CLI

Use `cdr3po` for V(D)J annotation and `compare-trust4` for TRUST4 comparisons. cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

**Upgrading from 1.2.0?** Version 1.3.0 moves the JavaScript and TypeScript SDK to `@obenno/cdr3po-wasm`. Update your imports, including `/direct` and `/worker`, or pin `@obenno/cdr3po@1.2.0` to keep the old imports.

## Install the CLI

Use Node.js 22 or later and npm on Linux x64 or arm64 (glibc 2.27+), macOS arm64, or Windows x64. Install the CLI in a writable global npm directory:

```sh
npm install -g --include=optional @obenno/cdr3po@1.3.0
cdr3po --version
cdr3po --help
```

Expect `cdr3po 1.3.0`. For a single run, use `npx @obenno/cdr3po@1.3.0 --help`.

npm installs the native tools as a platform-specific optional dependency. If the package is missing, reinstall with `--include=optional`. The launcher never downloads binaries or reference packs.

`--profile` uses reference packs from the matching `@obenno/cdr3po-wasm` installation. Set `CDR3PO_REFERENCES_DIR` to select another installed directory containing `manifest.json` and the packs. See the [native CLI reference](https://obenno.github.io/cdr3po/guides/rust-and-cli/) for examples and exit codes.

## Check one annotation

```sh
cdr3po --profile human-bcr CAGGTGCAGCTGGTGGAGTCTGGG
```

Expect `result.vCall.id` to be `IGHV3-11*01` and `provenance.reference.packId` to be `human-bcr@1` in the `cdr3po.annotation/3` record. You choose the reference and interpret the calls. TRUST4 comparisons test the software release and do not establish biological validity.
