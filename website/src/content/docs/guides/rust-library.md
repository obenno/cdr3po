---
title: Rust library
description: Load a custom FASTA or verified BCR pack in Rust, reuse AnnotationRuntime for single queries and handle typed failures.
---

Use `AnnotationRuntime` to load one reference and annotate multiple independent queries in a native Rust program. For a single shell invocation, use the [native CLI](/cdr3po/guides/rust-and-cli/).

## Prerequisites

Use the [Linux source checkout and Pixi toolchain](/cdr3po/getting-started/installation/). The example assumes sibling directories `cdr3po/` and `reader/` and uses the checkout's synthetic FASTA. The optional verified example also needs `@obenno/cdr3po@1.3.0` installed under `reader/node_modules/`.

## 1. Add a local crate dependency

From the `cdr3po/` root, create a new binary project in an unused sibling directory:

```bash
pixi run cargo new --bin ../reader
```

In `../reader/Cargo.toml`, add this line under the existing `[dependencies]` heading:

```toml
cdr3po = { path = "../cdr3po" }
```

## 2. Load one reference and handle each query

Replace `../reader/src/main.rs` with the following program. The first input demonstrates a recoverable error. The second produces a record without rebuilding the reference index.

```rust
use cdr3po::{
    AnnotationRequest, AnnotationRuntime, Cdr3poError, Cdr3poErrorCode,
    ProfileSelection, QueryScopeEvidence, ReferenceEncoding, ReferenceInput,
    RuntimeConfig, RuntimeLimitPolicyId,
};

fn main() -> Result<(), Cdr3poError> {
    let fasta = include_bytes!("../../cdr3po/tests/fixtures/trust4_port_toy.fa");
    let runtime = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(fasta, ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })?;
    for sequence in ["  ", "ac gt?"] {
        let request = AnnotationRequest {
            sequence,
            scope: QueryScopeEvidence::Unspecified,
        };
        match runtime.annotate(request) {
            Ok(record) => println!("{}", record.to_json()?),
            Err(err) if err.code() == Cdr3poErrorCode::QueryRequired => {
                eprintln!("Skipping empty query");
            }
            Err(err) => return Err(err),
        }
    }
    Ok(())
}
```

Run from `cdr3po/`:

```bash
pixi run cargo run --manifest-path ../reader/Cargo.toml
```

Look for `Skipping empty query` on stderr and `"sequence": "ACGTN"` in the stdout record. The reference is custom, so `qualification.reason` is `CUSTOM_REFERENCE`. For gzip bytes, choose `ReferenceEncoding::Gzip` instead of `Fasta`.

## 3. Use a verified pack

If you installed the npm package in `reader/`, replace `main.rs` with this program. Run the same Cargo command from `cdr3po/`. The example reads a local installation at runtime rather than embedding a pack in your binary. `QueryScopeEvidence` accepts `Unspecified`, `Organism(Organism)`, `Locus(ReceptorLocus)`, or `Known { organism, locus }`.

```rust
use cdr3po::{
    AnnotationRequest, AnnotationRuntime, Organism, ProfileId, ProfileSelection,
    QueryScopeEvidence, ReceptorLocus, ReferenceInput, ReferencePackManifest,
    RuntimeConfig, RuntimeLimitPolicyId,
};
use std::{error::Error, fs, path::Path};

fn main() -> Result<(), Box<dyn Error>> {
    let refs = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("node_modules/@obenno/cdr3po/references");
    let manifest = ReferencePackManifest::from_bytes(&fs::read(refs.join("manifest.json"))?)?;
    let pack = fs::read(refs.join("human-bcr@1.fa.gz"))?;
    let profile = ProfileId::HumanBcr;
    let runtime = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::verified_pack(&pack, manifest.entry_for_profile(profile)?),
        profile: ProfileSelection::BuiltIn(profile),
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })?;
    let record = runtime.annotate(AnnotationRequest {
        sequence: "CAGGTGCAGCTGGTGGAGTCTGGG",
        scope: QueryScopeEvidence::Known {
            organism: Organism::Human,
            locus: ReceptorLocus::Igh,
        },
    })?;
    println!("{}", record.to_json()?);
    Ok(())
}
```

Expect `packId: "human-bcr@1"` and `vCall.id: "IGHV3-11*01"`. A `null` junction is expected for this fragment. See [Reference Packs](/cdr3po/guides/reference-packs/) if verification fails.

## Runtime API and ownership

The runtime owns the loaded context. Drop it when you no longer need the reference. Use these public interfaces to inspect results and handle errors:

| API | Behavior |
|---|---|
| `AnnotationRuntime::load(RuntimeConfig)` | Returns `Result<AnnotationRuntime, Cdr3poError>` after checking the reference and building the index |
| `runtime.annotate(AnnotationRequest)` | Borrows the runtime and returns `Result<AnnotationRecord, Cdr3poError>` |
| `record.result()`, `record.provenance()`, `record.to_json()` | Access checked data or serialize the full record. Record fields are private |
| `runtime.annotate_batch(requests)` | Pass exactly one request. Version 1.2.0 rejects empty and multi-request batches with `RESOURCE_LIMIT_EXCEEDED`. Use a loop for multiple queries |
| `err.code()`, `err.message()` | Match `Cdr3poErrorCode` variants such as `QueryInvalid` or `ProfileScopeMismatch`. Use messages for display |
| `runtime_limits_v2()`, `compatibility_profiles()`, `compatibility_profile(ProfileId)` | Inspect the [limits](/cdr3po/reference/contracts-and-limits/) and [profile definitions](/cdr3po/reference/compatibility-profiles/) |
| `Annotator::from_combined_fasta` | Legacy custom-reference adapter. Use `AnnotationRuntime` for provenance |
