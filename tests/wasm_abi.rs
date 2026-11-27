use std::ffi::CStr;

use cdr3po::{AnnotationEngine, AnnotationResult};

#[path = "support/runtime_limit_cases.rs"]
mod runtime_limit_cases;

const QUERY: &str =
    "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
const REFERENCE: &str = include_str!("fixtures/trust4_port_toy.fa");

fn annotate_bounded(query: &[u8], reference: &[u8], engine: &[u8]) -> *mut std::os::raw::c_char {
    unsafe {
        cdr3po::wasm::cdr3po_annotate_json_bounded(
            query.as_ptr(),
            query.len(),
            reference.as_ptr(),
            reference.len(),
            engine.as_ptr(),
            engine.len(),
        )
    }
}

#[test]
fn wasm_abi_returns_the_checked_annotation_contract() {
    let pointer = annotate_bounded(QUERY.as_bytes(), REFERENCE.as_bytes(), b"trust4-port");
    assert!(!pointer.is_null());

    let json = unsafe { CStr::from_ptr(pointer) }
        .to_str()
        .expect("WASM result should be UTF-8")
        .to_string();
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    let result = AnnotationResult::from_json_for_query(&json, QUERY, AnnotationEngine::Trust4Port)
        .expect("WASM ABI result should satisfy the checked contract");
    assert_eq!(
        result.v_call.as_ref().map(|call| call.id.as_str()),
        Some("IGHV-port*01")
    );
}

#[test]
fn wasm_abi_returns_json_errors_for_invalid_inputs() {
    let pointer = unsafe {
        cdr3po::wasm::cdr3po_annotate_json_bounded(
            std::ptr::null(),
            1,
            REFERENCE.as_ptr(),
            REFERENCE.len(),
            b"trust4-port".as_ptr(),
            b"trust4-port".len(),
        )
    };
    assert!(!pointer.is_null());

    let value: serde_json::Value = serde_json::from_str(
        unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("error should be UTF-8"),
    )
    .expect("error should be JSON");
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    assert_eq!(value["schema"], "cdr3po.error/1");
    assert_eq!(value["code"], "QUERY_INVALID");
    assert_eq!(value["operation"], "annotation.annotate");
    assert_eq!(value["details"]["field"], "query");
}

#[test]
fn wasm_abi_ignores_query_whitespace_at_the_public_boundary() {
    let query_with_whitespace = format!("\u{feff}  {}\n{}\t\u{feff}", &QUERY[..40], &QUERY[40..]);
    let pointer = annotate_bounded(
        query_with_whitespace.as_bytes(),
        REFERENCE.as_bytes(),
        b"trust4-port",
    );
    assert!(!pointer.is_null());

    let json = unsafe { CStr::from_ptr(pointer) }
        .to_str()
        .expect("WASM result should be UTF-8")
        .to_string();
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    let result = AnnotationResult::from_json_for_query(&json, QUERY, AnnotationEngine::Trust4Port)
        .expect("WASM ABI should return the canonical query result");
    assert_eq!(result.query_length, QUERY.len());
    assert_eq!(result.airr.sequence, QUERY);
}

#[test]
fn bounded_wasm_abi_applies_the_query_limit_after_whitespace_preparation() {
    let query_with_transport_whitespace = format!("{}{}", " ".repeat(1_025), QUERY);
    let pointer = annotate_bounded(
        query_with_transport_whitespace.as_bytes(),
        REFERENCE.as_bytes(),
        b"trust4-port",
    );
    assert!(!pointer.is_null());

    let json = unsafe { CStr::from_ptr(pointer) }
        .to_str()
        .expect("WASM result should be UTF-8")
        .to_string();
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    let result = AnnotationResult::from_json_for_query(&json, QUERY, AnnotationEngine::Trust4Port)
        .expect("raw whitespace must not consume the prepared query budget");
    assert_eq!(result.query_length, QUERY.len());
    assert_eq!(result.airr.sequence, QUERY);
}

#[test]
fn wasm_abi_rejects_a_query_empty_after_public_normalization() {
    let pointer = annotate_bounded(
        "\u{feff} \n\t".as_bytes(),
        REFERENCE.as_bytes(),
        b"trust4-port",
    );
    assert!(!pointer.is_null());

    let value: serde_json::Value = serde_json::from_str(
        unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("error should be UTF-8"),
    )
    .expect("error should be JSON");
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    assert_eq!(value["schema"], "cdr3po.error/1");
    assert_eq!(value["code"], "QUERY_REQUIRED");
    assert_eq!(value["operation"], "annotation.annotate");
}

#[test]
fn bounded_wasm_abi_enforces_the_query_limit_without_nul_scanning() {
    let query = vec![b'A'; cdr3po::runtime_limits_v1().query_bytes + 1];
    let pointer = annotate_bounded(&query, REFERENCE.as_bytes(), b"trust4-port");
    let value: serde_json::Value = serde_json::from_str(
        unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("error should be UTF-8"),
    )
    .expect("error should be JSON");
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    assert_eq!(value["schema"], "cdr3po.error/1");
    assert_eq!(value["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(value["details"]["resource"], "query_bytes");
    assert_eq!(value["details"]["actual"], query.len());
    assert_eq!(
        value["details"]["limit"],
        cdr3po::runtime_limits_v1().query_bytes
    );
}

#[test]
fn bounded_wasm_abi_enforces_the_reference_limit_without_nul_scanning() {
    let reference = vec![b'X'; cdr3po::runtime_limits_v1().decompressed_reference_bytes + 1];
    let pointer = annotate_bounded(QUERY.as_bytes(), &reference, b"trust4-port");
    let value: serde_json::Value = serde_json::from_str(
        unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("error should be UTF-8"),
    )
    .expect("error should be JSON");
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    assert_eq!(value["schema"], "cdr3po.error/1");
    assert_eq!(value["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(value["operation"], "reference.load");
    assert_eq!(value["details"]["resource"], "decompressed_reference_bytes");
    assert_eq!(value["details"]["actual"], reference.len());
    assert_eq!(
        value["details"]["limit"],
        cdr3po::runtime_limits_v1().decompressed_reference_bytes
    );
}

#[test]
fn bounded_wasm_abi_rejects_declared_oversized_lengths_before_dereference() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let query_transport = runtime_limit_cases::case(&fixture, "query-transport-bytes-over-limit");
    let just_over = cdr3po::runtime_limits_v1().query_transport_bytes + 1;
    let pointer = unsafe {
        cdr3po::wasm::cdr3po_annotate_json_bounded(
            std::ptr::null(),
            just_over,
            REFERENCE.as_ptr(),
            REFERENCE.len(),
            b"trust4-port".as_ptr(),
            b"trust4-port".len(),
        )
    };
    let value: serde_json::Value = serde_json::from_str(
        unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("error should be UTF-8"),
    )
    .expect("error should be JSON");
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };
    assert_eq!(value["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(value["details"]["resource"], "query_transport_bytes");
    assert_eq!(value["details"]["actual"], just_over);
    assert_eq!(
        value["details"]["limit"],
        cdr3po::runtime_limits_v1().query_transport_bytes
    );

    let pointer = unsafe {
        cdr3po::wasm::cdr3po_annotate_json_bounded(
            std::ptr::null(),
            runtime_limit_cases::declared_length(query_transport),
            REFERENCE.as_ptr(),
            REFERENCE.len(),
            b"trust4-port".as_ptr(),
            b"trust4-port".len(),
        )
    };
    let value: serde_json::Value = serde_json::from_str(
        unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("error should be UTF-8"),
    )
    .expect("error should be JSON");
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    assert_eq!(value["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(value["operation"], "annotation.annotate");
    assert_eq!(value, runtime_limit_cases::expected_error(query_transport));

    let pointer = unsafe {
        cdr3po::wasm::cdr3po_annotate_json_bounded(
            QUERY.as_ptr(),
            QUERY.len(),
            std::ptr::null(),
            cdr3po::runtime_limits_v1().decompressed_reference_bytes + 1,
            b"trust4-port".as_ptr(),
            b"trust4-port".len(),
        )
    };
    let value: serde_json::Value = serde_json::from_str(
        unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("error should be UTF-8"),
    )
    .expect("error should be JSON");
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    assert_eq!(value["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(value["operation"], "reference.load");
    assert_eq!(value["details"]["resource"], "decompressed_reference_bytes");

    let pointer = unsafe {
        cdr3po::wasm::cdr3po_annotate_json_bounded(
            QUERY.as_ptr(),
            QUERY.len(),
            REFERENCE.as_ptr(),
            REFERENCE.len(),
            std::ptr::null(),
            cdr3po::AnnotationEngine::TRUST4_PORT_NAME.len() + 1,
        )
    };
    let value: serde_json::Value = serde_json::from_str(
        unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("error should be UTF-8"),
    )
    .expect("error should be JSON");
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    assert_eq!(value["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(value["operation"], "annotation.annotate");
    assert_eq!(value["details"]["resource"], "engine_bytes");
}

#[test]
fn bounded_wasm_abi_accepts_the_exact_raw_query_transport_boundary() {
    let limits = cdr3po::runtime_limits_v1();
    let mut query = vec![b' '; limits.query_transport_bytes - QUERY.len()];
    query.extend_from_slice(QUERY.as_bytes());
    assert_eq!(query.len(), limits.query_transport_bytes);

    let pointer = annotate_bounded(&query, REFERENCE.as_bytes(), b"trust4-port");
    let json = unsafe { CStr::from_ptr(pointer) }
        .to_str()
        .expect("result should be UTF-8")
        .to_string();
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    let result = AnnotationResult::from_json_for_query(&json, QUERY, AnnotationEngine::Trust4Port)
        .expect("exact raw transport boundary should annotate");
    assert_eq!(result.airr.sequence, QUERY);
}

#[test]
fn bounded_wasm_abi_uses_the_generated_runtime_limit_fixture() {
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
        let pointer = annotate_bounded(QUERY.as_bytes(), &reference, b"trust4-port");
        let value: serde_json::Value = serde_json::from_str(
            unsafe { CStr::from_ptr(pointer) }
                .to_str()
                .expect("error should be UTF-8"),
        )
        .expect("error should be JSON");
        unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };
        assert_eq!(value, runtime_limit_cases::expected_error(case), "{id}");
    }

    let query = runtime_limit_cases::case(&fixture, "query-bytes-over-limit");
    let query_bytes = runtime_limit_cases::materialize(query);
    let pointer = annotate_bounded(&query_bytes, REFERENCE.as_bytes(), b"trust4-port");
    let value: serde_json::Value = serde_json::from_str(
        unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("error should be UTF-8"),
    )
    .expect("error should be JSON");
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };
    assert_eq!(value, runtime_limit_cases::expected_error(query));
}

#[test]
fn wasm_allocator_round_trips_owned_memory() {
    let length = 32;
    let pointer = cdr3po::wasm::cdr3po_alloc(length);
    assert!(!pointer.is_null());

    unsafe {
        std::ptr::write_bytes(pointer, b'A', length);
    }
    unsafe { cdr3po::wasm::cdr3po_dealloc(pointer, length) };
}

#[test]
fn wasm_allocator_rejects_zero_length_allocations() {
    assert!(cdr3po::wasm::cdr3po_alloc(0).is_null());
}

#[test]
fn wasm_abi_repeated_calls_match_the_retained_runtime_result() {
    let call = |sequence: &str| {
        let pointer = annotate_bounded(sequence.as_bytes(), REFERENCE.as_bytes(), b"trust4-port");
        assert!(!pointer.is_null());
        let json = unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("WASM result should be UTF-8")
            .to_string();
        unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };
        json
    };

    let first = call(QUERY);
    let _unrelated = call("ATGC");
    let repeated = call(QUERY);
    let runtime = cdr3po::AnnotationRuntime::load(cdr3po::RuntimeConfig {
        reference: cdr3po::ReferenceInput::custom(
            REFERENCE.as_bytes(),
            cdr3po::ReferenceEncoding::Fasta,
        ),
        profile: cdr3po::ProfileSelection::Custom,
        limits: cdr3po::RuntimeLimitPolicyId::RuntimeLimitsV1,
    })
    .expect("reference should load");
    let expected = runtime
        .annotate(cdr3po::AnnotationRequest {
            sequence: QUERY,
            scope: cdr3po::QueryScopeEvidence::Unspecified,
        })
        .expect("query should annotate")
        .result()
        .to_json()
        .expect("result should serialize");

    assert_eq!(repeated, first);
    assert_eq!(first, expected);
}
