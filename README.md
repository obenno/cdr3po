# cdr3po

cdr3po is a product-neutral Rust reimplementation of the TRUST4 standalone V(D)J annotation path. The initial engine and native/WASM C ABI were adapted from AbStitcher's source-aligned implementation.

## Current Interfaces

- A typed Rust library centered on `Annotator::from_combined_fasta()` and `Annotator::annotate()`.
- A checked `AnnotationResult` JSON contract with 1-based inclusive coordinates.
- The `cdr3po` native CLI.
- A neutral low-level WASM C ABI using `cdr3po_alloc`, `cdr3po_dealloc`, `cdr3po_annotate_json`, and `cdr3po_free_string`.
- The `compare-trust4` diagnostic and strict singleton comparison CLI.

The high-level ESM package for npm and Bun is not implemented yet. The low-level WASM ABI exists to support that adapter; browser applications should not integrate directly with its allocator functions as their long-term interface.

The current source-alignment baseline is TRUST4 `v1.1.9` at commit `40373e451152750c8bd4371bc6458685223f1800`. See `TRUST4_PORT.md` for the exact inherited evidence boundary and unsupported behavior.

## Development

Use the pinned Pixi environment:

```bash
pixi run check
pixi run test
pixi run build
pixi run wasm-build
pixi run wasm-parity
pixi run architecture-contract-test
pixi run corpus-replay-test
```

Run the native CLI with a query and combined V/D/J/C FASTA:

```bash
pixi run annotate "ATGC..." reference.fa
```

The command emits the checked `AnnotationResult` JSON contract. See `TRUST4_PORT.md` for port and compatibility status.

## Qualification Corpus Replay

Deterministic replay tooling and the safe source/output identity contracts for
`qualification-natural-v1` live in `qualification/corpus/`. The selected 300
natural queries, complete OAS downloads, donor values, and row-level generated
manifest remain in approved controlled storage and are intentionally absent
from Git and npm pending a separate corpus release review. The tooling does not
download, upload, publish, or otherwise redistribute source or selected data.

See `qualification/corpus/README.md` for exact controlled input placement,
hash-verified replay, attribution, release status, and deterministic validation.

cdr3po is for research use only and is not validated for clinical diagnosis or
treatment.
