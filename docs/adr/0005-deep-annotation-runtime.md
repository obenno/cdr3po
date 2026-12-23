# Put all annotation behavior behind one deep Annotation Runtime

Status: accepted

cdr3po will replace the inherited collection of public parsers, database types,
TRUST4 modules, JSON constructors, and one-shot ABI calls with one deep Rust
Annotation Runtime. The runtime is the only public execution interface that may
prepare a query, load and validate a Reference Pack, apply target-independent
limits, construct and retain the private TRUST4 context, produce a checked
annotation, or assign Annotation Provenance. Native Rust, CLI, comparator,
low-level WASM, Direct Annotator, and Worker Annotator code remain adapters at
deliberate seams; qualification produces evidence outside the runtime, and
publication governance remains outside the biological core.

This ADR fixes architecture and migration contracts. It does not change the
current parity-sensitive annotation behavior, choose the final IUPAC policy,
add exact reference sidecars, clear reference rights, qualify a profile, or
authorize publication.

## Public interface and module depth

The final Rust execution surface has one stateful module and two operations:

```rust
pub struct AnnotationRuntime { /* private retained context */ }

pub struct RuntimeConfig<'a> {
    pub reference: ReferenceInput<'a>,
    pub profile: ProfileSelection,
    pub limits: RuntimeLimitPolicyId,
}

pub struct AnnotationRequest<'a> {
    pub sequence: &'a str,
    pub scope: QueryScopeEvidence,
}

impl AnnotationRuntime {
    pub fn load(config: RuntimeConfig<'_>) -> Result<Self, Cdr3poError>;
    pub fn annotate(
        &self,
        request: AnnotationRequest<'_>,
    ) -> Result<AnnotationRecord, Cdr3poError>;
}
```

The names above are the architectural contract, not a requirement to land all
types in one source file. `ReferenceInput`, `ProfileSelection`,
`QueryScopeEvidence`, `AnnotationRecord`, and `Cdr3poError` are data crossing
the runtime interface; they are not independently executable modules. Loading,
validation, parsing, normalization, context construction, result checking, and
provenance assignment stay behind `AnnotationRuntime` so callers do not need to
orchestrate those steps.

`ProfileSelection` is closed: it selects a built-in `ProfileId` or the custom,
unqualified path. A caller cannot submit an arbitrary profile definition or set
qualification status. `RuntimeConfig` rejects incompatible pairs such as a
custom reference with a built-in profile or a verified pack with the wrong
profile before context construction.

`AnnotationRuntime::load` is synchronous in Rust. JavaScript initialization is
asynchronous because its adapter must resolve assets, fetch bytes, instantiate
WASM, and then call the Rust loader. `annotate` is singleton-only and
synchronous in Rust and in the Direct Annotator after initialization. The
Worker Annotator adds an asynchronous FIFO transport but does not change the
runtime operation.

The runtime is not cloneable, does not expose its TRUST4 context, and makes no
first-release promise that one instance may be called concurrently from
multiple native threads. Callers needing parallelism own multiple runtimes or a
worker strategy outside the core. This avoids making synchronization part of
the biological interface before it is required and qualified.

## Runtime invariants

Every successful runtime and annotation obeys these invariants:

1. **One implementation:** native and WASM builds execute the same Rust query
   preparation, reference interpretation, TRUST4 implementation, result
   checking, provenance construction, and error classification.
2. **Atomic construction:** `load` returns either a fully validated, retained
   runtime or one typed error. No partially initialized runtime is observable.
3. **Immutable reference binding:** a live runtime is bound to one exact raw
   reference identity, one profile selection, one query-preparation policy, one
   limit policy, and one actual algorithm/source-alignment identity for its
   lifetime.
4. **Singleton isolation:** annotation of one query is unaffected by any query
   processed before, after, or alongside it. Public annotation does not apply
   batch abundance weighting or retain query-derived state.
5. **One query owner:** adapters pass the raw query to the runtime. They do not
   strip whitespace, uppercase bases, collapse symbols, infer orientation, or
   reproduce alphabet rules.
6. **One reference owner:** adapters pass bytes and a typed descriptor. They do
   not decompress, hash, parse, normalize, filter, classify, deduplicate, or
   build a TRUST4 context.
7. **Checked output:** raw TRUST4 output cannot cross the runtime seam. The
   runtime maps it to the Rust-owned result type and checks query binding,
   flags, calls, coordinates, reference authority, and provenance before
   returning it.
8. **Determinism:** for the same runtime identity and request, the record or
   typed error is byte-deterministic under the canonical serializer. The core
   reads no clock, randomness, locale, environment, filesystem order, network,
   or host lifecycle state.
9. **Fail-closed qualification:** successful annotation alone never makes a
   result compatibility-qualified. Exact profile, reference, algorithm,
   query-preparation, limit-policy, scope-evidence, and qualification-evidence
   bindings must all agree.
10. **No publication policy:** the runtime neither decides nor reports whether
    bytes may be published. Technical qualification and publication authority
    remain separate evidence classes.

## Lifecycle and ownership

### Rust lifecycle

Loading proceeds as one transaction: accept source bytes and descriptor, check
input lengths, decompress if required under a hard output ceiling, compute
transport and raw identities, validate exact FASTA bytes, parse records, bind
the profile, calculate a conservative retained-context budget, build the
private TRUST4 context, and construct the immutable runtime. A failure at any
stage drops all temporary buffers and context state.

A returned runtime is ready. Repeated `annotate(&self, ...)` calls reuse the
same parsed and indexed context. Rust `Drop` owns cleanup; there is no separate
Rust `dispose` state that callers can misuse.

### Direct Annotator lifecycle

The Direct Annotator has `initializing`, `ready`, and `disposed` states. Its
asynchronous factory resolves and loads assets and exposes no instance until the
Rust runtime is ready. Initialization failure cleans up all WASM allocations and
rejects the factory. In `ready`, annotation is synchronous. `dispose()` is
synchronous and idempotent; annotation after disposal returns
`ANNOTATOR_DISPOSED` without touching WASM memory.

### Worker Annotator lifecycle

The Worker Annotator owns exactly one Direct Annotator in a browser module
worker. Creation and annotation are asynchronous. Accepted work executes FIFO.
`maxPending` defaults to 64 and counts accepted requests that have not settled;
capacity is an adapter queue policy, separate from biological input limits.
Exhaustion fails immediately with `WORKER_CAPACITY_EXCEEDED`.

Worker `dispose()` is synchronous and idempotent. It terminates the worker,
rejects all accepted-but-unsettled requests with `ANNOTATOR_DISPOSED`, and makes
future requests fail with the same code. Startup failure, malformed protocol
messages, unexpected termination, and a WASM trap settle every affected
request; no promise may remain pending. A trapped or unexpectedly terminated
WASM instance is terminal and is never reused.

### Low-level WASM ownership

The allocator and pointer ABI is an internal package transport, not a consumer
interface. The migrated ABI may use an opaque retained-runtime handle, but each
allocation and returned string is still owned and released exactly once on
success and every failure path. JavaScript reacquires `memory.buffer` views
after any call that can grow memory and never caches a typed-array view across
growth. Invalid foreign native pointers remain outside Rust's ability to make
safe; ordinary consumers never receive the pointer API.

These rules make finding #17 a package and lifecycle obligation without
rewriting the biological algorithm in this ADR.

## Query Preparation Policy

Query preparation is a versioned, runtime-owned policy applied once before any
limit-dependent annotation allocation. It defines removable formatting,
accepted nucleotide symbols, case handling, unsupported-symbol behavior, empty
input behavior, and the canonical query stored in the result.

During the expand and migrate phases, the runtime preserves the current
adapted behavior: remove the exact ECMAScript whitespace set, reject a query
empty after that removal, uppercase through the inherited normalization path,
and collapse non-`A/T/C/G` symbols to `N`. That temporary policy is identified
as a legacy policy and cannot be silently presented as the final
Compatibility Profile policy.

Issue #19 owns the evidence-backed choice for IUPAC symbols
`RYSWKMBDHVN`. It must compare preservation and collapse against the pinned
baseline and TRUST4 evidence boundaries, then introduce a new explicit policy
identity if behavior changes. Adapters must not compensate before that decision.
A query-preparation policy change invalidates qualification and appears in
Annotation Provenance.

## Reference Pack loading and ownership

The Reference Pack module is a private deep module between transport bytes and
the runtime's retained context. Its interface is conceptually:

```rust
pub(crate) fn load_reference(
    input: ReferenceInput<'_>,
    profile: ProfileSelection,
    limits: &RuntimeLimitPolicy,
) -> Result<LoadedReference, Cdr3poError>;
```

`LoadedReference` is opaque outside the runtime implementation. It carries the
validated raw identity, structural metadata, applicable built-in definition,
and private parsed records needed for context construction; no adapter can
construct or mutate it.

`ReferenceInput` has two qualifiedly different forms:

```rust
pub enum ReferenceInput<'a> {
    VerifiedPack {
        compressed_bytes: &'a [u8],
        manifest_entry: &'a ReferencePackManifestEntry,
    },
    Custom {
        bytes: &'a [u8],
        encoding: ReferenceEncoding,
        policy: CustomReferencePolicyId,
    },
}
```

A private immutable `ReferencePackDefinition` compiled into Rust binds the
public pack ID, expected compressed transport identity, exact raw Reference
Pack Identity, byte lengths, record count, FASTA policy, organism/loci,
upstream identity, and compatible profile. The supplied manifest entry is the
technical projection of the canonical `cdr3po.reference-manifest/1`; Rust
validates its schema and requires the profile, pack, encoding, technical
identity, size, record-count, and FASTA-policy fields to match the compiled
definition. It also parses but does not adjudicate the manifest's publication
and component-rights fields; their required schema and values are checked at the
package/release seam, not used as biological loading inputs. A caller therefore
cannot create a qualified pack by forging metadata. Rights status and evidence
mappings neither affect loading nor enter the runtime's retained state or
Annotation Provenance.

Only immutable built-in definitions may create a compatibility-profile runtime.
The package root may expose read-only descriptors generated from the same
definitions, but adapters cannot construct or override them.

A custom reference is accepted only through the custom form, receives an exact
raw SHA-256 identity computed by Rust, and is always unqualified. Custom input
uses the same bounded loader and a separately versioned strict custom FASTA
policy, but it has no expected bundled-pack digest, record count, profile
binding, or qualification evidence. Compression is transport; raw uncompressed
bytes determine biological identity in both modes.

### Verified loading pipeline

Rust owns this exact order:

1. Reject a compressed input over the selected policy ceiling before decoder
   allocation.
2. Validate the manifest entry's schema and technical pack/profile ID, encoding,
   lengths, record count, digests, and FASTA policy identity against the private
   built-in definition; reject malformed rights fields without treating them as
   biological authorization checks.
3. Verify the expected transport byte length and compressed SHA-256 when the
   definition declares deterministic package bytes.
4. Decode exactly the declared encoding, rejecting corrupt streams, unsupported
   members, trailing transport data, and decompressed output over the hard
   ceiling.
5. Compute raw SHA-256 and raw byte length over the exact decompressed bytes,
   before parsing or transformation, and compare them to the definition.
6. Validate strict FASTA syntax and all definition policies against those exact
   bytes before any normalization or source-aligned preprocessing.
7. Require the exact declared record count and a complete one-to-one
   classification of records needed by the selected profile; no unsupported
   name or record may be silently discarded.
8. Parse validated records, then permit only the private, pinned TRUST4
   preprocessing that is part of the source-aligned algorithm. Such processing
   never changes the raw identity recorded in provenance.
9. Check profile/pack binding and a conservative retained-context budget before
   building the indexed context.

The loader may release compressed and raw buffers after successful context
construction. The runtime retains the immutable technical descriptor, raw
identity, validated structural metadata, limit/query policy identities, and
private parsed/indexed context. Rights evidence and source downloads are not
retained by the runtime.

### Strict FASTA policy

Finding #15 is resolved architecturally by requiring validation before the
legacy parser can normalize or discard anything. Every first-release policy
must define and enforce:

- accepted byte encoding and line-ending form;
- no byte-order mark or control byte unless the policy expressly permits it;
- no sequence text, blank pseudo-record, or comment-like record before the
  first header;
- one nonempty identifier per header and a bounded header length;
- at least one sequence symbol per record and a bounded per-record length;
- a declared case-sensitive sequence alphabet, with unsupported symbols
  rejected rather than converted to `N`;
- a declared duplicate-identifier policy and deterministic handling of
  duplicate sequence content;
- a maximum record count and total raw bytes;
- complete V/D/J/C record-name classification for the selected policy; and
- no silent record filtering, header rewriting, reorder, deduplication, or
  newline conversion by the loader.

The exact alphabet, line-ending, and duplicate policies for
`human-bcr@1` and `mouse-bcr@1` must be derived from the already approved exact
bytes in controlled storage during #6. This ADR deliberately does not guess
those byte-level facts or introduce the bytes. Any source-aligned transformation
performed later by the private TRUST4 context builder remains parity-sensitive
and requires oracle review; strict validation simply ensures malformed input
cannot be hidden by it.

## Runtime limit policy

Finding #16 is owned at the runtime seam, before inherited unchecked products,
casts, indexing, or alignment allocations become reachable. One target-
independent `RuntimeLimitPolicy` defines at least:

| Limit key | Enforcement point |
|---|---|
| compressed reference bytes | before decoder allocation |
| decompressed reference bytes | while streaming decode |
| reference manifest bytes | before UTF-8 decoding or JSON parsing |
| reference record count | during strict FASTA scan |
| header bytes per record | before header allocation/copy |
| sequence bytes per reference record | during strict FASTA scan |
| total reference bases | before parser/context construction |
| query bytes after preparation | before annotation allocation |
| public batch size | fixed to one for the 1.0 runtime interface |
| retained-context estimated bytes | before index/context construction |

All public-input arithmetic uses checked operations before allocation and before
conversion to `usize`, `isize`, `i32`, or public wire integers. A value at the
ceiling is accepted; a value over it returns `RESOURCE_LIMIT_EXCEEDED` with the
limit ID, resource, actual value, and ceiling. Native and WASM use identical
logical values and error details. A caller may select a stricter policy but may
not raise a built-in profile's ceilings or compiled hard maximum.

Filesystem adapters enforce these logical ceilings with bounded reads rather
than metadata-only checks. They read at most ceiling plus one sentinel byte;
split reference files consume one shared aggregate raw-reference budget. This
must remain correct for regular files, sparse files, pipes, and other sources
whose metadata is misleading or unavailable. The canonical manifest is bounded
at 65,536 bytes before UTF-8 decoding and JSON parsing. The shared Rust manifest
parser enforces the same ceiling so non-filesystem callers cannot bypass adapter
checks; filesystem and UTF-8 failures map into the typed reference error model.

The worker pending-work limit is not part of this policy. It is a transport
capacity rule and remains 64 by default.

This ADR fixes the required keys, ownership, enforcement order, and error
contract. #16 must select and document the numeric `runtime-limits/1` values
from checked-arithmetic analysis and controlled measurements, prove that they
admit both exact packs and all qualification queries, and add boundary and
overflow-model tests before #6 is complete. No untrusted package input may ship
while those values are unset.

## Compatibility Profiles and scope evidence

The Compatibility Profile module is a closed definition registry plus a
read-only descriptor projection. Its executable interface is conceptually
`profile_definition(ProfileId) -> &'static CompatibilityProfileDefinition`;
only the runtime uses the returned definition. Rust and the side-effect-free
package root may expose serializable descriptors for inspection, but callers
cannot register a profile, replace a bound identity, or change qualification
state.

A Compatibility Profile is an immutable definition, not a runtime mode inferred
from a query. Its definition binds all of these fields:

- profile ID and descriptor version;
- organism and allowed receptor loci;
- exact Reference Pack ID and raw Reference Pack Identity;
- actual algorithm identity required for qualification;
- TRUST4 version and commit used as the comparison baseline;
- Query Preparation Policy ID and Runtime Limit Policy ID;
- Qualification Corpus ID and exact corpus/manifest identity;
- oracle invocation identity, including locale, timezone, flags, and thread
  count;
- the ordered compared-field contract; and
- qualification state plus a stable external evidence identifier when
  qualified.

The first-release ordered field contract is `sequence`, `rev_comp`, `v_call`,
`d_call`, `j_call`, `c_call`, `v_cigar`, `d_cigar`, `j_cigar`, `c_cigar`,
`sequence_alignment`, `germline_alignment`, `cdr1`, `cdr2`, `junction`,
`junction_aa`, `productive`, `v_identity`, `j_identity`, and `complete_vdj`.
The baseline is TRUST4 `v1.1.10` commit
`4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`; the corpus is the frozen
`qualification-natural-v1` identity, including its committed source-contract,
implementation, six FASTA, and sanitized manifest digests; the invocation is
the approved isolated
`LC_ALL=C`, `TZ=UTC`, `--fasta`, `--noImpute`, `--outputFormat 1`, one-thread
contract.

Changing any bound field creates a new profile revision and requires fresh
qualification. Successful loading or annotation cannot mutate a profile from
pending to qualified. Qualification tooling produces external evidence; a
reviewed source/manifest change may bind that evidence to a new candidate, and
that exact candidate must then pass the complete qualification gate.

`QueryScopeEvidence` records caller-supplied provenance about the query's
organism and receptor locus or explicitly records that scope is unspecified.
The runtime does not infer organism from a best hit. Known scope outside the
selected profile returns `PROFILE_SCOPE_MISMATCH`. Unspecified or otherwise
insufficient scope may still produce an annotation, but its provenance is
unqualified with reason `SCOPE_UNVERIFIED`. Gene calls are checked for internal
contract consistency and profile-allowed loci; they are not treated as proof of
the query's organism. Qualification tooling supplies provenance-bound scope
evidence from the approved corpus manifest.

> Post-`1.2.0` amendment: `docs/adr/0008-drop-required-scope-pairing-and-pure-trust4-qualification.md` drops required `organism`+`locus` pairing across Rust, WASM, JS, and CLI, retires `SCOPE_UNVERIFIED` in favor of TRUST4-aligned profile qualification on forward ACGT queries, and advances the private runtime handshake to `cdr3po.runtime-validation/3` with a single `qualification` contract.

The current `human-bcr` and `mouse-bcr` definitions remain pending, not
qualified, until the complete evidence chain passes. A custom reference has no
Compatibility Profile.

## Annotation Record and deterministic provenance

The existing exact-root `AnnotationResult` JSON shape is treated as the legacy
`cdr3po.annotation/1` contract and must not gain an unversioned field. The final
runtime returns an `AnnotationRecord` envelope:

```json
{
  "schema": "cdr3po.annotation/2",
  "result": { "...": "the existing checked AnnotationResult fields" },
  "provenance": {
    "schema": "cdr3po.annotation-provenance/1",
    "cdr3poVersion": "...",
    "algorithm": {
      "id": "trust4-standalone-port",
      "sourceBaselineVersion": "...",
      "sourceBaselineCommit": "..."
    },
    "queryPreparationPolicy": "...",
    "runtimeLimitPolicy": "...",
    "compatibilityProfile": null,
    "reference": {
      "kind": "custom",
      "packId": null,
      "rawSha256": "..."
    },
    "qualification": {
      "status": "unqualified",
      "evidenceId": null,
      "reason": "CUSTOM_REFERENCE"
    }
  }
}
```

The actual Rust structs use closed enums and `deny_unknown_fields`; the example
shows the contract shape, not placeholder values to implement literally.
Provenance records the implementation's actual source-alignment baseline, not
only the profile's desired comparator baseline. Issue #5 moved that source
baseline to `v1.1.10`; the distinction still prevents source alignment from
presenting itself as formal `v1.1.10` qualification without the controlled
oracle, references, corpus, invocation, compared fields, and target evidence.

For a bundled profile, `compatibilityProfile` contains its exact ID and revision,
`reference.kind` is `pack`, and `packId` is non-null. For a custom reference,
the profile and pack ID are null, the computed raw digest is present, and the
qualification reason is always `CUSTOM_REFERENCE`. Other deterministic
unqualified reasons include `PROFILE_NOT_QUALIFIED`,
`ALGORITHM_BASELINE_MISMATCH`, `QUERY_POLICY_MISMATCH`,
`LIMIT_POLICY_MISMATCH`, and `SCOPE_UNVERIFIED`. A known scope mismatch is an
error and returns no record.

Canonical serialization uses UTF-8, fixed struct field order, fixed enum
spellings, lowercase hexadecimal digests, explicit `null` rather than omitted
optional contract fields, stable array order, no unordered maps, and one LF at
the end of serialized CLI/ABI records. Provenance contains no timestamp,
filesystem path, asset URL, worker/request ID, host name, random value,
publication status, or error stack. Complete canonical result and provenance
bytes must agree across Rust, CLI, Direct WASM, and Worker WASM.

Direct and Worker also share one request-aware JavaScript validation boundary
before returning those Rust-owned records. A private Rust binding envelope
attests the prepared-query length and digest, raw-request digest, normalized
scope, engine, runtime-loaded raw-reference digest, and the exact Rust-authored
per-result provenance used for correlation. Runtime initialization separately
attests immutable package, algorithm, policy, profile, reference, baseline, and
the exact qualification values for unspecified and verified-known scope. The
adapter anchors that initialization attestation to the selected package/profile
descriptor before becoming ready; it does not infer those values from a later
result. The Rust checked-result contract remains authoritative for semantic
warning vocabulary, canonical AIRR identities, coordinates, flags, and
result/query agreement. After the JavaScript boundary has rejected
descriptor-hostile transport values and correlated the private attestations, a
validation-only Rust/WASM export revalidates the accepted record against the
exact initialized runtime-validation contract, prepared-query binding, and
selected result scope. It checks raw JSON shape before typed deserialization so
malformed enum values, missing nullable fields, and malformed nested objects
retain safe field-level diagnostics instead of collapsing into a generic parse
failure. The shared JavaScript boundary repeats the externally visible
structural and correlation rejection needed at the untrusted adapter seam; it
does not make values valid that Rust rejects or define an alternate accepted
result language.
JavaScript transports the Rust-authored qualification branches and selected
scope to Rust revalidation; it does not derive qualification policy. Adapter
validation rejects malformed or inconsistent nested values with content-free
diagnostics; Direct retires the runtime and the Worker treats the response as a
terminal protocol failure.

## One typed error model

All core and adapter failures serialize as one closed envelope:

```json
{
  "schema": "cdr3po.error/1",
  "code": "REFERENCE_INTEGRITY_MISMATCH",
  "operation": "reference.load",
  "message": "reference digest does not match its descriptor",
  "details": { "...": "typed safe fields for this code" }
}
```

`Cdr3poError` is the Rust error type and wire model. JavaScript exposes a
`Cdr3poError` class reconstructed from the same envelope; Worker transport
serializes and reconstructs it without changing `code`, `operation`, or
`details`. The low-level ABI returns either an Annotation Record or this error
envelope. CLI adapters render the same error and choose process exit behavior;
they do not create a second error taxonomy.

The first-release closed code set includes at least:

| Area | Stable codes |
|---|---|
| query | `QUERY_REQUIRED`, `QUERY_INVALID`, `RESOURCE_LIMIT_EXCEEDED` |
| reference | `REFERENCE_DECOMPRESSION_FAILED`, `REFERENCE_INTEGRITY_MISMATCH`, `REFERENCE_FORMAT_INVALID`, `REFERENCE_MANIFEST_INVALID`, `REFERENCE_PROFILE_MISMATCH` |
| scope/profile | `PROFILE_SCOPE_MISMATCH`, `PROFILE_UNSUPPORTED` |
| runtime/annotation | `CONTEXT_BUILD_FAILED`, `ANNOTATION_FAILED`, `RESULT_CONTRACT_VIOLATION`, `RUNTIME_TERMINATED` |
| asset/initialization | `ASSET_LOAD_FAILED`, `INITIALIZATION_FAILED` |
| lifecycle/capacity | `ANNOTATOR_DISPOSED`, `WORKER_CAPACITY_EXCEEDED` |
| worker | `WORKER_START_FAILED`, `WORKER_PROTOCOL_ERROR`, `WORKER_TERMINATED` |

Typed detail variants carry only safe deterministic values such as asset kind,
profile ID, record/line location, digest, resource name, actual/limit counts,
pending/capacity counts, or contract field. Query content, reference content,
private paths, arbitrary JavaScript causes, Rust debug output, and stack traces
are excluded. Human messages are concise and deterministic but are not the
machine branch key; consumers branch on `code` and typed details.

Existing `String` errors and `AnnotationResultError` codes are migration inputs.
They are mapped once inside the runtime and removed after adapters no longer
depend on them. Unexpected internal invariant failures remain defects; where a
WASM trap can be observed, the adapter converts it to a terminal typed error and
does not reuse the instance.

## Adapter seams

| Adapter | Owns | Must not own |
|---|---|---|
| Rust library | typed construction request, runtime ownership, typed return values | duplicate parsing, normalization, TRUST4 calls, or result assembly outside the runtime |
| Native CLI | argument parsing, local file reads, stdout/stderr, exit status | reference interpretation, profile qualification, query preparation, or JSON construction |
| Comparator | TRUST4 AIRR/query evidence parsing, exact comparison, diagnostics, evidence output | an alternate cdr3po annotation path or runtime qualification state |
| Low-level WASM | byte/string transfer, opaque handles, allocation cleanup, error/record transport | public pointer management, biological logic, or independent serialization rules |
| Direct Annotator | package-relative/relocated asset resolution, fetch, WASM instantiation, lifecycle, and shared structural/correlation rejection of returned records | decompression, digest checks, FASTA parsing, limit policy, query normalization, biological result construction, or independently defined result semantics |
| Worker Annotator | module-worker startup, FIFO request correlation, `maxPending`, validation-only host WASM attestations, termination and promise settlement | a second retained annotation runtime, a second asset policy, Direct behavior fork, or biological implementation |

The ESM package root is a side-effect-free descriptor/type entry point and is
not an annotation adapter. `locateAsset("wasm" | ReferencePackId)` is the sole
public relocation seam. The Direct adapter resolves assets once; the Worker
adapter receives those resolved decisions rather than inventing another
resolution policy.

Comparator diagnostic batch tie-breaking may remain a private evidence tool,
but compatibility qualification invokes singleton runtime annotation. The
historical assignment-first prototype is never a selectable consumer engine.

## Qualification and publication seams

Qualification is an evidence-producing module outside the runtime. It owns the
controlled corpus, pinned TRUST4 executable/environment, isolated invocation,
stderr policy, 20-field comparison, repeated-workspace determinism checks,
surface orchestration, and machine/human reports. It consumes public runtime and
packed-package seams exactly like another caller. It cannot reach private TRUST4
types, relax runtime checks, mutate a result's provenance after return, or make
the runtime self-qualify.

Publication governance is outside both runtime and qualification. It owns the
rights evidence, component mapping, notices, controlled storage, packed
inventory, approval, and external-distribution stop in
`docs/reference-publication-gate.md`. No runtime error code or provenance field
asserts publication permission. Technical qualification can pass while the
Publication Gate remains open.

## Performance expectations

- Reference decompression, validation, parsing, k-mer indexing, and context
  construction occur once per runtime, never once per query.
- `annotate` performs no filesystem or network I/O and does not reparse or
  reindex the reference.
- Public work is singleton; any host batching is repeated singleton calls over
  the retained runtime. This preserves Singleton Annotation and avoids hidden
  abundance effects.
- Input-dependent allocation is preceded by the shared checked limit policy.
  The retained context has a conservative pre-build budget; allocation failure,
  overflow, panic, or WASM trap is not the intended resource-control mechanism.
- The architecture promises deterministic work and bounded inputs, not a
  wall-clock latency that would differ across native, browsers, npm, and Bun.
  Performance qualification may record timings but may not change biological
  behavior without oracle evidence.
- Worker backpressure bounds queued work independently of runtime memory limits.

These expectations give callers leverage: they pay initialization once and can
annotate repeatedly without learning the inherited context-building pipeline.

## Internal test seams and matrix

The public runtime interface is the primary test surface. The implementation may
use crate-private seams for `QueryPreparer`, streaming decode, strict FASTA
validation, checked limit arithmetic, context construction, raw annotation,
result checking, provenance assembly, and canonical serialization. A private
annotation-kernel trait may have the production TRUST4 adapter and a fault-
injection test adapter, but it is not exported. These seams exist to reach
overflow, allocation, malformed-result, and cleanup branches; they do not let
adapters bypass the runtime.

Finding #18 requires three evidence classes to stay separate:

1. **Repository-safe contract/regression tests:** strict reference mutations,
   every limit boundary and overflow model, query preparation, profile/scope
   binding, custom-unqualified provenance, deterministic construction and
   repeated annotation, typed errors, and independent mutants across engine,
   sequence/length, orientation, every call/coordinate family, junction, AIRR,
   complete-VDJ, and warnings.
2. **Compiled target and lifecycle tests:** Rust/CLI/low-level ABI equivalence,
   malformed UTF-8, repeated allocation/annotate/free cycles, success and error
   cleanup, memory growth and stale-view protection, bounded leak/stress checks,
   Direct/Worker initialization, FIFO, capacity, pending/future disposal, and
   unexpected termination.
3. **Controlled qualification:** exact references and natural corpus against the
   pinned oracle, then the same expectations through Rust, CLI, Direct, and
   Worker surfaces. Controlled rows and exact sidecars remain outside ordinary
   repository tests.

Public tests assert behavior, codes, typed details, canonical bytes, and
resource release—not private function calls or snapshots regenerated by the
implementation under test. Each deliberate mutant must independently fail the
gate. #15–#19 implement their focused cases at these already chosen seams.

## Expand–migrate–contract plan

### 1. Expand without changing behavior (#4)

- Add the runtime and typed supporting contracts alongside current exports.
- Add a crate-private `LegacyCustomReference` loading mode that preserves the
  current permissive combined/split FASTA and query behavior solely for
  migration. It is always unqualified and cannot construct a verified profile.
- Make the existing `Annotator` delegate to the runtime and continue returning
  the exact current `AnnotationResult` projection.
- Route `json_contract`, CLI, comparator, and one-shot low-level ABI calls
  through the runtime while keeping existing output, errors, and tests green.
- Move query preparation and checked result assembly into the runtime without
  changing their behavior. Do not tighten FASTA, limits, IUPAC, or TRUST4 logic
  in the same tracer.

### 2. Migrate the qualified path (#5 and #6)

- Reconcile the private algorithm with TRUST4 `v1.1.10` under #5.
- Implement the strict Verified Pack loader, checked `runtime-limits/1`, static
  profile definitions, scope evidence, deterministic provenance, and
  `Cdr3poError` under #6 and findings #15/#16/#19.
- Add the explicit `cdr3po.annotation/2` Rust/CLI contract. Do not add
  provenance fields to the legacy exact-root JSON.
- Keep custom references strict, hash-identified, and unqualified. Keep the
  legacy loader only for existing callers while migration tests prove parity.

### 3. Migrate package adapters (#7 and #8)

- Replace the public one-shot WASM call with an internal opaque retained-runtime
  ABI suitable for Direct initialization and repeated annotation.
- Encapsulate every allocator/handle operation in the Direct adapter and prove
  lifecycle behavior required by #17.
- Build Worker as a transport over exactly one Direct Annotator retained inside
  the worker. Caller-thread validation may use the same WASM contract only
  through validation-only exports that never construct or retain an annotation
  context.

### 4. Contract after all callers move

- Make `trust4` modules, germline database/types, parsers, context builders, and
  raw conversion helpers private.
- Remove `json_contract` and its segment/database/pass-through constructors.
- Remove the public `AnnotationEngine` selector and consumer CLI `--engine`;
  comparator-only diagnostic selection may remain private.
- Remove the legacy `Annotator` constructor/projection and permissive reference
  mode after no supported caller or test depends on them.
- Remove the split-FASTA CLI path unless it is deliberately reintroduced as a
  strict custom-reference builder through the runtime.
- Remove the one-shot pointer ABI after Direct/Worker use the retained handle
  ABI and package/lifecycle tests pass.
- Delete the assignment-first prototype once #5/comparator diagnostics no longer
  require it; do not wrap or expose it as another engine.

Every phase lands with formatting, all-target tests, native/WASM builds, exact
repository-safe cross-target conformance, and the applicable lifecycle/controlled
checks green. Removal never precedes migrated callers.

## Deletion test

Deleting the final Annotation Runtime would force query policy, strict reference
loading, limits, context retention, result checks, provenance, and error mapping
to reappear in the Rust library, CLI, comparator, low-level WASM, Direct, and
Worker adapters. The module therefore earns its interface through leverage and
locality.

By contrast, these inherited surfaces fail the deletion test and are replaced
rather than wrapped permanently:

- `json_contract` mostly forwards construction and serialization choices;
- public `trust4` and germline/parser exports expose implementation structure;
- segment/database JSON entry points duplicate context construction;
- the one-shot ABI rebuilds state and exposes ownership machinery;
- the single-variant public engine selector adds choice without capability; and
- the assignment-first prototype is diagnostic historical code, not a product
  module.

The private TRUST4 implementation itself does not fail the test: deleting it
would remove the biological algorithm. It remains substantial implementation
behind the runtime rather than a public interface.

## Consequences and explicit deferrals

- #4 can migrate adapters without simultaneously changing parity-sensitive
  behavior because the legacy path is explicitly temporary and unqualified.
- #6 has a concrete loader order, profile contract, result envelope, error
  taxonomy, scope model, and limit-policy shape to implement.
- #15 must derive exact strict FASTA policies from controlled bytes and test
  rejection before normalization.
- #16 must provide numeric ceilings and checked arithmetic evidence; this ADR
  does not invent unsupported numbers.
- #17 must qualify the internal handle/allocator lifecycle through compiled WASM
  and packed consumers.
- #18 must expand public-seam negative, deterministic, lifecycle, and mutation
  coverage without importing controlled qualification data.
- #19 owns the final IUPAC alphabet and any new Query Preparation Policy.
- Exact sidecar bytes, deterministic compressed assets, rights evidence,
  publication action, and a rights-clearance decision are unchanged and absent
  from this architecture work.

## Rejected alternatives

- **Layer a new facade over all existing public modules:** rejected because the
  bypasses and duplicate construction paths would remain supported and the new
  module would be shallow.
- **Let each adapter validate and normalize its own inputs:** rejected because
  native/WASM conformance and stable errors would depend on duplicated policy.
- **Let JavaScript own reference decompression and verification:** rejected
  because it would create a second biological input authority and fork npm/Bun
  behavior from native Rust.
- **Put oracle qualification or rights policy inside the runtime:** rejected
  because runtime success is not evidence of parity or authority to distribute.
- **Tighten the inherited parser or IUPAC behavior while moving seams:** rejected
  because architecture migration and biological behavior change require
  different evidence and rollback boundaries.
