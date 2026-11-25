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

fn fixture_manifest_json() -> String {
    r#"{
  "schema": "cdr3po.reference-manifest/1",
  "packageVersion": "0.1.0",
  "packs": [{
    "id": "repository-test-bcr@1",
    "profile": "repository-test-bcr",
    "species": {"name":"Synthetic repository fixture","taxon":0},
    "qualifiedLoci": ["IGH","IGK","IGL"],
    "asset": "tests/fixtures/trust4_port_toy.fa.gz",
    "compression": {"format":"gzip","deterministic":true},
    "compressed": {"bytes":100,"sha256":"9db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69"},
    "raw": {"bytes":127,"records":3,"sha256":"ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"},
    "fastaPolicy": "repository-test-bcr-fasta/1",
    "upstream": {"project":"TRUST4","tag":"v1.1.10","commit":"4032f90b82b3cca6d56aaa7645cc7ee51dd3889c","fileCommit":"71105c308ebff1a711f6b348ee6fe9dee29a4ec0","path":"packages/annotator-rs/tests/fixtures/trust4_port_toy.fa"},
    "rightsDecision": "PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION",
    "rightsEvidenceIds": [],
    "componentRights": [{"component":"repository-owned-synthetic-fixture","status":"repository-test-only"}],
    "licenseEntries": ["cdr3po-software-mit"],
    "qualificationCorpus": "qualification-natural-v1",
    "researchOnly": true
  }]
}"#
        .to_string()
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

#[test]
fn cli_record_mode_emits_annotation_2_for_strict_custom_references() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let record = run_annotator(&[
        "--record",
        QUERY,
        reference_path.to_str().expect("UTF-8 fixture path"),
    ]);

    assert_eq!(record["schema"], "cdr3po.annotation/2");
    assert_eq!(record["result"]["airr"]["sequence"], QUERY);
    assert_eq!(record["provenance"]["reference"]["kind"], "custom");
    assert_eq!(
        record["provenance"]["qualification"]["reason"],
        "CUSTOM_REFERENCE"
    );
}

#[test]
fn cli_profile_path_emits_typed_scope_errors_before_annotation() {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock should be after epoch")
        .as_nanos();
    let directory = std::env::temp_dir().join(format!("cdr3po-cli-profile-{suffix}"));
    fs::create_dir_all(&directory).expect("temporary directory should be created");
    let manifest = directory.join("manifest.json");
    fs::write(&manifest, fixture_manifest_json()).expect("manifest should be written");
    let pack = fixture_path("trust4_port_toy.fa.gz");

    let output = run_annotator_output(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        pack.to_str().expect("UTF-8 pack path"),
        "--manifest",
        manifest.to_str().expect("UTF-8 manifest path"),
        "--organism",
        "mouse",
        "--locus",
        "IGH",
        QUERY,
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(output.stderr.ends_with(b"\n"));
    let error: Value = serde_json::from_slice(&output.stderr).expect("typed error should be JSON");
    assert!(!output.stderr.ends_with(b"\n\n"));
    assert_eq!(error["schema"], "cdr3po.error/1");
    assert_eq!(error["code"], "PROFILE_SCOPE_MISMATCH");
    assert_eq!(error["operation"], "annotation.annotate");
}

#[test]
fn cli_profile_path_loads_a_verified_pack_and_emits_provenance() {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock should be after epoch")
        .as_nanos();
    let directory = std::env::temp_dir().join(format!("cdr3po-cli-profile-ok-{suffix}"));
    fs::create_dir_all(&directory).expect("temporary directory should be created");
    let manifest = directory.join("manifest.json");
    fs::write(&manifest, fixture_manifest_json()).expect("manifest should be written");
    let pack = fixture_path("trust4_port_toy.fa.gz");

    let record = run_annotator(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        pack.to_str().expect("UTF-8 pack path"),
        "--manifest",
        manifest.to_str().expect("UTF-8 manifest path"),
        "--organism",
        "human",
        "--locus",
        "IGH",
        QUERY,
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    assert_eq!(record["schema"], "cdr3po.annotation/2");
    assert_eq!(record["result"]["airr"]["sequence"], QUERY);
    assert_eq!(
        record["provenance"]["reference"]["packId"],
        "repository-test-bcr@1"
    );
    assert_eq!(
        record["provenance"]["compatibilityProfile"]["id"],
        "repository-test-bcr"
    );
    assert_eq!(
        record["provenance"]["qualification"]["reason"],
        "PROFILE_NOT_QUALIFIED"
    );
}

#[test]
fn cli_profile_path_rejects_mutated_manifest_and_pack_bytes_with_typed_errors() {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock should be after epoch")
        .as_nanos();
    let directory = std::env::temp_dir().join(format!("cdr3po-cli-profile-mutants-{suffix}"));
    fs::create_dir_all(&directory).expect("temporary directory should be created");
    let source_pack = fs::read(fixture_path("trust4_port_toy.fa.gz")).expect("pack should read");

    let manifest = directory.join("manifest.json");
    fs::write(
        &manifest,
        fixture_manifest_json().replace(
            "ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c",
            "bd63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c",
        ),
    )
    .expect("mutated manifest should be written");
    let output = run_annotator_output(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        fixture_path("trust4_port_toy.fa.gz")
            .to_str()
            .expect("UTF-8 pack path"),
        "--manifest",
        manifest.to_str().expect("UTF-8 manifest path"),
        QUERY,
    ]);
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(output.stderr.ends_with(b"\n"));
    assert!(!output.stderr.ends_with(b"\n\n"));
    let error: Value = serde_json::from_slice(&output.stderr).expect("typed error should parse");
    assert_eq!(error["code"], "REFERENCE_MANIFEST_INVALID");

    fs::write(&manifest, fixture_manifest_json()).expect("manifest should be restored");
    let mutated_pack = directory.join("mutated.fa.gz");
    let mut mutated = source_pack;
    mutated[20] ^= 1;
    fs::write(&mutated_pack, mutated).expect("mutated pack should be written");
    let output = run_annotator_output(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        mutated_pack.to_str().expect("UTF-8 pack path"),
        "--manifest",
        manifest.to_str().expect("UTF-8 manifest path"),
        QUERY,
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(output.stderr.ends_with(b"\n"));
    assert!(!output.stderr.ends_with(b"\n\n"));
    let error: Value = serde_json::from_slice(&output.stderr).expect("typed error should parse");
    assert_eq!(error["code"], "REFERENCE_INTEGRITY_MISMATCH");
}

#[test]
fn cli_profile_path_rejects_a_manifest_without_the_selected_pack() {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock should be after epoch")
        .as_nanos();
    let directory = std::env::temp_dir().join(format!("cdr3po-cli-profile-missing-{suffix}"));
    fs::create_dir_all(&directory).expect("temporary directory should be created");
    let manifest = directory.join("manifest.json");
    fs::write(&manifest, fixture_manifest_json()).expect("manifest should be written");

    let output = run_annotator_output(&[
        "--profile",
        "human-bcr",
        "--reference-pack",
        fixture_path("trust4_port_toy.fa.gz")
            .to_str()
            .expect("UTF-8 pack path"),
        "--manifest",
        manifest.to_str().expect("UTF-8 manifest path"),
        QUERY,
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(output.stderr.ends_with(b"\n"));
    assert!(!output.stderr.ends_with(b"\n\n"));
    let error: Value = serde_json::from_slice(&output.stderr).expect("typed error should parse");
    assert_eq!(error["schema"], "cdr3po.error/1");
    assert_eq!(error["code"], "REFERENCE_PROFILE_MISMATCH");
    assert_eq!(error["operation"], "reference.load");
}

#[test]
fn default_cli_build_rejects_the_repository_test_profile() {
    let output = Command::new(env!("CARGO"))
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .args([
            "run",
            "--quiet",
            "--locked",
            "--no-default-features",
            "--bin",
            "cdr3po",
            "--",
            "--profile",
            "repository-test-bcr",
            "--reference-pack",
            "missing.fa.gz",
            "--manifest",
            "missing.json",
            QUERY,
        ])
        .output()
        .expect("default-feature CLI should run");

    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr)
        .ends_with("unsupported compatibility profile repository-test-bcr\n"));
}
