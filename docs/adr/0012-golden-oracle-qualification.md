# Reuse one golden oracle per pinned TRUST4 version

Status: accepted

## Context

The original workspace held two oracle manifests, an ambiguity contract and
an ambiguity corpus identity. Those four files are unavailable. The repository
preserves both query sets, their expected results and the checksums of the
commands, per-row outputs and normalized diagnostics. Two independent TRUST4
v1.1.10 passes reproduced those checksums for all 564 queries.

## Decision

Generate the golden oracle once per pinned TRUST4 version. Starting with
cdr3po 1.3.0, every release uses the [pinned reproduction
receipt](../../qualification/oracle/evidence/generation-manifest.json) and
the golden bundle from the archived source automatically. Only synthetic tests
can supply their own oracle files. A mismatch fails qualification.

Regenerate the baseline only when upgrading TRUST4. Review the upstream commit,
executable, environment lock, references, query sets, invocation and output
changes together. Release checks never run TRUST4 or rewrite expected results.

The original dataset selection and reverse-result searches remain historical.
Record the selection digest from the frozen corpus and the search results from
the ambiguity contract. The new receipt covers only the committed queries.

## Consequences

Each candidate gets fresh copies of the inputs in its controlled workspace.
Candidate and distribution checks verify their identity again. Preserve the
four-interface, two-pass comparison, mutation tests, sealed package and
distribution checks, research limitations and separate publication approval.
This decision leaves all v1.2.0 acceptance records unchanged.
