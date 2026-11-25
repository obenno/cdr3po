use std::fs;
use std::path::PathBuf;

use cdr3po::{AnnotationEngine, AnnotationResult, AnnotationResultErrorCode, Annotator};

const QUERY: &str =
    "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";

fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

fn annotation_result() -> AnnotationResult {
    let reference =
        fs::read_to_string(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let annotator = Annotator::from_combined_fasta(&reference).expect("reference should load");

    annotator.annotate(QUERY).expect("query should annotate")
}

#[test]
fn library_annotates_through_the_product_neutral_interface() {
    let result = annotation_result();

    assert_eq!(result.engine, AnnotationEngine::Trust4Port);
    assert_eq!(result.query_length, QUERY.len());
    assert_eq!(result.rev_comp, "F");
    assert_eq!(
        result.v_call.as_ref().map(|call| call.id.as_str()),
        Some("IGHV-port*01")
    );
    assert_eq!(
        result.d_call.as_ref().map(|call| call.id.as_str()),
        Some("IGHD1-port*01")
    );
    assert_eq!(
        result.j_call.as_ref().map(|call| call.id.as_str()),
        Some("IGHJ-port*01")
    );
    assert_eq!(result.airr.sequence, QUERY);
    assert_eq!(result.airr.complete_vdj, "T");
    result
        .validate_for_query(QUERY, AnnotationEngine::Trust4Port)
        .expect("generated result should satisfy its public contract");
}

#[test]
fn result_json_round_trips_through_the_checked_contract() {
    let result = annotation_result();
    let json = result.to_json().expect("result should serialize");
    let parsed = AnnotationResult::from_json_for_query(&json, QUERY, AnnotationEngine::Trust4Port)
        .expect("serialized result should validate");

    assert_eq!(parsed, result);
}

#[test]
fn result_checker_rejects_query_and_engine_mismatches() {
    let result = annotation_result();

    let error = result
        .validate_for_query("ATGC", AnnotationEngine::Trust4Port)
        .expect_err("query length mismatch must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::QueryLengthMismatch);

    let mut wrong_sequence = result.clone();
    wrong_sequence.airr.sequence = "TACG".to_string();
    let error = wrong_sequence
        .validate_for_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("AIRR sequence mismatch must fail");
    assert_eq!(
        error.code(),
        AnnotationResultErrorCode::AirrSequenceMismatch
    );

    let json = result
        .to_json()
        .expect("result should serialize")
        .replace("\"trust4-port\"", "\"prototype\"");
    let error = AnnotationResult::from_json_for_query(&json, QUERY, AnnotationEngine::Trust4Port)
        .expect_err("wrong engine must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::EngineMismatch);
}

#[test]
fn result_checker_uses_the_engine_normalized_query() {
    let reference =
        fs::read_to_string(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let annotator = Annotator::from_combined_fasta(&reference).expect("reference should load");
    let lower_query = QUERY.to_ascii_lowercase();
    let result = annotator
        .annotate(&lower_query)
        .expect("lowercase query should annotate");

    assert_eq!(result.airr.sequence, QUERY);
    result
        .validate_for_query(&lower_query, AnnotationEngine::Trust4Port)
        .expect("validation should normalize the query like the engine");
}

#[test]
fn library_ignores_query_whitespace_at_the_public_boundary() {
    let reference =
        fs::read_to_string(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let annotator = Annotator::from_combined_fasta(&reference).expect("reference should load");
    let query_with_whitespace = format!("\u{feff}  {}\n{}\t\u{feff}", &QUERY[..40], &QUERY[40..]);

    let canonical = annotator
        .annotate(QUERY)
        .expect("canonical query should annotate");
    let normalized = annotator
        .annotate(&query_with_whitespace)
        .expect("whitespace-formatted query should annotate");

    assert_eq!(normalized, canonical);
    normalized
        .validate_for_query(&query_with_whitespace, AnnotationEngine::Trust4Port)
        .expect("validation should use the same public query normalization");
}

#[test]
fn library_does_not_strip_non_ecmascript_unicode_whitespace() {
    let reference =
        fs::read_to_string(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let annotator = Annotator::from_combined_fasta(&reference).expect("reference should load");
    let query_with_next_line = format!("{}\u{0085}{}", &QUERY[..40], &QUERY[40..]);

    let result = annotator
        .annotate(&query_with_next_line)
        .expect("non-ECMAScript whitespace should remain an ambiguous base");

    assert_eq!(result.query_length, QUERY.len() + 1);
    assert_eq!(result.airr.sequence.as_bytes()[40], b'N');
}

#[test]
fn library_rejects_a_query_empty_after_public_normalization() {
    let reference =
        fs::read_to_string(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let annotator = Annotator::from_combined_fasta(&reference).expect("reference should load");

    let error = annotator
        .annotate("\u{feff} \n\t")
        .expect_err("an empty normalized query must fail");

    assert_eq!(error, "annotation sequence is required");
}

#[test]
fn result_checker_rejects_malformed_gene_and_junction_coordinates() {
    let mut result = annotation_result();
    let v_call = result
        .v_call
        .as_mut()
        .expect("fixture should have a V call");
    v_call.query_start = v_call.query_end + 1;
    let error = result
        .validate_for_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("reversed gene coordinates must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::GeneCallCoordinates);

    let mut result = annotation_result();
    let j_call = result
        .j_call
        .as_mut()
        .expect("fixture should have a J call");
    j_call.query_end = QUERY.len() + 1;
    let error = result
        .validate_for_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("out-of-range gene coordinates must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::GeneCallCoordinates);

    let mut result = annotation_result();
    let junction = result
        .junction
        .as_mut()
        .expect("fixture should have a junction");
    junction.query_end = Some(QUERY.len() + 1);
    let error = result
        .validate_for_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("out-of-range junction coordinates must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::JunctionCoordinates);

    let mut result = annotation_result();
    let junction = result
        .junction
        .as_mut()
        .expect("fixture should have a junction");
    junction.query_end = None;
    let error = result
        .validate_for_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("incomplete junction coordinates must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::JunctionCoordinates);

    let mut result = annotation_result();
    let junction = result
        .junction
        .as_mut()
        .expect("fixture should have a junction");
    junction.query_start = junction.query_end.map(|end| end + 1);
    let error = result
        .validate_for_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("reversed junction coordinates must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::JunctionCoordinates);
}

#[test]
fn result_checker_rejects_missing_or_extra_contract_fields() {
    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value
        .as_object_mut()
        .expect("result should be an object")
        .remove("airr");
    let error = AnnotationResult::from_json_for_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("missing AIRR fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);

    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value
        .as_object_mut()
        .expect("result should be an object")
        .insert("unexpected".to_string(), serde_json::Value::Bool(true));
    let error = AnnotationResult::from_json_for_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("extra fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);

    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value["airr"]
        .as_object_mut()
        .expect("AIRR fields should be an object")
        .remove("vCigar");
    let error = AnnotationResult::from_json_for_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("missing AIRR fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);

    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value["airr"]
        .as_object_mut()
        .expect("AIRR fields should be an object")
        .insert(
            "unexpected".to_string(),
            serde_json::Value::String(String::new()),
        );
    let error = AnnotationResult::from_json_for_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("extra AIRR fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);

    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value["junction"]
        .as_object_mut()
        .expect("junction should be an object")
        .remove("productive");
    let error = AnnotationResult::from_json_for_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("missing junction fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);

    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value["junction"]
        .as_object_mut()
        .expect("junction should be an object")
        .insert("unexpected".to_string(), serde_json::Value::Bool(true));
    let error = AnnotationResult::from_json_for_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("extra junction fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);
}
