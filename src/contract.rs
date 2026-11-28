use std::fmt;

use serde::{Deserialize, Serialize};

use crate::runtime::{
    checked, AnnotationRequest, AnnotationRuntime, ProfileSelection, QueryScopeEvidence,
    ReferenceEncoding, ReferenceInput, RuntimeConfig, RuntimeLimitPolicyId,
};
use crate::Cdr3poOperation;

const ALLOWED_WARNINGS: [&str; 3] = [
    "no D segment assigned between V and J calls",
    "no J segment passed the seed threshold",
    "no V segment passed the seed threshold",
];

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum AnnotationEngine {
    #[serde(rename = "trust4-port")]
    Trust4Port,
}

impl AnnotationEngine {
    pub const TRUST4_PORT_NAME: &'static str = "trust4-port";

    pub fn parse(value: &str) -> Result<Self, AnnotationResultError> {
        match value {
            Self::TRUST4_PORT_NAME => Ok(Self::Trust4Port),
            _ => Err(AnnotationResultError::new(
                AnnotationResultErrorCode::EngineMismatch,
                format!(
                    "unknown engine {value}; expected {}",
                    Self::TRUST4_PORT_NAME
                ),
            )),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Trust4Port => Self::TRUST4_PORT_NAME,
        }
    }
}

impl fmt::Display for AnnotationEngine {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GeneCall {
    pub id: String,
    pub query_start: usize,
    pub query_end: usize,
    pub reference_start: usize,
    pub reference_end: usize,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Junction {
    pub sequence: String,
    pub amino_acids: String,
    pub productive: Option<bool>,
    pub query_start: Option<usize>,
    pub query_end: Option<usize>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AirrFields {
    pub sequence: String,
    pub v_cigar: String,
    pub d_cigar: String,
    pub j_cigar: String,
    pub c_cigar: String,
    pub sequence_alignment: String,
    pub germline_alignment: String,
    pub cdr1: String,
    pub cdr2: String,
    pub v_identity: String,
    pub j_identity: String,
    pub complete_vdj: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AnnotationResult {
    pub engine: AnnotationEngine,
    pub query_length: usize,
    pub rev_comp: String,
    pub v_call: Option<GeneCall>,
    pub d_call: Option<GeneCall>,
    pub j_call: Option<GeneCall>,
    pub c_call: Option<GeneCall>,
    pub junction: Option<Junction>,
    pub airr: AirrFields,
    pub warnings: Vec<String>,
}

impl AnnotationResult {
    /// Validates this result against the exact prepared query used for execution.
    ///
    /// Callers that start from raw input must prepare it through the Annotation
    /// Runtime's query policy before invoking this method. This checker does not
    /// apply query preparation independently.
    pub fn validate_for_prepared_query(
        &self,
        prepared_query: &str,
        engine: AnnotationEngine,
    ) -> Result<(), AnnotationResultError> {
        if self.engine != engine {
            return Err(AnnotationResultError::new(
                AnnotationResultErrorCode::EngineMismatch,
                format!(
                    "annotation engine mismatch: expected {engine}, received {}",
                    self.engine
                ),
            ));
        }
        if self.query_length != prepared_query.len() {
            return Err(AnnotationResultError::new(
                AnnotationResultErrorCode::QueryLengthMismatch,
                format!(
                    "annotation query length mismatch: expected {}, received {}",
                    prepared_query.len(),
                    self.query_length
                ),
            ));
        }
        if self.airr.sequence != prepared_query {
            return Err(AnnotationResultError::new(
                AnnotationResultErrorCode::AirrSequenceMismatch,
                "annotation AIRR sequence mismatch",
            ));
        }
        self.validate_semantics()
    }

    pub(crate) fn validate_semantics(&self) -> Result<(), AnnotationResultError> {
        if !matches!(self.rev_comp.as_str(), "T" | "F" | "") {
            return Err(AnnotationResultError::new(
                AnnotationResultErrorCode::MalformedResult,
                "annotation revComp must be T, F, or empty",
            ));
        }
        if !matches!(self.airr.complete_vdj.as_str(), "T" | "F" | "") {
            return Err(AnnotationResultError::new(
                AnnotationResultErrorCode::MalformedResult,
                "annotation AIRR completeVdj must be T, F, or empty",
            ));
        }
        validate_airr_identity("vIdentity", &self.airr.v_identity)?;
        validate_airr_identity("jIdentity", &self.airr.j_identity)?;
        if self
            .warnings
            .iter()
            .any(|warning| !ALLOWED_WARNINGS.contains(&warning.as_str()))
        {
            return Err(AnnotationResultError::new(
                AnnotationResultErrorCode::MalformedResult,
                "annotation warning is unsupported",
            ));
        }
        for (field, call) in [
            ("vCall", self.v_call.as_ref()),
            ("dCall", self.d_call.as_ref()),
            ("jCall", self.j_call.as_ref()),
            ("cCall", self.c_call.as_ref()),
        ] {
            if let Some(call) = call {
                validate_gene_call(field, call, self.query_length)?;
            }
        }
        if let Some(junction) = &self.junction {
            validate_junction(junction, self.query_length)?;
        }
        Ok(())
    }

    pub(crate) fn validate_semantics_with_details(&self) -> Result<(), AnnotationResultViolation> {
        if !matches!(self.rev_comp.as_str(), "T" | "F" | "") {
            return violation("result.revComp", "value");
        }
        if !matches!(self.airr.complete_vdj.as_str(), "T" | "F" | "") {
            return violation("result.airr.completeVdj", "value");
        }
        validate_airr_identity_details("result.airr.vIdentity", &self.airr.v_identity)?;
        validate_airr_identity_details("result.airr.jIdentity", &self.airr.j_identity)?;
        for (index, warning) in self.warnings.iter().enumerate() {
            if !ALLOWED_WARNINGS.contains(&warning.as_str()) {
                return violation(&format!("result.warnings[{index}]"), "value");
            }
        }
        for (field, call) in [
            ("vCall", self.v_call.as_ref()),
            ("dCall", self.d_call.as_ref()),
            ("jCall", self.j_call.as_ref()),
            ("cCall", self.c_call.as_ref()),
        ] {
            if let Some(call) = call {
                validate_gene_call_details(field, call, self.query_length)?;
            }
        }
        if let Some(junction) = &self.junction {
            validate_junction_details(junction, self.query_length)?;
        }
        Ok(())
    }

    pub fn to_json(&self) -> Result<String, AnnotationResultError> {
        crate::runtime::serialize_annotation_result_checked(self)
            .map_err(AnnotationResultError::from)
    }

    /// Parses and validates a result against the exact prepared execution query.
    pub fn from_json_for_prepared_query(
        json: &str,
        prepared_query: &str,
        engine: AnnotationEngine,
    ) -> Result<Self, AnnotationResultError> {
        let value: serde_json::Value = serde_json::from_str(json).map_err(|error| {
            AnnotationResultError::new(
                AnnotationResultErrorCode::MalformedJson,
                format!("annotation result JSON is malformed: {error}"),
            )
        })?;
        validate_json_envelope(&value, engine)?;
        let result: Self = serde_json::from_value(value).map_err(|error| {
            AnnotationResultError::new(
                AnnotationResultErrorCode::MalformedJson,
                format!("annotation result JSON is malformed: {error}"),
            )
        })?;
        result.validate_for_prepared_query(prepared_query, engine)?;
        Ok(result)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AnnotationResultErrorCode {
    MalformedJson,
    MalformedResult,
    ResourceLimitExceeded,
    EngineMismatch,
    QueryLengthMismatch,
    AirrSequenceMismatch,
    GeneCallCoordinates,
    JunctionCoordinates,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct AnnotationResultViolation {
    pub path: String,
    pub category: &'static str,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnnotationResultError {
    code: AnnotationResultErrorCode,
    message: String,
}

impl AnnotationResultError {
    fn new(code: AnnotationResultErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn code(&self) -> AnnotationResultErrorCode {
        self.code
    }
}

impl From<crate::Cdr3poError> for AnnotationResultError {
    fn from(error: crate::Cdr3poError) -> Self {
        Self::new(
            AnnotationResultErrorCode::ResourceLimitExceeded,
            error.to_string(),
        )
    }
}

impl fmt::Display for AnnotationResultError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for AnnotationResultError {}

fn validate_json_envelope(
    value: &serde_json::Value,
    expected_engine: AnnotationEngine,
) -> Result<(), AnnotationResultError> {
    const RESULT_KEYS: [&str; 10] = [
        "airr",
        "cCall",
        "dCall",
        "engine",
        "jCall",
        "junction",
        "queryLength",
        "revComp",
        "vCall",
        "warnings",
    ];
    let object = value.as_object().ok_or_else(|| {
        AnnotationResultError::new(
            AnnotationResultErrorCode::MalformedJson,
            "annotation result JSON must be an object",
        )
    })?;
    let mut actual_keys = checked::try_vec_with_capacity(
        object.len(),
        "annotation_contract_root_key_bytes",
        Cdr3poOperation::Annotation,
    )
    .map_err(AnnotationResultError::from)?;
    for key in object.keys() {
        checked::try_push(
            &mut actual_keys,
            key.as_str(),
            "annotation_contract_root_key_bytes",
            Cdr3poOperation::Annotation,
        )
        .map_err(AnnotationResultError::from)?;
    }
    actual_keys.sort_unstable();
    let mut expected_keys = checked::try_vec_from_slice(
        &RESULT_KEYS,
        "annotation_contract_root_key_bytes",
        Cdr3poOperation::Annotation,
    )
    .map_err(AnnotationResultError::from)?;
    expected_keys.sort_unstable();
    if actual_keys != expected_keys {
        return Err(AnnotationResultError::new(
            AnnotationResultErrorCode::MalformedJson,
            "annotation result JSON must contain the exact supported fields",
        ));
    }

    let engine = object
        .get("engine")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| {
            AnnotationResultError::new(
                AnnotationResultErrorCode::MalformedJson,
                "annotation result engine is malformed",
            )
        })?;
    if engine != expected_engine.as_str() {
        return Err(AnnotationResultError::new(
            AnnotationResultErrorCode::EngineMismatch,
            format!("annotation engine mismatch: expected {expected_engine}, received {engine}"),
        ));
    }

    if let Some(junction) = object.get("junction").filter(|value| !value.is_null()) {
        const JUNCTION_KEYS: [&str; 5] = [
            "aminoAcids",
            "productive",
            "queryEnd",
            "queryStart",
            "sequence",
        ];
        let junction = junction.as_object().ok_or_else(|| {
            AnnotationResultError::new(
                AnnotationResultErrorCode::MalformedJson,
                "annotation result junction is malformed",
            )
        })?;
        let mut actual_keys = checked::try_vec_with_capacity(
            junction.len(),
            "annotation_contract_junction_key_bytes",
            Cdr3poOperation::Annotation,
        )
        .map_err(AnnotationResultError::from)?;
        for key in junction.keys() {
            checked::try_push(
                &mut actual_keys,
                key.as_str(),
                "annotation_contract_junction_key_bytes",
                Cdr3poOperation::Annotation,
            )
            .map_err(AnnotationResultError::from)?;
        }
        actual_keys.sort_unstable();
        if actual_keys != JUNCTION_KEYS {
            return Err(AnnotationResultError::new(
                AnnotationResultErrorCode::MalformedJson,
                "annotation result junction must contain the exact supported fields",
            ));
        }
    }

    Ok(())
}

#[derive(Debug)]
/// Compatibility adapter over [`crate::AnnotationRuntime`].
///
/// New callers should construct the runtime directly. This projection remains
/// temporarily to preserve the pre-runtime Rust library interface while later
/// package work migrates downstream consumers.
pub struct Annotator {
    runtime: AnnotationRuntime,
}

impl Annotator {
    pub fn from_combined_fasta(reference_fasta: &str) -> Result<Self, String> {
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference_fasta.as_bytes(), ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
        })
        .map_err(|error| error.to_string())?;

        Ok(Self { runtime })
    }

    pub fn annotate(&self, query: &str) -> Result<AnnotationResult, String> {
        self.runtime
            .annotate(AnnotationRequest {
                sequence: query,
                scope: QueryScopeEvidence::Unspecified,
            })
            .map(|record| record.into_result())
            .map_err(|error| error.to_string())
    }
}

fn validate_gene_call(
    field: &str,
    call: &GeneCall,
    query_length: usize,
) -> Result<(), AnnotationResultError> {
    if call.id.is_empty()
        || call.query_start < 1
        || call.query_start > call.query_end
        || call.query_end > query_length
        || call.reference_start < 1
        || call.reference_start > call.reference_end
    {
        return Err(AnnotationResultError::new(
            AnnotationResultErrorCode::GeneCallCoordinates,
            format!("annotation {field} coordinates are malformed"),
        ));
    }
    Ok(())
}

fn validate_gene_call_details(
    field: &str,
    call: &GeneCall,
    query_length: usize,
) -> Result<(), AnnotationResultViolation> {
    if call.id.is_empty() {
        return violation(&format!("result.{field}.id"), "value");
    }
    if call.query_start < 1 {
        return violation(&format!("result.{field}.queryStart"), "range");
    }
    if call.query_end < 1 {
        return violation(&format!("result.{field}.queryEnd"), "range");
    }
    if call.reference_start < 1 {
        return violation(&format!("result.{field}.referenceStart"), "range");
    }
    if call.reference_end < 1 {
        return violation(&format!("result.{field}.referenceEnd"), "range");
    }
    if call.query_start > call.query_end
        || call.query_end > query_length
        || call.reference_start > call.reference_end
    {
        return violation(&format!("result.{field}"), "coordinates");
    }
    Ok(())
}

fn validate_junction(
    junction: &Junction,
    query_length: usize,
) -> Result<(), AnnotationResultError> {
    match (junction.query_start, junction.query_end) {
        (None, None) => Ok(()),
        (Some(start), Some(end)) if start >= 1 && start <= end && end <= query_length => Ok(()),
        _ => Err(AnnotationResultError::new(
            AnnotationResultErrorCode::JunctionCoordinates,
            "annotation junction coordinates are malformed",
        )),
    }
}

fn validate_junction_details(
    junction: &Junction,
    query_length: usize,
) -> Result<(), AnnotationResultViolation> {
    match (junction.query_start, junction.query_end) {
        (None, None) => Ok(()),
        (Some(0), _) => violation("result.junction.queryStart", "range"),
        (_, Some(0)) => violation("result.junction.queryEnd", "range"),
        (Some(start), Some(end)) if start <= end && end <= query_length => Ok(()),
        (Some(_), Some(_)) => violation("result.junction", "coordinates"),
        _ => violation("result.junction", "coordinates"),
    }
}

fn validate_airr_identity(field: &str, value: &str) -> Result<(), AnnotationResultError> {
    if value.is_empty() {
        return Ok(());
    }
    let bytes = value.as_bytes();
    let Some(dot) = bytes.iter().position(|byte| *byte == b'.') else {
        return malformed_airr_identity(field);
    };
    let integer = &bytes[..dot];
    let fraction = &bytes[dot + 1..];
    if integer.is_empty()
        || integer.len() > 3
        || fraction.len() != 2
        || !integer.iter().all(|byte| byte.is_ascii_digit())
        || !fraction.iter().all(|byte| byte.is_ascii_digit())
        || (integer.len() > 1 && integer[0] == b'0')
    {
        return malformed_airr_identity(field);
    }
    let integer = integer
        .iter()
        .fold(0_u16, |total, digit| total * 10 + u16::from(*digit - b'0'));
    if integer > 100 || (integer == 100 && fraction != b"00") {
        return malformed_airr_identity(field);
    }
    Ok(())
}

fn malformed_airr_identity(field: &str) -> Result<(), AnnotationResultError> {
    Err(AnnotationResultError::new(
        AnnotationResultErrorCode::MalformedResult,
        format!("annotation AIRR {field} must be empty or a canonical percentage"),
    ))
}

fn validate_airr_identity_details(
    path: &str,
    value: &str,
) -> Result<(), AnnotationResultViolation> {
    if value.is_empty() {
        return Ok(());
    }
    let bytes = value.as_bytes();
    let Some(dot) = bytes.iter().position(|byte| *byte == b'.') else {
        return violation(path, "format");
    };
    let integer = &bytes[..dot];
    let fraction = &bytes[dot + 1..];
    if integer.is_empty()
        || integer.len() > 3
        || fraction.len() != 2
        || !integer.iter().all(|byte| byte.is_ascii_digit())
        || !fraction.iter().all(|byte| byte.is_ascii_digit())
        || (integer.len() > 1 && integer[0] == b'0')
    {
        return violation(path, "format");
    }
    let integer = integer
        .iter()
        .fold(0_u16, |total, digit| total * 10 + u16::from(*digit - b'0'));
    if integer > 100 || (integer == 100 && fraction != b"00") {
        return violation(path, "range");
    }
    Ok(())
}

fn violation<T>(path: &str, category: &'static str) -> Result<T, AnnotationResultViolation> {
    Err(AnnotationResultViolation {
        path: path.to_string(),
        category,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::checked;

    const VALID_RESULT_JSON: &str = r#"{
  "engine": "trust4-port",
  "queryLength": 1,
  "revComp": "F",
  "vCall": null,
  "dCall": null,
  "jCall": null,
  "cCall": null,
  "junction": null,
  "airr": {
    "sequence": "A",
    "vCigar": "",
    "dCigar": "",
    "jCigar": "",
    "cCigar": "",
    "sequenceAlignment": "",
    "germlineAlignment": "",
    "cdr1": "",
    "cdr2": "",
    "vIdentity": "",
    "jIdentity": "",
    "completeVdj": "F"
  },
  "warnings": []
}"#;

    #[test]
    fn prepared_query_validation_does_not_reprepare_or_allocate() {
        let result: AnnotationResult =
            serde_json::from_str(VALID_RESULT_JSON).expect("fixture result should parse");

        {
            let _failure = checked::inject_allocation_failure("query_bytes", 1);
            result
                .validate_for_prepared_query("A", AnnotationEngine::Trust4Port)
                .expect("prepared-query validation must not run query preparation")
        }
    }

    #[test]
    fn exact_root_key_collection_allocation_failure_is_recoverable() {
        let error = {
            let _failure =
                checked::inject_allocation_failure("annotation_contract_root_key_bytes", 1);
            AnnotationResult::from_json_for_prepared_query(
                VALID_RESULT_JSON,
                "A",
                AnnotationEngine::Trust4Port,
            )
            .expect_err("root-key collection allocation failure must be returned")
        };

        assert_eq!(
            error.code(),
            AnnotationResultErrorCode::ResourceLimitExceeded
        );
        assert_eq!(error.to_string(), "runtime resource limit exceeded");
    }

    #[test]
    fn exact_junction_key_collection_allocation_failure_is_recoverable() {
        let json = VALID_RESULT_JSON.replacen(
            "\"junction\": null",
            "\"junction\": {\"sequence\":\"A\",\"aminoAcids\":\"\",\"productive\":null,\"queryStart\":1,\"queryEnd\":1}",
            1,
        );
        let error = {
            let _failure =
                checked::inject_allocation_failure("annotation_contract_junction_key_bytes", 1);
            AnnotationResult::from_json_for_prepared_query(&json, "A", AnnotationEngine::Trust4Port)
                .expect_err("junction-key collection allocation failure must be returned")
        };

        assert_eq!(
            error.code(),
            AnnotationResultErrorCode::ResourceLimitExceeded
        );
        assert_eq!(error.to_string(), "runtime resource limit exceeded");
    }

    #[test]
    fn prepared_query_validation_rejects_noncanonical_airr_identity() {
        let mut result: AnnotationResult =
            serde_json::from_str(VALID_RESULT_JSON).expect("fixture result should parse");
        result.airr.v_identity = "100.0".to_string();

        let error = result
            .validate_for_prepared_query("A", AnnotationEngine::Trust4Port)
            .expect_err("noncanonical identity must fail in the Rust-owned contract");

        assert_eq!(error.code(), AnnotationResultErrorCode::MalformedResult);
    }

    #[test]
    fn prepared_query_validation_rejects_oversized_airr_identity_without_overflow() {
        let mut result: AnnotationResult =
            serde_json::from_str(VALID_RESULT_JSON).expect("fixture result should parse");
        result.airr.v_identity = format!("{}.00", "9".repeat(256));

        let error = result
            .validate_for_prepared_query("A", AnnotationEngine::Trust4Port)
            .expect_err("oversized identity must fail without integer overflow");

        assert_eq!(error.code(), AnnotationResultErrorCode::MalformedResult);
    }

    #[test]
    fn prepared_query_validation_rejects_unknown_warning() {
        let mut result: AnnotationResult =
            serde_json::from_str(VALID_RESULT_JSON).expect("fixture result should parse");
        result.warnings.push("unknown warning".to_string());

        let error = result
            .validate_for_prepared_query("A", AnnotationEngine::Trust4Port)
            .expect_err("unknown warning must fail in the Rust-owned contract");

        assert_eq!(error.code(), AnnotationResultErrorCode::MalformedResult);
    }
}
