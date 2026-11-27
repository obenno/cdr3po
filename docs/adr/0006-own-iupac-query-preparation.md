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
public and Serde identity is exactly `iupac-query-preparation/1`; the incidental
kebab-case spelling `iupac-query-preparation-v1` is rejected.

## Evidence and claim boundary

Ticket #19 qualifies only one replacement immutable `0.2.0` candidate against
the existing ACGT regression suite and controlled Human IGH forward-result
ambiguity evidence. That ambiguity evidence covers every `RYSWKMBDHVN` code at
eight placements, with raw-code, explicit-`N`, and unchanged-source controls,
including the historical `natural-v1-human-igh-001` index-250 probe.

Two controlled searches covering 1,200 original/reverse-complement inputs found
no approved `rev_comp=T` result source. The qualification therefore binds a
validated `cdr3po.reverse-result-unavailability/1` object and retains only the
`forward-result` orientation class; it does not turn source unavailability into
a reverse-result or reverse-oriented input claim. Mouse ambiguity and IGK/IGL
ambiguity are likewise outside this qualification. The runtime may process
those inputs, but ticket #19 does not describe their outcomes as qualified
compatibility behavior.

## Invalidation

Any change to a preparation rule, TRUST4 ambiguity mechanic, profile revision,
policy serialization, reference identity, invocation, comparator field,
candidate byte, or controlled evidence identity invalidates this qualification
and requires a new immutable candidate plus complete requalification. A sealed
candidate is never altered or repacked; any package-byte correction consumes a
new candidate identity and one fresh successful pack allowance.
