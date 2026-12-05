# TRUST4 Annotation Port Map

This file tracks one-to-one Rust ports of TRUST4 functions used by the standalone annotation path. Keep the Rust module names aligned with upstream source boundaries and only wire a port into the active annotator after source-bound regression evidence and oracle comparison.

The current source-alignment baseline is TRUST4 `v1.1.10`, commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`. The inherited starting point was AbStitcher source commit `71105c308ebff1a711f6b348ee6fe9dee29a4ec0`, aligned to TRUST4 `v1.1.9` commit `40373e451152750c8bd4371bc6458685223f1800`. cdr3po reviewed the complete upstream delta between those exact commits and ported the one active default-invocation annotation behavior described below. Controlled oracle evidence remains separate from repository-safe tests; no broad oracle parity or qualification pass is claimed by this source reconciliation alone.

## Ambiguity-sensitive source mapping

`iupac-query-preparation/1` preserves `ACGTRYSWKMBDHVN` before the active port.
The port reproduces these pinned `v1.1.10` mechanics without introducing general
IUPAC semantics:

| Pinned source behavior | Rust behavior |
| --- | --- |
| `nucToNum`: `A/N→0`, `C→1`, `G→2`, `T→3`, other uppercase letters→`-1` | Explicit signed mapping; k-mer code masks the value with `& 3` instead of relying on a Rust cast accident. |
| `KmerCode::Append` invalidates only literal `N` | Literal `N` invalidates; `RYSWKMBDHV` remain code-bearing with value 3. |
| Global alignment treats literal `N` as equal; local and extension/anchor comparisons use byte equality | Global wildcard remains limited to `N`; exact comparison tests cover every other ambiguity class. |
| `ReverseComplement` indexes zero-filled `numToNuc` entries for non-`N` ambiguity | A zero byte is retained in private byte vectors as the safe source-equivalent representation; it is never exposed as public UTF-8 text. |
| Seven literal `N` symbols split contigs; D-gene and complete-VDJ guards special-case literal `N`/gap `M` | Other ambiguity symbols do not inherit those guards. |
| Low-complexity indexing receives the unknown-symbol zero bucket | Explicit safe bucket selection avoids negative indexing. |
| `DnaToAa` special-cases `N` and `M`, then follows the pinned numeric table | Preserved symbols use the same source-equivalent numeric behavior with repository-safe tests. |
| Diagnostic weight counts only `ACGT` | Singleton annotation stays independent; private batch weighting retains the canonical-base fraction. |

These mechanics support only the exact controlled ambiguity conformance corpus,
references, invocation, fields, and targets. They do not claim biological set
matching, IUPAC complement behavior, or all possible ambiguity placements.

## `v1.1.9` to `v1.1.10` Delta Review

The review used exact Git objects, not floating tags:

- from TRUST4 `v1.1.9`: `40373e451152750c8bd4371bc6458685223f1800`
- to TRUST4 `v1.1.10`: `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`

The complete diff changes seven files. `Annotator.cpp`, `AlignAlgo.hpp`, and the `Makefile` are byte-unchanged between the pinned revisions.

| Upstream change | Standalone-annotation reachability | Classification and reviewed evidence |
| --- | --- | --- |
| `SeqSet.hpp`: J-side CDR3 endpoint alignment starts at the last real edit (`--k`) and narrows the nearby-indel ambiguity window from six operations to two | Active in default `AnnotateRead` for any J overlap with an inferred J CDR3 anchor; no optional flag is required | **Ported.** `map_j_cdr3_end_anchor` now applies both `v1.1.10` changes. `tests/annotation_contract.rs` exercises the public retained `AnnotationRuntime` with a synthetic fixture for which pinned `v1.1.9` omits the junction and pinned `v1.1.10` returns the asserted coordinates, translation, productivity, and complete-VDJ value. |
| `SeqSet.hpp`: chain-specific CDR1/CDR2/CDR3 coordinates, additional-gap descriptor parsing, multiple-descriptor handling, position-zero handling, strange-chain safety, shifted-Y guard, and fallback metadata fixes | Descriptor parsing and coordinate relocation require non-null `imgtAdditionalGap`, which the approved standalone oracle invocation omits. The shifted-Y guard and motif-shift fallback can run without the option, so they were checked against the exact approved BCR pack bytes rather than assumed gated. | **Already equivalent for the approved human/mouse BCR profiles.** Loading exact `human-bcr@1` (`f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2`) through pinned `v1.1.9` and `v1.1.10` produced identical meaningful V CDR1/CDR2/CDR3 and J-anchor metadata. Exact `mouse-bcr@1` (`76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2`) differed only for `IGHV6S4*01`: `v1.1.10` recovers CDR1/CDR2 while both revisions leave its CDR3 anchor absent, so that record cannot affect the qualified CDR3/junction path. Rust already uses the same default coordinates and safely handles unknown chain names. Explicit `--imgtAdditionalGap` remains unsupported and unqualified. |
| `ReadFormatter.hpp`: initialize `ns.inComment` in `AddSegment` | Reachable through TRUST4 read extraction/assembly formatting options such as barcode segments, before standalone annotation input exists; cdr3po accepts an already assembled singleton query and has no `ReadFormatter` path | **Behaviorally irrelevant to cdr3po's standalone annotation runtime.** No corresponding helper or configuration exists in the Rust engine or adapters. |
| `run-trust4`: wrapper version `v1.1.9-r619` to `v1.1.10-r639` | Shell-wrapper identity only; cdr3po does not invoke `run-trust4` | **Behaviorally irrelevant.** The implementation provenance is recorded directly by exact commit. |
| `trust-airr.pl`, `trust-barcoderep.pl`, `trust-simplerep.pl`: unconventional/non-mammal `IG*`/`TR*` report-name classification | Post-annotation report scripts, outside `annotator` and outside cdr3po's Rust result/AIRR renderer | **Behaviorally irrelevant to the standalone annotation/runtime/output call stack.** These scripts are neither ported nor executed. |
| `CODE_OF_CONDUCT.md` | Community policy file only | **Behaviorally irrelevant.** No executable or build effect. |

No build/configuration change reaches the retained annotation engine: the upstream `Makefile`, `Annotator.cpp`, and `AlignAlgo.hpp` are unchanged. The only changed shared helper (`ReadFormatter.hpp`) belongs to read extraction/assembly, not the accepted singleton annotation input path.

## Ported Modules

| TRUST4 source | Rust module | Status |
| --- | --- | --- |
| `AlignAlgo.hpp` | `src/trust4/align_algo.rs` | Ported for annotation-used alignment helpers listed below. |
| `SeqSet.hpp` annotation helpers | `src/trust4/seq_set.rs` | Ported for name typing, hit overlap discovery, V/J overlap extraction, overhang extension, `AnnotateRead` contig/overlap filtering, initial overlap selection, one-end extension, final non-D gene selection, CDR1/CDR2 projection, CDR3 search-window setup/orchestration, CDR3 start/end-anchor location, CDR3 endpoint validation, partial/gap reconciliation, motif scoring guards, secondary non-D overlap reporting, CDR3 D-gate, CDR3 similarity, AIRR render helpers, `AnnotateReadDGene`, `Annotator.cpp::AnnotationTieBreak`, and the default `AnnotateRead` orchestration path. |

## Annotation Call Stack Mapping

TRUST4 standalone annotation uses this call stack:

```text
Annotator.cpp::main
-> SeqSet::InputRefFa
-> SeqSet::AnnotateRead(read, detailLevel=2, geneOverlap, cdr, secondaryGeneOverlaps)
-> SeqSet::AnnotateReadDGene
-> Annotator.cpp::AnnotationTieBreak
-> SeqSet::AnnotationToAirrString
-> SeqSet::AnnotationToAirrAlign
```

The historical assignment-first prototype used this call stack and now remains
crate-private inside the Annotation Runtime implementation. It is reachable only
through `compare-trust4 --engine prototype` diagnostics while the TRUST4
historical comparison evidence remains useful after the `v1.1.10` reconciliation:

```text
compare_trust4::prototype_comparable_result / print_prototype_diagnostics
-> AnnotationRuntime::load -> runtime::reference_fasta::parse_combined
-> records_to_segments
-> GermlineDatabase::new_with_reference_annotations
-> annotate_sequence / diagnose_sequence
-> annotate_oriented_sequence for forward and reverse-complement
-> annotate_from_assignments
-> annotate_junction
-> best_d_call
```

The typed Rust library, active CLI, low-level WASM adapter, ESM `@obenno/cdr3po`
Direct and Worker Annotator package adapters (with the tracked localhost browser
example in `examples/browser/`), strict singleton comparator, and default
diagnostic comparison path now enter the overlap-first TRUST4 annotation-step
port through the retained Annotation Runtime. Diagnostic batch tie-breaking
remains private comparator evidence behavior rather than a consumer annotation
mode.

| Step | TRUST4 functions | Active Rust functions | Port status |
| --- | --- | --- | --- |
| Reference loading | `SeqSet::InputRefFa`, `InputRefSeq`, `KmerIndex::BuildIndexFromRead` | `runtime::reference_fasta::parse_combined`, `records_to_segments`, `infer_gene_segment_kind`, `infer_reference_annotation`, `GermlineDatabase::new_with_reference_annotations`, `trust4::seq_set::KmerIndex::build_index_from_read` | Active; one strict bounded parser validates bytes before normalization, IMGT V CDR1/CDR2, V CDR3, and J CDR3 metadata are inferred from accepted records, and the TRUST4-port context builds a k-mer index. |
| Orientation/hit collection | `SeqSet::GetHitsFromRead`, `ReverseComplement` | `trust4::seq_set::get_hits_from_read`, `trust4::seq_set::annotate_read` | Active through the default TRUST4-port path. |
| Overlap discovery | `SeqSet::GetOverlapsFromRead`, `GetOverlapsFromHits`, `GetVJOverlapsFromHits` | `trust4::seq_set::get_overlaps_from_read`, `get_overlaps_from_hits`, `get_vj_overlaps_from_hits` | Active through the default TRUST4-port path. |
| Alignment primitives | `AlignAlgo::GlobalAlignment`, `GlobalAlignment_OneEnd`, `LocalAlignment`, `GetAlignStats` | `trust4::align_algo::*` helpers | Active where used by the default TRUST4-port path. |
| Overlap extension | `SeqSet::ExtendOverlap`, plus `AnnotateRead` cross-contig and one-end extension | `trust4::seq_set::extend_overlap`, `extend_annotate_read_contig_overlaps`, `extend_annotate_read_all_overlaps` | Active through the default TRUST4-port path. |
| Gene selection | `SeqSet::AnnotateRead`, `IsBetterGeneMatch`, `_overlap::operator<` | `trust4::seq_set::annotate_read`, `is_better_gene_match`, `compare_overlaps` | Active through the default TRUST4-port path. |
| CDR/junction inference | CDR blocks inside `SeqSet::AnnotateRead`, `GetContigIntervals` | `trust4::seq_set::infer_annotate_read_cdr1_cdr2`, `infer_annotate_read_cdr3`, and their source-aligned helpers | Partial active; CDR1/CDR2 projection, CDR3 search-window setup, CDR3 start/end-anchor location, endpoint validation, partial/gap reconciliation, short-anchor rescue, motif scoring, selected CDR3 guards, and CDR3 inference orchestration are ported. |
| D assignment | `SeqSet::AnnotateReadDGene`, `AlignAlgo::LocalAlignment`, `IsBetterGeneMatch` | `trust4::seq_set::annotate_read_d_gene` | Active through the default TRUST4-port path. |
| AIRR output | `AnnotationToAirrString`, `AnnotationToAirrAlign`, `GetGeneOverlapAlignment`, `GetGeneAlignmentAirrCigar`, `DnaToAa` | `annotation_to_airr_string`, `annotation_to_airr_align`, `get_gene_overlap_alignment`, `get_gene_alignment_airr_cigar`, `dna_to_aa` | Ported and exposed through the default `trust4-port` CLI/WASM path. |

Direct oracle mode is available through `compare-trust4`, which defaults to
`trust4-port`. Its strict singleton mode calls the public retained Annotation
Runtime once per expected query and compares the checked result contract. The
diagnostic mode may additionally ask the runtime's crate-private evidence seam
for source-aligned batch `AnnotationTieBreak` output and raw overlap details; it
does not expose an alternate consumer engine. Single-query CLI mode is available
through `cdr3po`, which also defaults to `trust4-port` and delegates to the same
runtime.

## Ported Functions

| TRUST4 function | Rust function | Wired into active annotator |
| --- | --- | --- |
| `AlignAlgo::GlobalAlignment` | `trust4::align_algo::global_alignment` | Yes |
| `AlignAlgo::GlobalAlignment_OneEnd` | `trust4::align_algo::global_alignment_one_end` | Yes |
| `AlignAlgo::LocalAlignment` | `trust4::align_algo::local_alignment` | Yes |
| `AlignAlgo::LocatePartialSufPrefExactMatch` | `trust4::align_algo::locate_partial_suf_pref_exact_match` | Yes |
| `AlignAlgo::LocatePartialSufSufExactMatch` | `trust4::align_algo::locate_partial_suf_suf_exact_match` | Yes |
| `SeqSet::GetAlignStats` | `trust4::align_algo::get_align_stats` / `update_align_stats` | Yes |
| `SeqSet::GetGeneType` | `trust4::seq_set::get_gene_type` | Yes |
| `SeqSet::GetChainType` | `trust4::seq_set::get_chain_type` | Yes |
| `SeqSet::IsSameGeneAllele` | `trust4::seq_set::is_same_gene_allele` | Yes (intentionally preserves upstream `4032f90` prefix-termination at either operand's `'*'` or end-of-string verbatim) |
| `SeqSet::IsSameChainType` | `trust4::seq_set::is_same_chain_type` | Yes |
| `KmerIndex::BuildIndexFromRead` | `trust4::seq_set::KmerIndex::build_index_from_read` | Yes |
| `SeqSet::GetHitsFromRead` | `trust4::seq_set::get_hits_from_read` | Yes |
| `SeqSet::GetContigIntervals` | `trust4::seq_set::get_contig_intervals` | Yes |
| `SeqSet::GetContigIdx` | `trust4::seq_set::get_contig_idx` | Yes |
| `SeqSet::SortHits` | `trust4::seq_set::sort_hits` | Yes |
| `_overlap::operator<` | `trust4::seq_set::compare_overlaps` | Yes |
| `SeqSet::GetOverlapsFromHits` | `trust4::seq_set::get_overlaps_from_hits` | Yes |
| `SeqSet::GetVJOverlapsFromHits` | `trust4::seq_set::get_vj_overlaps_from_hits` | Yes |
| `SeqSet::GetOverlapsFromRead` | `trust4::seq_set::get_overlaps_from_read` | Yes |
| `SeqSet::AnnotateRead` contig overlap collection | `trust4::seq_set::get_annotate_read_contig_overlaps` | Yes |
| `SeqSet::AnnotateRead` cross-contig same-reference extension | `trust4::seq_set::extend_annotate_read_contig_overlaps` | Yes |
| `SeqSet::AnnotateRead` preliminary non-D overlap filtering | `trust4::seq_set::filter_annotate_read_gene_overlaps` | Yes |
| `SeqSet::AnnotateRead` initial overlap selection | `trust4::seq_set::select_annotate_read_initial_overlaps` | Yes |
| `SeqSet::AnnotateRead` gap marking before extension | `trust4::seq_set::mark_annotate_read_contig_gaps` | Yes |
| `SeqSet::AnnotateRead` one-end overlap extension and gap-boundary repair | `trust4::seq_set::extend_annotate_read_all_overlaps` | Yes |
| `SeqSet::AnnotateRead` final non-D gene selection and V-coordinate correction | `trust4::seq_set::select_annotate_read_gene_overlaps` | Yes |
| `SeqSet::AnnotateRead` CDR1/CDR2 interval projection | `trust4::seq_set::infer_annotate_read_cdr1_cdr2` | Yes |
| `SeqSet::AnnotateRead` initial CDR3 search-window setup | `trust4::seq_set::infer_annotate_read_cdr3_search_window` | Yes |
| `SeqSet::AnnotateRead` CDR3 start-anchor location | `trust4::seq_set::locate_annotate_read_cdr3_start` | Yes |
| `SeqSet::AnnotateRead` CDR3 end-anchor location | `trust4::seq_set::locate_annotate_read_cdr3_end` | Yes |
| `SeqSet::AnnotateRead` partial CDR3 endpoint inference | `trust4::seq_set::infer_annotate_read_partial_cdr3_endpoints` | Yes |
| `SeqSet::AnnotateRead` extremely short CDR3 anchor rescue | `trust4::seq_set::rescue_annotate_read_short_cdr3_anchors` | Yes |
| `SeqSet::AnnotateRead` CDR3 endpoint validation and motif scoring guards | `trust4::seq_set::score_annotate_read_cdr3` | Yes |
| `SeqSet::AnnotateRead` one-sided partial CDR3 creation | `trust4::seq_set::infer_annotate_read_one_sided_partial_cdr3` | Yes |
| `SeqSet::AnnotateRead` CDR3 inference orchestration | `trust4::seq_set::infer_annotate_read_cdr3` | Yes |
| `SeqSet::AnnotateRead` secondary non-D gene overlap reporting | `trust4::seq_set::collect_annotate_read_secondary_gene_overlaps` | Yes |
| `Annotator.cpp::AnnotationTieBreak` | `trust4::seq_set::annotation_tie_break` | Yes, in batch comparison |
| `SeqSet::AnnotateRead` orchestration over ported slices | `trust4::seq_set::annotate_read` | Yes |
| `SeqSet::ExtendOverlap` | `trust4::seq_set::extend_overlap` | Ported and tested; not called by the default orchestrator |
| `SeqSet::IsBetterGeneMatch` | `trust4::seq_set::is_better_gene_match` | Yes |
| CDR3 middle-gap guard in `AnnotateRead` | `trust4::seq_set::cdr3_allows_d_gene_annotation` | Ported helper used by the historical prototype; the default orchestrator applies its CDR3 guards during scoring |
| `SeqSet::AnnotateReadDGene` | `trust4::seq_set::annotate_read_d_gene` | Yes |
| `SeqSet::GetCDR3Similarity` | `trust4::seq_set::get_cdr3_similarity` | Ported and tested; not called by the default orchestrator |
| `SeqSet::DnaToAa` | `trust4::seq_set::dna_to_aa` | Yes |
| `SeqSet::GetGeneOverlapAlignment` | `trust4::seq_set::get_gene_overlap_alignment` | Yes |
| `SeqSet::GetGeneAlignmentAirrCigar` | `trust4::seq_set::get_gene_alignment_airr_cigar` | Yes |
| `SeqSet::AnnotationToAirrAlign` | `trust4::seq_set::annotation_to_airr_align` | Yes |
| `SeqSet::AnnotationToAirrString` | `trust4::seq_set::annotation_to_airr_string` | Yes |

## Remaining Annotation Functions

| TRUST4 function/phase | Notes |
| --- | --- |
| `SeqSet::InputRefFa` | Current Rust has partial preprocessing and default IMGT CDR1/CDR2/CDR3 anchor extraction. Explicit `--imgtAdditionalGap` handling is not exposed by the runtime and was reviewed as outside the approved/default invocation; it remains unsupported, not qualified. |
| `SeqSet::AnnotateRead` | Ported through per-contig overlap collection, cross-contig same-reference extension, preliminary non-D overlap filtering, initial overlap selection, gap marking, one-end extension, gap-boundary exact-match repair, final non-D gene selection, V-coordinate correction, CDR1/CDR2 projection, CDR3 search-window setup, CDR3 start/end-anchor location, partial CDR3 endpoint inference, short-anchor V/J rescue, endpoint validation, motif scoring guards, cross-contig CDR3 score guards, one-sided partial CDR3 creation, secondary non-D overlap reporting, `AnnotateReadDGene`, `AnnotationTieBreak`, AIRR rendering, and an orchestrator over those slices. The ported orchestrator is the default CLI/WASM annotation behavior. Historical oracle counts are intentionally omitted until cdr3po has a complete, redistributable evidence record with exact reference identity, corpus identity, invocation, and compared fields. |
| `SeqSet::ImputeCDR3` / anchor imputation helpers | Not ported. Keep disabled until annotation parity is stable. |

## Integration Rule

Future changes to the default TRUST4-port path should still be source-aligned and oracle-checked before landing. If a mismatch appears, recheck the upstream TRUST4 source and compare each processing step before changing heuristics or relaxing expectations.
