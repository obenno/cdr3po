# Keep qualification at the release level

Status: accepted

Amends [ADR-0008](0008-drop-required-scope-pairing-and-pure-trust4-qualification.md). [ADR-0012](0012-golden-oracle-qualification.md) governs the release comparison.

## Context

Agreement with saved TRUST4 results measures software behavior on a fixed test set. An individual gene call cannot establish sample origin, sequence quality or biological validity. A status on each record confused these separate questions.

## Decision

In cdr3po 1.3.0, use `cdr3po.annotation/3` and `cdr3po.annotation-provenance/2`. Remove per-record qualification and per-profile qualification states and evidence IDs. Keep profile revision 5 and use `cdr3po.compatibility-profile/2` for the descriptor. Retire the previous private WASM validation handshake in favor of `cdr3po.runtime-validation/4`.

Keep version, algorithm, reference and policy identities. Copy each supplied `organism` and `locus` independently from the validated request into provenance. Omit missing keys. Do not infer values from the reference or alignment. Preserve the existing scope conflict checks and the legacy result-only projection.

## Consequences

Readers must recognize the new schema. Older records keep their original meaning. Reject missing, added or changed scope evidence when checking a record against its request. Keep existing release tests, coverage limits, publication controls and archived evidence. Only release reports describe agreement with TRUST4.
