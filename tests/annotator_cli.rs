use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::{
    fs,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use cdr3po::{AnnotationEngine, AnnotationResult};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

#[path = "support/query_preparation_cases.rs"]
mod query_preparation_cases;
#[path = "support/runtime_limit_cases.rs"]
mod runtime_limit_cases;
#[path = "support/strict_fasta_cases.rs"]
mod strict_fasta_cases;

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

fn run_annotator_output_with_timeout(args: &[&str], timeout: Duration) -> Result<Output, String> {
    let mut child = Command::new(env!("CARGO_BIN_EXE_cdr3po"))
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("CLI should start: {error}"))?;
    let deadline = Instant::now() + timeout;

    loop {
        match child
            .try_wait()
            .map_err(|error| format!("CLI status should be readable: {error}"))?
        {
            Some(_) => {
                return child
                    .wait_with_output()
                    .map_err(|error| format!("CLI output should be readable: {error}"));
            }
            None if Instant::now() >= deadline => {
                child
                    .kill()
                    .map_err(|error| format!("timed-out CLI should stop: {error}"))?;
                let _ = child.wait_with_output();
                return Err(format!("CLI did not finish within {timeout:?}"));
            }
            None => thread::sleep(Duration::from_millis(10)),
        }
    }
}

fn temporary_directory(label: &str) -> PathBuf {
    temporary_directory_in(&std::env::temp_dir(), label)
}

fn temporary_directory_in(parent: &Path, label: &str) -> PathBuf {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock should be after epoch")
        .as_nanos();
    let directory = parent.join(format!("cdr3po-{label}-{suffix}"));
    fs::create_dir_all(&directory).expect("temporary directory should be created");
    directory
}

fn write_repeated_bytes(path: &PathBuf, byte: u8, bytes: usize) {
    let mut output = fs::File::create(path).expect("test input should be created");
    let chunk = [0u8; 8 * 1024];
    let mut remaining = bytes;
    while remaining > 0 {
        let count = remaining.min(chunk.len());
        let mut buffer = chunk;
        buffer[..count].fill(byte);
        output
            .write_all(&buffer[..count])
            .expect("test input should be written");
        remaining -= count;
    }
}

fn combined_fasta_at_input_limit() -> Vec<u8> {
    let limit = cdr3po::runtime_limits_v2().decompressed_reference_bytes;
    let mut fasta = fs::read(fixture_path("trust4_port_toy.fa")).expect("fixture should be read");
    for index in 0..2_016 {
        let identifier = format!("IGHV-boundary-{index}*01");
        assert!(identifier.len() <= 256);
        fasta.push(b'>');
        fasta.extend_from_slice(identifier.as_bytes());
        fasta.extend(std::iter::repeat_n(b' ', 256 - identifier.len()));
        fasta.push(b'\n');
        fasta.extend_from_slice(if index == 0 { b"AA\n" } else { b"A\n" });
    }
    assert_eq!(fasta.len(), limit);
    fasta
}

fn fasta_with_exact_size(target: usize, records: usize) -> Vec<u8> {
    let mut headers = Vec::with_capacity(records);
    let mut base_size = 0usize;
    let mut padding_capacity = 0usize;
    for index in 0..records {
        let identifier = format!("IGHV-split-boundary-{index}*01");
        assert!(identifier.len() <= 256);
        base_size += identifier.len() + 4;
        padding_capacity += 256 - identifier.len();
        headers.push(identifier);
    }
    assert!(base_size <= target);
    assert!(target - base_size <= padding_capacity);

    let mut remaining_padding = target - base_size;
    let mut fasta = Vec::with_capacity(target);
    for identifier in headers {
        let padding = remaining_padding.min(256 - identifier.len());
        remaining_padding -= padding;
        fasta.push(b'>');
        fasta.extend_from_slice(identifier.as_bytes());
        fasta.extend(std::iter::repeat_n(b' ', padding));
        fasta.extend_from_slice(b"\nA\n");
    }
    assert_eq!(remaining_padding, 0);
    assert_eq!(fasta.len(), target);
    fasta
}

fn manifest_json_at_input_limit() -> String {
    let mut manifest = fixture_manifest_json();
    let limit = cdr3po::runtime_limits_v2().reference_manifest_bytes;
    assert!(manifest.len() <= limit);
    manifest.extend(std::iter::repeat_n(' ', limit - manifest.len()));
    assert_eq!(manifest.len(), limit);
    manifest
}

fn assert_annotation_record(output: &Output) -> Value {
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty());
    let record: Value = serde_json::from_slice(&output.stdout).expect("record should be JSON");
    assert_eq!(record["schema"], "cdr3po.annotation/3");
    assert_eq!(
        record["provenance"]["schema"],
        "cdr3po.annotation-provenance/2"
    );
    assert!(record["provenance"].get("qualification").is_none());
    assert_eq!(record["result"]["airr"]["sequence"], QUERY);
    record
}

#[cfg(unix)]
fn write_fifo_prefix_and_hold(path: PathBuf, bytes: usize, release: Arc<AtomicBool>) {
    let mut output = fs::OpenOptions::new()
        .write(true)
        .open(path)
        .expect("FIFO writer should open");
    let chunk = [b'X'; 8 * 1024];
    let mut remaining = bytes;
    while remaining > 0 {
        let count = remaining.min(chunk.len());
        output
            .write_all(&chunk[..count])
            .expect("FIFO prefix should be written");
        remaining -= count;
    }
    while !release.load(Ordering::Acquire) {
        thread::sleep(Duration::from_millis(10));
    }
}

fn typed_error(output: &Output) -> Value {
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(output.stderr.ends_with(b"\n"));
    assert!(!output.stderr.ends_with(b"\n\n"));
    serde_json::from_slice(&output.stderr).expect("typed error should be JSON")
}

#[test]
fn cli_combined_reference_rejects_the_shared_malformed_fasta_matrix() {
    let directory = temporary_directory("cli-strict-fasta-matrix");
    let reference = directory.join("reference.fa");

    for case in strict_fasta_cases::strict_fasta_cases() {
        fs::write(&reference, &case.bytes).expect("malformed FASTA should be written");
        let output =
            run_annotator_output(&["--record", QUERY, reference.to_str().expect("UTF-8 path")]);
        assert_eq!(
            typed_error(&output),
            case.expected,
            "strict FASTA case {}",
            case.id
        );
    }

    fs::remove_dir_all(&directory).expect("temporary directory should be removed");
}

fn fixture_manifest_json() -> String {
    r#"{
  "schema": "cdr3po.reference-manifest/1",
  "package": {"name":"@axonflux/cdr3po-wasm","version":"0.1.0"},
  "packageVersion": "0.1.0",
  "publication": {"status":"PUBLICATION_BLOCKED_PENDING_QUALIFICATION","researchOnly":true},
  "notices": ["LICENSE","LICENSES.md","NOTICE","README.md"],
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
    "rightsDecision": "PUBLICATION_BLOCKED_PENDING_QUALIFICATION",
    "rightsEvidenceIds": [],
    "componentRights": [{"component":"repository-owned-synthetic-fixture","status":"repository-test-only"}],
    "licenseEntries": ["cdr3po-software-mit"],
    "qualificationCorpus": "qualification-natural-v1",
    "researchOnly": true
  }]
}"#
        .to_string()
}

#[cfg(unix)]
#[test]
fn cli_combined_reference_stops_reading_at_the_limit_sentinel() {
    let directory = temporary_directory("cli-bounded-combined-fifo");
    let fifo = directory.join("reference.fa");
    let mkfifo = Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .expect("mkfifo should run");
    assert!(mkfifo.success());

    let limit = cdr3po::runtime_limits_v2().decompressed_reference_bytes;
    let release = Arc::new(AtomicBool::new(false));
    let writer_release = Arc::clone(&release);
    let writer_path = fifo.clone();
    let writer =
        thread::spawn(move || write_fifo_prefix_and_hold(writer_path, limit + 1, writer_release));

    let result = run_annotator_output_with_timeout(
        &[QUERY, fifo.to_str().expect("UTF-8 FIFO path")],
        Duration::from_secs(5),
    );
    release.store(true, Ordering::Release);
    writer.join().expect("FIFO writer should stop");
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let output = result.expect("bounded CLI read should not wait for FIFO EOF");
    let error = typed_error(&output);
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["operation"], "reference.load");
    assert_eq!(error["details"]["policy"], "runtime-limits/2");
    assert_eq!(error["details"]["resource"], "decompressed_reference_bytes");
    assert_eq!(error["details"]["actual"], limit + 1);
    assert_eq!(error["details"]["limit"], limit);
}

#[cfg(unix)]
#[test]
fn cli_split_reference_stops_reading_at_the_shared_limit_sentinel() {
    let directory = temporary_directory("cli-bounded-split-fifo");
    let v_fifo = directory.join("v.fa");
    let mkfifo = Command::new("mkfifo")
        .arg(&v_fifo)
        .status()
        .expect("mkfifo should run");
    assert!(mkfifo.success());

    let limit = cdr3po::runtime_limits_v2().decompressed_reference_bytes;
    let release = Arc::new(AtomicBool::new(false));
    let writer_release = Arc::clone(&release);
    let writer_path = v_fifo.clone();
    let writer =
        thread::spawn(move || write_fifo_prefix_and_hold(writer_path, limit + 1, writer_release));
    let missing_d = directory.join("missing-d.fa");
    let missing_j = directory.join("missing-j.fa");

    let result = run_annotator_output_with_timeout(
        &[
            QUERY,
            v_fifo.to_str().expect("UTF-8 FIFO path"),
            missing_d.to_str().expect("UTF-8 path"),
            missing_j.to_str().expect("UTF-8 path"),
        ],
        Duration::from_secs(5),
    );
    release.store(true, Ordering::Release);
    writer.join().expect("FIFO writer should stop");
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let output = result.expect("bounded split read should not wait for FIFO EOF");
    let error = typed_error(&output);
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["details"]["resource"], "decompressed_reference_bytes");
    assert_eq!(error["details"]["actual"], limit + 1);
    assert_eq!(error["details"]["limit"], limit);
}

#[cfg(unix)]
#[test]
fn cli_split_reference_reports_the_aggregate_limit_when_a_later_file_crosses_it() {
    let directory = temporary_directory("cli-bounded-split-aggregate");
    let v = directory.join("v.fa");
    let d_fifo = directory.join("d.fa");
    let mkfifo = Command::new("mkfifo")
        .arg(&d_fifo)
        .status()
        .expect("mkfifo should run");
    assert!(mkfifo.success());

    let limit = cdr3po::runtime_limits_v2().decompressed_reference_bytes;
    write_repeated_bytes(&v, b'V', limit - 10);
    let release = Arc::new(AtomicBool::new(false));
    let writer_release = Arc::clone(&release);
    let writer_path = d_fifo.clone();
    let writer = thread::spawn(move || write_fifo_prefix_and_hold(writer_path, 11, writer_release));
    let missing_j = directory.join("missing-j.fa");

    let result = run_annotator_output_with_timeout(
        &[
            QUERY,
            v.to_str().expect("UTF-8 path"),
            d_fifo.to_str().expect("UTF-8 FIFO path"),
            missing_j.to_str().expect("UTF-8 path"),
        ],
        Duration::from_secs(5),
    );
    release.store(true, Ordering::Release);
    writer.join().expect("FIFO writer should stop");
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let output = result.expect("bounded split read should stop at the aggregate sentinel");
    let error = typed_error(&output);
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["details"]["resource"], "decompressed_reference_bytes");
    assert_eq!(error["details"]["actual"], limit + 1);
    assert_eq!(error["details"]["limit"], limit);
}

#[cfg(unix)]
#[test]
fn cli_verified_pack_stops_reading_at_the_compressed_limit_sentinel() {
    let directory = temporary_directory("cli-bounded-pack-fifo");
    let pack_fifo = directory.join("pack.fa.gz");
    let mkfifo = Command::new("mkfifo")
        .arg(&pack_fifo)
        .status()
        .expect("mkfifo should run");
    assert!(mkfifo.success());
    let manifest = directory.join("manifest.json");
    fs::write(&manifest, fixture_manifest_json()).expect("manifest should be written");

    let limit = cdr3po::runtime_limits_v2().compressed_reference_bytes;
    let release = Arc::new(AtomicBool::new(false));
    let writer_release = Arc::clone(&release);
    let writer_path = pack_fifo.clone();
    let writer =
        thread::spawn(move || write_fifo_prefix_and_hold(writer_path, limit + 1, writer_release));

    let result = run_annotator_output_with_timeout(
        &[
            "--profile",
            "repository-test-bcr",
            "--reference-pack",
            pack_fifo.to_str().expect("UTF-8 FIFO path"),
            "--manifest",
            manifest.to_str().expect("UTF-8 manifest path"),
            QUERY,
        ],
        Duration::from_secs(5),
    );
    release.store(true, Ordering::Release);
    writer.join().expect("FIFO writer should stop");
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let output = result.expect("bounded pack read should not wait for FIFO EOF");
    let error = typed_error(&output);
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["details"]["resource"], "compressed_reference_bytes");
    assert_eq!(error["details"]["actual"], limit + 1);
    assert_eq!(error["details"]["limit"], limit);
}

#[cfg(unix)]
#[test]
fn cli_manifest_stops_reading_at_the_limit_sentinel() {
    let directory = temporary_directory("cli-bounded-manifest-fifo");
    let manifest_fifo = directory.join("manifest.json");
    let mkfifo = Command::new("mkfifo")
        .arg(&manifest_fifo)
        .status()
        .expect("mkfifo should run");
    assert!(mkfifo.success());
    let pack = fixture_path("trust4_port_toy.fa.gz");

    let limit = cdr3po::runtime_limits_v2().reference_manifest_bytes;
    let release = Arc::new(AtomicBool::new(false));
    let writer_release = Arc::clone(&release);
    let writer_path = manifest_fifo.clone();
    let writer =
        thread::spawn(move || write_fifo_prefix_and_hold(writer_path, limit + 1, writer_release));

    let result = run_annotator_output_with_timeout(
        &[
            "--profile",
            "repository-test-bcr",
            "--reference-pack",
            pack.to_str().expect("UTF-8 pack path"),
            "--manifest",
            manifest_fifo.to_str().expect("UTF-8 FIFO path"),
            QUERY,
        ],
        Duration::from_secs(5),
    );
    release.store(true, Ordering::Release);
    writer.join().expect("FIFO writer should stop");
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let output = result.expect("bounded manifest read should not wait for FIFO EOF");
    let error = typed_error(&output);
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["details"]["resource"], "reference_manifest_bytes");
    assert_eq!(error["details"]["actual"], limit + 1);
    assert_eq!(error["details"]["limit"], limit);
}

#[test]
fn cli_file_input_limits_are_inclusive_at_the_exact_boundary() {
    let directory = temporary_directory("cli-exact-file-boundaries");
    let combined = directory.join("combined.fa");
    fs::write(&combined, combined_fasta_at_input_limit())
        .expect("combined FASTA should be written");
    let output = run_annotator_output(&["--record", QUERY, combined.to_str().expect("UTF-8 path")]);
    assert_annotation_record(&output);

    let d = directory.join("d.fa");
    let j = directory.join("j.fa");
    let d_bytes = b">legacy-d\nA\n";
    let j_bytes = b">legacy-j\nA\n";
    fs::write(&d, d_bytes).expect("D FASTA should be written");
    fs::write(&j, j_bytes).expect("J FASTA should be written");
    let split_limit = cdr3po::runtime_limits_v2().decompressed_reference_bytes;
    let v = directory.join("v.fa");
    fs::write(
        &v,
        fasta_with_exact_size(split_limit - d_bytes.len() - j_bytes.len(), 2_017),
    )
    .expect("V FASTA should be written");
    let output = run_annotator_output(&[
        "--record",
        QUERY,
        v.to_str().expect("UTF-8 path"),
        d.to_str().expect("UTF-8 path"),
        j.to_str().expect("UTF-8 path"),
    ]);
    assert_annotation_record(&output);

    let manifest = directory.join("manifest.json");
    fs::write(&manifest, manifest_json_at_input_limit()).expect("manifest should be written");
    let fixture_pack = fixture_path("trust4_port_toy.fa.gz");
    let output = run_annotator_output(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        fixture_pack.to_str().expect("UTF-8 pack path"),
        "--manifest",
        manifest.to_str().expect("UTF-8 manifest path"),
        QUERY,
    ]);
    assert_annotation_record(&output);

    let pack = directory.join("pack-at-limit.fa.gz");
    let mut pack_bytes = fs::read(&fixture_pack).expect("pack fixture should be read");
    pack_bytes.resize(cdr3po::runtime_limits_v2().compressed_reference_bytes, 0);
    fs::write(&pack, pack_bytes).expect("boundary pack should be written");
    let output = run_annotator_output(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        pack.to_str().expect("UTF-8 pack path"),
        "--manifest",
        manifest.to_str().expect("UTF-8 manifest path"),
        QUERY,
    ]);
    let error = typed_error(&output);
    assert_eq!(error["code"], "REFERENCE_INTEGRITY_MISMATCH");
    assert_eq!(error["details"]["resource"], "compressed_bytes");
    assert_eq!(
        error["details"]["actual"],
        cdr3po::runtime_limits_v2()
            .compressed_reference_bytes
            .to_string()
    );

    fs::remove_dir_all(&directory).expect("temporary directory should be removed");
}

#[test]
fn cli_regular_file_inputs_reject_one_byte_over_each_boundary() {
    let directory = temporary_directory("cli-one-over-file-boundaries");
    let reference_limit = cdr3po::runtime_limits_v2().decompressed_reference_bytes;
    let compressed_limit = cdr3po::runtime_limits_v2().compressed_reference_bytes;

    let combined = directory.join("combined.fa");
    write_repeated_bytes(&combined, b'X', reference_limit + 1);
    let output = run_annotator_output(&[QUERY, combined.to_str().expect("UTF-8 path")]);
    let error = typed_error(&output);
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["details"]["resource"], "decompressed_reference_bytes");
    assert_eq!(error["details"]["actual"], reference_limit + 1);

    let v = directory.join("v.fa");
    let d = directory.join("d.fa");
    let missing_j = directory.join("missing-j.fa");
    write_repeated_bytes(&v, b'V', reference_limit - 10);
    write_repeated_bytes(&d, b'D', 11);
    let output = run_annotator_output(&[
        QUERY,
        v.to_str().expect("UTF-8 path"),
        d.to_str().expect("UTF-8 path"),
        missing_j.to_str().expect("UTF-8 path"),
    ]);
    let error = typed_error(&output);
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["details"]["resource"], "decompressed_reference_bytes");
    assert_eq!(error["details"]["actual"], reference_limit + 1);

    let manifest = directory.join("manifest.json");
    fs::write(&manifest, fixture_manifest_json()).expect("manifest should be written");
    let pack = directory.join("pack.fa.gz");
    write_repeated_bytes(&pack, 0, compressed_limit + 1);
    let output = run_annotator_output(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        pack.to_str().expect("UTF-8 path"),
        "--manifest",
        manifest.to_str().expect("UTF-8 path"),
        QUERY,
    ]);
    let error = typed_error(&output);
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["details"]["resource"], "compressed_reference_bytes");
    assert_eq!(error["details"]["actual"], compressed_limit + 1);

    let manifest_limit = cdr3po::runtime_limits_v2().reference_manifest_bytes;
    write_repeated_bytes(&manifest, b' ', manifest_limit + 1);
    let output = run_annotator_output(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        fixture_path("trust4_port_toy.fa.gz")
            .to_str()
            .expect("UTF-8 fixture path"),
        "--manifest",
        manifest.to_str().expect("UTF-8 path"),
        QUERY,
    ]);
    let error = typed_error(&output);
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["details"]["resource"], "reference_manifest_bytes");
    assert_eq!(error["details"]["actual"], manifest_limit + 1);

    fs::remove_dir_all(&directory).expect("temporary directory should be removed");
}

#[test]
fn cli_uses_the_generated_runtime_limit_fixture_for_reference_and_query_rejections() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let directory = temporary_directory("cli-runtime-limit-fixture");
    let reference = directory.join("reference.fa");

    for id in [
        "decompressed-reference-bytes-over-limit",
        "reference-records-over-limit",
        "header-bytes-over-limit",
        "reference-record-bases-over-limit",
        "total-reference-bases-over-limit",
    ] {
        let case = runtime_limit_cases::case(&fixture, id);
        fs::write(&reference, runtime_limit_cases::materialize(case))
            .expect("generated limit input should be written");
        let output =
            run_annotator_output(&["--record", QUERY, reference.to_str().expect("UTF-8 path")]);
        assert_eq!(
            typed_error(&output),
            runtime_limit_cases::expected_error(case),
            "CLI runtime limit case {id}"
        );
    }

    let query_case = runtime_limit_cases::case(&fixture, "query-bytes-over-limit");
    let query = String::from_utf8(runtime_limit_cases::materialize(query_case))
        .expect("query limit case should be ASCII");
    let output = run_annotator_output(&[
        "--record",
        &query,
        fixture_path("trust4_port_toy.fa")
            .to_str()
            .expect("UTF-8 path"),
    ]);
    assert_eq!(
        typed_error(&output),
        runtime_limit_cases::expected_error(query_case)
    );

    fs::remove_dir_all(&directory).expect("temporary directory should be removed");
}

#[test]
fn cli_applies_the_shared_query_limit_matrix() {
    let limits = cdr3po::runtime_limits_v2();
    let reference = fixture_path("trust4_port_toy.fa");

    for case in
        query_preparation_cases::limit_cases(limits.query_bytes, limits.query_transport_bytes)
    {
        // Preserve UTF-8 transport bytes while fitting Windows' UTF-16 command line.
        #[cfg(windows)]
        let raw = case.raw.replace("  ", "\u{00a0}");
        #[cfg(not(windows))]
        let raw = &case.raw;
        assert_eq!(raw.len(), case.raw.len());
        let output = run_annotator_output(&[
            "--record",
            raw.as_str(),
            reference.to_str().expect("UTF-8 path"),
        ]);
        match case.expectation {
            query_preparation_cases::QueryLimitExpectation::Success => {
                assert!(
                    output.status.success(),
                    "case {}: {}",
                    case.id,
                    String::from_utf8_lossy(&output.stderr)
                );
                assert!(output.stderr.is_empty(), "case {}", case.id);
                let record: Value =
                    serde_json::from_slice(&output.stdout).expect("record should be JSON");
                let expected = case
                    .raw
                    .chars()
                    .filter(|character| *character != ' ')
                    .count();
                assert_eq!(
                    record["result"]["queryLength"], expected,
                    "case {}",
                    case.id
                );
                assert_eq!(
                    record["result"]["airr"]["sequence"].as_str().map(str::len),
                    Some(expected),
                    "case {}",
                    case.id
                );
            }
            query_preparation_cases::QueryLimitExpectation::ResourceLimitExceeded {
                resource,
                actual,
                limit,
            } => {
                assert_eq!(
                    typed_error(&output),
                    serde_json::json!({
                        "schema": "cdr3po.error/1",
                        "code": "RESOURCE_LIMIT_EXCEEDED",
                        "operation": "annotation.annotate",
                        "message": "runtime resource limit exceeded",
                        "details": {
                            "policy": "runtime-limits/2",
                            "resource": resource,
                            "actual": actual,
                            "limit": limit,
                        },
                    }),
                    "case {}",
                    case.id,
                );
            }
        }
    }
}

#[test]
fn cli_manifest_transport_and_utf8_failures_use_the_typed_error_contract() {
    let directory = temporary_directory("cli-manifest-transport-errors");
    let missing_manifest = directory.join("missing.json");
    let pack = fixture_path("trust4_port_toy.fa.gz");
    let output = run_annotator_output(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        pack.to_str().expect("UTF-8 pack path"),
        "--manifest",
        missing_manifest.to_str().expect("UTF-8 manifest path"),
        QUERY,
    ]);
    let error = typed_error(&output);
    assert_eq!(error["schema"], "cdr3po.error/1");
    assert_eq!(error["code"], "REFERENCE_MANIFEST_INVALID");
    assert_eq!(error["operation"], "reference.load");
    assert_eq!(error["details"]["field"], "io");

    let invalid_manifest = directory.join("invalid-utf8.json");
    fs::write(&invalid_manifest, [0xff]).expect("invalid manifest should be written");
    let output = run_annotator_output(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        pack.to_str().expect("UTF-8 pack path"),
        "--manifest",
        invalid_manifest.to_str().expect("UTF-8 manifest path"),
        QUERY,
    ]);
    let error = typed_error(&output);
    assert_eq!(error["schema"], "cdr3po.error/1");
    assert_eq!(error["code"], "REFERENCE_MANIFEST_INVALID");
    assert_eq!(error["operation"], "reference.load");
    assert_eq!(error["details"]["field"], "utf8");

    fs::remove_dir_all(&directory).expect("temporary directory should be removed");
}

#[cfg(unix)]
#[test]
fn cli_split_reference_rejects_a_large_sparse_file_at_the_shared_sentinel() {
    let directory = temporary_directory("cli-sparse-split-boundary");
    let v = directory.join("v.fa");
    let sparse = fs::File::create(&v).expect("sparse input should be created");
    sparse
        .set_len(8 * 1024 * 1024 * 1024)
        .expect("sparse input length should be set");
    drop(sparse);
    let missing_d = directory.join("missing-d.fa");
    let missing_j = directory.join("missing-j.fa");

    let result = run_annotator_output_with_timeout(
        &[
            QUERY,
            v.to_str().expect("UTF-8 path"),
            missing_d.to_str().expect("UTF-8 path"),
            missing_j.to_str().expect("UTF-8 path"),
        ],
        Duration::from_secs(5),
    );
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let output = result.expect("sparse split input should stop at the shared sentinel");
    let error = typed_error(&output);
    let limit = cdr3po::runtime_limits_v2().decompressed_reference_bytes;
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["details"]["resource"], "decompressed_reference_bytes");
    assert_eq!(error["details"]["actual"], limit + 1);
    assert_eq!(error["details"]["limit"], limit);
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

    AnnotationResult::from_json_for_prepared_query(
        &result.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect("CLI result should satisfy the checked contract");
}

#[test]
fn cli_rejects_removed_engine_organism_and_locus_options() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let reference = reference_path.to_str().expect("UTF-8 fixture path");
    for args in [
        &["--engine", "trust4-port", QUERY, reference][..],
        &["--engine=trust4-port", QUERY, reference][..],
        &["--organism", "human", QUERY, reference][..],
        &["--locus", "IGH", QUERY, reference][..],
    ] {
        let output = run_annotator_output(args);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert!(String::from_utf8_lossy(&output.stderr).contains("unknown option"));
    }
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
fn record_and_verified_modes_render_argument_failures_as_json() {
    for args in [
        &["--record", "--engine", "trust4-port"][..],
        &["--engine=prototype", "--record"],
        &["--profile=unknown"],
        &["--record", "--organism", "human", QUERY, "ref.fa"],
        &["--record", "--locus", "IGH", QUERY, "ref.fa"],
        &["--record", "--manifest"],
    ] {
        let output = run_annotator_output(args);
        assert!(output.stdout.is_empty());
        let error = typed_error(&output);
        assert_eq!(error["schema"], "cdr3po.error/1");
        assert_eq!(error["details"]["field"], "arguments");
    }
    let legacy = run_annotator_output(&["--", "--record"]);
    assert!(legacy.stderr.starts_with(b"usage:"));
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
fn cli_split_reference_identity_is_domain_separated_and_length_prefixed() {
    let directory = temporary_directory("cli-split-raw-identity");
    let v = directory.join("v.fa");
    let d = directory.join("d.fa");
    let j = directory.join("j.fa");
    let combined = directory.join("combined.fa");
    let v_bytes = b">IGHV1*01 description\nATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT\n";
    let d_bytes = b">IGHD1*01 description\nGGGACGTT\n";
    let j_bytes = b">IGHJ1*01 description\nTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG\n";
    fs::write(&v, v_bytes).expect("V fixture should be written");
    fs::write(&d, d_bytes).expect("D fixture should be written");
    fs::write(&j, j_bytes).expect("J fixture should be written");
    let mut combined_bytes = Vec::new();
    combined_bytes.extend_from_slice(v_bytes);
    combined_bytes.extend_from_slice(d_bytes);
    combined_bytes.extend_from_slice(j_bytes);
    fs::write(&combined, &combined_bytes).expect("combined fixture should be written");

    let record = run_annotator(&[
        "--record",
        QUERY,
        v.to_str().expect("UTF-8 path"),
        d.to_str().expect("UTF-8 path"),
        j.to_str().expect("UTF-8 path"),
    ]);
    let combined_record =
        run_annotator(&["--record", QUERY, combined.to_str().expect("UTF-8 path")]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let mut split_digest = Sha256::new();
    split_digest.update(b"cdr3po.split-fasta/1\0");
    for segment in [v_bytes.as_slice(), d_bytes.as_slice(), j_bytes.as_slice()] {
        split_digest.update((segment.len() as u64).to_le_bytes());
        split_digest.update(segment);
    }
    assert_eq!(
        record["provenance"]["reference"]["rawSha256"],
        format!("{:x}", split_digest.finalize())
    );
    assert_eq!(
        combined_record["provenance"]["reference"]["rawSha256"],
        format!("{:x}", Sha256::digest(&combined_bytes))
    );
    assert_ne!(
        record["provenance"]["reference"]["rawSha256"],
        combined_record["provenance"]["reference"]["rawSha256"]
    );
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
    assert_eq!(split["vCall"]["id"], "legacy-v");
    assert_eq!(split["dCall"]["id"], "legacy-d");
    assert_eq!(split["jCall"]["id"], "legacy-j");
    assert!(split["cCall"].is_null());
}

#[test]
fn cli_split_reference_path_is_strict_while_preserving_explicit_segment_kinds() {
    let directory = temporary_directory("cli-strict-split");
    let v = directory.join("v.fa");
    let d = directory.join("d.fa");
    let j = directory.join("j.fa");
    fs::write(&d, ">legacy-d\nGGGACGTT\n").expect("D fixture should be written");
    fs::write(&j, ">legacy-j\nTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG\n")
        .expect("J fixture should be written");

    for case in strict_fasta_cases::strict_fasta_cases()
        .into_iter()
        .filter(|case| case.split_applicable)
    {
        fs::write(&v, &case.bytes).expect("V fixture should be written");
        let output = run_annotator_output(&[
            "--record",
            QUERY,
            v.to_str().expect("UTF-8 path"),
            d.to_str().expect("UTF-8 path"),
            j.to_str().expect("UTF-8 path"),
        ]);
        assert!(
            !output.status.success(),
            "strict split case {} unexpectedly succeeded",
            case.id
        );
        assert_eq!(
            typed_error(&output),
            case.expected,
            "strict split case {}",
            case.id
        );
    }

    fs::write(&v, ">legacy-d\nATGGCT\n").expect("duplicate V fixture should be written");
    let output = run_annotator_output(&[
        "--record",
        QUERY,
        v.to_str().expect("UTF-8 path"),
        d.to_str().expect("UTF-8 path"),
        j.to_str().expect("UTF-8 path"),
    ]);
    assert_eq!(
        typed_error(&output),
        serde_json::json!({
            "schema": "cdr3po.error/1",
            "code": "REFERENCE_FORMAT_INVALID",
            "operation": "reference.load",
            "message": "reference FASTA identifier is duplicated",
            "details": {"line": 1, "field": "duplicate_identifier"}
        })
    );

    fs::remove_dir_all(&directory).expect("temporary directory should be removed");
}

#[test]
fn cli_record_mode_emits_annotation_3_for_strict_custom_references() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let record = run_annotator(&[
        "--record",
        QUERY,
        reference_path.to_str().expect("UTF-8 fixture path"),
    ]);

    assert_eq!(record["schema"], "cdr3po.annotation/3");
    assert_eq!(record["result"]["airr"]["sequence"], QUERY);
    assert_eq!(record["provenance"]["reference"]["kind"], "custom");
    for field in ["organism", "locus", "qualification"] {
        assert!(record["provenance"].get(field).is_none());
    }
}

#[test]
fn cli_help_and_version_work_without_references() {
    for option in ["--help", "-h"] {
        let output = run_annotator_output(&[option]);
        assert!(output.status.success() && output.stderr.is_empty());
        let help = String::from_utf8(output.stdout).expect("UTF-8 usage");
        for flag in [
            "--profile ",
            "--reference ",
            "--references-dir ",
            "--pack-id ",
        ] {
            assert!(help.contains(flag), "missing {flag} in {option}");
        }
        for removed in ["--engine", "--organism", "--locus"] {
            assert!(!help.contains(removed), "unexpected {removed} in {option}");
        }
    }
    for option in ["--version", "-V"] {
        let output = run_annotator_output(&[option]);
        assert!(output.status.success() && output.stderr.is_empty());
        assert_eq!(
            output.stdout,
            concat!("cdr3po ", env!("CARGO_PKG_VERSION"), "\n").as_bytes()
        );
    }
}

#[test]
fn cli_named_reference_matches_the_custom_record_without_a_record_flag() {
    let reference = fixture_path("trust4_port_toy.fa");
    let reference = reference.to_str().expect("UTF-8 fixture path");
    let record = run_annotator(&["--reference", reference, QUERY]);
    assert_eq!(record, run_annotator(&["--record", QUERY, reference]));
    let provenance = &record["provenance"];
    assert_eq!(provenance.get("trust4Baseline"), Some(&Value::Null));
    assert_eq!(provenance.get("compatibilityProfile"), Some(&Value::Null));
    assert_eq!(provenance["reference"].get("packId"), Some(&Value::Null));
}

#[test]
fn cli_named_modes_reject_conflicting_or_repeated_options_before_loading() {
    let profile = "--profile=repository-test-bcr";
    let file = "--reference=toy.fa";
    let directory = "--references-dir=refs";
    let pack = "--reference-pack=toy.gz";
    let manifest = "--manifest=manifest.json";
    for args in [
        &[file, directory][..],
        &[profile, file],
        &[directory, profile],
        &[file, "extra.fa"],
        &[file, "--organism=human"],
        &[directory, "--locus", "IGH"],
        &["--pack-id=toy", "toy.fa"],
        &[profile, "--pack-id=toy"],
        &[profile, pack],
        &[profile, manifest],
        &[directory, pack, manifest],
        &[file, "--reference", "other.fa"],
        &["--references-dir", "refs", directory],
        &[directory, "--pack-id=toy", "--pack-id", "other"],
        &[profile, "--profile", "repository-test-bcr"],
        &[profile, pack, "--reference-pack", "other.gz", manifest],
        &[profile, pack, "--manifest", "other.json", manifest],
        &[profile, "--organism=human"],
        &[profile, "--locus=IGH"],
        &[file, "--engine=trust4-port"],
    ] {
        let output = Command::new(env!("CARGO_BIN_EXE_cdr3po"))
            .args(args)
            .arg(QUERY)
            .env_remove("CDR3PO_REFERENCES_DIR")
            .output()
            .expect("CLI should run");
        let error = typed_error(&output);
        assert_eq!(error["schema"], "cdr3po.error/1", "{args:?}");
        assert_eq!(error["details"]["field"], "arguments", "{args:?}: {error}");
    }
}

const TOY_PACK: &str = "trust4_port_toy.fa.gz";

fn install_toy_profile(directory: &Path) {
    fs::create_dir_all(directory).expect("references directory should be created");
    fs::write(directory.join("manifest.json"), fixture_manifest_json()).expect("write manifest");
    fs::copy(fixture_path(TOY_PACK), directory.join(TOY_PACK)).expect("copy toy pack");
}

#[test]
fn cli_named_profile_prefers_explicit_paths_then_environment_then_sibling_then_project() {
    // Stay on the build filesystem and never open the executable for writing:
    // a parallel fork during a copy can otherwise make exec fail with ETXTBSY.
    let built = Path::new(env!("CARGO_BIN_EXE_cdr3po"));
    let root = temporary_directory_in(built.parent().unwrap(), "cli-installed-profile");
    let executable = root.join(built.file_name().unwrap());
    fs::hard_link(built, &executable).expect("link CLI for sibling discovery");
    let project = root.join("project");
    let package = project.join("node_modules/@axonflux/cdr3po-wasm/references");
    let sibling = root.join("references");
    let configured = root.join("configured");
    let run = |directory: Option<&Path>, extra: &[&str]| {
        let mut command = Command::new(&executable);
        command
            .current_dir(&project)
            .env_remove("CDR3PO_REFERENCES_DIR");
        if let Some(path) = directory {
            command.env("CDR3PO_REFERENCES_DIR", path);
        }
        command
            .args(["--profile", "repository-test-bcr"])
            .args(extra)
            .arg(QUERY)
            .output()
            .expect("installed CLI should run")
    };

    install_toy_profile(&package);
    let expected = assert_annotation_record(&run(None, &[]));
    assert_eq!(
        expected["provenance"]["reference"]["packId"],
        "repository-test-bcr@1"
    );

    // A broken higher-priority installation must surface its own error.
    install_toy_profile(&sibling);
    fs::write(sibling.join(TOY_PACK), b"corrupt").expect("damage sibling pack");
    assert_eq!(
        typed_error(&run(None, &[]))["code"],
        "REFERENCE_INTEGRITY_MISMATCH"
    );
    install_toy_profile(&sibling);
    assert_eq!(assert_annotation_record(&run(None, &[])), expected);

    install_toy_profile(&configured);
    let manifest = configured.join("manifest.json");
    for (field, value, code) in [
        ("asset", "absent.fa.gz", "REFERENCE_MANIFEST_INVALID"),
        ("id", "repository-test-bcr@2", "REFERENCE_PROFILE_MISMATCH"),
    ] {
        let mut altered: Value = serde_json::from_str(&fixture_manifest_json()).expect("manifest");
        altered["packs"][0][field] = json!(value);
        write_manifest(&configured, &altered);
        assert_eq!(typed_error(&run(Some(&configured), &[]))["code"], code);
    }
    fs::write(&manifest, fixture_manifest_json()).expect("restore manifest");
    assert_eq!(
        assert_annotation_record(&run(Some(&configured), &[])),
        expected
    );

    let missing = root.join("missing");
    let error = typed_error(&run(Some(&missing), &[]));
    assert_eq!(error["code"], "REFERENCE_MANIFEST_INVALID");
    let explicit = run(
        Some(&missing),
        &[
            "--reference-pack",
            fixture_path(TOY_PACK).to_str().expect("UTF-8 path"),
            "--manifest",
            manifest.to_str().expect("UTF-8 path"),
        ],
    );
    assert_eq!(assert_annotation_record(&explicit), expected);
    fs::remove_dir_all(root).expect("remove isolated CLI installation");
}

fn toy_manifests() -> [Value; 2] {
    let mut package: Value = serde_json::from_str(&fixture_manifest_json()).expect("toy manifest");
    let pack = &mut package["packs"][0];
    pack["asset"] = json!(format!("references/{TOY_PACK}"));
    let custom = json!({
        "schema": "cdr3po.custom-reference-manifest/1",
        "packs": [{
            "id": "toy@1", "asset": TOY_PACK,
            "compressed": pack["compressed"], "raw": pack["raw"]
        }]
    });
    [custom, package]
}

fn write_manifest(directory: &Path, manifest: &Value) {
    fs::write(directory.join("manifest.json"), manifest.to_string()).expect("write manifest");
}

fn directory_args(directory: &Path) -> [&str; 3] {
    [
        "--references-dir",
        directory.to_str().expect("UTF-8 path"),
        QUERY,
    ]
}

fn reference_load_error(args: &[&str], code: &str) -> Value {
    let error = typed_error(&run_annotator_output(args));
    assert_eq!(error["schema"], "cdr3po.error/1");
    assert_eq!(error["operation"], "reference.load");
    assert_eq!(error["code"], code, "{args:?}: {error}");
    error
}

#[test]
fn cli_named_directory_selects_only_an_exact_id_and_keeps_package_packs_custom() {
    let directory = temporary_directory("cli-select-pack");
    let dir = directory.to_str().expect("UTF-8 path");
    fs::copy(fixture_path(TOY_PACK), directory.join(TOY_PACK)).expect("copy toy pack");
    let reference = fixture_path("trust4_port_toy.fa");
    let expected = run_annotator(&["--record", QUERY, reference.to_str().expect("UTF-8 path")]);
    let implicit = ["--references-dir", dir, QUERY];
    let selected = ["--references-dir", dir, "--pack-id", "toy@1", QUERY];
    let [mut custom, package] = toy_manifests();
    for manifest in [&package, &custom] {
        write_manifest(&directory, manifest);
        assert_eq!(run_annotator(&implicit), expected);
    }
    assert_eq!(run_annotator(&selected), expected);
    reference_load_error(
        &["--references-dir", dir, "--pack-id=Toy@1", QUERY],
        "REFERENCE_MANIFEST_INVALID",
    );

    // Leave the first asset absent so loading it instead of the requested one fails.
    let mut other = custom["packs"][0].clone();
    other["id"] = json!("other@1");
    other["asset"] = json!("absent.gz");
    custom["packs"] = json!([other, custom["packs"][0]]);
    write_manifest(&directory, &custom);
    reference_load_error(&implicit, "REFERENCE_MANIFEST_INVALID");
    assert_eq!(run_annotator(&selected), expected);
    custom["packs"][0]["id"] = json!("toy@1");
    write_manifest(&directory, &custom);
    reference_load_error(&selected, "REFERENCE_MANIFEST_INVALID");
    fs::remove_dir_all(directory).expect("remove pack directory");
}

#[test]
fn cli_named_directory_rejects_malformed_metadata_before_loading_a_pack() {
    let directory = temporary_directory("cli-pack-metadata");
    let args = directory_args(&directory);
    let [mut custom, mut package] = toy_manifests();
    let mut unsupported = custom.clone();
    unsupported["schema"] = json!("cdr3po.custom-reference-manifest/2");
    custom["packs"][0]["raw"]["sha256"] = json!("invalid");
    package["packs"][0]["compression"]["format"] = json!("fasta");
    for manifest in [unsupported, custom, package] {
        write_manifest(&directory, &manifest);
        reference_load_error(&args, "REFERENCE_MANIFEST_INVALID");
    }
    fs::remove_dir_all(directory).expect("remove pack directory");
}

#[test]
fn cli_named_directory_rejects_unsafe_assets_before_opening_them() {
    let root = temporary_directory("cli-pack-paths");
    let directory = root.join("references");
    fs::create_dir_all(&directory).expect("create references directory");
    // Opening the parent FIFO would block indefinitely without a writer.
    #[cfg(unix)]
    assert!(Command::new("mkfifo")
        .arg(root.join("outside.gz"))
        .status()
        .expect("mkfifo")
        .success());
    let args = directory_args(&directory);
    let [mut manifest, _] = toy_manifests();
    for asset in [
        "../outside.gz",
        "references/../outside.gz",
        r"..\outside.gz",
        "sub/pack.gz",
        "/pack.gz",
    ] {
        manifest["packs"][0]["asset"] = json!(asset);
        write_manifest(&directory, &manifest);
        let output = run_annotator_output_with_timeout(&args, Duration::from_secs(5))
            .expect("reject an unsafe path without waiting for input");
        assert_eq!(
            typed_error(&output)["code"],
            "REFERENCE_MANIFEST_INVALID",
            "{asset}"
        );
    }
    fs::remove_dir_all(root).expect("remove pack directory");
}

#[test]
fn cli_named_directory_checks_every_declared_integrity_field() {
    let directory = temporary_directory("cli-pack-integrity");
    fs::copy(fixture_path(TOY_PACK), directory.join(TOY_PACK)).expect("copy toy pack");
    let args = directory_args(&directory);
    let [custom, _] = toy_manifests();
    let digest = json!("0".repeat(64));
    for (section, field, value, resource) in [
        ("compressed", "bytes", json!(101), "compressed_bytes"),
        ("compressed", "sha256", digest.clone(), "compressed_sha256"),
        ("raw", "bytes", json!(128), "raw_bytes"),
        ("raw", "sha256", digest, "raw_sha256"),
        ("raw", "records", json!(4), "record_count"),
    ] {
        let mut mutated = custom.clone();
        mutated["packs"][0][section][field] = value;
        write_manifest(&directory, &mutated);
        let error = reference_load_error(&args, "REFERENCE_INTEGRITY_MISMATCH");
        assert_eq!(error["details"]["resource"], resource);
    }
    fs::remove_dir_all(directory).expect("remove pack directory");
}

fn byte_digest(bytes: &[u8]) -> Value {
    json!({"bytes": bytes.len(), "sha256": format!("{:x}", Sha256::digest(bytes))})
}

#[test]
fn cli_named_inputs_require_plain_strict_fasta_or_a_gzipped_strict_pack() {
    let directory = temporary_directory("cli-custom-fasta");
    let file = directory.join("toy.fa");
    let pack = directory.join(TOY_PACK);
    let args = directory_args(&directory);
    let case = strict_fasta_cases::strict_fasta_cases()
        .into_iter()
        .find(|case| case.id == "lowercase-symbol")
        .expect("lowercase case");
    fs::write(&file, &case.bytes).expect("write malformed FASTA");
    let plain = ["--reference", file.to_str().expect("UTF-8 path"), QUERY];
    assert_eq!(typed_error(&run_annotator_output(&plain)), case.expected);
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
    encoder
        .write_all(&case.bytes)
        .expect("compress malformed FASTA");
    let gzip = encoder.finish().expect("finish gzip");
    fs::write(&pack, &gzip).expect("write gzip");
    for mut manifest in toy_manifests() {
        let entry = &mut manifest["packs"][0];
        entry["compressed"] = byte_digest(&gzip);
        entry["raw"] = byte_digest(&case.bytes);
        entry["raw"]["records"] = json!(1);
        write_manifest(&directory, &manifest);
        assert_eq!(typed_error(&run_annotator_output(&args)), case.expected);
    }
    let raw = fs::read(fixture_path("trust4_port_toy.fa")).expect("read plain FASTA");
    let [mut manifest, _] = toy_manifests();
    manifest["packs"][0]["compressed"] = byte_digest(&raw);
    write_manifest(&directory, &manifest);
    fs::write(&pack, raw).expect("write uncompressed pack");
    reference_load_error(&args, "REFERENCE_DECOMPRESSION_FAILED");
    fs::remove_dir_all(directory).expect("remove pack directory");
}

#[test]
fn cli_named_inputs_enforce_manifest_compressed_and_expanded_limits() {
    let directory = temporary_directory("cli-named-limits");
    let file = directory.join("toy.fa");
    let pack = directory.join(TOY_PACK);
    let manifest = directory.join("manifest.json");
    let plain = ["--reference", file.to_str().expect("UTF-8 path"), QUERY];
    let packed = directory_args(&directory);
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    for (id, path, args) in [
        ("decompressed-reference-bytes-over-limit", &file, &plain),
        ("reference-manifest-bytes-over-limit", &manifest, &packed),
        ("compressed-reference-bytes-over-limit", &pack, &packed),
        (
            "gzip-decompressed-reference-bytes-over-limit",
            &pack,
            &packed,
        ),
    ] {
        let case = runtime_limit_cases::case(&fixture, id);
        let bytes = runtime_limit_cases::materialize(case);
        if path == &pack {
            let [mut custom, _] = toy_manifests();
            custom["packs"][0]["compressed"] = byte_digest(&bytes);
            write_manifest(&directory, &custom);
        }
        fs::write(path, bytes).expect("write oversized input");
        assert_eq!(
            typed_error(&run_annotator_output(args)),
            runtime_limit_cases::expected_error(case),
            "{id}"
        );
    }
    fs::remove_dir_all(directory).expect("remove pack directory");
}

#[test]
fn cli_record_mode_preserves_the_iupac_query_policy() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let raw_query = " acgtryswkmbdhvn-5\u{0085}é\n";
    let record = run_annotator(&[
        "--record",
        raw_query,
        reference_path.to_str().expect("UTF-8 fixture path"),
    ]);

    assert_eq!(record["result"]["airr"]["sequence"], "ACGTRYSWKMBDHVNNNNN");
    assert_eq!(
        record["provenance"]["queryPreparationPolicy"],
        "iupac-query-preparation/1"
    );
}

#[test]
fn cli_record_mode_applies_the_shared_query_preparation_matrix() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let reference_path = reference_path.to_str().expect("UTF-8 fixture path");

    for case in query_preparation_cases::expanded_success_cases() {
        let record = run_annotator(&["--record", case.raw, reference_path]);
        assert_eq!(
            record["result"]["airr"]["sequence"], case.prepared,
            "case {}",
            case.id
        );
    }

    let output = run_annotator_output(&[
        "--record",
        query_preparation_cases::EMPTY_AFTER_REMOVAL,
        reference_path,
    ]);
    assert!(!output.status.success());
    let error: Value =
        serde_json::from_slice(&output.stderr).expect("typed CLI error should be JSON");
    assert_eq!(error["code"], "QUERY_REQUIRED");
}

#[test]
fn cli_shared_matrix_matches_complete_records_and_typed_errors() {
    let reference_path = fixture_path("trust4_port_toy.fa");
    let reference_path = reference_path.to_str().expect("UTF-8 fixture path");

    for case in query_preparation_cases::expanded_success_cases() {
        let expected = run_annotator(&["--record", case.prepared, reference_path]);
        for run in 0..2 {
            let actual = run_annotator(&["--record", case.raw, reference_path]);
            assert_eq!(actual, expected, "case {} run {run}", case.id);
        }
    }

    let expected_error = typed_error(&run_annotator_output(&["--record", "", reference_path]));
    for run in 0..2 {
        let actual_error = typed_error(&run_annotator_output(&[
            "--record",
            query_preparation_cases::EMPTY_AFTER_REMOVAL,
            reference_path,
        ]));
        assert_eq!(actual_error, expected_error, "formatting-only run {run}");
    }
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

    let pack_str = pack.to_str().expect("UTF-8 pack path");
    let manifest_str = manifest.to_str().expect("UTF-8 manifest path");
    let record = run_annotator(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        pack_str,
        "--manifest",
        manifest_str,
        QUERY,
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    for field in ["organism", "locus", "qualification"] {
        assert!(record["provenance"].get(field).is_none());
    }
    assert_eq!(record["schema"], "cdr3po.annotation/3");
    assert_eq!(record["result"]["airr"]["sequence"], QUERY);
    assert_eq!(
        record["provenance"]["reference"]["packId"],
        "repository-test-bcr@1"
    );
    assert_eq!(
        record["provenance"]["compatibilityProfile"]["id"],
        "repository-test-bcr"
    );
    assert_eq!(record["provenance"]["trust4Baseline"]["version"], "v1.1.10");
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
    let target_directory = temporary_directory("default-cli-target");
    let output = Command::new(env!("CARGO"))
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env("CARGO_TARGET_DIR", &target_directory)
        .env("CARGO_BUILD_JOBS", "1")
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
    fs::remove_dir_all(&target_directory).expect("temporary target directory should be removed");

    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    let stderr = String::from_utf8_lossy(&output.stderr);
    let start = stderr.rfind("\n{").map_or(0, |offset| offset + 1);
    let error: Value =
        serde_json::from_str(&stderr[start..]).expect("typed CLI error after cargo warnings");
    assert_eq!(error["message"], "unsupported compatibility profile");
}

#[test]
fn cli_verified_missing_reference_pack_emits_typed_error_and_double_dash_works() {
    let directory = temporary_directory("cli-pack-io-and-double-dash");
    let missing_pack = directory.join("missing.fa.gz");
    let manifest = directory.join("manifest.json");
    fs::write(&manifest, fixture_manifest_json()).expect("manifest should be written");

    let output = run_annotator_output(&[
        "--profile",
        "repository-test-bcr",
        "--reference-pack",
        missing_pack.to_str().expect("UTF-8 pack path"),
        "--manifest",
        manifest.to_str().expect("UTF-8 manifest path"),
        QUERY,
    ]);
    let error = typed_error(&output);
    assert_eq!(error["schema"], "cdr3po.error/1");
    assert_eq!(error["code"], "REFERENCE_FORMAT_INVALID");
    assert_eq!(error["operation"], "reference.load");
    assert_eq!(error["details"]["field"], "io");

    let hyphen_ref = directory.join("-reference.fa");
    fs::copy(fixture_path("trust4_port_toy.fa"), &hyphen_ref)
        .expect("fixture reference should be copied");
    let record = run_annotator(&[
        "--record",
        "--",
        "-ACGT",
        hyphen_ref.to_str().expect("UTF-8 path"),
    ]);
    assert_eq!(record["schema"], "cdr3po.annotation/3");
    assert_eq!(record["result"]["airr"]["sequence"], "NACGT");

    fs::remove_dir_all(&directory).expect("temporary directory should be removed");
}

#[cfg(unix)]
#[test]
fn cli_handles_non_utf8_paths_and_exits_1_on_non_utf8_flags_and_queries() {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;

    let directory = temporary_directory("cli-non-utf8-args");
    // APFS requires UTF-8 filenames. Keep exercising non-UTF-8 argv on macOS.
    #[cfg(target_os = "macos")]
    let non_utf8_ref = directory.join("ref-λ.fa");
    #[cfg(not(target_os = "macos"))]
    let non_utf8_ref = directory.join(OsString::from_vec(b"ref-\xff.fa".to_vec()));
    fs::copy(fixture_path("trust4_port_toy.fa"), &non_utf8_ref)
        .expect("non-UTF-8 fixture reference should be written");

    let ok_output = Command::new(env!("CARGO_BIN_EXE_cdr3po"))
        .arg("--record")
        .arg(QUERY)
        .arg(&non_utf8_ref)
        .output()
        .expect("cdr3po should run with a non-UTF-8 file path");
    assert_annotation_record(&ok_output);

    let mut inline = OsString::from("--reference=");
    inline.push(&non_utf8_ref);
    let named = Command::new(env!("CARGO_BIN_EXE_cdr3po"))
        .arg(inline)
        .args(["--", QUERY])
        .output()
        .expect("inline named paths should preserve native bytes");
    assert_eq!(
        assert_annotation_record(&named),
        assert_annotation_record(&ok_output)
    );

    let bad_flag_output = Command::new(env!("CARGO_BIN_EXE_cdr3po"))
        .arg(OsString::from_vec(b"--bad-\xff".to_vec()))
        .output()
        .expect("cdr3po should exit cleanly on a non-UTF-8 flag");
    assert_eq!(bad_flag_output.status.code(), Some(1));
    let bad_flag_error = typed_error(&bad_flag_output);
    assert_eq!(bad_flag_error["code"], "QUERY_INVALID");
    assert_eq!(bad_flag_error["details"]["field"], "arguments");

    let bad_query_output = Command::new(env!("CARGO_BIN_EXE_cdr3po"))
        .arg("--record")
        .arg(OsString::from_vec(b"AC\xffGT".to_vec()))
        .arg(&non_utf8_ref)
        .output()
        .expect("cdr3po should exit cleanly on a non-UTF-8 query");
    assert_eq!(bad_query_output.status.code(), Some(1));
    let bad_query_error = typed_error(&bad_query_output);
    assert_eq!(bad_query_error["code"], "QUERY_INVALID");
    assert_eq!(bad_query_error["details"]["field"], "query");

    fs::remove_dir_all(&directory).expect("temporary directory should be removed");
}
