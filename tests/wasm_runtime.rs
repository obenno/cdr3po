use std::ffi::CStr;

const QUERY: &str =
    "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
const REFERENCE: &[u8] = include_bytes!("fixtures/trust4_port_toy.fa");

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

fn annotate(handle: u32, query: &[u8]) -> serde_json::Value {
    take_json(unsafe {
        cdr3po::wasm::cdr3po_runtime_annotate_json(handle, query.as_ptr(), query.len(), 0, 0)
    })
}

#[test]
fn retained_runtime_returns_annotation_2_and_reuses_one_context() {
    assert_eq!(cdr3po::wasm::cdr3po_runtime_live_count(), 0);
    let created = create_custom(REFERENCE);
    assert_eq!(created["schema"], "cdr3po.runtime-handle/1");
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
