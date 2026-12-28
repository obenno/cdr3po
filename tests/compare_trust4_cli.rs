use std::fs;
use std::path::PathBuf;
use std::process::{Command, Output};
use std::time::{SystemTime, UNIX_EPOCH};

#[path = "support/runtime_limit_cases.rs"]
mod runtime_limit_cases;

fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

fn temporary_directory(label: &str) -> PathBuf {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock should be after epoch")
        .as_nanos();
    let directory = std::env::temp_dir().join(format!("cdr3po-{label}-{suffix}"));
    fs::create_dir_all(&directory).expect("temporary directory should be created");
    directory
}

fn run_comparator(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_compare-trust4"))
        .args(args)
        .output()
        .expect("comparator should run")
}

fn typed_error(output: &Output) -> serde_json::Value {
    assert!(!output.status.success());
    assert!(output.stderr.ends_with(b"\n"));
    assert!(!output.stderr.ends_with(b"\n\n"));
    serde_json::from_slice(&output.stderr).expect("comparator failure should be typed JSON")
}

#[test]
fn comparator_transport_limit_failure_uses_the_typed_error_contract() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let case = runtime_limit_cases::case(&fixture, "comparator-transport-bytes-over-limit");
    let directory = temporary_directory("comparator-limit");
    let oversized_airr = directory.join("oversized.tsv");
    let file = fs::File::create(&oversized_airr).expect("oversized input should be created");
    file.set_len(case.actual)
        .expect("sparse oversized input should be created");

    let output = run_comparator(&[
        oversized_airr.to_str().expect("UTF-8 path"),
        fixture_path("trust4_port_toy.fa")
            .to_str()
            .expect("UTF-8 path"),
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let error = typed_error(&output);
    assert_eq!(error, runtime_limit_cases::expected_error(case));
}

#[test]
fn comparator_accepts_the_exact_airr_transport_boundary_before_parsing() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let directory = temporary_directory("comparator-limit-exact");
    let exact_airr = directory.join("exact.tsv");
    let mut bytes = format!("{}\n", airr_header()).into_bytes();
    bytes.resize(fixture.limits.comparator_evidence_bytes, b'X');
    fs::write(&exact_airr, bytes).expect("exact-boundary input should be written");

    let output = run_comparator(&[
        exact_airr.to_str().expect("UTF-8 path"),
        fixture_path("trust4_port_toy.fa")
            .to_str()
            .expect("UTF-8 path"),
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let error = typed_error(&output);
    assert_eq!(error["code"], "ANNOTATION_FAILED");
    assert_ne!(error["details"]["resource"], "comparator_airr_bytes");
}

#[test]
fn comparator_parser_failure_uses_the_typed_error_contract() {
    let directory = temporary_directory("comparator-parser");
    let malformed_airr = directory.join("malformed.tsv");
    fs::write(&malformed_airr, b"wrong\theader\n")
        .expect("malformed comparator input should be written");

    let output = run_comparator(&[
        malformed_airr.to_str().expect("UTF-8 path"),
        fixture_path("trust4_port_toy.fa")
            .to_str()
            .expect("UTF-8 path"),
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let error = typed_error(&output);
    assert_eq!(error["schema"], "cdr3po.error/1");
    assert_eq!(error["code"], "ANNOTATION_FAILED");
    assert_eq!(error["operation"], "annotation.annotate");
    assert!(error["message"]
        .as_str()
        .expect("typed error message")
        .contains("header"));
    assert_eq!(error["details"]["field"], "airr.header");
}

#[test]
fn comparator_diagnostic_batch_limit_uses_the_typed_error_contract() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let case = runtime_limit_cases::case(&fixture, "diagnostic-batch-size-over-limit");
    let directory = temporary_directory("comparator-batch");
    let airr = directory.join("batch.tsv");
    let header = airr_header();
    let rows = (0..runtime_limit_cases::count(case))
        .map(|index| format!("query-{index}\tA{}", "\t".repeat(19)))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&airr, format!("{header}\n{rows}\n")).expect("diagnostic evidence should be written");

    let output = run_comparator(&[
        airr.to_str().expect("UTF-8 path"),
        fixture_path("trust4_port_toy.fa")
            .to_str()
            .expect("UTF-8 path"),
    ]);
    let error = typed_error(&output);
    assert_eq!(error, runtime_limit_cases::expected_error(case));
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");
}

#[test]
fn comparator_rejects_removed_engine_option() {
    let reference = fixture_path("trust4_port_toy.fa");
    for args in [
        &[
            "--engine",
            "trust4-port",
            "airr.tsv",
            reference.to_str().unwrap(),
        ][..],
        &[
            "--engine=prototype",
            "airr.tsv",
            reference.to_str().unwrap(),
        ][..],
    ] {
        let output = run_comparator(args);
        let error = typed_error(&output);
        assert_eq!(error["code"], "ANNOTATION_FAILED");
        assert_eq!(error["details"]["field"], "arguments");
        assert!(error["message"]
            .as_str()
            .expect("typed error message")
            .contains("unknown option"));
    }
}

#[test]
fn comparator_accepts_the_exact_diagnostic_batch_boundary() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let directory = temporary_directory("comparator-batch-exact");
    let airr = directory.join("batch.tsv");
    let rows = (0..fixture.limits.diagnostic_batch_size)
        .map(|index| format!("query-{index}\tA{}", "\t".repeat(19)))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&airr, format!("{}\n{rows}\n", airr_header()))
        .expect("diagnostic evidence should be written");

    let output = run_comparator(&[
        airr.to_str().expect("UTF-8 path"),
        fixture_path("trust4_port_toy.fa")
            .to_str()
            .expect("UTF-8 path"),
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let error = typed_error(&output);
    assert_eq!(error["code"], "ANNOTATION_FAILED");
    assert_eq!(error["details"]["field"], "comparison");
    assert_ne!(error["details"]["resource"], "diagnostic_batch_size");
    assert!(String::from_utf8_lossy(&output.stdout).contains("Compared 2048 TRUST4 rows"));
}

#[test]
fn comparator_singleton_mode_is_not_subject_to_the_diagnostic_batch_limit() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let case = runtime_limit_cases::case(&fixture, "diagnostic-batch-size-over-limit");
    let directory = temporary_directory("comparator-singleton-batch");
    let airr = directory.join("batch.tsv");
    let queries = directory.join("queries.fa");
    let rows = (0..runtime_limit_cases::count(case))
        .map(|index| format!("query-{index}\tA{}", "\t".repeat(19)))
        .collect::<Vec<_>>()
        .join("\n");
    let query_rows = (0..runtime_limit_cases::count(case))
        .map(|index| format!(">query-{index}\nA"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&airr, format!("{}\n{rows}\n", airr_header()))
        .expect("singleton AIRR evidence should be written");
    fs::write(&queries, format!("{query_rows}\n"))
        .expect("singleton query evidence should be written");

    let output = run_comparator(&[
        "--mode",
        "singleton",
        airr.to_str().expect("UTF-8 path"),
        queries.to_str().expect("UTF-8 path"),
        fixture_path("trust4_port_toy.fa")
            .to_str()
            .expect("UTF-8 path"),
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let error = typed_error(&output);
    assert_ne!(error["details"]["resource"], "diagnostic_batch_size");
}

#[test]
fn comparator_query_fasta_transport_limit_uses_the_typed_error_contract() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let case = runtime_limit_cases::case(&fixture, "comparator-query-transport-bytes-over-limit");
    let directory = temporary_directory("comparator-query-limit");
    let airr = directory.join("single.tsv");
    let queries = directory.join("queries.fa");
    fs::write(
        &airr,
        format!(
            "{}\n{}\n",
            airr_header(),
            format!("query-0\tA{}", "\t".repeat(19))
        ),
    )
    .expect("singleton AIRR input should be written");
    let file = fs::File::create(&queries).expect("oversized query input should be created");
    file.set_len(case.actual)
        .expect("sparse oversized query input should be created");

    let output = run_comparator(&[
        "--mode",
        "singleton",
        airr.to_str().expect("UTF-8 path"),
        queries.to_str().expect("UTF-8 path"),
        fixture_path("trust4_port_toy.fa")
            .to_str()
            .expect("UTF-8 path"),
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let error = typed_error(&output);
    assert_eq!(error, runtime_limit_cases::expected_error(case));
}

#[test]
fn singleton_does_not_trim_non_ecmascript_characters_from_wrapped_queries() {
    let directory = temporary_directory("comparator-unicode");
    let airr = directory.join("single.tsv");
    let queries = directory.join("queries.fa");
    fs::write(
        &airr,
        format!("{}\nquery\tACGT{}F\n", airr_header(), "\t".repeat(19)),
    )
    .unwrap();
    fs::write(&queries, ">query\nAC\n\u{0085}GT\n").unwrap();
    let reference = fixture_path("trust4_port_toy.fa");
    let args = [
        "--mode",
        "singleton",
        airr.to_str().unwrap(),
        queries.to_str().unwrap(),
        reference.to_str().unwrap(),
    ];
    let output = run_comparator(&args);
    let error = typed_error(&output);
    assert_eq!(error["code"], "ANNOTATION_FAILED");
    assert!(error["message"]
        .as_str()
        .unwrap()
        .contains("sequence mismatch"));
    fs::write(
        &airr,
        format!("{}\nquery\tACNGT{}F\n", airr_header(), "\t".repeat(19)),
    )
    .unwrap();
    assert!(run_comparator(&args).status.success());
    fs::write(&queries, format!(">query\n{}ACNGT\n", " ".repeat(32_768))).unwrap();
    let oversized = typed_error(&run_comparator(&args));
    assert_eq!(oversized["details"]["resource"], "query_transport_bytes");
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn comparator_accepts_the_exact_query_fasta_transport_boundary_before_parsing() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let directory = temporary_directory("comparator-query-limit-exact");
    let airr = directory.join("single.tsv");
    let queries = directory.join("queries.fa");
    fs::write(
        &airr,
        format!(
            "{}\n{}\n",
            airr_header(),
            format!("query-0\tA{}", "\t".repeat(19))
        ),
    )
    .expect("singleton AIRR input should be written");
    let mut bytes = b">query-0\nA\n".to_vec();
    bytes.resize(fixture.limits.comparator_evidence_bytes, b'X');
    fs::write(&queries, bytes).expect("exact-boundary query input should be written");

    let output = run_comparator(&[
        "--mode",
        "singleton",
        airr.to_str().expect("UTF-8 path"),
        queries.to_str().expect("UTF-8 path"),
        fixture_path("trust4_port_toy.fa")
            .to_str()
            .expect("UTF-8 path"),
    ]);
    fs::remove_dir_all(&directory).expect("temporary directory should be removed");

    let error = typed_error(&output);
    assert_ne!(error["details"]["resource"], "comparator_query_fasta_bytes");
}

#[cfg(unix)]
#[test]
fn comparator_handles_non_utf8_paths_exits_1_on_non_utf8_flags_and_supports_double_dash() {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;

    let directory = temporary_directory("comparator-non-utf8-and-double-dash");

    let bad_flag_output = Command::new(env!("CARGO_BIN_EXE_compare-trust4"))
        .arg(OsString::from_vec(b"--mode-\xff".to_vec()))
        .output()
        .expect("comparator should exit cleanly on a non-UTF-8 flag");
    assert_eq!(bad_flag_output.status.code(), Some(1));
    let bad_flag_error = typed_error(&bad_flag_output);
    assert_eq!(bad_flag_error["code"], "ANNOTATION_FAILED");
    assert_eq!(bad_flag_error["details"]["field"], "arguments");

    let double_dash_output = run_comparator(&["--", "-missing.tsv", "-missing.fa"]);
    assert_eq!(double_dash_output.status.code(), Some(1));
    let double_dash_error = typed_error(&double_dash_output);
    assert_eq!(double_dash_error["details"]["field"], "io");

    // APFS requires UTF-8 filenames; the invalid flag case above still runs.
    #[cfg(target_os = "macos")]
    let non_utf8_airr = directory.join("airr-λ.tsv");
    #[cfg(not(target_os = "macos"))]
    let non_utf8_airr = directory.join(OsString::from_vec(b"airr-\xff.tsv".to_vec()));
    fs::write(&non_utf8_airr, "not-an-airr-header\n")
        .expect("non-UTF-8 AIRR file should be written");
    let non_utf8_path_output = Command::new(env!("CARGO_BIN_EXE_compare-trust4"))
        .arg(&non_utf8_airr)
        .arg(fixture_path("trust4_port_toy.fa"))
        .output()
        .expect("comparator should open a non-UTF-8 path natively");
    assert_eq!(non_utf8_path_output.status.code(), Some(1));
    let non_utf8_path_error = typed_error(&non_utf8_path_output);
    assert_ne!(non_utf8_path_error["details"]["field"], "io");
    assert_ne!(non_utf8_path_error["details"]["field"], "arguments");

    fs::remove_dir_all(&directory).expect("temporary directory should be removed");
}

fn airr_header() -> String {
    [
        "sequence_id",
        "sequence",
        "rev_comp",
        "v_call",
        "d_call",
        "j_call",
        "c_call",
        "v_cigar",
        "d_cigar",
        "j_cigar",
        "c_cigar",
        "sequence_alignment",
        "germline_alignment",
        "cdr1",
        "cdr2",
        "junction",
        "junction_aa",
        "productive",
        "v_identity",
        "j_identity",
        "complete_vdj",
    ]
    .join("\t")
}
