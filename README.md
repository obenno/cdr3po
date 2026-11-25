# cdr3po

cdr3po is a product-neutral Rust reimplementation of the TRUST4 standalone V(D)J annotation path. The initial engine and native/WASM C ABI were adapted from AbStitcher's source-aligned implementation.

## Current Interfaces

- A deep typed Rust `AnnotationRuntime` with one atomic `load()` operation and
  one retained singleton `annotate()` operation. The first tracer accepts the
  legacy custom FASTA path and returns the existing checked result projection.
- The pre-runtime `Annotator::from_combined_fasta()` / `annotate()` interface
  remains as a temporary compatibility adapter over `AnnotationRuntime`.
- A checked `AnnotationResult` JSON contract with 1-based inclusive coordinates.
- The `cdr3po` native CLI.
- A neutral low-level WASM C ABI using `cdr3po_alloc`, `cdr3po_dealloc`, `cdr3po_annotate_json`, and `cdr3po_free_string`.
- The `compare-trust4` diagnostic and strict singleton comparison CLI.

`AnnotationRuntime` owns query preparation, legacy custom-reference parsing,
retained TRUST4 context construction, singleton annotation, result assembly,
and result checking. The CLI, comparator, JSON serialization path, and low-level
WASM adapter now delegate through that module rather than constructing their own
annotation contexts. The TRUST4 implementation, permissive parser/database
types, and raw result-conversion helpers are private implementation details.

The exported configuration types reserve the approved seams for verified
Reference Packs, Compatibility Profiles, target-independent Runtime Limit
Policies, query scope evidence, and typed errors. This migration does **not**
implement the exact built-in packs, choose numeric limits, tighten FASTA rules,
change inherited IUPAC behavior, add `cdr3po.annotation/2` provenance, or claim
qualification; those remain dedicated follow-up work.

The high-level ESM package for npm and Bun is not implemented yet. The low-level WASM ABI exists to support that adapter; browser applications should not integrate directly with its allocator functions as their long-term interface.

The current source-alignment baseline is TRUST4 `v1.1.10` at commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`. See `TRUST4_PORT.md` for the exact `v1.1.9` to `v1.1.10` delta classification, ported behavior, evidence boundary, and unsupported behavior. Source reconciliation does not by itself claim formal oracle parity or qualification.

## Development

Use the pinned Pixi environment:

```bash
pixi run check
pixi run test
pixi run build
pixi run wasm-build
pixi run wasm-parity
pixi run architecture-contract-test
pixi run runtime-architecture-test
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
