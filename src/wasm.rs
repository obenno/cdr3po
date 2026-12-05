use std::alloc::{alloc, dealloc, Layout};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use crate::runtime::{
    checked, custom_reference_raw_sha256, prepare_query_binding, validate_annotation_record_json,
    validation_contract_json_for_config, RuntimeValidationContract, QUERY_TRANSPORT_BYTES_LIMIT,
};
use crate::{
    compatibility_profiles, runtime_limits_v1, AnnotationEngine, AnnotationRequest,
    AnnotationRuntime, Cdr3poError, Cdr3poOperation, CompatibilityProfileDescriptor, Organism,
    ProfileId, ProfileSelection, QueryScopeEvidence, ReceptorLocus, ReferenceEncoding,
    ReferenceInput, ReferencePackManifestEntry, RuntimeConfig, RuntimeLimitPolicy,
    RuntimeLimitPolicyId, COMPARED_FIELDS, IUPAC_QUERY_PREPARATION_POLICY_ID,
    RUNTIME_LIMIT_POLICY_ID, STRICT_CUSTOM_FASTA_POLICY_ID,
};

thread_local! {
    static RUNTIMES: RefCell<RuntimeRegistry> = RefCell::new(RuntimeRegistry::default());
    static LAST_BINDINGS: RefCell<AnnotationBindings> = const {
        RefCell::new(AnnotationBindings { result: None, query: None })
    };
}

#[derive(Default)]
struct AnnotationBindings {
    result: Option<String>,
    query: Option<String>,
}

fn clear_annotation_bindings() {
    LAST_BINDINGS.with(|bindings| *bindings.borrow_mut() = AnnotationBindings::default());
}

struct RuntimeRegistry {
    next_handle: u32,
    runtimes: HashMap<u32, AnnotationRuntime>,
}

impl Default for RuntimeRegistry {
    fn default() -> Self {
        Self {
            next_handle: 0,
            runtimes: HashMap::new(),
        }
    }
}

impl RuntimeRegistry {
    #[cfg(test)]
    fn insert(&mut self, runtime: AnnotationRuntime) -> Result<u32, Cdr3poError> {
        let handle = self.prepare_insert()?;
        self.commit_insert(handle, runtime);
        Ok(handle)
    }

    fn prepare_insert(&mut self) -> Result<u32, Cdr3poError> {
        let handle = self
            .next_handle
            .checked_add(1)
            .ok_or_else(Cdr3poError::runtime_terminated)?;
        checked::try_hash_map_reserve(
            &mut self.runtimes,
            1,
            "retained_runtime_registry_bytes",
            Cdr3poOperation::RuntimeLifecycle,
        )?;
        Ok(handle)
    }

    fn commit_insert(&mut self, handle: u32, runtime: AnnotationRuntime) {
        debug_assert_eq!(Some(handle), self.next_handle.checked_add(1));
        self.runtimes.insert(handle, runtime);
        self.next_handle = handle;
    }

    fn get(&self, handle: u32) -> Option<&AnnotationRuntime> {
        self.runtimes.get(&handle)
    }

    fn dispose(&mut self, handle: u32) -> bool {
        self.runtimes.remove(&handle).is_some()
    }

    fn live_count(&self) -> u32 {
        u32::try_from(self.runtimes.len()).unwrap_or(u32::MAX)
    }

    fn dispose_all(&mut self) -> u32 {
        let count = self.live_count();
        self.runtimes.clear();
        count
    }
}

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
/// Annotates one query through the bounded one-shot compatibility interface.
///
/// Every input is length-bearing. The returned JSON string must be released
/// exactly once with [`cdr3po_free_string`].
///
/// # Safety
///
/// Each nonempty input must point to its declared readable byte length for the
/// duration of the call.
pub unsafe extern "C" fn cdr3po_annotate_json_bounded(
    query: *const u8,
    query_length: usize,
    reference_fasta: *const u8,
    reference_fasta_length: usize,
    engine: *const u8,
    engine_length: usize,
) -> *mut c_char {
    owned_json(annotate_json_from_bounded_raw(
        query,
        query_length,
        reference_fasta,
        reference_fasta_length,
        engine,
        engine_length,
    ))
}

#[no_mangle]
#[deprecated(
    since = "0.1.0",
    note = "unsafe unbounded compatibility export; use cdr3po_annotate_json_bounded"
)]
/// Annotates a query through the legacy NUL-terminated compatibility export.
///
/// This export cannot prove input bounds before scanning foreign memory. New
/// callers must use [`cdr3po_annotate_json_bounded`].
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
/// Releases a string returned by any owned-string-producing cdr3po export.
///
/// # Safety
///
/// `value` must be a live pointer returned by
/// [`cdr3po_annotate_json_bounded`], [`cdr3po_annotate_json`],
/// [`cdr3po_runtime_create_custom`], [`cdr3po_runtime_create_verified`],
/// [`cdr3po_runtime_validation_custom_json`],
/// [`cdr3po_runtime_validation_verified_json`],
/// [`cdr3po_prepare_query_binding_json`],
/// [`cdr3po_prepare_scoped_query_binding_json`],
/// [`cdr3po_custom_reference_binding_json`],
/// [`cdr3po_validate_annotation_record_json`],
/// [`cdr3po_runtime_annotate_json`], [`cdr3po_runtime_annotate_bound_json`],
/// [`cdr3po_runtime_take_result_binding_json`], or
/// [`cdr3po_package_metadata_json`], and it must not have been released
/// previously.
pub unsafe extern "C" fn cdr3po_free_string(value: *mut c_char) {
    if value.is_null() {
        return;
    }

    drop(CString::from_raw(value));
}

#[no_mangle]
/// Creates one retained custom-reference runtime and returns an owned JSON envelope.
///
/// `encoding` is `0` for FASTA and `1` for gzip. The returned string must be
/// released exactly once with [`cdr3po_free_string`].
///
/// # Safety
///
/// `reference` must point to `reference_length` readable bytes for the duration
/// of the call. Ordinary consumers use the high-level JavaScript adapter rather
/// than this transport interface.
pub unsafe extern "C" fn cdr3po_runtime_create_custom(
    reference: *const u8,
    reference_length: usize,
    encoding: u32,
) -> *mut c_char {
    let runtime = (|| {
        let encoding = parse_reference_encoding(encoding)?;
        let (resource, limit) = match encoding {
            ReferenceEncoding::Fasta => (
                "decompressed_reference_bytes",
                runtime_limits_v1().decompressed_reference_bytes,
            ),
            ReferenceEncoding::Gzip => (
                "compressed_reference_bytes",
                runtime_limits_v1().compressed_reference_bytes,
            ),
        };
        enforce_transport_limit(
            resource,
            reference_length,
            limit,
            Cdr3poOperation::ReferenceLoad,
        )?;
        let reference = read_bytes(reference, reference_length, "reference")?;
        AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference, encoding),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
        })
    })();
    create_runtime_json(runtime)
}

#[no_mangle]
/// Creates one retained verified-pack runtime and returns an owned JSON envelope.
///
/// `profile` is `1` for Human BCR and `2` for Mouse BCR. `manifest_entry`
/// contains one UTF-8 `cdr3po.reference-manifest/1` pack entry projection.
///
/// # Safety
///
/// Both pointers must address their declared readable byte lengths for the
/// duration of the call.
pub unsafe extern "C" fn cdr3po_runtime_create_verified(
    compressed_reference: *const u8,
    compressed_reference_length: usize,
    manifest_entry: *const u8,
    manifest_entry_length: usize,
    profile: u32,
) -> *mut c_char {
    let runtime = (|| {
        enforce_transport_limit(
            "compressed_reference_bytes",
            compressed_reference_length,
            runtime_limits_v1().compressed_reference_bytes,
            Cdr3poOperation::ReferenceLoad,
        )?;
        enforce_transport_limit(
            "reference_manifest_bytes",
            manifest_entry_length,
            runtime_limits_v1().reference_manifest_bytes,
            Cdr3poOperation::ReferenceLoad,
        )?;
        let compressed_reference = read_bytes(
            compressed_reference,
            compressed_reference_length,
            "compressed reference",
        )?;
        let manifest_entry = read_utf8_bytes(
            manifest_entry,
            manifest_entry_length,
            "manifest entry",
            Cdr3poError::reference_manifest_invalid,
        )?;
        let profile = parse_profile(profile)?;
        let manifest_entry = ReferencePackManifestEntry::from_json(manifest_entry)?;
        AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::verified_pack(compressed_reference, &manifest_entry),
            profile: ProfileSelection::BuiltIn(profile),
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
        })
    })();
    create_runtime_json(runtime)
}

#[no_mangle]
#[doc(hidden)]
/// Validates one custom reference and returns the Rust-owned runtime identity
/// without constructing or retaining an annotation context.
///
/// # Safety
///
/// `reference` must point to `reference_length` readable bytes for the duration
/// of the call. The returned string must be freed exactly once.
pub unsafe extern "C" fn cdr3po_runtime_validation_custom_json(
    reference: *const u8,
    reference_length: usize,
    encoding: u32,
) -> *mut c_char {
    let result = (|| {
        let encoding = parse_reference_encoding(encoding)?;
        let (resource, limit) = match encoding {
            ReferenceEncoding::Fasta => (
                "decompressed_reference_bytes",
                runtime_limits_v1().decompressed_reference_bytes,
            ),
            ReferenceEncoding::Gzip => (
                "compressed_reference_bytes",
                runtime_limits_v1().compressed_reference_bytes,
            ),
        };
        enforce_transport_limit(
            resource,
            reference_length,
            limit,
            Cdr3poOperation::ReferenceLoad,
        )?;
        let reference = read_bytes(reference, reference_length, "reference")?;
        validation_contract_json_for_config(RuntimeConfig {
            reference: ReferenceInput::custom(reference, encoding),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
        })
    })();
    owned_json(result)
}

#[no_mangle]
#[doc(hidden)]
/// Validates one verified Reference Pack and returns the Rust-owned runtime
/// identity without constructing or retaining an annotation context.
///
/// # Safety
///
/// Both pointers must address their declared readable byte lengths for the
/// duration of the call. The returned string must be freed exactly once.
pub unsafe extern "C" fn cdr3po_runtime_validation_verified_json(
    compressed_reference: *const u8,
    compressed_reference_length: usize,
    manifest_entry: *const u8,
    manifest_entry_length: usize,
    profile: u32,
) -> *mut c_char {
    let result = (|| {
        enforce_transport_limit(
            "compressed_reference_bytes",
            compressed_reference_length,
            runtime_limits_v1().compressed_reference_bytes,
            Cdr3poOperation::ReferenceLoad,
        )?;
        enforce_transport_limit(
            "reference_manifest_bytes",
            manifest_entry_length,
            runtime_limits_v1().reference_manifest_bytes,
            Cdr3poOperation::ReferenceLoad,
        )?;
        let compressed_reference = read_bytes(
            compressed_reference,
            compressed_reference_length,
            "compressed reference",
        )?;
        let manifest_entry = read_utf8_bytes(
            manifest_entry,
            manifest_entry_length,
            "manifest entry",
            Cdr3poError::reference_manifest_invalid,
        )?;
        let profile = parse_profile(profile)?;
        let manifest_entry = ReferencePackManifestEntry::from_json(manifest_entry)?;
        validation_contract_json_for_config(RuntimeConfig {
            reference: ReferenceInput::verified_pack(compressed_reference, &manifest_entry),
            profile: ProfileSelection::BuiltIn(profile),
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
        })
    })();
    owned_json(result)
}

#[no_mangle]
#[doc(hidden)]
/// Returns the Rust-owned prepared-query length and digest for one raw query.
///
/// # Safety
///
/// `query` must point to `query_length` readable bytes for the duration of the
/// call. The returned string must be freed exactly once.
pub unsafe extern "C" fn cdr3po_prepare_query_binding_json(
    query: *const u8,
    query_length: usize,
) -> *mut c_char {
    cdr3po_prepare_scoped_query_binding_json(query, query_length, 0, 0, 0)
}

#[no_mangle]
#[doc(hidden)]
/// Returns an independent validation-only attestation after checking the
/// selected profile's scope, without creating an annotation runtime.
/// Profile zero means a custom reference; other wire values are built-in profiles.
///
/// # Safety
///
/// `query` must point to `query_length` readable bytes. Free the returned string once.
pub unsafe extern "C" fn cdr3po_prepare_scoped_query_binding_json(
    query: *const u8,
    query_length: usize,
    profile: u32,
    organism: u32,
    locus: u32,
) -> *mut c_char {
    let result = (|| {
        enforce_query_transport_limit(query_length)?;
        let query = read_utf8_bytes(query, query_length, "query", Cdr3poError::query_invalid)?;
        let scope = parse_scope(organism, locus)?;
        let profile = if profile == 0 {
            ProfileSelection::Custom
        } else {
            ProfileSelection::BuiltIn(parse_profile(profile)?)
        };
        let binding = prepare_query_binding(
            crate::QueryPreparationPolicyId::IupacQueryPreparationV1,
            RuntimeLimitPolicyId::RuntimeLimitsV1,
            profile,
            AnnotationRequest {
                sequence: query,
                scope,
            },
        )?;
        binding.to_json()
    })();
    owned_json(result)
}

#[no_mangle]
#[doc(hidden)]
/// Returns the raw-reference digest produced by Rust-owned custom decoding.
///
/// # Safety
///
/// `reference` must point to `reference_length` readable bytes for the duration
/// of the call. The returned string must be freed exactly once.
pub unsafe extern "C" fn cdr3po_custom_reference_binding_json(
    reference: *const u8,
    reference_length: usize,
    encoding: u32,
) -> *mut c_char {
    let result = (|| {
        let encoding = parse_reference_encoding(encoding)?;
        let (resource, limit) = match encoding {
            ReferenceEncoding::Fasta => (
                "decompressed_reference_bytes",
                runtime_limits_v1().decompressed_reference_bytes,
            ),
            ReferenceEncoding::Gzip => (
                "compressed_reference_bytes",
                runtime_limits_v1().compressed_reference_bytes,
            ),
        };
        enforce_transport_limit(
            resource,
            reference_length,
            limit,
            Cdr3poOperation::ReferenceLoad,
        )?;
        let reference = read_bytes(reference, reference_length, "reference")?;
        let raw_sha256 = custom_reference_raw_sha256(
            reference,
            encoding,
            RuntimeLimitPolicyId::RuntimeLimitsV1,
        )?;
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct CustomReferenceBinding<'a> {
            schema: &'static str,
            raw_sha256: &'a str,
        }
        checked::try_serialize_pretty(
            &CustomReferenceBinding {
                schema: "cdr3po.custom-reference-binding/1",
                raw_sha256: &raw_sha256,
            },
            160,
            "wasm_output_bytes",
            Cdr3poOperation::ReferenceLoad,
        )
    })();
    owned_json(result)
}

const fn annotation_validation_transport_limit() -> usize {
    let limits = runtime_limits_v1();
    // Worst-case valid `AnnotationRecordValidationInput` under `RUNTIME_LIMITS_V1`:
    // - Deduplicated/tied call IDs across `result.{v,d,j,c}_call.id` and `result.airr.{v,d,j,c}_call`:
    //   all FASTA headers combined cannot exceed `decompressed_reference_bytes`, emitted at most
    //   twice and expanded at most 2x by JSON string escaping (`4 * decompressed_reference_bytes`).
    // - `sequenceAlignment`, `germlineAlignment`, and CIGARs across up to 4 segments:
    //   bounded by `4 * query_bytes + 16 * reference_record_bases`.
    // - Query/junction/CDR strings, provenance, bindings, runtime validation, and JSON framing:
    //   bounded by `query_transport_bytes + 32 * 1024`.
    4 * limits.decompressed_reference_bytes
        + 16 * limits.reference_record_bases
        + 4 * limits.query_bytes
        + limits.query_transport_bytes
        + 32 * 1024
}

#[no_mangle]
#[doc(hidden)]
/// Revalidates an untrusted Annotation Record through the Rust-owned contract.
///
/// # Safety
///
/// `input` must point to `input_length` readable UTF-8 bytes for the duration of
/// the call. The returned string must be freed exactly once.
pub unsafe extern "C" fn cdr3po_validate_annotation_record_json(
    input: *const u8,
    input_length: usize,
) -> *mut c_char {
    let result = (|| {
        enforce_transport_limit(
            "annotation_json_bytes",
            input_length,
            annotation_validation_transport_limit(),
            Cdr3poOperation::Annotation,
        )?;
        let input = read_utf8_bytes(
            input,
            input_length,
            "annotation record",
            Cdr3poError::query_invalid,
        )?;
        validate_annotation_record_json(input)?.to_json()
    })();
    owned_json(result)
}

#[no_mangle]
/// Annotates one query through a retained runtime and returns annotation/2 or error/1 JSON.
///
/// `organism` and `locus` are both zero for unspecified scope. Known scope uses
/// organism `1` (human) or `2` (mouse) and locus `1` through `7` for
/// IGH/IGK/IGL/TRA/TRB/TRD/TRG.
///
/// # Safety
///
/// `query` must point to `query_length` readable bytes for the duration of the
/// call. The returned string must be freed exactly once.
pub unsafe extern "C" fn cdr3po_runtime_annotate_json(
    handle: u32,
    query: *const u8,
    query_length: usize,
    organism: u32,
    locus: u32,
) -> *mut c_char {
    clear_annotation_bindings();
    let result = (|| {
        enforce_query_transport_limit(query_length)?;
        let query = read_utf8_bytes(query, query_length, "query", Cdr3poError::query_invalid)?;
        let scope = parse_scope(organism, locus)?;
        RUNTIMES.with(|runtimes| {
            let runtimes = runtimes.borrow();
            let runtime = runtimes
                .get(handle)
                .ok_or_else(Cdr3poError::runtime_terminated)?;
            runtime
                .annotate(AnnotationRequest {
                    sequence: query,
                    scope,
                })
                .and_then(|record| record.to_json())
        })
    })();

    owned_json(result)
}

#[no_mangle]
#[doc(hidden)]
/// Annotates once and returns a private record-plus-binding transport envelope.
///
/// Ordinary consumers use the high-level JavaScript adapter. The envelope keeps
/// request preparation in Rust while letting the adapter validate every public
/// Annotation Record field before returning it.
///
/// # Safety
///
/// `query` must point to `query_length` readable bytes for the duration of the
/// call. The returned string must be freed exactly once.
pub unsafe extern "C" fn cdr3po_runtime_annotate_bound_json(
    handle: u32,
    query: *const u8,
    query_length: usize,
    organism: u32,
    locus: u32,
) -> *mut c_char {
    clear_annotation_bindings();
    let result = (|| {
        enforce_query_transport_limit(query_length)?;
        let query = read_utf8_bytes(query, query_length, "query", Cdr3poError::query_invalid)?;
        let scope = parse_scope(organism, locus)?;
        RUNTIMES.with(|runtimes| {
            let runtimes = runtimes.borrow();
            let runtime = runtimes
                .get(handle)
                .ok_or_else(Cdr3poError::runtime_terminated)?;
            let bound = runtime.annotate_bound(AnnotationRequest {
                sequence: query,
                scope,
            })?;
            let bindings = AnnotationBindings {
                result: Some(bound.binding_json()?),
                query: Some(bound.binding.query.to_json()?),
            };
            let output = bound.to_json()?;
            let pointer = into_raw_c_string(output);
            if pointer.is_null() {
                return Err(Cdr3poError::runtime_terminated());
            }
            Ok((pointer, bindings))
        })
    })();
    match result {
        Ok((pointer, bindings)) => {
            LAST_BINDINGS.with(|slot| *slot.borrow_mut() = bindings);
            pointer
        }
        Err(error) => owned_json(Err(error)),
    }
}

#[no_mangle]
#[doc(hidden)]
/// Takes the binding independently retained by the immediately preceding
/// successful [`cdr3po_runtime_annotate_bound_json`] call on this thread.
///
/// The returned string must be freed exactly once. A null pointer means no
/// binding is pending.
pub extern "C" fn cdr3po_runtime_take_result_binding_json() -> *mut c_char {
    LAST_BINDINGS.with(|bindings| {
        bindings
            .borrow_mut()
            .result
            .take()
            .map(into_raw_c_string)
            .unwrap_or(std::ptr::null_mut())
    })
}

#[no_mangle]
#[doc(hidden)]
/// Takes the attestation for the same prepared query used by the immediately
/// preceding successful bound annotation call. Free the returned string once.
pub extern "C" fn cdr3po_runtime_take_query_binding_json() -> *mut c_char {
    LAST_BINDINGS.with(|bindings| {
        bindings
            .borrow_mut()
            .query
            .take()
            .map(into_raw_c_string)
            .unwrap_or(std::ptr::null_mut())
    })
}

#[no_mangle]
/// Drops a retained runtime. Returns `1` when a live handle was dropped and `0`
/// when the handle was already absent.
pub extern "C" fn cdr3po_runtime_dispose(handle: u32) -> u32 {
    clear_annotation_bindings();
    u32::from(RUNTIMES.with(|runtimes| runtimes.borrow_mut().dispose(handle)))
}

#[no_mangle]
#[doc(hidden)]
pub extern "C" fn cdr3po_runtime_dispose_all() -> u32 {
    clear_annotation_bindings();
    RUNTIMES.with(|runtimes| runtimes.borrow_mut().dispose_all())
}

#[no_mangle]
#[doc(hidden)]
pub extern "C" fn cdr3po_runtime_live_count() -> u32 {
    RUNTIMES.with(|runtimes| runtimes.borrow().live_count())
}

#[no_mangle]
#[doc(hidden)]
pub extern "C" fn cdr3po_package_metadata_json() -> *mut c_char {
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct PackageMetadataPolicies {
        query_preparation: &'static str,
        runtime_limits: &'static str,
        strict_custom_fasta: &'static str,
    }

    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct PackageMetadata {
        package_name: &'static str,
        version: &'static str,
        research_only: bool,
        license: &'static str,
        publication_status: &'static str,
        use_limitation: &'static str,
        compatibility_profiles: &'static [CompatibilityProfileDescriptor],
        runtime_limits: &'static RuntimeLimitPolicy,
        compared_fields: &'static [&'static str],
        policies: PackageMetadataPolicies,
    }

    let metadata = PackageMetadata {
        package_name: "@obenno/cdr3po",
        version: env!("CARGO_PKG_VERSION"),
        research_only: true,
        license: "SEE LICENSE IN LICENSES.md",
        publication_status: "PUBLICATION_BLOCKED_PENDING_QUALIFICATION",
        use_limitation: "not-validated-for-clinical-diagnosis-or-treatment",
        compatibility_profiles: compatibility_profiles(),
        runtime_limits: runtime_limits_v1(),
        compared_fields: &COMPARED_FIELDS,
        policies: PackageMetadataPolicies {
            query_preparation: IUPAC_QUERY_PREPARATION_POLICY_ID,
            runtime_limits: RUNTIME_LIMIT_POLICY_ID,
            strict_custom_fasta: STRICT_CUSTOM_FASTA_POLICY_ID,
        },
    };
    checked::try_serialize_pretty(
        &metadata,
        4_096,
        "wasm_output_bytes",
        Cdr3poOperation::RuntimeLifecycle,
    )
    .map(into_raw_c_string)
    .unwrap_or(std::ptr::null_mut())
}

fn annotate_json_from_bounded_raw(
    query: *const u8,
    query_length: usize,
    reference_fasta: *const u8,
    reference_fasta_length: usize,
    engine: *const u8,
    engine_length: usize,
) -> Result<String, Cdr3poError> {
    enforce_query_transport_limit(query_length)?;
    enforce_transport_limit(
        "decompressed_reference_bytes",
        reference_fasta_length,
        runtime_limits_v1().decompressed_reference_bytes,
        Cdr3poOperation::ReferenceLoad,
    )?;
    enforce_transport_limit(
        "engine_bytes",
        engine_length,
        AnnotationEngine::TRUST4_PORT_NAME.len(),
        Cdr3poOperation::Annotation,
    )?;
    let query =
        unsafe { read_utf8_bytes(query, query_length, "query", Cdr3poError::query_invalid)? };
    let reference_fasta =
        unsafe { read_bytes(reference_fasta, reference_fasta_length, "reference")? };
    let engine =
        unsafe { read_utf8_bytes(engine, engine_length, "engine", Cdr3poError::query_invalid)? };
    AnnotationEngine::parse(engine)
        .map_err(|error| Cdr3poError::query_invalid("engine", &error.to_string()))?;
    let runtime = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(reference_fasta, ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
    })?;
    let record = runtime.annotate(AnnotationRequest {
        sequence: query,
        scope: QueryScopeEvidence::Unspecified,
    })?;
    crate::runtime::serialize_annotation_result_checked(record.result())
}

fn enforce_transport_limit(
    resource: &str,
    actual: usize,
    limit: usize,
    operation: Cdr3poOperation,
) -> Result<(), Cdr3poError> {
    if actual <= limit {
        return Ok(());
    }

    Err(Cdr3poError::resource_limit_for_operation(
        resource,
        u64::try_from(actual).unwrap_or(u64::MAX),
        u64::try_from(limit).unwrap_or(u64::MAX),
        operation,
    ))
}

fn enforce_query_transport_limit(actual: usize) -> Result<(), Cdr3poError> {
    enforce_transport_limit(
        "query_transport_bytes",
        actual,
        QUERY_TRANSPORT_BYTES_LIMIT,
        Cdr3poOperation::Annotation,
    )
}

#[allow(deprecated)]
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

unsafe fn read_bytes<'a>(
    value: *const u8,
    length: usize,
    name: &str,
) -> Result<&'a [u8], Cdr3poError> {
    if length == 0 {
        return Ok(&[]);
    }
    if value.is_null() {
        return Err(Cdr3poError::reference_format_invalid(
            name,
            "reference bytes are required",
        ));
    }
    Ok(std::slice::from_raw_parts(value, length))
}

unsafe fn read_utf8_bytes<'a>(
    value: *const u8,
    length: usize,
    field: &str,
    error: fn(&str, &str) -> Cdr3poError,
) -> Result<&'a str, Cdr3poError> {
    if length == 0 {
        return Ok("");
    }
    if value.is_null() {
        return Err(error(field, "input bytes are required"));
    }
    std::str::from_utf8(std::slice::from_raw_parts(value, length))
        .map_err(|_| error(field, "input is not valid UTF-8"))
}

fn parse_reference_encoding(value: u32) -> Result<ReferenceEncoding, Cdr3poError> {
    match value {
        0 => Ok(ReferenceEncoding::Fasta),
        1 => Ok(ReferenceEncoding::Gzip),
        _ => Err(Cdr3poError::reference_wire_invalid(
            "encoding",
            value,
            "reference encoding is unsupported",
        )),
    }
}

fn parse_profile(value: u32) -> Result<ProfileId, Cdr3poError> {
    match value {
        1 => Ok(ProfileId::HumanBcr),
        2 => Ok(ProfileId::MouseBcr),
        #[cfg(feature = "repository-test-profile")]
        3 => Ok(ProfileId::RepositoryTestBcr),
        _ => Err(Cdr3poError::profile_wire_unsupported(value)),
    }
}

fn parse_scope(organism: u32, locus: u32) -> Result<QueryScopeEvidence, Cdr3poError> {
    if organism == 0 && locus == 0 {
        return Ok(QueryScopeEvidence::Unspecified);
    }
    let organism = match organism {
        1 => Organism::Human,
        2 => Organism::Mouse,
        _ => {
            return Err(Cdr3poError::query_wire_invalid(
                "scope.organism",
                organism,
                "query scope organism is unsupported",
            ))
        }
    };
    let locus = match locus {
        1 => ReceptorLocus::Igh,
        2 => ReceptorLocus::Igk,
        3 => ReceptorLocus::Igl,
        4 => ReceptorLocus::Tra,
        5 => ReceptorLocus::Trb,
        6 => ReceptorLocus::Trd,
        7 => ReceptorLocus::Trg,
        _ => {
            return Err(Cdr3poError::query_wire_invalid(
                "scope.locus",
                locus,
                "query scope locus is unsupported",
            ))
        }
    };
    Ok(QueryScopeEvidence::Known { organism, locus })
}

fn create_runtime_json(runtime: Result<AnnotationRuntime, Cdr3poError>) -> *mut c_char {
    let runtime = match runtime {
        Ok(runtime) => runtime,
        Err(error) => return owned_json(Err(error)),
    };
    RUNTIMES.with(|runtimes| {
        let mut runtimes = runtimes.borrow_mut();
        let handle = match runtimes.prepare_insert() {
            Ok(handle) => handle,
            Err(error) => return owned_json(Err(error)),
        };
        let output = match runtime_handle_output(handle, &runtime.validation_contract()) {
            Ok(output) => output,
            Err(error) => return owned_json(Err(error)),
        };
        runtimes.commit_insert(handle, runtime);
        output.into_raw()
    })
}

fn runtime_handle_output(
    handle: u32,
    validation: &RuntimeValidationContract<'_>,
) -> Result<CString, Cdr3poError> {
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct RuntimeHandleOutput<'a> {
        schema: &'static str,
        handle: u32,
        validation: &'a RuntimeValidationContract<'a>,
    }

    let json = checked::try_serialize_pretty(
        &RuntimeHandleOutput {
            schema: "cdr3po.runtime-handle/1",
            handle,
            validation,
        },
        1_024,
        "wasm_output_bytes",
        Cdr3poOperation::RuntimeLifecycle,
    )?;

    let output_length = checked::checked_add(
        json.len(),
        1,
        "wasm_output_bytes",
        Cdr3poOperation::RuntimeLifecycle,
    )?;
    let mut output = checked::try_boxed_bytes_filled(
        output_length,
        0_u8,
        "wasm_output_bytes",
        Cdr3poOperation::RuntimeLifecycle,
    )?;
    output[..json.len()].copy_from_slice(json.as_bytes());
    CString::from_vec_with_nul(output.into_vec()).map_err(|_| Cdr3poError::runtime_terminated())
}

const FALLBACK_RUNTIME_TERMINATED_JSON: &str = "{\"schema\":\"cdr3po.error/1\",\"code\":\"RUNTIME_TERMINATED\",\"operation\":\"runtime.lifecycle\",\"message\":\"annotation runtime is not available\",\"details\":{}}\n";

fn owned_json(result: Result<String, Cdr3poError>) -> *mut c_char {
    match result {
        Ok(json) => into_raw_c_string(json),
        Err(error) => match error.to_json_checked() {
            Ok(json) => into_raw_c_string(json),
            Err(_) => bytes_to_raw_c_string(FALLBACK_RUNTIME_TERMINATED_JSON.as_bytes()),
        },
    }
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
    bytes_to_raw_c_string(value.as_bytes())
}

fn bytes_to_raw_c_string(bytes: &[u8]) -> *mut c_char {
    if bytes.contains(&0) {
        return std::ptr::null_mut();
    }
    let Ok(output_length) = checked::checked_add(
        bytes.len(),
        1,
        "wasm_c_string_bytes",
        Cdr3poOperation::RuntimeLifecycle,
    ) else {
        return std::ptr::null_mut();
    };
    let Ok(mut output) = checked::try_boxed_bytes_filled(
        output_length,
        0_u8,
        "wasm_c_string_bytes",
        Cdr3poOperation::RuntimeLifecycle,
    ) else {
        return std::ptr::null_mut();
    };
    output[..bytes.len()].copy_from_slice(bytes);
    CString::from_vec_with_nul(output.into_vec())
        .map(CString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

fn error_json(message: &str) -> String {
    format!(
        "{{\n  \"error\": {}\n}}\n",
        serde_json::to_string(message).expect("strings are always serializable")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::checked;
    use crate::Cdr3poErrorCode;

    fn fixture_runtime() -> AnnotationRuntime {
        AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(
                include_bytes!("../tests/fixtures/trust4_port_toy.fa"),
                ReferenceEncoding::Fasta,
            ),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
        })
        .expect("fixture runtime should load")
    }

    #[test]
    fn retained_runtime_registry_allocation_failure_is_atomic_and_recoverable() {
        let mut registry = RuntimeRegistry::default();

        let error = {
            let _failure = checked::inject_allocation_failure("retained_runtime_registry_bytes", 1);
            registry
                .insert(fixture_runtime())
                .expect_err("registry admission allocation failure must be returned")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::RuntimeLifecycle);
        assert_eq!(registry.next_handle, 0);
        assert_eq!(registry.live_count(), 0);

        assert_eq!(
            registry
                .insert(fixture_runtime())
                .expect("retry should pass"),
            1
        );
        assert_eq!(registry.live_count(), 1);
    }

    #[test]
    fn retained_runtime_handle_exhaustion_is_atomic() {
        let mut registry = RuntimeRegistry {
            next_handle: u32::MAX,
            runtimes: HashMap::new(),
        };

        let error = registry
            .prepare_insert()
            .expect_err("exhausted handles must be rejected");

        assert_eq!(error.code(), Cdr3poErrorCode::RuntimeTerminated);
        assert_eq!(registry.next_handle, u32::MAX);
        assert_eq!(registry.live_count(), 0);
    }

    #[test]
    fn retained_runtime_handle_output_has_free_string_compatible_ownership() {
        let output: CString = runtime_handle_output(1, &fixture_runtime().validation_contract())
            .expect("runtime handle output should allocate");
        let value: serde_json::Value = serde_json::from_str(
            output
                .to_str()
                .expect("runtime handle output should be UTF-8"),
        )
        .expect("runtime handle output should be JSON");
        assert_eq!(value["schema"], "cdr3po.runtime-handle/1");
        assert_eq!(value["handle"], 1);
        assert_eq!(value["validation"]["schema"], "cdr3po.runtime-validation/1");
        assert_eq!(
            value["validation"]["reference"]["rawSha256"],
            "ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"
        );

        let pointer = output.into_raw();
        unsafe { cdr3po_free_string(pointer) };
    }

    #[test]
    fn retained_runtime_creation_output_allocation_failure_is_atomic_and_recoverable() {
        for fail_on_match in [1, 2] {
            RUNTIMES.with(|runtimes| runtimes.borrow_mut().dispose_all());

            let pointer = {
                let _failure =
                    checked::inject_allocation_failure("wasm_output_bytes", fail_on_match);
                unsafe {
                    cdr3po_runtime_create_custom(
                        include_bytes!("../tests/fixtures/trust4_port_toy.fa").as_ptr(),
                        include_bytes!("../tests/fixtures/trust4_port_toy.fa").len(),
                        0,
                    )
                }
            };

            assert!(!pointer.is_null());
            let error: serde_json::Value = serde_json::from_str(
                unsafe { CStr::from_ptr(pointer) }
                    .to_str()
                    .expect("fallback error should be UTF-8"),
            )
            .expect("fallback error should be JSON");
            unsafe { cdr3po_free_string(pointer) };
            if let Some(handle) = error["handle"].as_u64() {
                assert_eq!(cdr3po_runtime_dispose(handle as u32), 1);
            }
            assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
            assert_eq!(error["details"]["resource"], "wasm_output_bytes");
            assert_eq!(cdr3po_runtime_live_count(), 0);
        }

        let created = unsafe {
            cdr3po_runtime_create_custom(
                include_bytes!("../tests/fixtures/trust4_port_toy.fa").as_ptr(),
                include_bytes!("../tests/fixtures/trust4_port_toy.fa").len(),
                0,
            )
        };
        let value: serde_json::Value = serde_json::from_str(
            unsafe { CStr::from_ptr(created) }
                .to_str()
                .expect("retry response should be UTF-8"),
        )
        .expect("retry response should be JSON");
        unsafe { cdr3po_free_string(created) };
        let handle = value["handle"]
            .as_u64()
            .expect("retry should create a handle") as u32;
        assert_eq!(cdr3po_runtime_dispose(handle), 1);
        assert_eq!(cdr3po_runtime_live_count(), 0);
    }

    #[test]
    fn into_raw_c_string_handles_spare_capacity_interior_nul_and_oom_fallibly() {
        let mut spare = String::with_capacity(8 * 1024);
        spare.push_str("{\"ok\":true}\n");
        assert!(spare.capacity() > spare.len() + 1);

        let pointer = into_raw_c_string(spare);
        assert!(!pointer.is_null());
        let round_trip = unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("owned C string should be UTF-8")
            .to_owned();
        unsafe { cdr3po_free_string(pointer) };
        assert_eq!(round_trip, "{\"ok\":true}\n");

        assert!(into_raw_c_string("bad\0json".to_string()).is_null());

        let mut spare_oom = String::with_capacity(8 * 1024);
        spare_oom.push_str("{\"oom\":true}\n");
        let null_on_oom = {
            let _failure = checked::inject_allocation_failure("wasm_c_string_bytes", 1);
            into_raw_c_string(spare_oom)
        };
        assert!(null_on_oom.is_null());
    }

    #[test]
    fn owned_json_handles_error_serialization_and_output_oom_without_panicking() {
        let fallback_pointer = {
            let _failure = checked::inject_allocation_failure("error_json_bytes", 1);
            owned_json(Err(Cdr3poError::query_invalid("query", "fixture error")))
        };
        assert!(!fallback_pointer.is_null());
        let fallback: serde_json::Value = serde_json::from_str(
            unsafe { CStr::from_ptr(fallback_pointer) }
                .to_str()
                .expect("static fallback should be UTF-8"),
        )
        .expect("static fallback should be valid JSON");
        unsafe { cdr3po_free_string(fallback_pointer) };
        assert_eq!(fallback["schema"], "cdr3po.error/1");
        assert_eq!(fallback["code"], "RUNTIME_TERMINATED");
        assert_eq!(fallback["operation"], "runtime.lifecycle");

        let null_on_ok_oom = {
            let _failure = checked::inject_allocation_failure("wasm_c_string_bytes", 1);
            owned_json(Ok("{\"ok\":true}\n".to_string()))
        };
        assert!(null_on_ok_oom.is_null());

        let null_on_err_oom = {
            let _failure = checked::inject_allocation_failure("wasm_c_string_bytes", 1);
            owned_json(Err(Cdr3poError::runtime_terminated()))
        };
        assert!(null_on_err_oom.is_null());
    }

    #[test]
    fn package_metadata_json_emits_expected_pretty_json_and_handles_oom_fallibly() {
        let pointer = cdr3po_package_metadata_json();
        assert!(!pointer.is_null());
        let raw = unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .expect("package metadata should be UTF-8")
            .to_owned();
        unsafe { cdr3po_free_string(pointer) };

        assert!(raw.ends_with('\n'));
        let parsed: serde_json::Value =
            serde_json::from_str(&raw).expect("package metadata should be valid JSON");
        let expected = serde_json::json!({
            "packageName": "@obenno/cdr3po",
            "version": env!("CARGO_PKG_VERSION"),
            "researchOnly": true,
            "license": "SEE LICENSE IN LICENSES.md",
            "publicationStatus": "PUBLICATION_BLOCKED_PENDING_QUALIFICATION",
            "useLimitation": "not-validated-for-clinical-diagnosis-or-treatment",
            "compatibilityProfiles": compatibility_profiles(),
            "runtimeLimits": runtime_limits_v1(),
            "comparedFields": COMPARED_FIELDS,
            "policies": {
                "queryPreparation": IUPAC_QUERY_PREPARATION_POLICY_ID,
                "runtimeLimits": RUNTIME_LIMIT_POLICY_ID,
                "strictCustomFasta": STRICT_CUSTOM_FASTA_POLICY_ID,
            },
        });
        assert_eq!(parsed, expected);

        for fail_on_match in [1, 2] {
            let null_on_serialize_oom = {
                let _failure =
                    checked::inject_allocation_failure("wasm_output_bytes", fail_on_match);
                cdr3po_package_metadata_json()
            };
            assert!(null_on_serialize_oom.is_null());
        }

        let null_on_c_string_oom = {
            let _failure = checked::inject_allocation_failure("wasm_c_string_bytes", 1);
            cdr3po_package_metadata_json()
        };
        assert!(null_on_c_string_oom.is_null());
    }
}
