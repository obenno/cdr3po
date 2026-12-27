# Remove caller scope metadata and CLI `--engine` flags

Status: accepted

Amends [ADR-0008](0008-drop-required-scope-pairing-and-pure-trust4-qualification.md), [ADR-0009](0009-cli-reference-selection.md), and [ADR-0013](0013-release-only-qualification.md). Completes the CLI `--engine` removal planned in [ADR-0005](0005-deep-annotation-runtime.md).

## Context

After [ADR-0013](0013-release-only-qualification.md) moved qualification to the release level, per-request `organism` and `locus` metadata no longer changed annotation results or qualification status. Retaining them across Rust, WASM, JavaScript, and the native CLI only echoed caller metadata back into provenance and enforced `PROFILE_SCOPE_MISMATCH` checks that belong to the caller's own sample-handling policy.

Meanwhile, `--engine` on `cdr3po` was a single-value no-op (`trust4-port` only), and `--engine prototype` on `compare-trust4` forced every `AnnotationRuntime` instance to retain a duplicate germline database for an obsolete prototype path.

## Decision

In unreleased cdr3po `1.3.0`, keeping `cdr3po.annotation/3`, `cdr3po.annotation-provenance/2`, `cdr3po.runtime-validation/4`, and the inner `result.engine: "trust4-port"` field:

1. **Remove caller scope across all four surfaces (Rust, CLI, WASM ABI, JS/TS Direct and Worker):**
   - Remove `QueryScopeEvidence`, `PROFILE_SCOPE_MISMATCH`, `Cdr3poErrorDetails::{Scope, Locus}`, `provenance.organism`, `provenance.locus`, `binding.scope`, and CLI `--organism` and `--locus`.
   - Simplify `AnnotationRequest` to `{ sequence }` across Rust and JavaScript, remove the trailing `(organism, locus)` parameters from `cdr3po_runtime_annotate{,_bound}_json`, replace `cdr3po_prepare_scoped_query_binding_json` with `cdr3po_prepare_query_binding_json`, and drop `"scope"` from `cdr3po_validate_annotation_record_json` input.
   - Keep `Organism` and `ReceptorLocus` only on static profile and reference-manifest descriptors (`CompatibilityProfileDescriptor`, `ReferencePackManifestEntry`).

2. **Remove `--engine` from both `cdr3po` and `compare-trust4`:**
   - Reject `--engine` as an unknown CLI option on both binaries.
   - Remove the comparator's `prototype` engine mode and the duplicate germline database retained inside `AnnotationRuntime`.

## Consequences

- All four targets take only a reference (profile or custom) and a query sequence, matching upstream TRUST4 standalone invocation and keeping sample metadata policy outside the engine.
- `cdr3po.annotation-provenance/2` carries only runtime, algorithm, policy, profile, baseline, and reference identity; any injected `organism`, `locus`, or `qualification` field fails contract validation.
- Matching biological sample origin to the selected profile or custom reference remains the caller's responsibility.
