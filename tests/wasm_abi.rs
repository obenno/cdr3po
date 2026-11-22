use std::ffi::{CStr, CString};

use cdr3po::{AnnotationEngine, AnnotationResult};

const QUERY: &str =
    "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
const REFERENCE: &str = include_str!("fixtures/trust4_port_toy.fa");

#[test]
fn wasm_abi_returns_the_checked_annotation_contract() {
    let query = CString::new(QUERY).expect("query should not contain NUL");
    let reference = CString::new(REFERENCE).expect("reference should not contain NUL");
    let engine = CString::new("trust4-port").expect("engine should not contain NUL");

    let pointer = unsafe {
        cdr3po::wasm::cdr3po_annotate_json(query.as_ptr(), reference.as_ptr(), engine.as_ptr())
    };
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
    let reference = CString::new(REFERENCE).expect("reference should not contain NUL");
    let engine = CString::new("trust4-port").expect("engine should not contain NUL");

    let pointer = unsafe {
        cdr3po::wasm::cdr3po_annotate_json(std::ptr::null(), reference.as_ptr(), engine.as_ptr())
    };
    assert!(!pointer.is_null());

    let value: serde_json::Value = serde_json::from_str(
        unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("error should be UTF-8"),
    )
    .expect("error should be JSON");
    unsafe { cdr3po::wasm::cdr3po_free_string(pointer) };

    assert_eq!(value["error"], "missing query");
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
