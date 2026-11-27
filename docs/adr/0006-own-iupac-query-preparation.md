# Rust owns one versioned IUPAC query-preparation pass

Status: accepted

## Decision

The Annotation Runtime prepares every public raw query exactly once under
`iupac-query-preparation/1`. It removes the exact ECMAScript whitespace set,
uppercases and preserves `ACGTRYSWKMBDHVN`, and maps each other non-whitespace
Unicode scalar to one `N`. It rejects raw input over 4,096 UTF-8 bytes before
preparation and prepared input over 1,024 bytes before annotation allocation.
The private `PreparedQuery` produced by that pass is the value used for
execution, result validation, provenance, profile metadata, and diagnostics.

JavaScript, CLI, native ABI, and WASM adapters remain transport-only. Literal
`N` alone retains the pinned TRUST4 wildcard and k-mer-invalidating behavior.
The other ambiguity symbols retain the pinned TRUST4 numeric and exact-
comparison mechanics; this decision does not introduce generic IUPAC set or
complement semantics.

Human, Mouse, and repository-test profiles bind revision 2 to this policy. They
remain pending unless exact qualification evidence applies. The authoritative
public policy identity is `QueryPreparationPolicyId::as_str()`. The enum's
incidental Serde spelling remains `iupac-query-preparation-v1` in the sealed
ticket #19 bytes; changing it to the public slash spelling changes compiled WASM
bytes and is deferred to final ticket #13's replacement candidate.

## Evidence and claim boundary

Ticket #19 qualifies only the sealed `0.2.0` candidate against the existing ACGT
regression suite and controlled Human IGH forward-result ambiguity evidence.
That ambiguity evidence covers every `RYSWKMBDHVN` code at eight placements,
with raw-code, explicit-`N`, and unchanged-source controls, including the
historical `natural-v1-human-igh-001` index-250 probe.

No approved source establishes reverse-result ambiguity or reverse-oriented
input claims. Mouse ambiguity and IGK/IGL ambiguity are likewise outside this
qualification. The runtime may process those inputs, but ticket #19 does not
describe their outcomes as qualified compatibility behavior.

## Invalidation

Any change to a preparation rule, TRUST4 ambiguity mechanic, profile revision,
reference identity, invocation, comparator field, sealed candidate byte, or
controlled evidence identity invalidates this qualification and requires a new
candidate plus complete requalification. Ticket #19's candidate has already
consumed its sole successful pack allowance; documentation, tooling, and test
integration changes may reconcile against it only when the preparation gate
proves that qualification-relevant package and Rust source bytes did not drift.
