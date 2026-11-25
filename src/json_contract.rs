use std::collections::HashMap;

use crate::{
    AnnotationEngine, AnnotationOptions, AnnotationResult, Annotator, GermlineDatabase,
    GermlineReferenceAnnotation, GermlineSegment,
};

pub type AnnotationJsonEngine = AnnotationEngine;

pub fn annotation_json_for_combined_fasta(
    query: &str,
    reference_fasta: &str,
    engine: AnnotationJsonEngine,
) -> Result<String, String> {
    if engine != AnnotationEngine::Trust4Port {
        return Err(format!("unsupported annotation engine: {engine}"));
    }

    let annotator = Annotator::from_combined_fasta(reference_fasta)?;
    annotation_result_to_json(annotator.annotate(query)?)
}

pub fn annotation_json_for_segments(
    query: &str,
    segments: Vec<GermlineSegment>,
    reference_annotations: HashMap<String, GermlineReferenceAnnotation>,
    engine: AnnotationJsonEngine,
) -> Result<String, String> {
    let database =
        GermlineDatabase::new_with_reference_annotations(segments, reference_annotations.clone())?;
    annotation_json_for_database(query, &database, &reference_annotations, engine)
}

pub fn annotation_json_for_database(
    query: &str,
    database: &GermlineDatabase,
    reference_annotations: &HashMap<String, GermlineReferenceAnnotation>,
    engine: AnnotationJsonEngine,
) -> Result<String, String> {
    match engine {
        AnnotationEngine::Trust4Port => trust4_port_annotation_json(
            query,
            database,
            reference_annotations,
            &AnnotationOptions::default(),
        ),
    }
}

pub fn trust4_port_annotation_json(
    query: &str,
    database: &GermlineDatabase,
    reference_annotations: &HashMap<String, GermlineReferenceAnnotation>,
    options: &AnnotationOptions,
) -> Result<String, String> {
    use crate::trust4::port::{annotate_trust4_port_sequence, build_trust4_port_context};

    let context = build_trust4_port_context(database, reference_annotations, options);
    let normalized_query = crate::contract::prepare_annotation_query(query)?;
    let annotation = annotate_trust4_port_sequence(&normalized_query, &context);
    trust4_port_annotation_to_result(&annotation, &context)?
        .to_json()
        .map_err(|error| error.to_string())
}

pub fn trust4_port_annotation_to_result(
    annotation: &crate::trust4::port::Trust4PortAnnotationResult,
    context: &crate::trust4::port::Trust4PortContext,
) -> Result<AnnotationResult, String> {
    use crate::trust4::port::{
        trust4_port_annotation_to_airr_result, trust4_port_annotation_to_calls,
    };
    use crate::trust4::seq_set::GeneType;
    use crate::{AirrFields, GeneCall, Junction};

    let calls = trust4_port_annotation_to_calls(annotation, context);
    let airr = trust4_port_annotation_to_airr_result(annotation, context)?;
    let assignment = |gene_type: GeneType| -> Option<GeneCall> {
        let overlap = &annotation.result.gene_overlaps[gene_type as usize];
        let sequence = overlap
            .seq_idx
            .and_then(|sequence_index| context.seqs.get(sequence_index))?;
        Some(GeneCall {
            id: sequence.name.clone(),
            query_start: overlap.read_start + 1,
            query_end: overlap.read_end + 1,
            reference_start: overlap.seq_start + 1,
            reference_end: overlap.seq_end + 1,
        })
    };
    let cdr3 = &annotation.result.cdr[2];
    let junction = if calls.junction.is_empty()
        || cdr3.seq_idx.is_none()
        || cdr3.read_end < cdr3.read_start
        || cdr3.read_end >= annotation.read.len()
    {
        None
    } else {
        Some(Junction {
            sequence: calls.junction,
            amino_acids: calls.junction_aa,
            productive: match calls.productive.as_str() {
                "T" => Some(true),
                "F" => Some(false),
                _ => None,
            },
            query_start: Some(cdr3.read_start + 1),
            query_end: Some(cdr3.read_end + 1),
        })
    };

    let result = AnnotationResult {
        engine: AnnotationEngine::Trust4Port,
        query_length: annotation.read.len(),
        rev_comp: calls.rev_comp,
        v_call: assignment(GeneType::V),
        d_call: assignment(GeneType::D),
        j_call: assignment(GeneType::J),
        c_call: assignment(GeneType::C),
        junction,
        airr: AirrFields {
            sequence: airr.sequence,
            v_cigar: airr.v_cigar,
            d_cigar: airr.d_cigar,
            j_cigar: airr.j_cigar,
            c_cigar: airr.c_cigar,
            sequence_alignment: airr.sequence_alignment,
            germline_alignment: airr.germline_alignment,
            cdr1: airr.cdr1,
            cdr2: airr.cdr2,
            v_identity: airr.v_identity,
            j_identity: airr.j_identity,
            complete_vdj: airr.complete_vdj,
        },
        warnings: Vec::new(),
    };
    result
        .validate_for_query(
            &String::from_utf8_lossy(&annotation.read),
            AnnotationEngine::Trust4Port,
        )
        .map_err(|error| error.to_string())?;

    Ok(result)
}

fn annotation_result_to_json(result: AnnotationResult) -> Result<String, String> {
    result.to_json().map_err(|error| error.to_string())
}

pub fn json_string(value: &str) -> String {
    serde_json::to_string(value).expect("strings are always serializable")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_json_strings() {
        assert_eq!(json_string("A\"B\\C\n"), "\"A\\\"B\\\\C\\n\"");
    }

    #[test]
    fn builds_checked_trust4_port_annotation_json() {
        let fasta = ">IGHV-test*01\nATGCGT\n>IGHJ-test*01\nCGTAAA\n";
        let json = annotation_json_for_combined_fasta(
            "ATGCGTAAA",
            fasta,
            AnnotationJsonEngine::Trust4Port,
        )
        .expect("annotation JSON");
        let result =
            AnnotationResult::from_json_for_query(&json, "ATGCGTAAA", AnnotationEngine::Trust4Port)
                .expect("generated JSON should satisfy the contract");

        assert_eq!(result.query_length, 9);
    }
}
