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

**Annotation Runtime**:
The retained, immutable Rust module that exclusively loads one reference context, prepares singleton queries, annotates them, checks results, and assigns provenance through one native/WASM implementation.
_Avoid_: TRUST4 wrapper, adapter engine, annotation service

**Annotation Record**:
The versioned serialized envelope containing one checked annotation result and its deterministic Annotation Provenance.
_Avoid_: Raw TRUST4 output, unversioned result JSON

**Query Preparation Policy**:
A versioned definition of removable formatting, accepted nucleotide symbols, case handling, unsupported-symbol behavior, and the canonical query passed to annotation.
_Avoid_: Adapter normalization, incidental cleanup

**Query Scope Evidence**:
Optional caller-supplied organism and/or receptor-locus provenance supplied with a query; any supplied field is checked against the selected Compatibility Profile (`PROFILE_SCOPE_MISMATCH` on conflict), and neither field is required or inferred from a best hit.
_Avoid_: Best-hit organism inference, profile guess, mandatory organism+locus pairing

**Runtime Limit Policy**:
The versioned target-independent ceilings and checked-arithmetic rules applied to reference loading, retained context construction, and singleton annotation before public input reaches parity-sensitive allocation code.
_Avoid_: Worker queue capacity, host memory availability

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
A named immutable compatibility scope that binds one organism and receptor scope to an exact TRUST4 baseline, reference pack, query and limit policies, oracle corpus, invocation, and compared-field set. Its qualification state remains explicit until the bound evidence passes.
_Avoid_: Runtime mode, inferred organism

**Human BCR Profile**:
The first-release compatibility profile for human IGH, IGK, and IGL annotation against the pinned unmodified TRUST4 human reference.
_Avoid_: Human immune-receptor support

**Mouse BCR Profile**:
The first-release compatibility profile for mouse IGH, IGK, and IGL annotation against the pinned unmodified TRUST4 mouse reference.
_Avoid_: Universal mouse support, mouse TCR support

**Annotation Provenance**:
A deterministic versioned identity returned with a result that records the actual cdr3po algorithm and source baseline, Query Preparation Policy, Runtime Limit Policy, Compatibility Profile or custom status, reference digest, and qualification state.
_Avoid_: Process log, package version alone

**Compatibility-qualified Result**:
An annotation produced with an exact qualified Compatibility Profile reference that satisfies the profile's result-level scope checks (forward pure-ACGT result, or forward Human IGH ambiguity when locus `IGH` is supplied) without a conflicting caller scope claim.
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

**Redistribution Evidence Review**:
A release approver's recorded decision about whether the applicable terms cover a component in the intended distribution. The review can rely on published licenses, provider policies and provenance; correspondence with a rights holder is another source of evidence.
_Avoid_: Assuming coverage because a file is available for download

**Component Rights Closure**:
Evidence that every independently sourced component in a composite reference pack is either covered by an authority empowered to license it or has its own adequate redistribution basis.
_Avoid_: Whole-file assumption, upstream project license

**Controlled Internal Staging**:
Retention of a candidate only on approved local, self-hosted, or organization-controlled systems whose access, logs, artifacts, backups, and service terms cannot expose it beyond authorized personnel.
_Avoid_: Private npm, npm staged publishing, hosted preview
