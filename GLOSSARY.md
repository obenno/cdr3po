# cdr3po Domain Language

This glossary distinguishes evidence about annotation behavior from evidence about how the engine is packaged and executed.

## Validation Evidence

**Contract Validation**:
Evidence that an annotation result has the exact supported structure and satisfies the engine's declared field and coordinate invariants.
_Avoid_: Result validation, parity validation

**Cross-target Conformance**:
Evidence that cdr3po's native and WebAssembly targets produce the same annotation result for the same inputs.
_Avoid_: TRUST4 parity, platform validation

**TRUST4 Oracle Parity**:
Evidence that cdr3po agrees with a pinned TRUST4 version on a precisely identified reference, query corpus, invocation, and set of compared fields.
_Avoid_: General parity, source alignment, result validation

**Distribution Qualification**:
Evidence that the packed release artifact installs, initializes, loads a reference, annotates, reports failures, and releases resources in each claimed consumer environment. It does not establish authority to redistribute the artifact's biological data.
_Avoid_: Build success, package validation

**Qualification Corpus**:
A versioned, provenance-bound set of natural query sequences used to establish a compatibility-qualified scope. Synthetic and reference-derived fixtures may support tests but do not substitute for its natural-sequence evidence.
_Avoid_: Test fixtures, example sequences

## Compatibility Scope

**Compatibility-qualified Scope**:
The exact organisms, immune-receptor loci, reference identities, invocation, corpus, and compared fields for which TRUST4 oracle parity has been demonstrated.
_Avoid_: Anything the engine can parse, general organism support

**Singleton Annotation**:
Annotation of one query whose result cannot be influenced by any other query processed before, after, or alongside it.
_Avoid_: One-row batch annotation

**Reference Pack**:
An identified biological reference input together with its provenance, redistribution terms, integrity digest, and declared organism and loci.
_Avoid_: Embedded engine data, anonymous FASTA

**Reference Pack Identity**:
The immutable content identity of a reference pack, determined from its exact uncompressed bytes rather than a particular transport encoding.
_Avoid_: Package version, gzip filename

**Compatibility Profile**:
A named compatibility-qualified scope that binds one organism and receptor scope to an exact TRUST4 baseline, reference pack, oracle corpus, invocation, and compared-field set.
_Avoid_: Runtime mode, inferred organism

**Human BCR Profile**:
The first-release compatibility profile for human IGH, IGK, and IGL annotation against the pinned unmodified TRUST4 human reference.
_Avoid_: Human immune-receptor support

**Mouse BCR Profile**:
The first-release compatibility profile for mouse IGH, IGK, and IGL annotation against the pinned unmodified TRUST4 mouse reference.
_Avoid_: Universal mouse support, mouse TCR support

**Annotation Provenance**:
The versioned identity attached to a result that records the cdr3po engine, algorithm, compatibility profile, reference digest, TRUST4 baseline, and qualification status.
_Avoid_: Process log, package version alone

**Compatibility-qualified Result**:
An annotation produced with an exact approved compatibility profile reference and within that profile's organism and receptor scope.
_Avoid_: Any result produced by the same algorithm

**Direct Annotator**:
An in-process annotator whose initialization loads one reference and whose singleton annotation call executes synchronously after initialization.
_Avoid_: Worker annotator, asynchronous engine

**Worker Annotator**:
A browser module-worker client that presents asynchronous singleton annotation while owning one direct annotator inside the worker.
_Avoid_: Threaded engine, background retry service

## Release Governance

**Publication Gate**:
A release condition, separate from technical qualification, that prohibits registry upload and other external distribution until its stated evidence and component-specific authorization exist.
_Avoid_: Test gate, release checklist item

**Deferred Publication**:
The state in which a package candidate and exact reference packs may be implemented, packed locally, and qualified under controlled access but cannot be uploaded or distributed externally while the publication gate remains open.
_Avoid_: Cancelled release, failed qualification

**Written Redistribution Clarification**:
A retained statement from an identified authorized authority confirming the exact historical transformed bytes, covered components, hosting and copying rights, commercial recipients, downstream redistribution, and required notices for the intended package.
_Avoid_: Assumed permission, technical provenance

**Component Rights Closure**:
Evidence that every independently sourced component in a composite reference pack is either covered by an authority empowered to license it or has its own adequate redistribution basis.
_Avoid_: Whole-file assumption, upstream project license

**Controlled Internal Staging**:
Retention of a candidate only on approved local, self-hosted, or organization-controlled systems whose access, logs, artifacts, backups, and service terms cannot expose it beyond authorized personnel.
_Avoid_: Private npm, npm staged publishing, hosted preview
