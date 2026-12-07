---
title: Rust Library & Native CLI
description: Use AnnotationRuntime in native Rust and run the cdr3po and compare-trust4 CLIs.
---

The Rust crate `cdr3po` (`v1.1.0`) provides the native library and command-line binaries for server pipelines, desktop tooling, and batch bioinformatics workflows. It implements the same TRUST4 `v1.1.10` annotation engine, reference checks, resource bounds, and deterministic JSON output used by the JavaScript/WebAssembly package.

## Native Rust API (`AnnotationRuntime`)

### Loading a Verified Reference Pack

```rust
use cdr3po::{
    AnnotationRequest, AnnotationRuntime, Organism, ProfileId, ProfileSelection,
    QueryScopeEvidence, ReceptorLocus, ReferenceInput, ReferencePackManifest,
    RuntimeConfig, RuntimeLimitPolicyId,
};

let manifest = ReferencePackManifest::from_bytes(manifest_bytes)?;
let entry = manifest.entry_for_profile(ProfileId::HumanBcr)?;

let runtime = AnnotationRuntime::load(RuntimeConfig {
    reference: ReferenceInput::verified_pack(pack_gzip_bytes, entry),
    profile: ProfileSelection::BuiltIn(ProfileId::HumanBcr),
    limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
})?;

let record = runtime.annotate(AnnotationRequest {
    sequence: "CAGGTGCAGCTGGTGGAGTCTGGG...",
    scope: QueryScopeEvidence::Known {
        organism: Organism::Human,
        locus: ReceptorLocus::Igh,
    },
})?;

println!("{}", record.to_json()?);
```

### Loading a Custom Reference

```rust
use cdr3po::{
    AnnotationRequest, AnnotationRuntime, ProfileSelection, QueryScopeEvidence,
    ReferenceEncoding, ReferenceInput, RuntimeConfig, RuntimeLimitPolicyId,
};

let runtime = AnnotationRuntime::load(RuntimeConfig {
    reference: ReferenceInput::custom(fasta_bytes, ReferenceEncoding::Fasta), // or ReferenceEncoding::Gzip
    profile: ProfileSelection::Custom,
    limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
})?;

let record = runtime.annotate(AnnotationRequest {
    sequence: "CAGGTGCAGCTGGTGGAGTCTGGG...",
    scope: QueryScopeEvidence::Unspecified,
})?;
```

### Handling Typed Errors in Rust

All fallible operations return `Result<_, Cdr3poError>`. Match on `err.code()` rather than parsing human-readable message strings:

```rust
use cdr3po::{Cdr3poErrorCode, AnnotationRequest, QueryScopeEvidence, Organism, ReceptorLocus};

match runtime.annotate(AnnotationRequest {
    sequence: input_seq,
    scope: QueryScopeEvidence::Known {
        organism: Organism::Human,
        locus: ReceptorLocus::Igh,
    },
}) {
    Ok(record) => {
        println!(
            "V={} J={} CDR3={}",
            record.result.v_call.as_ref().map(|c| c.id.as_str()).unwrap_or("-"),
            record.result.j_call.as_ref().map(|c| c.id.as_str()).unwrap_or("-"),
            record.result.junction.as_ref().map(|j| j.amino_acids.as_str()).unwrap_or("-"),
        );
    }
    Err(err) => match err.code() {
        Cdr3poErrorCode::QueryRequired
        | Cdr3poErrorCode::QueryInvalidCharacter
        | Cdr3poErrorCode::ResourceLimitExceeded => {
            eprintln!("Invalid input sequence ({:?})", err.code());
        }
        Cdr3poErrorCode::ProfileScopeMismatch => {
            eprintln!("Scope does not match the loaded compatibility profile");
        }
        other => eprintln!("Annotation failed ({:?}): {}", other, err.message()),
    },
}
```

### Key Public Types & Functions

| Symbol | Purpose |
|---|---|
| `AnnotationRuntime::load(RuntimeConfig)` | Atomic reference verification, decompression, strict FASTA parsing, and TRUST4 context build |
| `AnnotationRuntime::annotate(&self, AnnotationRequest)` | Singleton annotation returning `Result<AnnotationRecord, Cdr3poError>` |
| `AnnotationRuntime::annotate_batch(&self, requests)` | Enforces `public_batch_size == 1` (`RESOURCE_LIMIT_EXCEEDED` if `!= 1`) |
| `ReferencePackManifest::from_bytes` / `from_json` | Bounded manifest parser (≤ 65,536 B before UTF-8/JSON decoding) |
| `compatibility_profiles()` / `compatibility_profile(ProfileId)` | Immutable rev-3 `human-bcr` and `mouse-bcr` descriptors |
| `runtime_limits_v2()` | Returns exact `runtime-limits/2` numeric ceilings |
| `COMPARED_FIELDS` | Ordered 20-field AIRR comparator slice |
| `Annotator::from_combined_fasta` / `annotate` | Legacy compatibility adapter delegating to `AnnotationRuntime` (custom, unspecified scope) |

---

## Native CLI (`cdr3po`)

`cdr3po` supports exactly three invocation forms. All accept `--` as an end-of-options separator and `--flag=value` or `--flag value` syntax, and exit with code `1` on failure.

### 1. Verified Reference Pack Mode

Always outputs `cdr3po.annotation/2` JSON on `stdout` and `cdr3po.error/1` JSON on `stderr`:

```bash
cdr3po \
  --profile human-bcr \
  --reference-pack /path/to/human-bcr@1.fa.gz \
  --manifest references/manifest.json \
  --organism human \
  --locus IGH \
  "CAGGTGCAGCTGGTGGAGTCTGGG..."
```

- `--profile`: `human-bcr` or `mouse-bcr`
- `--organism` (`human` | `mouse`) and `--locus` (`IGH` | `IGK` | `IGL` | `TRA` | `TRB` | `TRD` | `TRG`) must be passed together, and only in verified-profile mode.
- Omitting both `--organism` and `--locus` sets `QueryScopeEvidence::Unspecified` (`reason: "SCOPE_UNVERIFIED"`).

**Extracting fields in a shell pipeline with `jq`:**

```bash
cdr3po \
  --profile human-bcr \
  --reference-pack /path/to/human-bcr@1.fa.gz \
  --manifest references/manifest.json \
  --organism human \
  --locus IGH \
  "CAGGTGCAGCTGGTGGAGTCTGGG..." \
  | jq -r '[
      .result.vCall.id // "",
      .result.dCall.id // "",
      .result.jCall.id // "",
      .result.junction.aminoAcids // "",
      (.result.junction.productive // ""),
      .provenance.qualification.status
    ] | @tsv'
```

### 2. Combined Custom FASTA Mode

```bash
# Legacy checked AnnotationResult JSON on stdout (plain error text on stderr)
cdr3po "CAGGTGCAGCTGGTGGAGTCTGGG..." combined-vdj.fa

# Full cdr3po.annotation/2 record on stdout (cdr3po.error/1 JSON on stderr)
cdr3po --record "CAGGTGCAGCTGGTGGAGTCTGGG..." combined-vdj.fa
```

### 3. Split V/D/J Custom FASTA Mode (Migration Adapter)

```bash
cdr3po --record "CAGGTGCAGCTGGTGGAGTCTGGG..." v.fa d.fa j.fa
```

- File positions supply segment kinds (`V`, `D`, `J`), using the same strict FASTA syntax, alphabet, and limit checks as combined custom FASTA.
- `provenance.reference.rawSha256` is the SHA-256 of the raw byte concatenation `V || D || J`.

### Bounded File Reads

The CLI reads at most `limit + 1` sentinel bytes before parsing and never trusts filesystem `stat` metadata:

- Combined or aggregate split FASTA: **`524,288` bytes**
- Verified `.fa.gz` reference pack: **`65,536` bytes**
- Canonical `manifest.json`: **`65,536` bytes**

---

## Comparator CLI (`compare-trust4`)

Diagnostic and strict singleton comparator against TRUST4 AIRR TSV output:

```bash
# Compare against a TRUST4 AIRR TSV
compare-trust4 [--engine trust4-port|prototype] <trust4-airr.tsv> <combined-vdj-c.fasta> [sequence_id]

# Strict singleton mode (alias: --strict)
compare-trust4 --mode singleton <trust4-airr.tsv> <queries.fasta> <combined-vdj-c.fasta>
```
