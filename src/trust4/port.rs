//! Public wrapper around the source-aligned TRUST4 annotation-step port.

use super::seq_set::{
    annotate_read, annotation_tie_break, annotation_to_airr_string, dna_to_aa, CdrInfo, GeneType,
    KmerIndex, Overlap, OverlapDiscoveryConfig, SeqWrapper,
};
use crate::runtime::{checked, PreparedQuery};
use crate::{AnnotationOptions, Cdr3poError, Cdr3poOperation, GeneSegmentKind, GermlineDatabase};

#[derive(Debug)]
pub struct Trust4PortContext {
    pub seqs: Vec<SeqWrapper>,
    index: KmerIndex,
    config: OverlapDiscoveryConfig,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Trust4PortAnnotationResult {
    pub read: Vec<u8>,
    pub result: super::seq_set::AnnotateReadResult,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Trust4PortCallResult {
    pub rev_comp: String,
    pub v_call: String,
    pub d_call: String,
    pub j_call: String,
    pub c_call: String,
    pub junction: String,
    pub junction_aa: String,
    pub productive: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Trust4PortAirrResult {
    pub sequence: String,
    pub v_cigar: String,
    pub d_cigar: String,
    pub j_cigar: String,
    pub c_cigar: String,
    pub sequence_alignment: String,
    pub germline_alignment: String,
    pub cdr1: String,
    pub cdr2: String,
    pub v_identity: String,
    pub j_identity: String,
    pub complete_vdj: String,
}

pub fn build_trust4_port_context(
    database: &GermlineDatabase,
    options: &AnnotationOptions,
) -> Result<Trust4PortContext, Cdr3poError> {
    let mut seqs = checked::try_vec_with_capacity(
        database.segments.len(),
        "retained_context_estimated_bytes",
        Cdr3poOperation::ReferenceLoad,
    )?;
    for segment in &database.segments {
        let annotation = database.reference_annotations.get(&segment.id).or_else(|| {
            segment
                .id
                .split('|')
                .find_map(|id| database.reference_annotations.get(id))
        });
        let cdr3_anchor = annotation.and_then(|annotation| match segment.kind {
            GeneSegmentKind::V => annotation.v_cdr3_start,
            GeneSegmentKind::J => annotation.j_cdr3_anchor,
            GeneSegmentKind::D | GeneSegmentKind::C => None,
        });
        let cdr1 = annotation.and_then(|annotation| match segment.kind {
            GeneSegmentKind::V => annotation.v_cdr1,
            GeneSegmentKind::D | GeneSegmentKind::J | GeneSegmentKind::C => None,
        });
        let cdr2 = annotation.and_then(|annotation| match segment.kind {
            GeneSegmentKind::V => annotation.v_cdr2,
            GeneSegmentKind::D | GeneSegmentKind::J | GeneSegmentKind::C => None,
        });

        let cdr3_end = cdr3_anchor
            .map(|start| {
                checked::checked_add(
                    start,
                    2,
                    "reference_coordinate",
                    Cdr3poOperation::ReferenceLoad,
                )
            })
            .transpose()?;
        checked::try_push(
            &mut seqs,
            SeqWrapper {
                name: checked::try_string_from_str(
                    &segment.id,
                    "retained_context_estimated_bytes",
                    Cdr3poOperation::ReferenceLoad,
                )?,
                consensus: checked::try_vec_from_slice(
                    segment.sequence.as_bytes(),
                    "retained_context_estimated_bytes",
                    Cdr3poOperation::ReferenceLoad,
                )?,
                is_ref: true,
                info: [
                    CdrInfo {
                        start: cdr1.map(|(start, _)| start),
                        end: cdr1.map(|(_, end)| end),
                    },
                    CdrInfo {
                        start: cdr2.map(|(start, _)| start),
                        end: cdr2.map(|(_, end)| end),
                    },
                    CdrInfo {
                        start: cdr3_anchor,
                        end: cdr3_end,
                    },
                ],
                explicit_gene_type: database.explicit_gene_types.then_some(match segment.kind {
                    GeneSegmentKind::V => GeneType::V,
                    GeneSegmentKind::D => GeneType::D,
                    GeneSegmentKind::J => GeneType::J,
                    GeneSegmentKind::C => GeneType::C,
                }),
            },
            "retained_context_estimated_bytes",
            Cdr3poOperation::ReferenceLoad,
        )?;
    }
    let config = OverlapDiscoveryConfig {
        kmer_length: options.kmer_size,
        hit_len_required: 17,
        radius: 10,
        is_long_seq_set: false,
        novel_seq_similarity: 0.9,
        ref_seq_similarity: 0.75,
        repeat_similarity: 0.95,
    };
    let index = KmerIndex::from_seqs(&seqs, config.kmer_length)?;

    Ok(Trust4PortContext {
        seqs,
        index,
        config,
    })
}

pub fn annotate_trust4_port_sequence(
    sequence: &PreparedQuery,
    context: &Trust4PortContext,
) -> Result<Trust4PortAnnotationResult, Cdr3poError> {
    let normalized = checked::try_string_from_str(
        sequence.as_str(),
        "annotation_read_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let read = normalized.into_bytes();
    let result = annotate_read(&read, 2, &context.seqs, &context.index, context.config)?;

    Ok(Trust4PortAnnotationResult { read, result })
}

pub fn annotate_trust4_port_sequences(
    sequences: &[PreparedQuery],
    context: &Trust4PortContext,
) -> Result<Vec<Trust4PortAnnotationResult>, Cdr3poError> {
    let mut results = checked::try_vec_with_capacity(
        sequences.len(),
        "diagnostic_batch_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for sequence in sequences {
        checked::try_push(
            &mut results,
            annotate_trust4_port_sequence(sequence, context)?,
            "diagnostic_batch_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    let mut annotations = checked::try_vec_with_capacity(
        results.len(),
        "diagnostic_annotation_copy_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for annotation in &results {
        checked::try_push(
            &mut annotations,
            clone_annotate_read_result(&annotation.result)?,
            "diagnostic_annotation_copy_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    let mut sequence_weights = checked::try_vec_with_capacity(
        sequences.len(),
        "diagnostic_batch_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for sequence in sequences {
        checked::try_push(
            &mut sequence_weights,
            trust4_sequence_weight(sequence.as_str()),
            "diagnostic_batch_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    annotation_tie_break(&mut annotations, &sequence_weights, &context.seqs)?;

    for (result, annotation) in results.iter_mut().zip(annotations) {
        result.result = annotation;
    }

    Ok(results)
}

fn clone_overlap(overlap: &Overlap) -> Result<Overlap, Cdr3poError> {
    Ok(Overlap {
        seq_idx: overlap.seq_idx,
        strand: overlap.strand,
        read_start: overlap.read_start,
        read_end: overlap.read_end,
        seq_start: overlap.seq_start,
        seq_end: overlap.seq_end,
        match_count: overlap.match_count,
        similarity: overlap.similarity,
        indel_count: overlap.indel_count,
        info_from_hits: overlap.info_from_hits,
        hit_coords: checked::try_vec_from_slice(
            &overlap.hit_coords,
            "diagnostic_annotation_copy_bytes",
            Cdr3poOperation::Annotation,
        )?,
    })
}

fn clone_overlap_vec(overlaps: &[Overlap]) -> Result<Vec<Overlap>, Cdr3poError> {
    let mut copy = checked::try_vec_with_capacity(
        overlaps.len(),
        "diagnostic_annotation_copy_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for overlap in overlaps {
        checked::try_push(
            &mut copy,
            clone_overlap(overlap)?,
            "diagnostic_annotation_copy_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    Ok(copy)
}

fn clone_annotate_read_result(
    result: &super::seq_set::AnnotateReadResult,
) -> Result<super::seq_set::AnnotateReadResult, Cdr3poError> {
    let mut contig_overlaps = checked::try_vec_with_capacity(
        result.contig_overlaps.len(),
        "diagnostic_annotation_copy_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for overlaps in &result.contig_overlaps {
        checked::try_push(
            &mut contig_overlaps,
            clone_overlap_vec(overlaps)?,
            "diagnostic_annotation_copy_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::default());
    for (target, source) in gene_overlaps.iter_mut().zip(&result.gene_overlaps) {
        *target = clone_overlap(source)?;
    }
    let mut cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::default());
    for (target, source) in cdr.iter_mut().zip(&result.cdr) {
        *target = clone_overlap(source)?;
    }

    Ok(super::seq_set::AnnotateReadResult {
        success: result.success,
        contigs: checked::try_vec_from_slice(
            &result.contigs,
            "diagnostic_annotation_copy_bytes",
            Cdr3poOperation::Annotation,
        )?,
        contig_overlaps,
        filtered_overlaps: clone_overlap_vec(&result.filtered_overlaps)?,
        all_overlaps: clone_overlap_vec(&result.all_overlaps)?,
        gene_overlaps,
        cdr,
        secondary_gene_overlaps: clone_overlap_vec(&result.secondary_gene_overlaps)?,
    })
}

pub fn trust4_port_annotation_to_calls(
    annotation: &Trust4PortAnnotationResult,
    context: &Trust4PortContext,
) -> Result<Trust4PortCallResult, Cdr3poError> {
    trust4_port_result_to_calls(&annotation.read, &annotation.result, &context.seqs)
}

pub fn trust4_port_result_to_calls(
    read: &[u8],
    result: &super::seq_set::AnnotateReadResult,
    seqs: &[SeqWrapper],
) -> Result<Trust4PortCallResult, Cdr3poError> {
    let copy = |value: &str| {
        checked::try_string_from_str(value, "annotation_call_bytes", Cdr3poOperation::Annotation)
    };
    let junction = cdr3_sequence(read, &result.cdr[2])?;
    let junction_aa = junction
        .as_ref()
        .map(|sequence| translate_trust4_dna(sequence))
        .transpose()?
        .unwrap_or_default();
    let productive = if junction.is_some() {
        copy(productive_from_amino_acids(&junction_aa))?
    } else {
        String::new()
    };

    Ok(Trust4PortCallResult {
        rev_comp: copy(trust4_port_rev_comp(&result.gene_overlaps, &result.cdr))?,
        v_call: copy(overlap_name(
            &result.gene_overlaps[GeneType::V as usize],
            seqs,
        ))?,
        d_call: copy(overlap_name(
            &result.gene_overlaps[GeneType::D as usize],
            seqs,
        ))?,
        j_call: copy(overlap_name(
            &result.gene_overlaps[GeneType::J as usize],
            seqs,
        ))?,
        c_call: copy(overlap_name(
            &result.gene_overlaps[GeneType::C as usize],
            seqs,
        ))?,
        junction: junction.unwrap_or_default(),
        junction_aa,
        productive,
    })
}

pub fn trust4_port_annotation_to_airr_result(
    annotation: &Trust4PortAnnotationResult,
    context: &Trust4PortContext,
) -> Result<Trust4PortAirrResult, Cdr3poError> {
    trust4_port_airr_result(&annotation.read, &annotation.result, &context.seqs)
}

pub fn trust4_port_airr_result(
    read: &[u8],
    result: &super::seq_set::AnnotateReadResult,
    seqs: &[SeqWrapper],
) -> Result<Trust4PortAirrResult, Cdr3poError> {
    let airr_string = annotation_to_airr_string(read, &result.gene_overlaps, &result.cdr, seqs)?;
    let field_count = airr_string.split('\t').count();
    if field_count != 19 {
        return Err(Cdr3poError::annotation_failed(
            "trust4-port AIRR string did not have 19 fields",
        ));
    }

    let field = |index: usize| {
        airr_string.split('\t').nth(index).ok_or_else(|| {
            Cdr3poError::annotation_failed("trust4-port AIRR string was missing a required field")
        })
    };
    let copy = |index: usize| {
        checked::try_string_from_str(
            field(index)?,
            "annotation_airr_result_bytes",
            Cdr3poOperation::Annotation,
        )
    };

    Ok(Trust4PortAirrResult {
        sequence: copy(0)?,
        v_cigar: copy(6)?,
        d_cigar: copy(7)?,
        j_cigar: copy(8)?,
        c_cigar: copy(9)?,
        sequence_alignment: copy(10)?,
        germline_alignment: copy(11)?,
        cdr1: copy(12)?,
        cdr2: copy(13)?,
        v_identity: copy(17)?,
        j_identity: copy(18)?,
        complete_vdj: checked::try_string_from_str(
            if trust4_port_complete_vdj(read, result, seqs) {
                "T"
            } else {
                "F"
            },
            "annotation_airr_result_bytes",
            Cdr3poOperation::Annotation,
        )?,
    })
}

pub fn translate_trust4_dna(sequence: &str) -> Result<String, Cdr3poError> {
    if sequence.len() % 3 != 0 {
        return checked::try_string_from_str(
            "out_of_frame",
            "annotation_call_bytes",
            Cdr3poOperation::Annotation,
        );
    }

    let mut amino_acids = checked::try_string_with_capacity(
        sequence.len() / 3,
        "annotation_call_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for codon in sequence.as_bytes().chunks_exact(3) {
        checked::try_string_push(
            &mut amino_acids,
            dna_to_aa(codon[0], codon[1], codon[2]),
            "annotation_call_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    Ok(amino_acids)
}

pub fn productive_from_amino_acids(amino_acids: &str) -> &'static str {
    if !amino_acids.is_empty()
        && amino_acids
            .chars()
            .all(|amino_acid| amino_acid.is_ascii_uppercase())
    {
        "T"
    } else {
        "F"
    }
}

fn trust4_sequence_weight(sequence: &str) -> f64 {
    if sequence.is_empty() {
        return 0.0;
    }

    let supported_bases = sequence
        .bytes()
        .filter(|base| matches!(base.to_ascii_uppercase(), b'A' | b'T' | b'C' | b'G'))
        .count();
    supported_bases as f64 / sequence.len() as f64
}

fn trust4_port_rev_comp(gene_overlaps: &[Overlap; 4], cdr: &[Overlap; 3]) -> &'static str {
    if let Some(overlap) = gene_overlaps
        .iter()
        .find(|overlap| overlap.seq_idx.is_some())
    {
        if overlap.strand == -1 {
            "T"
        } else {
            "F"
        }
    } else if cdr[2].seq_idx.is_some() {
        "F"
    } else {
        ""
    }
}

fn trust4_port_complete_vdj(
    read: &[u8],
    result: &super::seq_set::AnnotateReadResult,
    seqs: &[SeqWrapper],
) -> bool {
    let v_overlap = &result.gene_overlaps[GeneType::V as usize];
    let j_overlap = &result.gene_overlaps[GeneType::J as usize];
    let cdr3 = &result.cdr[2];

    let (Some(v_seq_idx), Some(j_seq_idx), Some(_cdr3_seq_idx)) =
        (v_overlap.seq_idx, j_overlap.seq_idx, cdr3.seq_idx)
    else {
        return false;
    };

    if v_overlap.read_end > j_overlap.read_start.saturating_add(3) {
        return false;
    }
    if v_overlap.seq_start > 0 || v_overlap.read_end < cdr3.read_start {
        return false;
    }
    let Some(j_seq_len) = seqs.get(j_seq_idx).map(|seq| seq.consensus.len()) else {
        return false;
    };
    if j_overlap.read_start > cdr3.read_end
        || j_seq_len == 0
        || j_overlap.seq_end < j_seq_len.saturating_sub(1)
    {
        return false;
    }

    let Some(_v_seq) = seqs.get(v_seq_idx) else {
        return false;
    };

    for index in v_overlap.read_start..=j_overlap.read_end {
        if read.get(index).copied() == Some(b'N') {
            return false;
        }
    }

    true
}

fn cdr3_sequence(read: &[u8], cdr3: &Overlap) -> Result<Option<String>, Cdr3poError> {
    if cdr3.seq_idx.is_none() || cdr3.read_end < cdr3.read_start || cdr3.read_end >= read.len() {
        return Ok(None);
    }

    let sequence = std::str::from_utf8(&read[cdr3.read_start..=cdr3.read_end])
        .map_err(|_| Cdr3poError::annotation_invalid("junction", "junction is not valid UTF-8"))?;
    checked::try_string_from_str(
        sequence,
        "annotation_call_bytes",
        Cdr3poOperation::Annotation,
    )
    .map(Some)
}

fn overlap_name<'a>(overlap: &Overlap, seqs: &'a [SeqWrapper]) -> &'a str {
    overlap
        .seq_idx
        .and_then(|seq_idx| seqs.get(seq_idx))
        .map(|seq| seq.name.as_str())
        .unwrap_or("")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{runtime_limits_v1, QueryPreparationPolicyId};
    use crate::GermlineSegment;

    fn prepared(query: &str) -> PreparedQuery {
        QueryPreparationPolicyId::IupacQueryPreparationV1
            .prepare(query, runtime_limits_v1())
            .expect("test query should prepare")
    }

    fn toy_database() -> GermlineDatabase {
        GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-port*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT".to_string(),
            },
            GermlineSegment {
                id: "IGHD1-port*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "GGGACGTT".to_string(),
            },
            GermlineSegment {
                id: "IGHJ-port*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: "TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG".to_string(),
            },
        ])
        .expect("toy database should be valid")
    }

    #[test]
    fn annotates_trust4_port_sequence_with_public_wrapper() {
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let database = toy_database();
        let context = build_trust4_port_context(&database, &AnnotationOptions::default())
            .expect("context should build");
        let query = prepared(query);
        let result = annotate_trust4_port_sequence(&query, &context)
            .expect("annotation should not exhaust resources");
        let calls = trust4_port_annotation_to_calls(&result, &context)
            .expect("call conversion should not exhaust resources");

        assert_eq!(calls.rev_comp, "F");
        assert_eq!(calls.v_call, "IGHV-port*01");
        assert_eq!(calls.d_call, "IGHD1-port*01");
        assert_eq!(calls.j_call, "IGHJ-port*01");
    }

    #[test]
    fn renders_trust4_port_airr_fields_from_public_wrapper() {
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let database = toy_database();
        let context = build_trust4_port_context(&database, &AnnotationOptions::default())
            .expect("context should build");
        let prepared_query = prepared(query);
        let result = annotate_trust4_port_sequence(&prepared_query, &context)
            .expect("annotation should not exhaust resources");
        let airr = trust4_port_annotation_to_airr_result(&result, &context)
            .expect("AIRR fields should render");

        assert_eq!(airr.sequence, query);
        assert_eq!(airr.complete_vdj, "T");
        assert!(!airr.v_cigar.is_empty());
        assert!(!airr.j_cigar.is_empty());
    }

    #[test]
    fn call_conversion_allocation_failure_is_typed_and_leaves_annotation_reusable() {
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let database = toy_database();
        let context = build_trust4_port_context(&database, &AnnotationOptions::default())
            .expect("context should build");
        let prepared_query = prepared(query);
        let annotation = annotate_trust4_port_sequence(&prepared_query, &context)
            .expect("annotation should not exhaust resources");

        let error = {
            let _failure = checked::inject_allocation_failure("annotation_call_bytes", 1);
            trust4_port_annotation_to_calls(&annotation, &context)
                .expect_err("injected call conversion allocation must fail")
        };

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        assert_eq!(annotation.read, query.as_bytes());

        let calls = trust4_port_annotation_to_calls(&annotation, &context)
            .expect("annotation should remain reusable after conversion failure");
        assert_eq!(calls.v_call, "IGHV-port*01");
    }

    #[test]
    fn airr_result_allocation_failure_is_typed_and_leaves_annotation_reusable() {
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let database = toy_database();
        let context = build_trust4_port_context(&database, &AnnotationOptions::default())
            .expect("context should build");
        let prepared_query = prepared(query);
        let annotation = annotate_trust4_port_sequence(&prepared_query, &context)
            .expect("annotation should not exhaust resources");

        let error = {
            let _failure = checked::inject_allocation_failure("annotation_airr_result_bytes", 1);
            trust4_port_annotation_to_airr_result(&annotation, &context)
                .expect_err("injected AIRR result allocation must fail")
        };

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        assert_eq!(annotation.read, query.as_bytes());

        let airr = trust4_port_annotation_to_airr_result(&annotation, &context)
            .expect("annotation should remain reusable after AIRR conversion failure");
        assert_eq!(airr.sequence, query);
    }

    #[test]
    fn diagnostic_annotation_copy_failure_is_typed_without_partial_batch() {
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let database = toy_database();
        let context = build_trust4_port_context(&database, &AnnotationOptions::default())
            .expect("context should build");

        let error = {
            let _failure =
                checked::inject_allocation_failure("diagnostic_annotation_copy_bytes", 1);
            annotate_trust4_port_sequences(&[prepared(query)], &context)
                .expect_err("injected diagnostic annotation copy must fail")
        };

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);

        let results = annotate_trust4_port_sequences(&[prepared(query)], &context)
            .expect("context should remain reusable after diagnostic copy failure");
        assert_eq!(results.len(), 1);
    }

    #[test]
    fn diagnostic_weight_counts_only_canonical_bases() {
        assert_eq!(trust4_sequence_weight("ACGT"), 1.0);
        assert_eq!(trust4_sequence_weight("RYSWKMBDHVN"), 0.0);
        assert_eq!(trust4_sequence_weight("ACGTRYSWKMBDHVN"), 4.0 / 15.0);
    }

    #[test]
    fn complete_vdj_rejects_literal_n_but_not_other_ambiguity_symbols() {
        let seqs = vec![
            seq_wrapper("IGHV-test*01", "AAAA", None),
            seq_wrapper("IGHJ-test*01", "TTTT", None),
        ];
        let result = complete_vdj_result();

        assert!(trust4_port_complete_vdj(b"AARATT", &result, &seqs));
        assert!(!trust4_port_complete_vdj(b"AANATT", &result, &seqs));
    }

    #[test]
    fn airr_result_parses_exact_19_columns_when_gene_is_assigned_without_cdr3() {
        let seqs = vec![seq_wrapper("IGHV-test*01", "ACGTACGTACGT", None)];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 11,
            seq_start: 0,
            seq_end: 11,
            strand: 1,
            match_count: 24,
            similarity: 1.0,
            ..Overlap::default()
        };
        let cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::unassigned());
        let result = super::super::seq_set::AnnotateReadResult {
            success: true,
            contigs: Vec::new(),
            contig_overlaps: Vec::new(),
            filtered_overlaps: Vec::new(),
            all_overlaps: Vec::new(),
            gene_overlaps,
            cdr,
            secondary_gene_overlaps: Vec::new(),
        };

        let airr = trust4_port_airr_result(b"ACGTACGTACGT", &result, &seqs)
            .expect("gene-assigned read without CDR3 must produce 19-column AIRR output");
        assert_eq!(airr.sequence, "ACGTACGTACGT");
        assert_eq!(airr.v_cigar, "12M");
        assert_eq!(airr.v_identity, "100.00");
        assert_eq!(airr.j_identity, "");
        assert_eq!(airr.complete_vdj, "F");
    }

    fn seq_wrapper(name: &str, consensus: &str, cdr3_start: Option<usize>) -> SeqWrapper {
        SeqWrapper {
            name: name.to_string(),
            consensus: consensus.as_bytes().to_vec(),
            is_ref: true,
            info: [
                CdrInfo::default(),
                CdrInfo::default(),
                CdrInfo {
                    start: cdr3_start,
                    end: cdr3_start.map(|start| start + 2),
                },
            ],
            explicit_gene_type: None,
        }
    }

    fn complete_vdj_result() -> super::super::seq_set::AnnotateReadResult {
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::default());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 2,
            seq_start: 0,
            seq_end: 2,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(1),
            read_start: 3,
            read_end: 5,
            seq_start: 1,
            seq_end: 3,
            ..Overlap::default()
        };
        let mut cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::default());
        cdr[2] = Overlap {
            seq_idx: Some(0),
            read_start: 2,
            read_end: 3,
            ..Overlap::default()
        };

        super::super::seq_set::AnnotateReadResult {
            success: true,
            contigs: Vec::new(),
            contig_overlaps: Vec::new(),
            filtered_overlaps: Vec::new(),
            all_overlaps: Vec::new(),
            gene_overlaps,
            cdr,
            secondary_gene_overlaps: Vec::new(),
        }
    }
}
