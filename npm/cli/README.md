# @axonflux/cdr3po — native CLI

Use `cdr3po` for V(D)J annotation and `compare-trust4` for TRUST4 comparisons. cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

**Upgrading from `@obenno/cdr3po`?** Starting in 1.4.0, all six npm packages publish under the `@axonflux` org scope (`@axonflux/cdr3po` for the CLI and `@axonflux/cdr3po-wasm` for the JavaScript/TypeScript SDK). Historical `1.0.0`–`1.3.0` releases remain on `@obenno/*`.

## Install the CLI

Use Node.js 22 or later and npm on Linux x64 or arm64 (glibc 2.27+), macOS arm64, or Windows x64. Install the CLI in a writable global npm directory:

```sh
npm install -g --include=optional @axonflux/cdr3po@1.4.0
cdr3po --version
cdr3po --help
```

Expect `cdr3po 1.4.0`. For a single run, use `npx @axonflux/cdr3po@1.4.0 --help`.

npm installs the native tools as a platform-specific optional dependency. If the package is missing, reinstall with `--include=optional`. The launcher never downloads binaries or reference packs.

`--profile` uses reference packs from the matching `@axonflux/cdr3po-wasm` installation. Set `CDR3PO_REFERENCES_DIR` to select another installed directory containing `manifest.json` and the packs. See the [native CLI reference](https://obenno.github.io/cdr3po/guides/rust-and-cli/) for examples and exit codes.

## Check one annotation

```sh
cdr3po --profile human-bcr CAGGTGCAGCTGGTGGAGTCTGGG
```

Expect `result.vCall.id` to be `IGHV3-11*01` and `provenance.reference.packId` to be `human-bcr@1` in the `cdr3po.annotation/3` record. You choose the reference and interpret the calls. TRUST4 comparisons test the software release and do not establish biological validity.
