use std::path::PathBuf;
use std::process::Command;
use std::{
    fs,
    time::{SystemTime, UNIX_EPOCH},
};

use cdr3po::{AnnotationEngine, AnnotationResult};
use serde_json::Value;

const QUERY: &str =
    "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";

fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

fn run_annotator(args: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_cdr3po"))
        .args(args)
        .output()
        .expect("CLI should run");

    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );

    serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
        panic!(
            "CLI output should be JSON: {error}\n{}",
            String::from_utf8_lossy(&output.stdout)
        )
    })
}

fn run_annotator_output(args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_cdr3po"))
        .args(args)
        .output()
        .expect("CLI should run")
}

#[test]
fn cli_defaults_to_trust4_port_engine() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let result = run_annotator(&[QUERY, reference_path.to_str().expect("UTF-8 fixture path")]);

    assert_eq!(result["engine"], "trust4-port");
    assert_eq!(result["queryLength"], QUERY.len());
    assert_eq!(result["revComp"], "F");
    assert_eq!(result["vCall"]["id"], "IGHV-port*01");
    assert_eq!(result["vCall"]["queryStart"], 1);
    assert_eq!(result["vCall"]["referenceStart"], 1);
    assert_eq!(result["dCall"]["id"], "IGHD1-port*01");
    assert_eq!(result["jCall"]["id"], "IGHJ-port*01");
    assert!(result["junction"].is_object());
    assert_eq!(result["junction"]["productive"], false);
    assert_eq!(result["airr"]["sequence"], QUERY);
    assert_eq!(result["airr"]["completeVdj"], "T");

    AnnotationResult::from_json_for_query(&result.to_string(), QUERY, AnnotationEngine::Trust4Port)
        .expect("CLI result should satisfy the checked contract");
}

#[test]
fn cli_still_accepts_explicit_trust4_port_engine() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let result = run_annotator(&[
        "--engine",
        "trust4-port",
        QUERY,
        reference_path.to_str().expect("UTF-8 fixture path"),
    ]);

    assert_eq!(result["engine"], "trust4-port");
    assert_eq!(result["vCall"]["id"], "IGHV-port*01");
}

#[test]
fn cli_ignores_query_whitespace_at_the_public_boundary() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let query_with_whitespace = format!("\u{feff}  {}\n{}\t\u{feff}", &QUERY[..40], &QUERY[40..]);
    let canonical = run_annotator(&[QUERY, reference_path.to_str().expect("UTF-8 fixture path")]);
    let normalized = run_annotator(&[
        &query_with_whitespace,
        reference_path.to_str().expect("UTF-8 fixture path"),
    ]);

    assert_eq!(normalized, canonical);
}

#[test]
fn cli_rejects_a_query_empty_after_public_normalization() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let output = run_annotator_output(&[
        "\u{feff} \n\t",
        reference_path.to_str().expect("UTF-8 fixture path"),
    ]);

    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert_eq!(
        String::from_utf8_lossy(&output.stderr),
        "annotation sequence is required\n"
    );
}

#[test]
fn cli_rejects_unknown_engines_without_emitting_a_result() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let output = run_annotator_output(&[
        "--engine",
        "prototype",
        QUERY,
        reference_path.to_str().expect("UTF-8 fixture path"),
    ]);

    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).contains("expected trust4-port"));
}

#[test]
fn cli_split_reference_compatibility_path_matches_combined_runtime_output() {
    let combined_path = fixture_path("trust4_port_toy.fa");
    let combined = run_annotator(&[QUERY, combined_path.to_str().expect("UTF-8 fixture path")]);
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock should be after epoch")
        .as_nanos();
    let directory = std::env::temp_dir().join(format!("cdr3po-cli-split-{suffix}"));
    fs::create_dir_all(&directory).expect("temporary directory should be created");
    let v = directory.join("v.fa");
    let d = directory.join("d.fa");
    let j = directory.join("j.fa");
    fs::write(
        &v,
        ">IGHV-port*01\nATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT\n",
    )
    .expect("V fixture should be written");
    fs::write(&d, ">IGHD1-port*01\nGGGACGTT\n").expect("D fixture should be written");
    fs::write(&j, ">IGHJ-port*01\nTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG\n")
        .expect("J fixture should be written");

    let split = run_annotator(&[
        QUERY,
        v.to_str().expect("UTF-8 path"),
        d.to_str().expect("UTF-8 path"),
        j.to_str().expect("UTF-8 path"),
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    assert_eq!(split, combined);
}

#[test]
fn cli_split_reference_compatibility_path_accepts_legacy_untyped_headers() {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock should be after epoch")
        .as_nanos();
    let directory = std::env::temp_dir().join(format!("cdr3po-cli-split-kinds-{suffix}"));
    fs::create_dir_all(&directory).expect("temporary directory should be created");
    let v = directory.join("v.fa");
    let d = directory.join("d.fa");
    let j = directory.join("j.fa");
    fs::write(&v, ">legacy-v\nATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT\n")
        .expect("V fixture should be written");
    fs::write(&d, ">legacy-d\nGGGACGTT\n").expect("D fixture should be written");
    fs::write(&j, ">legacy-j\nTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG\n")
        .expect("J fixture should be written");

    let split = run_annotator(&[
        QUERY,
        v.to_str().expect("UTF-8 path"),
        d.to_str().expect("UTF-8 path"),
        j.to_str().expect("UTF-8 path"),
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    assert_eq!(split["engine"], "trust4-port");
    assert_eq!(split["airr"]["sequence"], QUERY);
}
