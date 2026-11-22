//! Public wrapper around the source-aligned TRUST4 annotation-step port.

use std::collections::HashMap;

use super::seq_set::{
    annotate_read, annotation_tie_break, annotation_to_airr_string, dna_to_aa, CdrInfo, GeneType,
    KmerIndex, Overlap, OverlapDiscoveryConfig, SeqWrapper,
};
use crate::{
    normalize_dna, AnnotationOptions, GeneSegmentKind, GermlineDatabase,
    GermlineReferenceAnnotation,
};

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
    reference_annotations: &HashMap<String, GermlineReferenceAnnotation>,
    options: &AnnotationOptions,
) -> Trust4PortContext {
    let seqs: Vec<SeqWrapper> = database
        .segments
        .iter()
        .map(|segment| {
            let annotation = reference_annotations.get(&segment.id).or_else(|| {
                segment
                    .id
                    .split('|')
                    .find_map(|id| reference_annotations.get(id))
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

            SeqWrapper {
                name: segment.id.clone(),
                consensus: segment.sequence.as_bytes().to_vec(),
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
                        end: cdr3_anchor.map(|start| start + 2),
                    },
                ],
            }
        })
        .collect();
    let config = OverlapDiscoveryConfig {
        kmer_length: options.kmer_size,
        hit_len_required: 17,
        radius: 10,
        is_long_seq_set: false,
        novel_seq_similarity: 0.9,
        ref_seq_similarity: 0.75,
        repeat_similarity: 0.95,
    };
    let index = KmerIndex::from_seqs(&seqs, config.kmer_length);

    Trust4PortContext {
        seqs,
        index,
        config,
    }
}

pub fn annotate_trust4_port_sequence(
    sequence: &str,
    context: &Trust4PortContext,
) -> Trust4PortAnnotationResult {
    let read = normalize_dna(sequence).into_bytes();
    let result = annotate_read(&read, 2, &context.seqs, &context.index, context.config);

    Trust4PortAnnotationResult { read, result }
}

pub fn annotate_trust4_port_sequences(
    sequences: &[String],
    context: &Trust4PortContext,
) -> Vec<Trust4PortAnnotationResult> {
    let mut results: Vec<Trust4PortAnnotationResult> = sequences
        .iter()
        .map(|sequence| annotate_trust4_port_sequence(sequence, context))
        .collect();
    let mut annotations: Vec<_> = results
        .iter()
        .map(|annotation| annotation.result.clone())
        .collect();
    let sequence_weights: Vec<f64> = sequences
        .iter()
        .map(|sequence| trust4_sequence_weight(sequence))
        .collect();

    annotation_tie_break(&mut annotations, &sequence_weights, &context.seqs);

    for (result, annotation) in results.iter_mut().zip(annotations) {
        result.result = annotation;
    }

    results
}

pub fn trust4_port_annotation_to_calls(
    annotation: &Trust4PortAnnotationResult,
    context: &Trust4PortContext,
) -> Trust4PortCallResult {
    trust4_port_result_to_calls(&annotation.read, &annotation.result, &context.seqs)
}

pub fn trust4_port_result_to_calls(
    read: &[u8],
    result: &super::seq_set::AnnotateReadResult,
    seqs: &[SeqWrapper],
) -> Trust4PortCallResult {
    let junction = cdr3_sequence(read, &result.cdr[2]);
    let junction_aa = junction
        .as_ref()
        .map(|sequence| translate_trust4_dna(sequence))
        .unwrap_or_default();
    let productive = if junction.is_some() {
        productive_from_amino_acids(&junction_aa).to_string()
    } else {
        String::new()
    };

    Trust4PortCallResult {
        rev_comp: trust4_port_rev_comp(&result.gene_overlaps, &result.cdr).to_string(),
        v_call: overlap_name(&result.gene_overlaps[GeneType::V as usize], seqs).to_string(),
        d_call: overlap_name(&result.gene_overlaps[GeneType::D as usize], seqs).to_string(),
        j_call: overlap_name(&result.gene_overlaps[GeneType::J as usize], seqs).to_string(),
        c_call: overlap_name(&result.gene_overlaps[GeneType::C as usize], seqs).to_string(),
        junction: junction.unwrap_or_default(),
        junction_aa,
        productive,
    }
}

pub fn trust4_port_annotation_to_airr_result(
    annotation: &Trust4PortAnnotationResult,
    context: &Trust4PortContext,
) -> Result<Trust4PortAirrResult, String> {
    trust4_port_airr_result(&annotation.read, &annotation.result, &context.seqs)
}

pub fn trust4_port_airr_result(
    read: &[u8],
    result: &super::seq_set::AnnotateReadResult,
    seqs: &[SeqWrapper],
) -> Result<Trust4PortAirrResult, String> {
    let airr_string = annotation_to_airr_string(read, &result.gene_overlaps, &result.cdr, seqs);
    let fields: Vec<&str> = airr_string.split('\t').collect();
    if fields.len() < 19 {
        return Err(format!(
            "trust4-port AIRR string had {} fields, expected at least 19",
            fields.len()
        ));
    }

    let identity_start = fields
        .len()
        .checked_sub(2)
        .ok_or_else(|| "trust4-port AIRR string was missing identity fields".to_string())?;

    Ok(Trust4PortAirrResult {
        sequence: fields[0].to_string(),
        v_cigar: fields[6].to_string(),
        d_cigar: fields[7].to_string(),
        j_cigar: fields[8].to_string(),
        c_cigar: fields[9].to_string(),
        sequence_alignment: fields[10].to_string(),
        germline_alignment: fields[11].to_string(),
        cdr1: fields[12].to_string(),
        cdr2: fields[13].to_string(),
        v_identity: fields[identity_start].to_string(),
        j_identity: fields[identity_start + 1].to_string(),
        complete_vdj: if trust4_port_complete_vdj(read, result, seqs) {
            "T".to_string()
        } else {
            "F".to_string()
        },
    })
}

pub fn translate_trust4_dna(sequence: &str) -> String {
    if sequence.len() % 3 != 0 {
        return "out_of_frame".to_string();
    }

    sequence
        .as_bytes()
        .chunks_exact(3)
        .map(|codon| dna_to_aa(codon[0], codon[1], codon[2]))
        .collect()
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

fn cdr3_sequence(read: &[u8], cdr3: &Overlap) -> Option<String> {
    if cdr3.seq_idx.is_none() || cdr3.read_end < cdr3.read_start || cdr3.read_end >= read.len() {
        return None;
    }

    Some(String::from_utf8_lossy(&read[cdr3.read_start..=cdr3.read_end]).into_owned())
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
    use crate::GermlineSegment;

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
        let context =
            build_trust4_port_context(&database, &HashMap::new(), &AnnotationOptions::default());
        let result = annotate_trust4_port_sequence(query, &context);
        let calls = trust4_port_annotation_to_calls(&result, &context);

        assert_eq!(calls.rev_comp, "F");
        assert_eq!(calls.v_call, "IGHV-port*01");
        assert_eq!(calls.d_call, "IGHD1-port*01");
        assert_eq!(calls.j_call, "IGHJ-port*01");
    }

    #[test]
    fn renders_trust4_port_airr_fields_from_public_wrapper() {
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let database = toy_database();
        let context =
            build_trust4_port_context(&database, &HashMap::new(), &AnnotationOptions::default());
        let result = annotate_trust4_port_sequence(query, &context);
        let airr = trust4_port_annotation_to_airr_result(&result, &context)
            .expect("AIRR fields should render");

        assert_eq!(airr.sequence, query);
        assert_eq!(airr.complete_vdj, "T");
        assert!(!airr.v_cigar.is_empty());
        assert!(!airr.j_cigar.is_empty());
    }
}
