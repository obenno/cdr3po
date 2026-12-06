# cdr3po

cdr3po is a product-neutral Rust reimplementation of the TRUST4 standalone V(D)J annotation path. The initial engine and native/WASM C ABI were adapted from AbStitcher's source-aligned implementation.

## Current Interfaces

- A deep typed Rust `AnnotationRuntime` with one atomic `load()` operation and
  one retained singleton `annotate()` operation. It accepts bounded strict
  custom references or verified compressed Reference Packs plus canonical
  manifest metadata.
- The pre-runtime `Annotator::from_combined_fasta()` / `annotate()` interface
  remains as a temporary compatibility adapter over `AnnotationRuntime`.
- A checked `AnnotationResult` (`cdr3po.annotation/1`) contract with 1-based
  inclusive coordinates, preserved inside deterministic
  `cdr3po.annotation/2` records with Annotation Provenance.
- The `cdr3po` native CLI.
- An ESM-only `@obenno/cdr3po` package with a side-effect-free root and
  `@obenno/cdr3po/direct` asynchronous initialization, synchronous singleton
  annotation, and deterministic disposal over a retained Rust/WASM runtime;
  `@obenno/cdr3po/worker` adds asynchronous FIFO annotation, bounded pending
  work, and synchronous deterministic teardown over one Direct Annotator in a
  browser module worker.
- An internal low-level WASM transport ABI. Ordinary package consumers do not
  manage allocators, pointers, handles, or returned-string lifetimes.
- The `compare-trust4` diagnostic and strict singleton comparison CLI.

`AnnotationRuntime` owns query preparation, gzip decompression, compressed/raw
integrity checks, strict FASTA validation, target-independent limits, profile
binding, retained TRUST4 context construction, singleton annotation, result
assembly, provenance, and result checking. The CLI, comparator, JSON
serialization path, and low-level WASM adapter delegate through that module
rather than constructing their own annotation contexts. The TRUST4
implementation, private germline database types, and raw result-conversion
helpers remain implementation details; no permissive reference-FASTA bypass
remains.

The current `iupac-query-preparation/1` policy removes exactly ECMAScript
whitespace, uppercases and preserves `ACGTRYSWKMBDHVN`, maps every other
non-whitespace Unicode scalar one-for-one to `N`, rejects an empty prepared
query, and caps the prepared value at 8,192 bytes (`runtime-limits/2`). These preserved ambiguity
symbols follow pinned TRUST4 `v1.1.10` behavior; they are not general IUPAC
wildcards or set matches. Raw length-bearing transports remain capped at 32,768
complete UTF-8 bytes before preparation.

The exported immutable Human BCR and Mouse BCR descriptors (revision 3 under
`runtime-limits/2`) bind exact pack identities, TRUST4 baseline,
corpus/invocation evidence, and the ordered 20-field contract. Their `1.1.0`
profile qualification remains `pending` (`PROFILE_NOT_QUALIFIED`) until the
exact `1.1.0` tarball completes controlled qualification; prior `1.0.0`
evidence (`cdr3po-1.0.0-bcr-qualification-2026-12-06`) applies only to `1.0.0`.
Known out-of-profile scope returns `PROFILE_SCOPE_MISMATCH`; unspecified scope
and custom references remain explicitly unqualified. Exact historical sidecars
remain outside Git and are assembled deterministically into the `@obenno/cdr3po`
npm package. See [Compatibility Profiles and Reference Packs](docs/compatibility-profiles.md)
for the Rust/CLI contract, numeric limits, byte policies, and examples.

Controlled package assembly includes exact `human-bcr@1` and `mouse-bcr@1`
sidecars plus canonical `references/manifest.json` while keeping raw sidecars
and candidate tarballs outside Git. Built-in Direct
initialization uses the same Rust Reference Pack verifier and `locateAsset` seam
as custom-reference loading. Qualification rows, oracle output, upstream
downloads, and rights-research captures remain excluded. See
[Direct Annotator](docs/direct-annotator.md) and
[Exact Reference Packs and Controlled Package Assembly](docs/reference-packs.md).
See [Worker Annotator](docs/worker-annotator.md) for FIFO capacity, module-worker
hosting, terminal failures, exact-profile asset resolution, and cleanup.
See the [assembly guide](docs/reference-packs.md) for the sealed local package
workflow. In the matching source checkout, `docs/browser-example.md` and
`examples/browser/` show how to load assets and use the Direct and Worker
Annotators. Distribution Qualification runs this localhost example against the
same sealed bytes used for candidate qualification.

The current source-alignment baseline is TRUST4 `v1.1.10` at commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`. See `TRUST4_PORT.md` for the exact `v1.1.9` to `v1.1.10` delta classification, ported behavior, evidence boundary, and unsupported behavior. Source reconciliation does not by itself claim formal oracle parity or qualification.

## Development

Use the pinned Pixi environment:

```bash
pixi run fmt
pixi run check
pixi run test
pixi run build
pixi run wasm-build
pixi run wasm-parity
pixi run wasm-runtime-lifecycle
pixi run package-build
pixi run package-types
pixi run package-test
pixi run package-inventory
pixi run worker-browser-smoke
pixi run browser-example-test
pixi run reference-pack-test
pixi run architecture-contract-test
pixi run runtime-architecture-test
pixi run corpus-replay-test
pixi run oracle-replay-test
pixi run ambiguity-oracle-replay-test
pixi run candidate-native-build-test
pixi run candidate-preparation-test
pixi run candidate-qualification-test
pixi run candidate-surface-runners-test
pixi run distribution-qualification-test
# or run every pinned gate:
pixi run validate
```

Run the native CLI with a query and strict combined V/D/J/C FASTA:

```bash
pixi run annotate "ATGC..." reference.fa
```

The command preserves the checked legacy `AnnotationResult` JSON contract. Add
`--record` for an explicitly unqualified `cdr3po.annotation/2` custom-reference
record. Verified profile mode uses `--profile`, `--reference-pack`, and
`--manifest` and always emits the annotation/2 envelope. See
[Compatibility Profiles and Reference Packs](docs/compatibility-profiles.md) and
`TRUST4_PORT.md` for contracts and status.

The CLI bounds file reads before parsing or context construction. Combined and
split FASTA inputs share the 524,288-byte raw-reference policy (the split total
is aggregate), verified gzip input is capped at 65,536 bytes, and canonical
manifest input is capped at 65,536 bytes. Enforcement reads at most one sentinel
byte above each ceiling and does not rely on file-size metadata. The shared Rust
manifest parser also enforces the ceiling before UTF-8/JSON processing. Split
V/D/J input remains a migration form whose file positions supply segment kinds,
but it uses the same strict byte, syntax, alphabet, duplicate, record, and limit
checks as combined custom references.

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
