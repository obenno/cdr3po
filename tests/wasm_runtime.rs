use std::ffi::CStr;

use sha2::{Digest, Sha256};

const QUERY: &str =
    "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
const REFERENCE: &[u8] = include_bytes!("fixtures/trust4_port_toy.fa");

#[path = "support/query_preparation_cases.rs"]
mod query_preparation_cases;
#[path = "support/runtime_limit_cases.rs"]
mod runtime_limit_cases;

fn take_json(pointer: *mut std::os::raw::c_char) -> serde_json::Value {
    assert!(!pointer.is_null(), "ABI calls must return owned JSON");
    let json = unsafe { CStr::from_ptr(pointer) }
        .to_str()
        .expect("ABI JSON must be UTF-8")
        .to_owned();
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };
    serde_json::from_str(&json).expect("ABI output must be JSON")
}

fn create_custom(reference: &[u8]) -> serde_json::Value {
    take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_create_custom(reference.as_ptr(), reference.len(), 0)
    })
}

fn create_verified(reference: &[u8], manifest: &[u8], profile: u32) -> serde_json::Value {
    take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_create_verified(
            reference.as_ptr(),
            reference.len(),
            manifest.as_ptr(),
            manifest.len(),
            profile,
        )
    })
}

#[cfg(feature = "repository-test-profile")]
const REPOSITORY_TEST_PROFILE_WIRE_VALUE: u32 = 3;

#[cfg(feature = "repository-test-profile")]
const REPOSITORY_TEST_MANIFEST_ENTRY: &str = r#"{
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
}"#;

fn annotate(handle: u32, query: &[u8]) -> serde_json::Value {
    take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_annotate_json(handle, query.as_ptr(), query.len(), 0, 0)
    })
}

fn annotate_with_scope(handle: u32, query: &[u8], organism: u32, locus: u32) -> serde_json::Value {
    take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_annotate_bound_json(
            handle,
            query.as_ptr(),
            query.len(),
            organism,
            locus,
        )
    })
}

fn prepared_query_binding(query: &[u8]) -> serde_json::Value {
    take_json(unsafe {
        cdr3po::wasm::cdr3po_prepare_query_binding_json(query.as_ptr(), query.len())
    })
}

fn custom_reference_binding(reference: &[u8], encoding: u32) -> serde_json::Value {
    take_json(unsafe {
        cdr3po::wasm::cdr3po_custom_reference_binding_json(
            reference.as_ptr(),
            reference.len(),
            encoding,
        )
    })
}

fn custom_runtime_validation(reference: &[u8], encoding: u32) -> serde_json::Value {
    take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_validation_custom_json(
            reference.as_ptr(),
            reference.len(),
            encoding,
        )
    })
}

#[test]
fn validation_only_custom_reference_does_not_retain_a_runtime() {
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);
    let validation = custom_runtime_validation(REFERENCE, 0);
    assert_eq!(validation["schema"], "cdr3po.runtime-validation/3");
    assert_eq!(
        validation["reference"]["rawSha256"],
        "ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"
    );
    assert_eq!(validation["qualification"]["reason"], "CUSTOM_REFERENCE");
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);
}

#[test]
fn retained_runtime_returns_annotation_2_and_reuses_one_context() {
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);
    let created = create_custom(REFERENCE);
    assert_eq!(created["schema"], "cdr3po.runtime-handle/1");
    assert_eq!(
        created["validation"]["reference"]["rawSha256"],
        "ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"
    );
    assert_eq!(
        created["validation"]["schema"],
        "cdr3po.runtime-validation/3"
    );
    assert_eq!(created["validation"]["cdr3poVersion"], "1.3.0");
    assert_eq!(
        created["validation"]["queryPreparationPolicy"],
        "iupac-query-preparation/1"
    );
    assert_eq!(
        created["validation"]["runtimeLimitPolicy"],
        "runtime-limits/2"
    );
    assert_eq!(
        created["validation"]["qualification"],
        serde_json::json!({
            "status": "unqualified",
            "evidenceId": null,
            "reason": "CUSTOM_REFERENCE",
        })
    );
    let handle = created["handle"].as_u64().expect("handle must be numeric") as u32;
    assert_ne!(handle, 0);
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 1);

    let first = annotate(handle, QUERY.as_bytes());
    let unrelated = annotate(handle, b"ATGC");
    let repeated = annotate(handle, QUERY.as_bytes());

    assert_eq!(first["schema"], "cdr3po.annotation/2");
    assert_eq!(first["result"]["airr"]["sequence"], QUERY);
    assert_eq!(
        first["provenance"]["qualification"]["reason"],
        "CUSTOM_REFERENCE"
    );
    assert_ne!(unrelated["result"]["airr"]["sequence"], QUERY);
    assert_eq!(repeated, first);

    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 0);
}

#[test]
fn retained_runtime_bound_transport_carries_request_and_reference_identity() {
    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let result = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_annotate_bound_json(handle, b"ATGC".as_ptr(), 4, 0, 0)
    });

    assert_eq!(result["record"]["schema"], "cdr3po.annotation/2");
    assert_eq!(result["binding"]["schema"], "cdr3po.result-binding/1");
    assert_eq!(result["binding"]["engine"], "trust4-port");
    assert_eq!(result["binding"]["queryLength"], 4);
    assert_eq!(
        result["binding"]["querySha256"],
        "9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c"
    );
    assert_eq!(
        result["binding"]["rawQuerySha256"],
        "9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c"
    );
    assert_eq!(
        result["binding"]["rawReferenceSha256"],
        created["validation"]["reference"]["rawSha256"]
    );
    assert_eq!(result["binding"]["scope"]["kind"], "unspecified");
    assert_eq!(
        result["binding"]["provenance"]["qualification"],
        result["record"]["provenance"]["qualification"]
    );
    let retained_binding = take_json(cdr3po::wasm::cdr3po_runtime_take_result_binding_json());
    assert_eq!(retained_binding, result["binding"]);
    assert!(cdr3po::wasm::cdr3po_runtime_take_result_binding_json().is_null());
    let query_binding = take_json(cdr3po::wasm::cdr3po_runtime_take_query_binding_json());
    assert_eq!(query_binding, prepared_query_binding(b"ATGC"));
    assert!(cdr3po::wasm::cdr3po_runtime_take_query_binding_json().is_null());
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[cfg(feature = "repository-test-profile")]
#[test]
fn retained_runtime_error_transport_uses_camel_case_profile_scope_details() {
    let compressed = include_bytes!("fixtures/trust4_port_toy.fa.gz");
    let created = create_verified(
        compressed,
        REPOSITORY_TEST_MANIFEST_ENTRY.as_bytes(),
        REPOSITORY_TEST_PROFILE_WIRE_VALUE,
    );
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;

    let empty = b" \t\n";
    let organism_error = annotate_with_scope(handle, empty, 2, 1);
    assert_eq!(organism_error["code"], "PROFILE_SCOPE_MISMATCH");
    let worker_preparation_error = take_json(unsafe {
        cdr3po::wasm::cdr3po_prepare_scoped_query_binding_json(
            empty.as_ptr(),
            empty.len(),
            REPOSITORY_TEST_PROFILE_WIRE_VALUE,
            2,
            1,
        )
    });
    assert_eq!(worker_preparation_error, organism_error);
    assert_eq!(
        organism_error["details"],
        serde_json::json!({
            "profile": "repository-test-bcr",
            "expectedOrganism": "human",
            "actualOrganism": "mouse",
            "locus": "IGH",
        })
    );

    let locus_error = annotate_with_scope(handle, b"ATGC", 1, 4);
    assert_eq!(locus_error["code"], "PROFILE_SCOPE_MISMATCH");
    assert_eq!(
        locus_error["details"],
        serde_json::json!({
            "profile": "repository-test-bcr",
            "organism": "human",
            "locus": "TRA",
        })
    );

    let organism_only_error = annotate_with_scope(handle, b"ATGC", 2, 0);
    assert_eq!(organism_only_error["code"], "PROFILE_SCOPE_MISMATCH");
    assert_eq!(
        organism_only_error["details"],
        serde_json::json!({
            "profile": "repository-test-bcr",
            "expectedOrganism": "human",
            "actualOrganism": "mouse",
            "locus": null,
        })
    );

    let locus_only_error = annotate_with_scope(handle, b"ATGC", 0, 4);
    assert_eq!(locus_only_error["code"], "PROFILE_SCOPE_MISMATCH");
    assert_eq!(
        locus_only_error["details"],
        serde_json::json!({
            "profile": "repository-test-bcr",
            "organism": null,
            "locus": "TRA",
        })
    );

    let organism_only_ok = annotate_with_scope(handle, QUERY.as_bytes(), 1, 0);
    assert_eq!(organism_only_ok["record"]["schema"], "cdr3po.annotation/2");
    assert_eq!(
        organism_only_ok["binding"]["scope"],
        serde_json::json!({ "kind": "known", "organism": "human" })
    );
    assert_eq!(
        organism_only_ok["record"]["provenance"]["qualification"]["reason"],
        "PROFILE_NOT_QUALIFIED"
    );

    let locus_only_ok = annotate_with_scope(handle, QUERY.as_bytes(), 0, 1);
    assert_eq!(locus_only_ok["record"]["schema"], "cdr3po.annotation/2");
    assert_eq!(
        locus_only_ok["binding"]["scope"],
        serde_json::json!({ "kind": "known", "locus": "IGH" })
    );
    assert_eq!(locus_only_ok["record"], organism_only_ok["record"]);

    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn retained_runtime_preserves_the_iupac_query_policy() {
    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let raw_query = " acgtryswkmbdhvn-5\u{0085}é\n";

    let result = annotate(handle, raw_query.as_bytes());
    assert_eq!(result["schema"], "cdr3po.annotation/2");
    assert_eq!(result["result"]["airr"]["sequence"], "ACGTRYSWKMBDHVNNNNN");
    assert_eq!(
        result["provenance"]["queryPreparationPolicy"],
        "iupac-query-preparation/1"
    );
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn rust_owned_prepared_query_binding_attests_raw_and_prepared_identity() {
    let raw_query = " acgtryswkmbdhvn-5\u{0085}é\n";
    let binding = prepared_query_binding(raw_query.as_bytes());

    assert_eq!(binding["schema"], "cdr3po.prepared-query-binding/1");
    assert_eq!(binding["queryLength"], 19);
    assert_eq!(
        binding["rawQuerySha256"],
        format!("{:x}", Sha256::digest(raw_query.as_bytes()))
    );
    assert_eq!(
        binding["querySha256"],
        format!("{:x}", Sha256::digest(b"ACGTRYSWKMBDHVNNNNN"))
    );
}

#[test]
fn rust_owned_custom_reference_binding_uses_decompressed_reference_identity() {
    let binding = custom_reference_binding(REFERENCE, 0);
    assert_eq!(binding["schema"], "cdr3po.custom-reference-binding/1");
    assert_eq!(
        binding["rawSha256"],
        "ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"
    );
}

#[test]
fn retained_runtime_applies_the_shared_query_preparation_matrix() {
    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;

    for case in query_preparation_cases::expanded_success_cases() {
        let result = annotate(handle, case.raw.as_bytes());
        assert_eq!(
            result["result"]["airr"]["sequence"], case.prepared,
            "case {}",
            case.id
        );
    }

    let error = annotate(
        handle,
        query_preparation_cases::EMPTY_AFTER_REMOVAL.as_bytes(),
    );
    assert_eq!(error["code"], "QUERY_REQUIRED");
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn retained_runtime_shared_matrix_matches_complete_records_and_typed_errors() {
    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;

    for case in query_preparation_cases::expanded_success_cases() {
        let expected = annotate(handle, case.prepared.as_bytes());
        for run in 0..2 {
            assert_eq!(
                annotate(handle, case.raw.as_bytes()),
                expected,
                "case {} run {run}",
                case.id,
            );
        }
    }

    let expected_error = annotate(handle, b"");
    for run in 0..2 {
        assert_eq!(
            annotate(
                handle,
                query_preparation_cases::EMPTY_AFTER_REMOVAL.as_bytes(),
            ),
            expected_error,
            "formatting-only run {run}",
        );
    }
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn retained_runtime_returns_typed_errors_and_releases_failed_construction() {
    let invalid_reference = create_custom(b">not-a-gene\nACGT\n");
    assert_eq!(invalid_reference["schema"], "cdr3po.error/1");
    assert_eq!(invalid_reference["code"], "REFERENCE_FORMAT_INVALID");
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);

    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("handle must be numeric") as u32;
    let malformed_query = annotate(handle, &[0xff]);
    assert_eq!(malformed_query["schema"], "cdr3po.error/1");
    assert_eq!(malformed_query["code"], "QUERY_INVALID");

    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
    let terminated = annotate(handle, QUERY.as_bytes());
    assert_eq!(terminated["schema"], "cdr3po.error/1");
    assert_eq!(terminated["code"], "RUNTIME_TERMINATED");
}

#[test]
fn retained_runtime_enforces_reference_and_query_limits_with_typed_errors() {
    let limits = cdr3po::runtime_limits_v2();
    let oversized_reference = vec![b'X'; limits.decompressed_reference_bytes + 1];
    let reference_error = create_custom(&oversized_reference);
    assert_eq!(reference_error["schema"], "cdr3po.error/1");
    assert_eq!(reference_error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(reference_error["operation"], "reference.load");
    assert_eq!(
        reference_error["details"],
        serde_json::json!({
            "policy": "runtime-limits/2",
            "resource": "decompressed_reference_bytes",
            "actual": limits.decompressed_reference_bytes + 1,
            "limit": limits.decompressed_reference_bytes,
        })
    );

    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let oversized_query = vec![b'A'; limits.query_bytes + 1];
    let query_error = annotate(handle, &oversized_query);
    assert_eq!(query_error["schema"], "cdr3po.error/1");
    assert_eq!(query_error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(query_error["operation"], "annotation.annotate");
    assert_eq!(
        query_error["details"],
        serde_json::json!({
            "policy": "runtime-limits/2",
            "resource": "query_bytes",
            "actual": limits.query_bytes + 1,
            "limit": limits.query_bytes,
        })
    );
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn retained_runtime_applies_the_query_limit_after_whitespace_preparation() {
    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let query = format!("{}{}", " ".repeat(1_025), QUERY);

    let result = annotate(handle, query.as_bytes());
    assert_eq!(result["schema"], "cdr3po.annotation/2");
    assert_eq!(result["result"]["queryLength"], QUERY.len());
    assert_eq!(result["result"]["airr"]["sequence"], QUERY);
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn retained_runtime_rejects_declared_oversized_lengths_before_dereference() {
    let limits = cdr3po::runtime_limits_v2();
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let query_transport = runtime_limit_cases::case(&fixture, "query-transport-bytes-over-limit");
    let reference_error = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_create_custom(
            std::ptr::null(),
            limits.decompressed_reference_bytes + 1,
            0,
        )
    });
    assert_eq!(reference_error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(
        reference_error["details"]["resource"],
        "decompressed_reference_bytes"
    );

    let compressed_reference_error = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_create_custom(
            std::ptr::null(),
            limits.compressed_reference_bytes + 1,
            1,
        )
    });
    assert_eq!(
        compressed_reference_error["code"],
        "RESOURCE_LIMIT_EXCEEDED"
    );
    assert_eq!(
        compressed_reference_error["details"]["resource"],
        "compressed_reference_bytes"
    );

    let compressed_verified_error = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_create_verified(
            std::ptr::null(),
            limits.compressed_reference_bytes + 1,
            std::ptr::null(),
            0,
            1,
        )
    });
    assert_eq!(compressed_verified_error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(
        compressed_verified_error["details"]["resource"],
        "compressed_reference_bytes"
    );

    let manifest_error = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_create_verified(
            std::ptr::null(),
            0,
            std::ptr::null(),
            limits.reference_manifest_bytes + 1,
            1,
        )
    });
    assert_eq!(manifest_error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(
        manifest_error["details"]["resource"],
        "reference_manifest_bytes"
    );

    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let just_over = limits.query_transport_bytes + 1;
    let just_over_error = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_annotate_json(handle, std::ptr::null(), just_over, 0, 0)
    });
    assert_eq!(just_over_error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(
        just_over_error["details"]["resource"],
        "query_transport_bytes"
    );
    assert_eq!(just_over_error["details"]["actual"], just_over);
    assert_eq!(
        just_over_error["details"]["limit"],
        limits.query_transport_bytes
    );

    let query_error = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_annotate_json(
            handle,
            std::ptr::null(),
            runtime_limit_cases::declared_length(query_transport),
            0,
            0,
        )
    });
    assert_eq!(
        query_error,
        runtime_limit_cases::expected_error(query_transport)
    );
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn retained_runtime_accepts_the_exact_raw_query_transport_boundary() {
    let limits = cdr3po::runtime_limits_v2();
    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let mut query = vec![b' '; limits.query_transport_bytes - QUERY.len()];
    query.extend_from_slice(QUERY.as_bytes());
    assert_eq!(query.len(), limits.query_transport_bytes);

    let result = annotate(handle, &query);
    assert_eq!(result["schema"], "cdr3po.annotation/2");
    assert_eq!(result["result"]["airr"]["sequence"], QUERY);
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn retained_runtime_uses_the_generated_runtime_limit_fixture() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    for id in [
        "decompressed-reference-bytes-over-limit",
        "reference-records-over-limit",
        "header-bytes-over-limit",
        "reference-record-bases-over-limit",
        "total-reference-bases-over-limit",
    ] {
        let case = runtime_limit_cases::case(&fixture, id);
        let reference = runtime_limit_cases::materialize(case);
        assert_eq!(
            create_custom(&reference),
            runtime_limit_cases::expected_error(case),
            "{id}"
        );
    }

    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let query = runtime_limit_cases::case(&fixture, "query-bytes-over-limit");
    let query_bytes = runtime_limit_cases::materialize(query);
    assert_eq!(
        annotate(handle, &query_bytes),
        runtime_limit_cases::expected_error(query)
    );
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn retained_runtime_applies_the_shared_query_limit_matrix() {
    let limits = cdr3po::runtime_limits_v2();
    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;

    for case in
        query_preparation_cases::limit_cases(limits.query_bytes, limits.query_transport_bytes)
    {
        let value = annotate(handle, case.raw.as_bytes());
        match case.expectation {
            query_preparation_cases::QueryLimitExpectation::Success => {
                let expected = case
                    .raw
                    .chars()
                    .filter(|character| *character != ' ')
                    .count();
                assert_eq!(value["schema"], "cdr3po.annotation/2", "case {}", case.id);
                assert_eq!(value["result"]["queryLength"], expected, "case {}", case.id);
                assert_eq!(
                    value["result"]["airr"]["sequence"].as_str().map(str::len),
                    Some(expected),
                    "case {}",
                    case.id,
                );
            }
            query_preparation_cases::QueryLimitExpectation::ResourceLimitExceeded {
                resource,
                actual,
                limit,
            } => {
                assert_eq!(value["code"], "RESOURCE_LIMIT_EXCEEDED", "case {}", case.id);
                assert_eq!(value["details"]["resource"], resource, "case {}", case.id);
                assert_eq!(value["details"]["actual"], actual, "case {}", case.id);
                assert_eq!(value["details"]["limit"], limit, "case {}", case.id);
            }
        }
    }

    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn retained_runtime_accepts_zero_length_transport_for_typed_validation() {
    let empty_reference =
        take_json(unsafe { cdr3po::wasm::cdr3po_runtime_create_custom(std::ptr::null(), 0, 0) });
    assert_eq!(empty_reference["schema"], "cdr3po.error/1");
    assert_eq!(empty_reference["code"], "REFERENCE_FORMAT_INVALID");
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);

    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("handle must be numeric") as u32;
    let empty_query = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_annotate_json(handle, std::ptr::null(), 0, 0, 0)
    });
    assert_eq!(empty_query["schema"], "cdr3po.error/1");
    assert_eq!(empty_query["code"], "QUERY_REQUIRED");
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn disposed_handles_are_never_rebound_to_later_runtimes() {
    let first = create_custom(REFERENCE);
    let first_handle = first["handle"].as_u64().expect("handle must be numeric") as u32;
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(first_handle), 1);

    let second = create_custom(REFERENCE);
    let second_handle = second["handle"].as_u64().expect("handle must be numeric") as u32;
    assert_ne!(second_handle, first_handle);

    let stale = annotate(first_handle, QUERY.as_bytes());
    assert_eq!(stale["schema"], "cdr3po.error/1");
    assert_eq!(stale["code"], "RUNTIME_TERMINATED");
    assert_eq!(
        annotate(second_handle, QUERY.as_bytes())["schema"],
        "cdr3po.annotation/2"
    );

    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose_all(), 1);
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose_all(), 0);

    let after_cleanup = create_custom(REFERENCE);
    let after_cleanup_handle = after_cleanup["handle"]
        .as_u64()
        .expect("handle must be numeric") as u32;
    assert_ne!(after_cleanup_handle, first_handle);
    assert_ne!(after_cleanup_handle, second_handle);
    assert_eq!(
        cdr3po::wasm::cdr3po_runtime_dispose(after_cleanup_handle),
        1
    );
}

#[test]
fn invalid_profile_wire_code_reports_the_actual_value() {
    let error = create_verified(b"not-a-pack", b"{}", 99);
    assert_eq!(error["schema"], "cdr3po.error/1");
    assert_eq!(error["code"], "PROFILE_UNSUPPORTED");
    assert_eq!(error["operation"], "reference.load");
    assert_eq!(error["details"]["field"], "profile");
    assert_eq!(error["details"]["value"], 99);
    assert!(error["details"].get("profile").is_none());
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);
}

#[test]
fn invalid_wire_enums_do_not_fabricate_supported_values() {
    let invalid_encoding = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_create_custom(REFERENCE.as_ptr(), REFERENCE.len(), 99)
    });
    assert_eq!(invalid_encoding["code"], "REFERENCE_FORMAT_INVALID");
    assert_eq!(invalid_encoding["operation"], "reference.load");
    assert_eq!(
        invalid_encoding["details"],
        serde_json::json!({ "field": "encoding", "value": 99 })
    );

    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("handle must be numeric") as u32;
    let invalid_organism = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_annotate_json(handle, QUERY.as_ptr(), QUERY.len(), 99, 1)
    });
    assert_eq!(invalid_organism["code"], "QUERY_INVALID");
    assert_eq!(invalid_organism["operation"], "annotation.annotate");
    assert_eq!(
        invalid_organism["details"],
        serde_json::json!({ "field": "scope.organism", "value": 99 })
    );

    let invalid_locus = take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_annotate_json(handle, QUERY.as_ptr(), QUERY.len(), 1, 99)
    });
    assert_eq!(invalid_locus["code"], "QUERY_INVALID");
    assert_eq!(invalid_locus["operation"], "annotation.annotate");
    assert_eq!(
        invalid_locus["details"],
        serde_json::json!({ "field": "scope.locus", "value": 99 })
    );
    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn validate_annotation_record_accepts_large_valid_runtime_limits_v2_records() {
    let mut fasta = String::new();
    for index in 0..500 {
        fasta.push_str(&format!(
            ">IGHV-dedup-{index:03}-{}*01\nATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT\n",
            "X".repeat(80)
        ));
    }
    fasta.push_str(">IGHD1-port*01\nGGGACGTT\n");
    fasta.push_str(">IGHJ1-port*01\nTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG\n");

    let created = create_custom(fasta.as_bytes());
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let record = annotate(handle, QUERY.as_bytes());
    assert_eq!(record["schema"], "cdr3po.annotation/2");

    let envelope = serde_json::json!({
        "record": record,
        "preparedQueryBinding": prepared_query_binding(QUERY.as_bytes()),
        "runtimeValidation": created["validation"],
        "scope": { "kind": "unspecified" },
    });
    let payload = serde_json::to_vec(&envelope).expect("validation envelope should serialize");
    assert!(
        payload.len() > cdr3po::runtime_limits_v2().query_transport_bytes + 16 * 1024,
        "regression payload must exceed the former 20 KiB transport cap (was {} bytes)",
        payload.len()
    );

    let validated = take_json(unsafe {
        cdr3po::wasm::cdr3po_validate_annotation_record_json(payload.as_ptr(), payload.len())
    });
    assert_eq!(validated["schema"], "cdr3po.annotation/2");
    assert_eq!(validated, envelope["record"]);

    let oversized = take_json(unsafe {
        cdr3po::wasm::cdr3po_validate_annotation_record_json(std::ptr::null(), 4 * 1024 * 1024)
    });
    assert_eq!(oversized["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(oversized["details"]["resource"], "annotation_json_bytes");

    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn validation_only_custom_reference_rejects_orphan_only_fasta_like_create_custom() {
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);
    let orphan_only = b">IGHV1/OR15-1*01\nACGT\n";
    let validation_error = custom_runtime_validation(orphan_only, 0);
    let create_error = create_custom(orphan_only);

    assert_eq!(validation_error["schema"], "cdr3po.error/1");
    assert_eq!(validation_error["code"], "CONTEXT_BUILD_FAILED");
    assert_eq!(validation_error, create_error);
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);
}

#[test]
fn validate_annotation_record_abi_rejects_u32_overflow_unsafe_negative_and_scope_mismatch() {
    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let record = annotate(handle, QUERY.as_bytes());
    let base_envelope = serde_json::json!({
        "record": record,
        "preparedQueryBinding": prepared_query_binding(QUERY.as_bytes()),
        "runtimeValidation": created["validation"],
        "scope": { "kind": "unspecified" },
    });

    let validate = |envelope: &serde_json::Value| {
        let payload = serde_json::to_vec(envelope).expect("envelope should serialize");
        take_json(unsafe {
            cdr3po::wasm::cdr3po_validate_annotation_record_json(payload.as_ptr(), payload.len())
        })
    };

    let mut overflow_ref = base_envelope.clone();
    overflow_ref["record"]["result"]["vCall"]["referenceStart"] =
        serde_json::json!(4_294_967_296_u64);
    overflow_ref["record"]["result"]["vCall"]["referenceEnd"] =
        serde_json::json!(4_294_967_296_u64);
    let error = validate(&overflow_ref);
    assert_eq!(error["code"], "RESULT_CONTRACT_VIOLATION");
    assert_eq!(error["details"]["path"], "result.vCall.referenceStart");
    assert_eq!(error["details"]["category"], "integer");

    let mut unsafe_negative = base_envelope.clone();
    unsafe_negative["record"]["result"]["queryLength"] =
        serde_json::json!(-9_007_199_254_740_992_i64);
    let error = validate(&unsafe_negative);
    assert_eq!(error["code"], "RESULT_CONTRACT_VIOLATION");
    assert_eq!(error["details"]["path"], "result.queryLength");
    assert_eq!(error["details"]["category"], "integer");

    let profile = cdr3po::compatibility_profile(cdr3po::ProfileId::HumanBcr);
    let human_validation = serde_json::json!({
        "schema": "cdr3po.runtime-validation/3",
        "cdr3poVersion": env!("CARGO_PKG_VERSION"),
        "algorithm": created["validation"]["algorithm"],
        "queryPreparationPolicy": "iupac-query-preparation/1",
        "runtimeLimitPolicy": "runtime-limits/2",
        "compatibilityProfile": {
            "id": "human-bcr",
            "revision": profile.revision,
        },
        "reference": {
            "kind": "pack",
            "packId": profile.reference_pack.id,
            "rawSha256": profile.reference_pack.raw_sha256,
        },
        "trust4Baseline": {
            "version": profile.trust4_baseline.version,
            "commit": profile.trust4_baseline.commit,
        },
        "qualification": {
            "status": "unqualified",
            "evidenceId": null,
            "reason": "PROFILE_NOT_QUALIFIED",
        },
    });
    let mut scope_mismatch = base_envelope;
    scope_mismatch["runtimeValidation"] = human_validation.clone();
    scope_mismatch["record"]["provenance"]["compatibilityProfile"] =
        human_validation["compatibilityProfile"].clone();
    scope_mismatch["record"]["provenance"]["reference"] = human_validation["reference"].clone();
    scope_mismatch["record"]["provenance"]["trust4Baseline"] =
        human_validation["trust4Baseline"].clone();
    scope_mismatch["record"]["provenance"]["qualification"] =
        human_validation["qualification"].clone();
    for invalid_scope in [
        serde_json::json!({ "kind": "known", "organism": "mouse" }),
        serde_json::json!({ "kind": "known", "locus": "TRA" }),
        serde_json::json!({ "kind": "known", "organism": "mouse", "locus": "TRA" }),
    ] {
        scope_mismatch["scope"] = invalid_scope;
        let error = validate(&scope_mismatch);
        assert_eq!(error["code"], "RESULT_CONTRACT_VIOLATION");
        assert_eq!(error["details"]["path"], "binding.scope");
        assert_eq!(error["details"]["category"], "value");
    }

    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn validate_annotation_record_abi_rejects_duplicate_json_keys() {
    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let record = annotate(handle, QUERY.as_bytes());
    let base_envelope = serde_json::json!({
        "record": record,
        "preparedQueryBinding": prepared_query_binding(QUERY.as_bytes()),
        "runtimeValidation": created["validation"],
        "scope": { "kind": "unspecified" },
    });
    let base_json = serde_json::to_string(&base_envelope).expect("envelope should serialize");

    let validate_raw = |raw: &str| {
        take_json(unsafe {
            cdr3po::wasm::cdr3po_validate_annotation_record_json(raw.as_ptr(), raw.len())
        })
    };

    let top_level_duplicate = base_json.replacen(
        "\"scope\":{\"kind\":\"unspecified\"}",
        "\"scope\":{\"kind\":\"unspecified\"},\"scope\":{\"kind\":\"unspecified\"}",
        1,
    );
    assert_ne!(top_level_duplicate, base_json);
    let error = validate_raw(&top_level_duplicate);
    assert_eq!(error["code"], "RESULT_CONTRACT_VIOLATION");
    assert_eq!(error["details"]["path"], "record");
    assert_eq!(error["details"]["category"], "json");

    let nested_duplicate = base_json.replacen(
        "\"engine\":\"trust4-port\"",
        "\"engine\":\"prototype\",\"engine\":\"trust4-port\"",
        1,
    );
    assert_ne!(nested_duplicate, base_json);
    let error = validate_raw(&nested_duplicate);
    assert_eq!(error["code"], "RESULT_CONTRACT_VIOLATION");
    assert_eq!(error["details"]["path"], "record");
    assert_eq!(error["details"]["category"], "json");

    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}

#[test]
fn validate_annotation_record_abi_maps_null_and_invalid_utf8_to_result_contract_violation() {
    let null_input = take_json(unsafe {
        cdr3po::wasm::cdr3po_validate_annotation_record_json(std::ptr::null(), 16)
    });
    assert_eq!(null_input["schema"], "cdr3po.error/1");
    assert_eq!(null_input["code"], "RESULT_CONTRACT_VIOLATION");
    assert_eq!(null_input["operation"], "annotation.annotate");
    assert_eq!(null_input["details"]["path"], "record");
    assert_eq!(null_input["details"]["category"], "utf8");

    let invalid_utf8: [u8; 2] = [0xff, 0xfe];
    let bad_utf8 = take_json(unsafe {
        cdr3po::wasm::cdr3po_validate_annotation_record_json(
            invalid_utf8.as_ptr(),
            invalid_utf8.len(),
        )
    });
    assert_eq!(bad_utf8["schema"], "cdr3po.error/1");
    assert_eq!(bad_utf8["code"], "RESULT_CONTRACT_VIOLATION");
    assert_eq!(bad_utf8["operation"], "annotation.annotate");
    assert_eq!(bad_utf8["details"]["path"], "record");
    assert_eq!(bad_utf8["details"]["category"], "utf8");
}

#[test]
fn validate_annotation_record_abi_rejects_mismatched_junction_sequence() {
    let created = create_custom(REFERENCE);
    let handle = created["handle"].as_u64().expect("runtime handle") as u32;
    let record = annotate(handle, QUERY.as_bytes());
    let mut envelope = serde_json::json!({
        "record": record,
        "preparedQueryBinding": prepared_query_binding(QUERY.as_bytes()),
        "runtimeValidation": created["validation"],
        "scope": { "kind": "unspecified" },
    });

    envelope["record"]["result"]["junction"] = serde_json::json!({
        "sequence": "",
        "aminoAcids": "",
        "productive": true,
        "queryStart": 1,
        "queryEnd": 4,
    });
    let payload = serde_json::to_vec(&envelope).expect("envelope should serialize");
    let error = take_json(unsafe {
        cdr3po::wasm::cdr3po_validate_annotation_record_json(payload.as_ptr(), payload.len())
    });
    assert_eq!(error["code"], "RESULT_CONTRACT_VIOLATION");
    assert_eq!(error["details"]["path"], "result.junction.sequence");
    assert_eq!(error["details"]["category"], "value");

    assert_eq!(cdr3po::wasm::cdr3po_runtime_dispose(handle), 1);
}
