use std::alloc::{alloc, dealloc, Layout};
use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use crate::{
    AnnotationEngine, AnnotationRequest, AnnotationRuntime, ProfileSelection, QueryScopeEvidence,
    ReferenceEncoding, ReferenceInput, RuntimeConfig, RuntimeLimitPolicyId,
};

#[no_mangle]
/// Allocates `length` bytes for a foreign caller.
///
/// `length` must be greater than zero. The returned pointer must be released
/// exactly once with [`cdr3po_dealloc`] and the same `length`.
pub extern "C" fn cdr3po_alloc(length: usize) -> *mut u8 {
    if length == 0 {
        return std::ptr::null_mut();
    }

    let Ok(layout) = Layout::array::<u8>(length) else {
        return std::ptr::null_mut();
    };

    unsafe { alloc(layout) }
}

#[no_mangle]
/// Releases a buffer returned by [`cdr3po_alloc`].
///
/// # Safety
///
/// `pointer` must be a live pointer returned by [`cdr3po_alloc`] for exactly
/// `length` bytes, and it must not have been released previously.
pub unsafe extern "C" fn cdr3po_dealloc(pointer: *mut u8, length: usize) {
    if pointer.is_null() || length == 0 {
        return;
    }

    if let Ok(layout) = Layout::array::<u8>(length) {
        dealloc(pointer, layout);
    }
}

#[no_mangle]
/// Annotates a query and returns an owned, NUL-terminated JSON string.
///
/// # Safety
///
/// Every non-null argument must point to a valid NUL-terminated byte string
/// for the duration of the call. The returned pointer must be released exactly
/// once with [`cdr3po_free_string`].
pub unsafe extern "C" fn cdr3po_annotate_json(
    query: *const c_char,
    reference_fasta: *const c_char,
    engine: *const c_char,
) -> *mut c_char {
    match annotate_json_from_raw(query, reference_fasta, engine) {
        Ok(json) => into_raw_c_string(json),
        Err(error) => into_raw_c_string(error_json(&error)),
    }
}

#[no_mangle]
/// Releases a string returned by [`cdr3po_annotate_json`].
///
/// # Safety
///
/// `value` must be a live pointer returned by [`cdr3po_annotate_json`] and it
/// must not have been released previously.
pub unsafe extern "C" fn cdr3po_free_string(value: *mut c_char) {
    if value.is_null() {
        return;
    }

    drop(CString::from_raw(value));
}

fn annotate_json_from_raw(
    query: *const c_char,
    reference_fasta: *const c_char,
    engine: *const c_char,
) -> Result<String, String> {
    let query = unsafe { read_c_string(query, "query")? };
    let reference_fasta = unsafe { read_c_string(reference_fasta, "reference FASTA")? };
    let engine = unsafe { read_c_string(engine, "annotation engine")? };
    let _engine = AnnotationEngine::parse(&engine).map_err(|error| error.to_string())?;
    let runtime = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(reference_fasta.as_bytes(), ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
    })
    .map_err(|error| error.to_string())?;
    runtime
        .annotate(AnnotationRequest {
            sequence: &query,
            scope: QueryScopeEvidence::Unspecified,
        })
        .map_err(|error| error.to_string())?
        .result()
        .to_json()
        .map_err(|error| error.to_string())
}

unsafe fn read_c_string(value: *const c_char, name: &str) -> Result<String, String> {
    if value.is_null() {
        return Err(format!("missing {name}"));
    }

    let value = CStr::from_ptr(value);

    value
        .to_str()
        .map(str::to_owned)
        .map_err(|error| format!("invalid UTF-8 in {name}: {error}"))
}

fn into_raw_c_string(value: String) -> *mut c_char {
    let sanitized = value.replace('\0', "\\u0000");
    CString::new(sanitized)
        .expect("interior nulls are sanitized")
        .into_raw()
}

fn error_json(message: &str) -> String {
    format!(
        "{{\n  \"error\": {}\n}}\n",
        serde_json::to_string(message).expect("strings are always serializable")
    )
}
