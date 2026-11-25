# TRUST4 Annotation Port Map

This file tracks one-to-one Rust ports of TRUST4 functions used by the standalone annotation path. Keep the Rust module names aligned with upstream source boundaries and only wire a port into the active annotator after oracle comparison.

The current source-alignment baseline is TRUST4 `v1.1.9`, commit `40373e451152750c8bd4371bc6458685223f1800`. The implementation and internal tests were inherited from AbStitcher source commit `71105c308ebff1a711f6b348ee6fe9dee29a4ec0`, but cdr3po has not imported the underlying biological oracle corpus. No oracle pass counts are claimed here until cdr3po has a complete, redistributable evidence record with exact reference identity, corpus identity, invocation, and compared fields.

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
`v1.1.10` reconciliation work still needs historical comparison evidence:

```text
compare_trust4::prototype_comparable_result / print_prototype_diagnostics
-> parse_combined_fasta_segments_with_annotations
-> GermlineDatabase::new_with_reference_annotations
-> annotate_sequence / diagnose_sequence
-> annotate_oriented_sequence for forward and reverse-complement
-> annotate_from_assignments
-> annotate_junction
-> best_d_call
```

The typed Rust library, active CLI, low-level WASM adapter, strict singleton
comparator, and default diagnostic comparison path now enter the overlap-first
TRUST4 annotation-step port through the retained Annotation Runtime. Diagnostic
batch tie-breaking remains private comparator evidence behavior rather than a
consumer annotation mode. A high-level browser package is still future work.

| Step | TRUST4 functions | Active Rust functions | Port status |
| --- | --- | --- | --- |
| Reference loading | `SeqSet::InputRefFa`, `InputRefSeq`, `KmerIndex::BuildIndexFromRead` | `parse_combined_fasta_segments_with_annotations`, `push_combined_fasta_record`, `infer_gene_segment_kind`, `infer_reference_annotation`, `GermlineDatabase::new_with_reference_annotations`, `trust4::seq_set::KmerIndex::build_index_from_read` | Active; IMGT V CDR1/CDR2, V CDR3, and J CDR3 metadata are parsed and the TRUST4-port context builds a k-mer index. |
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
| `SeqSet::IsSameGeneAllele` | `trust4::seq_set::is_same_gene_allele` | Yes |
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
| `SeqSet::ExtendOverlap` | `trust4::seq_set::extend_overlap` | Yes |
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
| `SeqSet::InputRefFa` | Current Rust has partial preprocessing and IMGT CDR1/CDR2/CDR3 anchor extraction, but not a one-to-one port of all chain-specific IMGT gap handling. |
| `SeqSet::AnnotateRead` | Ported through per-contig overlap collection, cross-contig same-reference extension, preliminary non-D overlap filtering, initial overlap selection, gap marking, one-end extension, gap-boundary exact-match repair, final non-D gene selection, V-coordinate correction, CDR1/CDR2 projection, CDR3 search-window setup, CDR3 start/end-anchor location, partial CDR3 endpoint inference, short-anchor V/J rescue, endpoint validation, motif scoring guards, cross-contig CDR3 score guards, one-sided partial CDR3 creation, secondary non-D overlap reporting, `AnnotateReadDGene`, `AnnotationTieBreak`, AIRR rendering, and an orchestrator over those slices. The ported orchestrator is the default CLI/WASM annotation behavior. Historical oracle counts are intentionally omitted until cdr3po has a complete, redistributable evidence record with exact reference identity, corpus identity, invocation, and compared fields. |
| `SeqSet::ImputeCDR3` / anchor imputation helpers | Not ported. Keep disabled until annotation parity is stable. |

## Integration Rule

Future changes to the default TRUST4-port path should still be source-aligned and oracle-checked before landing. If a mismatch appears, recheck the upstream TRUST4 source and compare each processing step before changing heuristics or relaxing expectations.
