# Compatibility Profiles and Reference Packs

Choose a Compatibility Profile to load a specific verified BCR reference pack.
You assess sequence quality, confirm the sample's origin and orientation, and
interpret the annotation.

cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

## Built-in profile descriptors

The Rust library exposes immutable `CompatibilityProfileDescriptor` values.
In 1.4.0 both use `cdr3po.compatibility-profile/2` revision 5:

- `human-bcr`: Homo sapiens IGH, IGK, and IGL with `human-bcr@1`;
- `mouse-bcr`: Mus musculus IGH, IGK, and IGL with `mouse-bcr@1`.

Each descriptor identifies the [raw and compressed reference bytes](reference-packs.md#frozen-identities),
query preparation policy and `runtime-limits/2`. It also records the TRUST4
baseline, isolated invocation, ordered comparison fields and the source,
selection, manifest and six FASTA identities for `qualification-natural-v1`.
Descriptors carry no qualification state or evidence ID. Get the exact packs
from the matching SDK. The compressed assets are absent from Git.

## Release qualification

Each release compares the Rust library, native CLI, Direct WASM and Worker WASM
against [saved TRUST4 results](../qualification/oracle/README.md) twice. Each
pass must match all 20 AIRR fields for all 564 cases. The implementation and
comparison baseline both identify TRUST4 `v1.1.10` commit
`4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`.

- **300 natural queries:** 50 forward-oriented `ACGT` queries per organism and
  locus for human and mouse `IGH`, `IGK` and `IGL`.
- **264 ambiguity cases:** human `IGH` only, with forward TRUST4 results
  (`revComp: "F"`). The suite excludes mouse and `IGK`/`IGL` ambiguity.

The comparison covers the exact inputs, references, invocation and fields.
It does not cover reverse-oriented queries, reverse results, TCR or custom
references. [Distribution Qualification](browser-example.md#distribution-qualification)
also checks the sealed package in clean consumers. Neither test assigns
biological validity to a sequence or annotation. Qualification belongs to the
release and never appears on an individual record.

## Query Preparation Policy

Human and Mouse Compatibility Profile revisions 2 through 5 bind
`iupac-query-preparation/1`. The policy is owned and applied once by the Rust
Annotation Runtime:

- remove exactly ECMAScript whitespace, including BOM;
- uppercase and preserve `A C G T R Y S W K M B D H V N`;
- map every other non-whitespace Unicode scalar one-for-one to `N`;
- reject a query empty after formatting removal; and
- enforce the 8,192-byte prepared-query ceiling (`runtime-limits/2`) after preparation.

`legacy-query-preparation/1` remains the immutable historical identity for the
revision-1 behavior that collapsed every non-`ACGT` symbol to `N`. No public
policy selector is exposed. Preserved ambiguity symbols reproduce the pinned
TRUST4 `v1.1.10` standalone mechanics; only literal `N` receives the global
alignment wildcard rule. cdr3po does not interpret the other symbols as IUPAC
sets, complements, or wildcards.

The typed Rust policy value serializes and deserializes only as
`iupac-query-preparation/1`. The incidental spelling
`iupac-query-preparation-v1` is not a compatibility alias and is rejected.

## Loading a verified pack in Rust

A verified pack is supplied as compressed bytes plus the matching entry from a
canonical `cdr3po.reference-manifest/1` document:

```rust,no_run
use cdr3po::{
    AnnotationRequest, AnnotationRuntime, ProfileId, ProfileSelection,
    ReferenceInput, ReferencePackManifest, RuntimeConfig, RuntimeLimitPolicyId,
};

# fn example(pack_gzip: &[u8], manifest_json: &str, query: &str) -> Result<(), Box<dyn std::error::Error>> {
let manifest = ReferencePackManifest::from_json(manifest_json)?;
let entry = manifest.entry_for_profile(ProfileId::HumanBcr)?;
let runtime = AnnotationRuntime::load(RuntimeConfig {
    reference: ReferenceInput::verified_pack(pack_gzip, entry),
    profile: ProfileSelection::BuiltIn(ProfileId::HumanBcr),
    limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
})?;
let record = runtime.annotate(AnnotationRequest { sequence: query })?;
assert_eq!(record.schema(), "cdr3po.annotation/3");
# Ok(())
# }
```

Rust validates the manifest projection against private immutable definitions,
then checks deterministic gzip metadata, compressed length/digest, single-member
decompression, decompressed ceiling, raw length/digest, exact FASTA syntax and
policy, record count, profile binding, and retained-context budget before the
annotation context is created.
Publication-decision, rights-evidence, component-rights, license-entry, and
research-only values are parsed as canonical manifest fields but do not control
biological loading or enter provenance. Package/release tooling owns those
publication checks.

## Annotation records and custom references

`cdr3po.annotation/3` wraps the unchanged `cdr3po.annotation/1` result in
`result` and records the runtime and reference identity in `provenance`. For
example, a `human-bcr` call has this `provenance` object:

```json
{
  "schema": "cdr3po.annotation-provenance/2",
  "cdr3poVersion": "1.4.0",
  "algorithm": {
    "id": "trust4-standalone-port",
    "sourceBaselineVersion": "v1.1.10",
    "sourceBaselineCommit": "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c"
  },
  "queryPreparationPolicy": "iupac-query-preparation/1",
  "runtimeLimitPolicy": "runtime-limits/2",
  "compatibilityProfile": { "id": "human-bcr", "revision": 5 },
  "reference": {
    "kind": "pack",
    "packId": "human-bcr@1",
    "rawSha256": "f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2"
  },
  "trust4Baseline": {
    "version": "v1.1.10",
    "commit": "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c"
  }
}
```

The full result still has exact supported fields, typed `null` absence, and
1-based inclusive call/junction coordinates. Provenance is deterministic and
contains no clock, path, host, request, or publication-rights state.
The Direct and Worker package adapters both validate this complete closed
record before exposing it: AIRR identity values are empty or fixed two-decimal
strings from `0.00` through `100.00`, coordinates are safe and bounded by the
Rust-prepared query length,
and provenance must match the runtime's initialized profile/reference identity.
A validation-only Rust/WASM pass then checks the accepted record against that
exact runtime contract, prepared-query attestation, and custom or packed
reference identity. Use matching SDK modules and WASM for the private
`cdr3po.runtime-validation/4` protocol.

Custom references use strict FASTA parsing and `runtime-limits/2`. Their
`reference.kind` is `"custom"` and `reference.rawSha256` identifies the raw
input. `reference.packId`, `compatibilityProfile` and `trust4Baseline` are
`null` even if the bytes match a built-in pack. `algorithm` still identifies
the implementation and its source baseline.

Combined custom FASTA must classify every identifier as
V/D/J/C. The three-file CLI form is a strict migration adapter: file position
supplies the V, D, or J kind, but every file still uses the same byte, syntax,
identifier, duplicate, alphabet, record, and aggregate limit checks. Its custom
raw identity is SHA-256 over `cdr3po.split-fasta/1` followed by a zero byte,
then each file's unsigned 64-bit little-endian byte length and exact bytes
in V, D, J order. The length prefixes preserve file boundaries. It
cannot bind a Compatibility Profile. The native CLI reads all untrusted files
through a limit-plus-one sentinel before parsing or runtime construction:
combined custom FASTA is capped at the decompressed-reference ceiling, split
V/D/J FASTAs share that same aggregate ceiling across incremental reads, and
verified gzip and manifest inputs use their own ceilings. File-size metadata is
not trusted for enforcement, so FIFOs and sparse or misleading-size files remain
bounded.

The pre-runtime permissive split parser and comparator bypass have been
removed. The private TRUST4 comparator now sends bounded reference bytes through
`AnnotationRuntime::load`, so it observes the same strict custom-reference
contract as Rust, CLI, Direct, and Worker initialization. Existing custom files
that depended on trimmed blank lines, lowercase bases, comments, pre-header
sequence, missing final LF, silent identifier classification, or symbol-to-`N`
coercion must be rewritten before loading.

The repository synthetic verified-pack descriptor is available only behind the
nondefault `repository-test-profile` Cargo feature used by integration tests. It
is absent from default builds, normal CLI profile parsing, and
`compatibility_profiles()`.

## Native CLI

The `@axonflux/cdr3po` npm launcher uses the installed `@axonflux/cdr3po-wasm` dependency for built-in references unless you override their location. The standalone binary uses the search order below.

Use one named reference source to get a `cdr3po.annotation/3` record. Failures use `cdr3po.error/1` on stderr. These alternatives assume the indicated reference files are available:

```bash
cdr3po --profile human-bcr 'ACGT'
cdr3po --reference reference.fa 'ACGT'
cdr3po --references-dir custom-packs --pack-id example 'ACGT'
```

The CLI looks for installed profiles in `CDR3PO_REFERENCES_DIR` when set. Otherwise it checks `references/manifest.json` beside the canonicalized executable path; if absent, prebuilt release binaries use their embedded `human-bcr@1` and `mouse-bcr@1` packs, while source builds without embedded packs fall back to `node_modules/@axonflux/cdr3po-wasm/references/` under the working directory. An incomplete installation fails without falling back. The pack must match the compiled profile. For a pinned job, override both paths together:

```bash
cdr3po --profile human-bcr --reference-pack human-bcr@1.fa.gz \
  --manifest manifest.json 'ACGT'
```

Custom pack directories use strict custom FASTA rules, even when the manifest contains a built-in profile name. With one pack, omit `--pack-id`. See [CLI reference selection](adr/0009-cli-reference-selection.md).

Positional FASTA calls retain the legacy `cdr3po.annotation/1` output. Use `--record` to include provenance:

```bash
cdr3po 'ACGT' reference.fa
cdr3po --record 'ACGT' reference.fa
```

## `runtime-limits/2`

The same logical limits apply on native and WASM builds (`runtime-limits/2`
raises prepared query and raw query transport ceilings from `runtime-limits/1`'s
1,024 / 4,096 bytes to 8,192 / 32,768 bytes):

| Resource | Ceiling |
|---|---:|
| compressed reference bytes | 65,536 |
| decompressed reference bytes | 524,288 |
| reference manifest bytes | 65,536 |
| FASTA records | 2,048 |
| header bytes per record | 256 |
| sequence bytes per record | 4,096 |
| total reference bases | 380,000 |
| prepared query bytes | 8,192 |
| length-bearing ABI raw query transport | 32,768 bytes |
| public batch size | 1 |
| conservative retained-context estimate | 67,108,864 bytes |
| private diagnostic batch size | 2,048 |
| comparator AIRR/query evidence stream | 16,777,216 bytes |

Values at the ceiling are accepted; values above it return
`RESOURCE_LIMIT_EXCEEDED` with the policy, resource, actual value, and ceiling.
CLI manifest input uses resource `reference_manifest_bytes`; split FASTA input
reports aggregate `decompressed_reference_bytes`. The manifest ceiling bounds
the canonical two-pack JSON document before UTF-8 decoding or JSON parsing in
both the CLI and shared Rust parser and leaves substantial headroom over the
approved manifest shape. Manifest transport and UTF-8 failures retain the typed
`cdr3po.error/1` reference-loading contract.
The raw query transport ceiling applies to length-bearing ABI calls before
foreign-memory dereference and to Direct/Worker transport before WASM allocation
or `postMessage`. Those JavaScript preflights compute the complete raw UTF-8 byte
length so `details.actual` matches Rust/WASM even well beyond the boundary. Rust
still exclusively owns query preparation, and the 8,192-byte biological limit
is measured after ECMAScript whitespace removal.
The prepared value uses the revision-2 alphabet and unsupported-scalar mapping
described above; Direct and Worker never reproduce that biological policy.
The limits admit the approved exact packs (39,860 compressed bytes maximum,
369,194 raw bytes maximum, 1,146 records, 2,751 bases in the longest record,
and 348,279 total sequence symbols) and the frozen qualification queries
(observed maximum 845 prepared bases in the approved replay). The retained
budget uses checked arithmetic over a conservative 168 bytes per reference
symbol plus 1,024 bytes per source record. The largest otherwise-legal policy
input estimates to 65,937,152 bytes (`2,048 × 1,024 + 380,000 × 168`), leaving
1,171,712 bytes below the retained-context ceiling. This is a pre-build
admission guard covering duplicated identifiers/sequences, wrapper vectors,
index storage, and related retained structures; it is deliberately
conservative and is not a measured peak-memory promise or a host-memory
guarantee.

The public Rust batch boundary accepts exactly one request, matching the
singleton runtime contract. The 2,048-row diagnostic batch is crate-private and
exists only for diagnostic comparator evidence; it does not constrain singleton
oracle rows.
Comparator AIRR and query FASTA evidence streams use
limit-plus-one reads with independent 16 MiB ceilings. Comparator references
use the same 524,288-byte decompressed-reference ceiling as every other custom
reference path; breaches use the same typed `cdr3po.error/1` resource contract.
Worker `maxPending` remains a separate adapter queue limit (default 64, maximum
65,536) and does not change any biological runtime ceiling.

Allocation products, score/coordinate conversions, retained estimates, copied
reference/query buffers, alignment matrices/traces, indexing, overlap storage,
AIRR construction, and diagnostic result vectors use checked arithmetic and
fallible reservations before public input can reach inherited TRUST4 logic.
Recoverable failures return `RESOURCE_LIMIT_EXCEEDED` rather than relying on a
native allocator abort or WASM trap.

The normal low-level one-shot entry is the length-bearing
`cdr3po_annotate_json_bounded`. The historical NUL-terminated
`cdr3po_annotate_json` export remains only as explicitly deprecated unsafe ABI
compatibility: a foreign pointer has no trusted bound before its first NUL and
therefore cannot satisfy the runtime's pre-scan transport guarantee. Direct and
Worker consumers use the retained, length-bearing ABI instead.

## Exact FASTA policies

All strict policies require UTF-8/ASCII-compatible bytes, LF-only line endings,
a final LF, no BOM/control/blank/comment lines, one nonempty identifier per
header, nonempty records, and no loader normalization, reordering, filtering,
rewriting, or deduplication. Combined policies additionally require complete
TRUST4 V/D/J/C name classification and a supported receptor chain. Split input
uses the explicit V/D/J kind supplied by file position instead of reclassifying
the identifier.

Controlled inspection of the immutable inputs establishes these pack-specific
facts:

- Human: alphabet `A C G T N .`; duplicate identifiers and duplicate sequence
  content are preserved exactly because they occur in the approved bytes.
- Mouse: alphabet `A C G T N . y`; exact duplicate sequence content is preserved;
  identifiers are unique. The three lowercase `y` symbols are accepted as exact
  historical bytes and are later handled only by pinned TRUST4 preprocessing.
  The exact `IGLL1*01` record is explicitly counted as the one source-aligned
  unsupported pseudogene record; any other silently ignored record fails
  context construction.
- Strict custom references: alphabet `A C G T N .`; identifiers must be unique.

Strict FASTA failures use the stable `cdr3po.error/1` envelope with operation
`reference.load`. Malformed content uses `REFERENCE_FORMAT_INVALID` with exact
`details.line` and `details.field`; ceilings use `RESOURCE_LIMIT_EXCEEDED` with
policy `runtime-limits/2`, resource, actual, and limit. Rust, combined and split
CLI, Direct, and Worker tests consume one shared repository-safe malformed FASTA
matrix so these envelopes cannot drift by adapter.

These are reference byte-acceptance contracts, separate from the public query
alphabet. Acceptance in a Reference Pack does not establish a broader query or
biological compatibility claim.

## Historical release evidence

The frozen revision-4 descriptors (`1.2.0`, `runtime-limits/2`) use the identifier
`cdr3po-1.2.0-bcr-qualification-2026-12-20`. The release gate requires fresh
qualification of the exact archive. The revision-3 descriptors bind
`cdr3po-1.1.0-bcr-qualification-2026-12-06` for the `1.1.0` release line; prior
`1.0.0` revision-2 evidence (`cdr3po-1.0.0-bcr-qualification-2026-12-06`) binds
only the frozen `1.0.0` tarball (`runtime-limits/1`). Any controlled qualification report is
authoritative only for the exact immutable candidate tarball to which it binds
the 264-row ambiguity conformance suite and fresh 300-row `ACGT` regression
(see `docs/browser-example.md` for recorded freeze status). Earlier `0.2.0` ticket #19 candidate SHA-256
`42490fd14c79a425d02201984471b65746963f4214af69e72a5f1920e622fa5a`
and its dependent evidence remain immutable historical evidence only.

Version 1.2.0 introduced result-level exclusions on each checked result.
The frozen v1.1.0 runtime reported profile-level status and did
not enforce these per-result exclusions.

The accepted ambiguity scope is Human IGH with `forward-result` oracle output.
Two controlled searches checked 1,200 original/reverse-complement inputs and
found no approved `rev_comp=T` source. The report binds that result through
`cdr3po.reverse-result-unavailability/1`; it does not qualify reverse-result or
reverse-oriented input behavior. Mouse ambiguity and IGK/IGL ambiguity remain
outside the claim.

The historical revision-1 local candidate identified by SHA-256
`60669f7a37f864942af915b0dced1a18fe1f64c7dda7274923b1b94522994d0a`
passed the complete 300-row × 20-field Rust-library, native-CLI, Direct, and
Worker qualification twice with zero mismatches, then passed clean npm, Bun,
and localhost-browser consumer checks for those historical bytes. The immutable
controlled report is
`/data/tmp/opencode/cdr3po-ticket16-qualification-4de8ebd-v1/qualification-report.json`
with SHA-256
`0780c990579f0f34c4f4588f4cd27a76df9c1101eb862d327b3747d4dff81532`.
The superseded candidates with SHA-256
`58967baaf7452bcde213f89b815fc357592ed30a2de2cd3707f1d5c2aca3b953`,
`f2e4e4081ed5b298017ba18dceb118bd513b51040a713fb098f5915e28b524e9`,
and `f04f6022588327af1320c0a2f1deaa5f7e48873700875be30b351aa02a11eb79`
remain immutable evidence only for their historical bytes.

Those historical candidate bytes have embedded descriptors marked `pending` and
Annotation Provenance marked `PROFILE_NOT_QUALIFIED`. Their controlled report,
rather than embedded metadata, is technical evidence only for those exact local
historical bytes. Successful loading or annotation alone still does not
establish qualification. The separate [Publication Gate](reference-publication-gate.md)
governs redistribution.
