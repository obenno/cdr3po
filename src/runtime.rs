use std::collections::HashMap;
use std::fmt;

use serde::Serialize;

use crate::trust4::port::{
    annotate_trust4_port_sequence, annotate_trust4_port_sequences, build_trust4_port_context,
    trust4_port_annotation_to_airr_result, trust4_port_annotation_to_calls,
    Trust4PortAnnotationResult, Trust4PortContext,
};
use crate::trust4::seq_set::GeneType;
use crate::{
    annotate_sequence, diagnose_sequence, normalize_dna,
    parse_combined_fasta_segments_with_annotations, AirrFields, AnnotationDiagnostics,
    AnnotationEngine, AnnotationOptions, AnnotationResult, GeneCall, GermlineDatabase,
    GermlineReferenceAnnotation, GermlineSegment, Junction, PrototypeAnnotationResult,
};

pub const LEGACY_QUERY_PREPARATION_POLICY_ID: &str = "legacy-query-preparation/1";

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProfileId {
    HumanBcr,
    MouseBcr,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProfileSelection {
    Custom,
    BuiltIn(ProfileId),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReferenceEncoding {
    Fasta,
}

#[derive(Clone, Copy, Debug)]
pub enum ReferenceInput<'a> {
    Custom {
        bytes: &'a [u8],
        encoding: ReferenceEncoding,
    },
}

impl<'a> ReferenceInput<'a> {
    pub fn custom(bytes: &'a [u8], encoding: ReferenceEncoding) -> Self {
        Self::Custom { bytes, encoding }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum LegacyCustomReferencePolicy {
    Permissive,
}

#[derive(Clone, Copy, Debug)]
struct LegacyCustomReference<'a> {
    bytes: &'a [u8],
    encoding: ReferenceEncoding,
    policy: LegacyCustomReferencePolicy,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RuntimeLimitPolicyId {
    LegacyUnbounded,
}

#[derive(Clone, Copy, Debug)]
pub struct RuntimeConfig<'a> {
    pub reference: ReferenceInput<'a>,
    pub profile: ProfileSelection,
    pub limits: RuntimeLimitPolicyId,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Organism {
    Human,
    Mouse,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub enum ReceptorLocus {
    #[serde(rename = "IGH")]
    Igh,
    #[serde(rename = "IGK")]
    Igk,
    #[serde(rename = "IGL")]
    Igl,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum QueryScopeEvidence {
    Unspecified,
    Known {
        organism: Organism,
        locus: ReceptorLocus,
    },
}

#[derive(Clone, Copy, Debug)]
pub struct AnnotationRequest<'a> {
    pub sequence: &'a str,
    pub scope: QueryScopeEvidence,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnnotationRecord {
    result: AnnotationResult,
}

impl AnnotationRecord {
    pub fn result(&self) -> &AnnotationResult {
        &self.result
    }

    pub fn into_result(self) -> AnnotationResult {
        self.result
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Cdr3poErrorCode {
    QueryRequired,
    ReferenceFormatInvalid,
    ReferenceProfileMismatch,
    ProfileUnsupported,
    ContextBuildFailed,
    AnnotationFailed,
    ResultContractViolation,
    ResourceLimitExceeded,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub enum Cdr3poOperation {
    #[serde(rename = "reference.load")]
    ReferenceLoad,
    #[serde(rename = "annotation.annotate")]
    Annotation,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Cdr3poErrorDetails {
    Empty {},
    Profile { profile: ProfileId },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cdr3poError {
    schema: &'static str,
    code: Cdr3poErrorCode,
    operation: Cdr3poOperation,
    message: String,
    details: Cdr3poErrorDetails,
}

impl Cdr3poError {
    fn new(
        code: Cdr3poErrorCode,
        operation: Cdr3poOperation,
        message: impl Into<String>,
        details: Cdr3poErrorDetails,
    ) -> Self {
        Self {
            schema: "cdr3po.error/1",
            code,
            operation,
            message: message.into(),
            details,
        }
    }

    pub fn code(&self) -> Cdr3poErrorCode {
        self.code
    }

    pub fn operation(&self) -> Cdr3poOperation {
        self.operation
    }

    pub fn message(&self) -> &str {
        &self.message
    }

    pub fn details(&self) -> &Cdr3poErrorDetails {
        &self.details
    }

    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string_pretty(self).map(|json| format!("{json}\n"))
    }
}

impl fmt::Display for Cdr3poError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for Cdr3poError {}

/// Retained annotation module for one immutable reference context.
///
/// This first tracer accepts only the legacy custom-reference path and returns
/// the existing checked `cdr3po.annotation/1` projection. Built-in verified
/// packs, numeric limit policy values, compatibility profiles, provenance, and
/// the final IUPAC policy remain reserved for their dedicated follow-up work.
pub struct AnnotationRuntime {
    context: Trust4PortContext,
    legacy_database: GermlineDatabase,
    options: AnnotationOptions,
    _profile: ProfileSelection,
    _limits: RuntimeLimitPolicyId,
}

impl fmt::Debug for AnnotationRuntime {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("AnnotationRuntime")
            .field("profile", &self._profile)
            .field("limits", &self._limits)
            .finish_non_exhaustive()
    }
}

impl AnnotationRuntime {
    pub fn load(config: RuntimeConfig<'_>) -> Result<Self, Cdr3poError> {
        if let ProfileSelection::BuiltIn(profile) = config.profile {
            return Err(Cdr3poError::new(
                Cdr3poErrorCode::ReferenceProfileMismatch,
                Cdr3poOperation::ReferenceLoad,
                "a custom reference cannot be bound to a built-in compatibility profile",
                Cdr3poErrorDetails::Profile { profile },
            ));
        }

        let ReferenceInput::Custom { bytes, encoding } = config.reference;
        let legacy_reference = LegacyCustomReference {
            bytes,
            encoding,
            policy: LegacyCustomReferencePolicy::Permissive,
        };
        let reference = load_legacy_custom_reference(legacy_reference)?;
        let (segments, reference_annotations) =
            parse_combined_fasta_segments_with_annotations(reference).map_err(reference_error)?;
        Self::from_legacy_parts(
            segments,
            reference_annotations,
            config.profile,
            config.limits,
        )
    }

    pub fn annotate(
        &self,
        request: AnnotationRequest<'_>,
    ) -> Result<AnnotationRecord, Cdr3poError> {
        let prepared_query = prepare_annotation_query(request.sequence)?;
        let annotation = annotate_trust4_port_sequence(&prepared_query, &self.context);
        let result = annotation_to_result(&annotation, &self.context)?;
        result
            .validate_for_query(&prepared_query, AnnotationEngine::Trust4Port)
            .map_err(|error| {
                Cdr3poError::new(
                    Cdr3poErrorCode::ResultContractViolation,
                    Cdr3poOperation::Annotation,
                    error.to_string(),
                    Cdr3poErrorDetails::Empty {},
                )
            })?;

        Ok(AnnotationRecord { result })
    }

    pub(crate) fn load_legacy_split_fastas(
        v_fasta: &[u8],
        d_fasta: &[u8],
        j_fasta: &[u8],
        limits: RuntimeLimitPolicyId,
    ) -> Result<Self, Cdr3poError> {
        let mut segments = Vec::new();
        segments.extend(parse_legacy_split_fasta(
            v_fasta,
            crate::GeneSegmentKind::V,
        )?);
        segments.extend(parse_legacy_split_fasta(
            d_fasta,
            crate::GeneSegmentKind::D,
        )?);
        segments.extend(parse_legacy_split_fasta(
            j_fasta,
            crate::GeneSegmentKind::J,
        )?);
        Self::from_legacy_parts(segments, HashMap::new(), ProfileSelection::Custom, limits)
    }

    fn from_legacy_parts(
        segments: Vec<GermlineSegment>,
        reference_annotations: HashMap<String, GermlineReferenceAnnotation>,
        profile: ProfileSelection,
        limits: RuntimeLimitPolicyId,
    ) -> Result<Self, Cdr3poError> {
        let database = GermlineDatabase::new_with_reference_annotations(
            segments,
            reference_annotations.clone(),
        )
        .map_err(context_error)?;
        let options = AnnotationOptions::default();
        let context = build_trust4_port_context(&database, &reference_annotations, &options);

        Ok(Self {
            context,
            legacy_database: database,
            options,
            _profile: profile,
            _limits: limits,
        })
    }

    pub(crate) fn diagnostic_batch(
        &self,
        sequences: &[String],
    ) -> Result<Vec<Trust4PortAnnotationResult>, Cdr3poError> {
        let prepared = sequences
            .iter()
            .map(|sequence| prepare_annotation_query(sequence))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(annotate_trust4_port_sequences(&prepared, &self.context))
    }

    pub(crate) fn diagnostic_context(&self) -> &Trust4PortContext {
        &self.context
    }

    pub(crate) fn prototype_annotation(
        &self,
        sequence: &str,
    ) -> Result<PrototypeAnnotationResult, Cdr3poError> {
        let prepared = prepare_annotation_query(sequence)?;
        Ok(annotate_sequence(
            &prepared,
            &self.legacy_database,
            &self.options,
        ))
    }

    pub(crate) fn prototype_diagnostics(
        &self,
        sequence: &str,
    ) -> Result<AnnotationDiagnostics, Cdr3poError> {
        let prepared = prepare_annotation_query(sequence)?;
        Ok(diagnose_sequence(
            &prepared,
            &self.legacy_database,
            &self.options,
        ))
    }
}

pub(crate) fn normalize_annotation_query(query: &str) -> String {
    normalize_dna(
        &query
            .chars()
            .filter(|character| !is_ecmascript_whitespace(*character))
            .collect::<String>(),
    )
}

fn prepare_annotation_query(query: &str) -> Result<String, Cdr3poError> {
    let normalized_query = normalize_annotation_query(query);
    if normalized_query.is_empty() {
        Err(Cdr3poError::new(
            Cdr3poErrorCode::QueryRequired,
            Cdr3poOperation::Annotation,
            "annotation sequence is required",
            Cdr3poErrorDetails::Empty {},
        ))
    } else {
        Ok(normalized_query)
    }
}

fn is_ecmascript_whitespace(character: char) -> bool {
    matches!(
        character,
        '\u{0009}'
            | '\u{000a}'
            | '\u{000b}'
            | '\u{000c}'
            | '\u{000d}'
            | '\u{0020}'
            | '\u{00a0}'
            | '\u{1680}'
            | '\u{2000}'
            | '\u{2001}'
            | '\u{2002}'
            | '\u{2003}'
            | '\u{2004}'
            | '\u{2005}'
            | '\u{2006}'
            | '\u{2007}'
            | '\u{2008}'
            | '\u{2009}'
            | '\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

fn decode_reference_fasta(bytes: &[u8]) -> Result<&str, Cdr3poError> {
    std::str::from_utf8(bytes).map_err(|_| {
        Cdr3poError::new(
            Cdr3poErrorCode::ReferenceFormatInvalid,
            Cdr3poOperation::ReferenceLoad,
            "reference FASTA is not valid UTF-8",
            Cdr3poErrorDetails::Empty {},
        )
    })
}

fn load_legacy_custom_reference(reference: LegacyCustomReference<'_>) -> Result<&str, Cdr3poError> {
    match (reference.encoding, reference.policy) {
        (ReferenceEncoding::Fasta, LegacyCustomReferencePolicy::Permissive) => {
            decode_reference_fasta(reference.bytes)
        }
    }
}

fn parse_legacy_split_fasta(
    bytes: &[u8],
    kind: crate::GeneSegmentKind,
) -> Result<Vec<GermlineSegment>, Cdr3poError> {
    crate::parse_fasta_segments(decode_reference_fasta(bytes)?, kind).map_err(reference_error)
}

fn reference_error(message: String) -> Cdr3poError {
    Cdr3poError::new(
        Cdr3poErrorCode::ReferenceFormatInvalid,
        Cdr3poOperation::ReferenceLoad,
        message,
        Cdr3poErrorDetails::Empty {},
    )
}

fn context_error(message: String) -> Cdr3poError {
    Cdr3poError::new(
        Cdr3poErrorCode::ContextBuildFailed,
        Cdr3poOperation::ReferenceLoad,
        message,
        Cdr3poErrorDetails::Empty {},
    )
}

fn annotation_to_result(
    annotation: &Trust4PortAnnotationResult,
    context: &Trust4PortContext,
) -> Result<AnnotationResult, Cdr3poError> {
    let calls = trust4_port_annotation_to_calls(annotation, context);
    let airr = trust4_port_annotation_to_airr_result(annotation, context).map_err(|message| {
        Cdr3poError::new(
            Cdr3poErrorCode::AnnotationFailed,
            Cdr3poOperation::Annotation,
            message,
            Cdr3poErrorDetails::Empty {},
        )
    })?;
    let assignment = |gene_type: GeneType| -> Option<GeneCall> {
        let overlap = &annotation.result.gene_overlaps[gene_type as usize];
        let sequence = overlap
            .seq_idx
            .and_then(|sequence_index| context.seqs.get(sequence_index))?;
        Some(GeneCall {
            id: sequence.name.clone(),
            query_start: overlap.read_start + 1,
            query_end: overlap.read_end + 1,
            reference_start: overlap.seq_start + 1,
            reference_end: overlap.seq_end + 1,
        })
    };
    let cdr3 = &annotation.result.cdr[2];
    let junction = if calls.junction.is_empty()
        || cdr3.seq_idx.is_none()
        || cdr3.read_end < cdr3.read_start
        || cdr3.read_end >= annotation.read.len()
    {
        None
    } else {
        Some(Junction {
            sequence: calls.junction,
            amino_acids: calls.junction_aa,
            productive: match calls.productive.as_str() {
                "T" => Some(true),
                "F" => Some(false),
                _ => None,
            },
            query_start: Some(cdr3.read_start + 1),
            query_end: Some(cdr3.read_end + 1),
        })
    };

    Ok(AnnotationResult {
        engine: AnnotationEngine::Trust4Port,
        query_length: annotation.read.len(),
        rev_comp: calls.rev_comp,
        v_call: assignment(GeneType::V),
        d_call: assignment(GeneType::D),
        j_call: assignment(GeneType::J),
        c_call: assignment(GeneType::C),
        junction,
        airr: AirrFields {
            sequence: airr.sequence,
            v_cigar: airr.v_cigar,
            d_cigar: airr.d_cigar,
            j_cigar: airr.j_cigar,
            c_cigar: airr.c_cigar,
            sequence_alignment: airr.sequence_alignment,
            germline_alignment: airr.germline_alignment,
            cdr1: airr.cdr1,
            cdr2: airr.cdr2,
            v_identity: airr.v_identity,
            j_identity: airr.j_identity,
            complete_vdj: airr.complete_vdj,
        },
        warnings: Vec::new(),
    })
}
