---
title: Rust library
description: Load a custom FASTA or verified BCR pack in Rust, reuse AnnotationRuntime for single queries and handle typed failures.
---

Use `AnnotationRuntime` to load one reference and annotate multiple independent queries in a native Rust program. For a single shell invocation, use the [native CLI](/cdr3po/guides/rust-and-cli/).

## Prerequisites

To compile a Rust application, install Rust (or use the pinned toolchain from the [Linux source build instructions](/cdr3po/getting-started/installation/#build-from-source-on-linux-optional)). For the optional verified-pack example, install `@axonflux/cdr3po-wasm@1.4.0` in your project directory.

## 1. Add the crate dependency

Create a new binary project:

```bash
cargo new --bin reader
cd reader
```

In `Cargo.toml`, add `cdr3po` under `[dependencies]` using the repository tag (or an absolute `path` to a local checkout):

```toml
cdr3po = { git = "https://github.com/obenno/cdr3po.git", tag = "v1.4.0" }
```

## 2. Load one reference and handle each query

Replace `src/main.rs` with the following program. The first input demonstrates a recoverable error. The second produces a record without rebuilding the reference index.

```rust
use cdr3po::{
    AnnotationRequest, AnnotationRuntime, Cdr3poError, Cdr3poErrorCode,
    ProfileSelection, ReferenceEncoding, ReferenceInput,
    RuntimeConfig, RuntimeLimitPolicyId,
};

const TOY_FASTA: &[u8] = b"\
>IGHV-port*01\n\
ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT\n\
>IGHD1-port*01\n\
GGGACGTT\n\
>IGHJ-port*01\n\
TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG\n";

fn main() -> Result<(), Cdr3poError> {
    let runtime = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(TOY_FASTA, ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })?;
    for sequence in ["  ", "ac gt?"] {
        let request = AnnotationRequest { sequence };
        match runtime.annotate(request) {
            Ok(record) => print!("{}", record.to_json()?),
            Err(err) if err.code() == Cdr3poErrorCode::QueryRequired => {
                eprintln!("Skipping empty query");
            }
            Err(err) => return Err(err),
        }
    }
    Ok(())
}
```

Run from `reader/`:

```bash
cargo run
```

Look for `Skipping empty query` on stderr and `"sequence": "ACGTN"` in the stdout record. Check `provenance.reference.kind` for `"custom"`. For gzip bytes, choose `ReferenceEncoding::Gzip` instead of `Fasta`.

## 3. Use a verified pack

If you installed `@axonflux/cdr3po-wasm@1.4.0` in `reader/`, replace `src/main.rs` with this program and run `cargo run`. The example reads the pack at runtime.

```rust
use cdr3po::{
    AnnotationRequest, AnnotationRuntime, ProfileId, ProfileSelection,
    ReferenceInput, ReferencePackManifest, RuntimeConfig, RuntimeLimitPolicyId,
};
use std::{error::Error, fs, path::Path};

fn main() -> Result<(), Box<dyn Error>> {
    let refs = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("node_modules/@axonflux/cdr3po-wasm/references");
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
    })?;
    print!("{}", record.to_json()?);
    Ok(())
}
```

Expect `packId: "human-bcr@1"` and `vCall.id: "IGHV3-11*01"`. A `null` junction is expected for this fragment. See [Reference Packs](/cdr3po/guides/reference-packs/) if verification fails.

### Update a Rust caller from 1.2.0

In 1.3.0, `QueryScopeEvidence`, `Cdr3poErrorCode::ProfileScopeMismatch`, `Cdr3poErrorDetails::{Scope, Locus}`, and `provenance.{organism, locus}` are removed. Construct requests as `AnnotationRequest { sequence }` and drop any match arms on `ProfileScopeMismatch` or `Scope`/`Locus` error details.

## Runtime API and ownership

The runtime owns the loaded context. Drop it when you no longer need the reference. Use these public interfaces to inspect results and handle errors:

| API | Behavior |
|---|---|
| `AnnotationRuntime::load(RuntimeConfig)` | Returns `Result<AnnotationRuntime, Cdr3poError>` after checking the reference and building the index |
| `runtime.annotate(AnnotationRequest)` | Borrows the runtime and returns `Result<AnnotationRecord, Cdr3poError>` |
| `record.result()`, `record.provenance()`, `record.to_json()` | Access checked data or serialize the full record. Record fields are private |
| `runtime.annotate_batch(requests)` | Pass exactly one request. Empty and multi-request batches return `RESOURCE_LIMIT_EXCEEDED`. Use a loop for multiple queries |
| `err.code()`, `err.details()`, `err.message()` | Match `Cdr3poErrorCode` variants such as `QueryInvalid` or `QueryRequired`. Inspect `Cdr3poErrorDetails` for context. Use messages for display |
| `runtime_limits_v2()`, `compatibility_profiles()`, `compatibility_profile(ProfileId)` | Inspect the [limits](/cdr3po/reference/contracts-and-limits/) and [profile definitions](/cdr3po/reference/compatibility-profiles/) |
| `Annotator::from_combined_fasta` | Legacy custom-reference adapter. Use `AnnotationRuntime` for provenance |
