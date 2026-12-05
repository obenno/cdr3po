use std::cmp::Ordering;
use std::collections::HashMap;

use crate::runtime::checked;

pub mod contract;

pub use contract::{
    AirrFields, AnnotationEngine, AnnotationResult, AnnotationResultError,
    AnnotationResultErrorCode, Annotator, GeneCall, Junction,
};

pub mod runtime;

pub use runtime::{
    compatibility_profile, compatibility_profiles, runtime_limits_v1, AlgorithmProvenance,
    AnnotationProvenance, AnnotationRecord, AnnotationRequest, AnnotationRuntime, ByteDigest,
    Cdr3poError, Cdr3poErrorCode, Cdr3poErrorDetails, Cdr3poOperation,
    CompatibilityProfileDescriptor, CompatibilityProfileProvenance, ComponentRightsDescriptor,
    CompressionDescriptor, OracleInvocationDescriptor, Organism, ProfileId, ProfileSelection,
    QualificationCorpusDescriptor, QualificationCorpusFileDescriptor, QualificationProvenance,
    QualificationStatus, QueryPreparationPolicyId, QueryScopeEvidence, RawReferenceDigest,
    ReceptorLocus, ReferenceEncoding, ReferenceInput, ReferenceManifestPackageDescriptor,
    ReferenceManifestPublicationDescriptor, ReferencePackDescriptor, ReferencePackManifest,
    ReferencePackManifestEntry, ReferenceProvenance, ReferenceProvenanceKind, RuntimeConfig,
    RuntimeLimitPolicy, RuntimeLimitPolicyId, SpeciesDescriptor, Trust4BaselineDescriptor,
    Trust4BaselineProvenance, UpstreamReferenceDescriptor, COMPARED_FIELDS,
    IUPAC_QUERY_PREPARATION_POLICY_ID, LEGACY_QUERY_PREPARATION_POLICY_ID, RUNTIME_LIMIT_POLICY_ID,
    STRICT_CUSTOM_FASTA_POLICY_ID,
};

mod trust4;

pub mod wasm;

#[cfg(not(target_arch = "wasm32"))]
mod cli;

#[cfg(not(target_arch = "wasm32"))]
mod compare_trust4;

#[cfg(not(target_arch = "wasm32"))]
#[doc(hidden)]
pub fn run_cli_from_env() -> Result<(), String> {
    cli::run_from_env()
}

#[cfg(not(target_arch = "wasm32"))]
#[doc(hidden)]
pub fn run_compare_trust4_from_env() -> Result<(), String> {
    compare_trust4::run_from_env()
}

const TRUST4_SEED_CHAIN_RADIUS: isize = 10;
const TRUST4_HIT_LENGTH_REQUIRED: usize = 17;
const TRUST4_IMGT_V_CDR3_START_CODON: usize = 103;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum GeneSegmentKind {
    V,
    D,
    J,
    C,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct GermlineSegment {
    pub id: String,
    pub kind: GeneSegmentKind,
    pub sequence: String,
    pub annotation: GermlineReferenceAnnotation,
}

#[derive(Clone, Debug)]
pub(crate) struct GermlineDatabase {
    pub(crate) segments: Vec<GermlineSegment>,
    pub(crate) explicit_gene_types: bool,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct GermlineReferenceAnnotation {
    pub v_cdr1: Option<(usize, usize)>,
    pub v_cdr2: Option<(usize, usize)>,
    pub v_cdr3_start: Option<usize>,
    pub j_cdr3_anchor: Option<usize>,
}

impl GermlineReferenceAnnotation {
    pub(crate) fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Clone, Debug)]
pub(crate) struct AnnotationOptions {
    pub kmer_size: usize,
    pub min_seed_count: usize,
    pub band_width: usize,
    pub match_score: i32,
    pub mismatch_score: i32,
    pub gap_score: i32,
    pub local_match_score: i32,
    pub local_mismatch_score: i32,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct SegmentAssignment {
    pub segment_idx: usize,
    pub id: String,
    pub kind: GeneSegmentKind,
    pub score: i32,
    pub seed_count: usize,
    pub query_start: usize,
    pub query_end: usize,
    pub reference_start: usize,
    pub reference_end: usize,
    pub identity_matches: usize,
    pub alignment_length: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct JunctionAnnotation {
    pub query_start: usize,
    pub query_end: usize,
    pub sequence: String,
    pub amino_acids: String,
    pub productive: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct PrototypeAnnotationResult {
    pub query_length: usize,
    pub rev_comp: bool,
    pub v_call: Option<SegmentAssignment>,
    pub d_call: Option<SegmentAssignment>,
    pub j_call: Option<SegmentAssignment>,
    pub c_call: Option<SegmentAssignment>,
    pub junction: Option<JunctionAnnotation>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct AnnotationDiagnostics {
    pub result: PrototypeAnnotationResult,
    pub v_candidates: Vec<SegmentAssignment>,
    pub d_candidates: Vec<SegmentAssignment>,
    pub j_candidates: Vec<SegmentAssignment>,
}

#[derive(Clone, Copy, Debug)]
struct SeedHit {
    query_position: usize,
    reference_position: usize,
}

#[derive(Clone, Debug)]
struct AlignmentScore {
    score: i32,
    query_start: usize,
    query_end: usize,
    reference_start: usize,
    reference_end: usize,
    identity_matches: usize,
    alignment_length: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum AlignmentStep {
    Aligned,
    QueryOnly,
    ReferenceOnly,
}

impl Default for AnnotationOptions {
    fn default() -> Self {
        Self {
            kmer_size: 7,
            min_seed_count: 2,
            band_width: 16,
            match_score: 2,
            mismatch_score: -2,
            gap_score: -4,
            local_match_score: 1,
            local_mismatch_score: -2,
        }
    }
}

impl GermlineDatabase {
    pub(crate) fn new(segments: Vec<GermlineSegment>) -> Result<Self, Cdr3poError> {
        Self::build(segments, false)
    }

    pub(crate) fn new_with_explicit_gene_types(
        segments: Vec<GermlineSegment>,
    ) -> Result<Self, Cdr3poError> {
        Self::build(segments, true)
    }

    fn build(
        segments: Vec<GermlineSegment>,
        explicit_gene_types: bool,
    ) -> Result<Self, Cdr3poError> {
        if segments.is_empty() {
            return Err(Cdr3poError::context_build_failed(
                "germline database must contain at least one segment",
            ));
        }

        let mut normalized_segments: Vec<GermlineSegment> = checked::try_vec_with_capacity(
            segments.len(),
            "retained_context_estimated_bytes",
            Cdr3poOperation::ReferenceLoad,
        )?;

        for segment in segments {
            if segment.kind != GeneSegmentKind::D && segment.id.contains("/OR") {
                continue;
            }

            let normalized_sequence = normalize_dna_checked(
                &segment.sequence,
                "retained_context_estimated_bytes",
                Cdr3poOperation::ReferenceLoad,
            )?;

            // TRUST4 4032f90 SeqSet.hpp:2816-2845 deduplicates by sequence via
            // `std::map<std::string, int> existingSeq` and checks `strstr(seqs[i].name, sw.name) != NULL`;
            // preserve exact upstream deduplication behavior for parity.
            if let Some(existing_segment) = normalized_segments
                .iter_mut()
                .find(|existing| existing.sequence == normalized_sequence)
            {
                if existing_segment.annotation.is_empty() && !segment.annotation.is_empty() {
                    existing_segment.annotation = segment.annotation;
                }
                if !existing_segment.id.contains(&segment.id) {
                    checked::try_string_push(
                        &mut existing_segment.id,
                        '|',
                        "retained_context_estimated_bytes",
                        Cdr3poOperation::ReferenceLoad,
                    )?;
                    checked::try_string_push_str(
                        &mut existing_segment.id,
                        &segment.id,
                        "retained_context_estimated_bytes",
                        Cdr3poOperation::ReferenceLoad,
                    )?;
                }
                continue;
            }

            checked::try_push(
                &mut normalized_segments,
                GermlineSegment {
                    id: segment.id,
                    kind: segment.kind,
                    sequence: normalized_sequence,
                    annotation: segment.annotation,
                },
                "retained_context_estimated_bytes",
                Cdr3poOperation::ReferenceLoad,
            )?;
        }

        if normalized_segments.is_empty() {
            return Err(Cdr3poError::context_build_failed(
                "germline database must contain at least one usable segment",
            ));
        }

        Ok(Self {
            segments: normalized_segments,
            explicit_gene_types,
        })
    }

    fn segment_for_assignment(&self, assignment: &SegmentAssignment) -> Option<&GermlineSegment> {
        self.segments
            .get(assignment.segment_idx)
            .filter(|segment| segment.id == assignment.id && segment.kind == assignment.kind)
    }

    fn reference_annotation_for_assignment(
        &self,
        assignment: &SegmentAssignment,
    ) -> Option<&GermlineReferenceAnnotation> {
        self.segment_for_assignment(assignment)
            .map(|segment| &segment.annotation)
            .filter(|annotation| !annotation.is_empty())
    }
}

pub(crate) fn annotate_sequence(
    query: &str,
    database: &GermlineDatabase,
    options: &AnnotationOptions,
) -> Result<PrototypeAnnotationResult, Cdr3poError> {
    let forward_result = annotate_oriented_sequence(query, database, options, false)?;
    let reverse_complemented_query = reverse_complement_checked(query)?;
    let reverse_result =
        annotate_oriented_sequence(&reverse_complemented_query, database, options, true)?;

    if orientation_score(&reverse_result) > orientation_score(&forward_result) {
        Ok(reverse_result)
    } else {
        Ok(forward_result)
    }
}

pub(crate) fn diagnose_sequence(
    query: &str,
    database: &GermlineDatabase,
    options: &AnnotationOptions,
) -> Result<AnnotationDiagnostics, Cdr3poError> {
    let forward = diagnose_oriented_sequence(query, database, options, false)?;
    let reverse_complemented_query = reverse_complement_checked(query)?;
    let reverse = diagnose_oriented_sequence(&reverse_complemented_query, database, options, true)?;

    if orientation_score(&reverse.result) > orientation_score(&forward.result) {
        Ok(reverse)
    } else {
        Ok(forward)
    }
}

fn diagnose_oriented_sequence(
    normalized_query: &str,
    database: &GermlineDatabase,
    options: &AnnotationOptions,
    rev_comp: bool,
) -> Result<AnnotationDiagnostics, Cdr3poError> {
    let assignments = collect_non_d_assignments(normalized_query, database, options)?;
    let result =
        annotate_from_assignments(normalized_query, database, options, rev_comp, &assignments)?;
    let v_candidates = ranked_candidates_for_kind(&assignments, GeneSegmentKind::V, 5)?;
    let j_candidates = ranked_candidates_for_kind(&assignments, GeneSegmentKind::J, 5)?;
    let d_candidates = ranked_d_candidates(
        normalized_query,
        database,
        result.v_call.as_ref(),
        result.j_call.as_ref(),
        result.junction.as_ref(),
        options,
        5,
    )?;

    Ok(AnnotationDiagnostics {
        result,
        v_candidates,
        d_candidates,
        j_candidates,
    })
}

fn annotate_oriented_sequence(
    normalized_query: &str,
    database: &GermlineDatabase,
    options: &AnnotationOptions,
    rev_comp: bool,
) -> Result<PrototypeAnnotationResult, Cdr3poError> {
    let assignments = collect_non_d_assignments(normalized_query, database, options)?;

    annotate_from_assignments(normalized_query, database, options, rev_comp, &assignments)
}

fn collect_non_d_assignments(
    normalized_query: &str,
    database: &GermlineDatabase,
    options: &AnnotationOptions,
) -> Result<Vec<SegmentAssignment>, Cdr3poError> {
    let mut assignments = checked::try_vec_with_capacity(
        database.segments.len(),
        "prototype_assignment_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for (segment_idx, segment) in database
        .segments
        .iter()
        .enumerate()
        .filter(|(_, segment)| segment.kind != GeneSegmentKind::D)
    {
        if let Some(assignment) = assign_segment(normalized_query, segment_idx, segment, options)? {
            checked::try_push(
                &mut assignments,
                assignment,
                "prototype_assignment_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    }
    Ok(assignments)
}

fn annotate_from_assignments(
    normalized_query: &str,
    database: &GermlineDatabase,
    options: &AnnotationOptions,
    rev_comp: bool,
    assignments: &[SegmentAssignment],
) -> Result<PrototypeAnnotationResult, Cdr3poError> {
    let tentative_j_call = best_j_call(normalized_query, database, assignments, None, options)?;
    let j_chain = tentative_j_call
        .as_ref()
        .and_then(|assignment| prototype_chain_prefix(database, &assignment.id));
    let v_call = match tentative_j_call.as_ref() {
        Some(j_call) => {
            // TRUST4 keeps V/J candidates in a 31 nt junction window; do not
            // cap V selection to a tiny tentative J-start offset.
            best_for_kind(
                database,
                assignments,
                GeneSegmentKind::V,
                j_chain,
                Some(j_call.query_start.saturating_add(31)),
            )?
            .or(best_for_kind(
                database,
                assignments,
                GeneSegmentKind::V,
                j_chain,
                None,
            )?)
        }
        None => best_for_kind(database, assignments, GeneSegmentKind::V, None, None)?,
    };
    let v_chain = v_call
        .as_ref()
        .and_then(|assignment| prototype_chain_prefix(database, &assignment.id));
    let j_call = if let Some(v_chain) = v_chain {
        best_j_call(
            normalized_query,
            database,
            assignments,
            Some(v_chain),
            options,
        )?
        .or(tentative_j_call)
    } else {
        tentative_j_call
    };
    let c_call = if let Some(call) = best_c_call(assignments, j_call.as_ref())? {
        Some(call)
    } else {
        rescue_terminal_c_call(normalized_query, database, j_call.as_ref(), options)?
    };
    let junction = annotate_junction(
        database,
        normalized_query,
        v_call.as_ref(),
        j_call.as_ref(),
        options,
    )?;
    let d_call = best_d_call(
        normalized_query,
        database,
        v_call.as_ref(),
        j_call.as_ref(),
        junction.as_ref(),
        options,
    )?;
    let mut warnings =
        checked::try_vec_with_capacity(3, "annotation_result_bytes", Cdr3poOperation::Annotation)?;

    if v_call.is_none() {
        checked::try_push(
            &mut warnings,
            checked::try_string_from_str(
                "no V segment passed the seed threshold",
                "annotation_result_bytes",
                Cdr3poOperation::Annotation,
            )?,
            "annotation_result_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    if j_call.is_none() {
        checked::try_push(
            &mut warnings,
            checked::try_string_from_str(
                "no J segment passed the seed threshold",
                "annotation_result_bytes",
                Cdr3poOperation::Annotation,
            )?,
            "annotation_result_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    if d_call.is_none() {
        checked::try_push(
            &mut warnings,
            checked::try_string_from_str(
                "no D segment assigned between V and J calls",
                "annotation_result_bytes",
                Cdr3poOperation::Annotation,
            )?,
            "annotation_result_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    Ok(PrototypeAnnotationResult {
        query_length: normalized_query.len(),
        rev_comp,
        v_call,
        d_call,
        j_call,
        c_call,
        junction,
        warnings,
    })
}

fn orientation_score(result: &PrototypeAnnotationResult) -> (usize, i32, i32, i32) {
    let assigned_count = [
        result.v_call.as_ref(),
        result.d_call.as_ref(),
        result.j_call.as_ref(),
        result.c_call.as_ref(),
    ]
    .into_iter()
    .filter(Option::is_some)
    .count();
    let v_score = result.v_call.as_ref().map(|call| call.score).unwrap_or(0);
    let d_score = result.d_call.as_ref().map(|call| call.score).unwrap_or(0);
    let j_score = result.j_call.as_ref().map(|call| call.score).unwrap_or(0);
    let c_score = result.c_call.as_ref().map(|call| call.score).unwrap_or(0);

    (
        assigned_count,
        v_score + d_score + j_score + c_score,
        v_score,
        j_score,
    )
}

pub(crate) fn infer_reference_annotation(
    kind: GeneSegmentKind,
    raw_sequence: &str,
    normalized_sequence: &str,
) -> GermlineReferenceAnnotation {
    match kind {
        GeneSegmentKind::V => GermlineReferenceAnnotation {
            v_cdr1: infer_imgt_v_cdr_interval(raw_sequence, 26, 37),
            v_cdr2: infer_imgt_v_cdr_interval(raw_sequence, 55, 64),
            v_cdr3_start: infer_imgt_v_cdr3_start(raw_sequence, normalized_sequence.len()),
            j_cdr3_anchor: None,
        },
        GeneSegmentKind::J => GermlineReferenceAnnotation {
            v_cdr1: None,
            v_cdr2: None,
            v_cdr3_start: None,
            j_cdr3_anchor: infer_j_cdr3_anchor(normalized_sequence),
        },
        GeneSegmentKind::D | GeneSegmentKind::C => GermlineReferenceAnnotation::default(),
    }
}

fn infer_imgt_v_cdr_interval(
    raw_sequence: &str,
    start_codon: usize,
    end_codon: usize,
) -> Option<(usize, usize)> {
    let interval_start = start_codon * 3;
    let interval_end_open = (end_codon + 1) * 3;

    if raw_sequence.len() < interval_end_open {
        return None;
    }

    let mut ungapped_position = 0usize;
    let mut cdr_start = None;
    let mut cdr_end = None;

    for (raw_index, base) in raw_sequence
        .as_bytes()
        .iter()
        .enumerate()
        .take(interval_end_open)
    {
        let is_gap = *base == b'.';

        if raw_index == interval_start {
            cdr_start = Some(ungapped_position);
        }

        if !is_gap {
            ungapped_position += 1;
        }

        if raw_index + 1 == interval_end_open {
            cdr_end = ungapped_position.checked_sub(1);
        }
    }

    match (cdr_start, cdr_end) {
        (Some(start), Some(end)) if start <= end => Some((start, end)),
        _ => None,
    }
}

fn infer_imgt_v_cdr3_start(raw_sequence: &str, normalized_len: usize) -> Option<usize> {
    let imgt_cdr3_start_nt = TRUST4_IMGT_V_CDR3_START_CODON * 3;

    if raw_sequence.len() <= imgt_cdr3_start_nt {
        return None;
    }

    let mut ungapped_position = 0;

    for base in raw_sequence.as_bytes().iter().take(imgt_cdr3_start_nt) {
        if *base != b'.' {
            ungapped_position += 1;
        }
    }

    if ungapped_position >= normalized_len {
        return None;
    }

    Some(ungapped_position)
}

fn infer_j_cdr3_anchor(normalized_sequence: &str) -> Option<usize> {
    if normalized_sequence.len() < 12 {
        return None;
    }

    (0..=normalized_sequence.len().saturating_sub(12))
        .find(|position| is_junction_end_motif(normalized_sequence, *position))
}

fn infer_gene_segment_kind(id: &str) -> Option<GeneSegmentKind> {
    let bytes = id.as_bytes();

    match *bytes.get(3)? {
        b'V' if id.contains('*') => Some(GeneSegmentKind::V),
        b'D' if bytes.get(4).is_some_and(|base| base.is_ascii_digit()) => Some(GeneSegmentKind::D),
        b'J' if id.contains('*') => Some(GeneSegmentKind::J),
        _ if infer_constant_region_kind(id) => Some(GeneSegmentKind::C),
        _ => None,
    }
}

fn infer_constant_region_kind(id: &str) -> bool {
    let bytes = id.as_bytes();
    let Some(prefix) = bytes.get(0..3) else {
        return false;
    };
    let Some(gene_marker) = bytes.get(3) else {
        return false;
    };

    matches!(
        prefix,
        b"IGH" | b"IGK" | b"IGL" | b"TRA" | b"TRB" | b"TRD" | b"TRG"
    ) && !matches!(gene_marker, b'V' | b'J' | b'L')
        && !(*gene_marker == b'D' && bytes.get(4).is_some_and(|base| base.is_ascii_digit()))
}

#[cfg(test)]
pub(crate) fn normalize_dna(sequence: &str) -> String {
    sequence.chars().map(normalize_dna_base).collect()
}

fn normalize_dna_checked(
    sequence: &str,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<String, Cdr3poError> {
    let mut normalized = checked::try_string_with_capacity(sequence.len(), resource, operation)?;
    for base in sequence.chars() {
        checked::try_string_push(
            &mut normalized,
            normalize_dna_base(base),
            resource,
            operation,
        )?;
    }
    Ok(normalized)
}

pub(crate) fn normalize_dna_base(base: char) -> char {
    match base.to_ascii_uppercase() {
        'A' | 'T' | 'C' | 'G' => base.to_ascii_uppercase(),
        _ => 'N',
    }
}

#[cfg(test)]
fn reverse_complement(sequence: &str) -> String {
    sequence.chars().rev().map(complement_base).collect()
}

fn reverse_complement_checked(sequence: &str) -> Result<String, Cdr3poError> {
    let mut reverse = checked::try_string_with_capacity(
        sequence.len(),
        "annotation_query_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for base in sequence.chars().rev() {
        checked::try_string_push(
            &mut reverse,
            complement_base(base),
            "annotation_query_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    Ok(reverse)
}

fn complement_base(base: char) -> char {
    match base.to_ascii_uppercase() {
        'A' => 'T',
        'T' => 'A',
        'C' => 'G',
        'G' => 'C',
        _ => 'N',
    }
}

fn annotate_junction(
    database: &GermlineDatabase,
    query: &str,
    v_call: Option<&SegmentAssignment>,
    j_call: Option<&SegmentAssignment>,
    options: &AnnotationOptions,
) -> Result<Option<JunctionAnnotation>, Cdr3poError> {
    match (v_call, j_call) {
        (Some(v_call), Some(j_call)) => {
            annotate_vj_junction(database, query, v_call, j_call, options)
        }
        (Some(v_call), None) => {
            let Some(v_reference_len) = segment_reference_len(database, v_call) else {
                return Ok(None);
            };
            let v_anchor_hint = reference_v_cdr3_start_in_query(database, query, v_call, options)?;
            annotate_v_only_junction(database, query, v_call, v_reference_len, v_anchor_hint)
        }
        (None, Some(j_call)) => annotate_j_only_junction(query, j_call),
        (None, None) => Ok(None),
    }
}

fn segment_reference_len(
    database: &GermlineDatabase,
    assignment: &SegmentAssignment,
) -> Option<usize> {
    database
        .segment_for_assignment(assignment)
        .map(|segment| segment.sequence.len())
}

fn reference_v_cdr3_start_in_query(
    database: &GermlineDatabase,
    query: &str,
    v_call: &SegmentAssignment,
    options: &AnnotationOptions,
) -> Result<Option<usize>, Cdr3poError> {
    let Some(reference_position) = database
        .reference_annotation_for_assignment(v_call)
        .and_then(|annotation| annotation.v_cdr3_start)
    else {
        return Ok(None);
    };

    reference_position_in_query(database, query, v_call, reference_position, options)
}

fn reference_j_cdr3_end_in_query(
    database: &GermlineDatabase,
    query: &str,
    j_call: &SegmentAssignment,
    options: &AnnotationOptions,
) -> Result<Option<usize>, Cdr3poError> {
    let Some(reference_position) = database
        .reference_annotation_for_assignment(j_call)
        .and_then(|annotation| annotation.j_cdr3_anchor)
    else {
        return Ok(None);
    };

    reference_position_in_query(database, query, j_call, reference_position, options)
}

fn reference_position_in_query(
    database: &GermlineDatabase,
    query: &str,
    assignment: &SegmentAssignment,
    reference_position: usize,
    options: &AnnotationOptions,
) -> Result<Option<usize>, Cdr3poError> {
    let Some(segment) = database.segment_for_assignment(assignment) else {
        return Ok(None);
    };

    if reference_position < assignment.reference_start
        || reference_position >= assignment.reference_end
        || assignment.query_end > query.len()
        || assignment.reference_end > segment.sequence.len()
    {
        return Ok(None);
    }

    map_reference_position_to_query(
        &query[assignment.query_start..assignment.query_end],
        &segment.sequence[assignment.reference_start..assignment.reference_end],
        assignment.query_start,
        assignment.reference_start,
        reference_position,
        options,
    )
}

fn annotate_vj_junction(
    database: &GermlineDatabase,
    query: &str,
    v_call: &SegmentAssignment,
    j_call: &SegmentAssignment,
    options: &AnnotationOptions,
) -> Result<Option<JunctionAnnotation>, Cdr3poError> {
    let v_anchor_hint = reference_v_cdr3_start_in_query(database, query, v_call, options)?
        .filter(|start| *start < query.len() && *start < j_call.query_start);
    let j_anchor_hint = reference_j_cdr3_end_in_query(database, query, j_call, options)?
        .and_then(|start| start.checked_add(3))
        .filter(|end| *end <= query.len());
    let Some(junction_start) = find_junction_start(database, query, v_call, j_call, v_anchor_hint)
    else {
        return Ok(None);
    };
    let junction_end_hint =
        j_anchor_hint.or_else(|| find_junction_end(query, junction_start, j_call));
    let junction_start = junction_end_hint
        .map(|junction_end| {
            adjust_ambiguous_v_gap_junction_start(query, junction_start, junction_end)
        })
        .unwrap_or(junction_start);
    let initial = match junction_end_hint {
        Some(junction_end) => {
            build_junction_annotation_from_range(query, junction_start, junction_end)?
        }
        None => None,
    };

    if initial
        .as_ref()
        .is_some_and(|junction| junction.sequence.len() <= 120)
    {
        return Ok(initial);
    }

    let fallback = match find_downstream_junction_start(query, v_call, j_call) {
        Some(fallback_start) => {
            build_junction_annotation_with_end_hint(query, fallback_start, j_call, j_anchor_hint)?
        }
        None => None,
    };
    Ok(fallback.or(initial))
}

fn adjust_ambiguous_v_gap_junction_start(
    query: &str,
    junction_start: usize,
    junction_end: usize,
) -> usize {
    if junction_end <= junction_start
        || (junction_end - junction_start) % 3 == 0
        || junction_start + 3 > query.len()
        || !is_cysteine_codon(&query[junction_start..junction_start + 3])
    {
        return junction_start;
    }

    let gap_window_start = junction_start.saturating_sub(12);
    if !query.as_bytes()[gap_window_start..junction_start].contains(&b'N') {
        return junction_start;
    }

    (1..=2)
        .map(|shift| junction_start + shift)
        .find(|candidate| {
            junction_end.saturating_sub(*candidate) >= 18 && (junction_end - candidate) % 3 == 0
        })
        .unwrap_or(junction_start)
}

fn annotate_v_only_junction(
    database: &GermlineDatabase,
    query: &str,
    v_call: &SegmentAssignment,
    v_reference_len: usize,
    v_anchor_hint: Option<usize>,
) -> Result<Option<JunctionAnnotation>, Cdr3poError> {
    if v_call.query_end >= query.len() {
        return Ok(None);
    }

    if v_call.reference_end < v_reference_len.saturating_sub(50) {
        return Ok(None);
    }

    let Some(junction_start) =
        find_v_anchor_junction_start(database, query, v_call, query.len(), v_anchor_hint)
    else {
        return Ok(None);
    };
    let Some(junction_end) = find_v_only_junction_end(query, junction_start) else {
        return Ok(None);
    };

    build_junction_annotation_from_range(query, junction_start, junction_end)
}

fn annotate_j_only_junction(
    query: &str,
    j_call: &SegmentAssignment,
) -> Result<Option<JunctionAnnotation>, Cdr3poError> {
    let Some(junction_end_start) = find_junction_end_start(query, 0, j_call) else {
        return Ok(None);
    };
    let junction_start = junction_end_start % 3;
    let junction_end = junction_end_start + 3;

    if junction_end.saturating_sub(junction_start) < 18 {
        return Ok(None);
    }

    build_junction_annotation_from_range(query, junction_start, junction_end)
}

fn build_junction_annotation_with_end_hint(
    query: &str,
    junction_start: usize,
    j_call: &SegmentAssignment,
    junction_end_hint: Option<usize>,
) -> Result<Option<JunctionAnnotation>, Cdr3poError> {
    let Some(junction_end) =
        junction_end_hint.or_else(|| find_junction_end(query, junction_start, j_call))
    else {
        return Ok(None);
    };

    build_junction_annotation_from_range(query, junction_start, junction_end)
}

fn build_junction_annotation_from_range(
    query: &str,
    junction_start: usize,
    junction_end: usize,
) -> Result<Option<JunctionAnnotation>, Cdr3poError> {
    if junction_start >= junction_end
        || junction_end > query.len()
        || junction_end.saturating_sub(junction_start) < 18
    {
        return Ok(None);
    }

    let sequence_slice = &query[junction_start..junction_end];
    let sequence = checked::try_string_from_str(
        sequence_slice,
        "prototype_junction_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let amino_acids = translate_junction(sequence_slice)?;
    let productive = is_productive_junction(&amino_acids);

    Ok(Some(JunctionAnnotation {
        query_start: junction_start,
        query_end: junction_end,
        sequence,
        amino_acids,
        productive,
    }))
}

fn find_downstream_junction_start(
    query: &str,
    v_call: &SegmentAssignment,
    j_call: &SegmentAssignment,
) -> Option<usize> {
    let search_start = v_call.query_end.saturating_sub(3).min(query.len());
    let search_end = j_call.query_start.min(query.len());

    if search_start >= search_end || search_end < 3 {
        return None;
    }

    (search_start..=search_end.saturating_sub(3)).find(|position| {
        is_cysteine_codon(&query[*position..*position + 3])
            && find_junction_end(query, *position, j_call).is_some()
    })
}

fn find_junction_start(
    database: &GermlineDatabase,
    query: &str,
    v_call: &SegmentAssignment,
    j_call: &SegmentAssignment,
    v_anchor_hint: Option<usize>,
) -> Option<usize> {
    if let Some(junction_start) =
        find_v_anchor_junction_start(database, query, v_call, j_call.query_start, v_anchor_hint)
    {
        return Some(junction_start);
    }

    let search_start = v_call.query_end.saturating_sub(120).min(query.len());
    let search_end = v_call.query_end.min(j_call.query_start).min(query.len());

    if search_start >= search_end || search_end < 3 {
        return None;
    }

    let latest_cysteine = (search_start..=search_end.saturating_sub(3))
        .rev()
        .find(|position| is_cysteine_codon(&query[*position..*position + 3]))?;

    Some(upstream_overlapping_cysteine_start(
        query,
        search_start,
        latest_cysteine,
    ))
}

fn find_v_anchor_junction_start(
    database: &GermlineDatabase,
    query: &str,
    v_call: &SegmentAssignment,
    search_end: usize,
    v_anchor_hint: Option<usize>,
) -> Option<usize> {
    let query_len = query.len();
    let search_start = v_call.query_end.saturating_sub(120).min(query_len);
    let motif_search_end = search_end.min(query_len).saturating_sub(9);

    let base_candidate =
        find_cdr3_start_motif(query, search_start, motif_search_end).or_else(|| {
            let cysteine_search_end = v_call.query_end.min(search_end).min(query_len);
            find_latest_cysteine(query, search_start, cysteine_search_end)
        })?;

    let Some(segment) = database.segment_for_assignment(v_call) else {
        return Some(base_candidate);
    };
    let Some(reference_annotation) = database.reference_annotation_for_assignment(v_call) else {
        return Some(base_candidate);
    };
    let Some(reference_anchor) = reference_annotation.v_cdr3_start else {
        return Some(base_candidate);
    };
    if reference_anchor >= segment.sequence.len() {
        return Some(base_candidate);
    }

    let reference_suffix = &segment.sequence[reference_anchor..];
    let mut best_candidate = base_candidate;
    let mut best_score = matching_prefix_len(
        query[base_candidate..].as_bytes(),
        reference_suffix.as_bytes(),
    );

    if let Some(hint) = v_anchor_hint {
        best_candidate = pick_better_v_anchor_candidate(
            query,
            reference_suffix,
            search_start,
            search_end,
            hint,
            best_candidate,
            &mut best_score,
        );
    }

    for offset in 1..=3 {
        for candidate in [
            base_candidate.saturating_sub(offset),
            base_candidate.saturating_add(offset),
        ] {
            if candidate < query_len && candidate >= search_start && candidate <= search_end {
                let score =
                    matching_prefix_len(query[candidate..].as_bytes(), reference_suffix.as_bytes());
                if score > best_score || (score == best_score && candidate > best_candidate) {
                    best_candidate = candidate;
                    best_score = score;
                }
            }
        }
    }

    Some(best_candidate)
}

fn pick_better_v_anchor_candidate(
    query: &str,
    reference_suffix: &str,
    search_start: usize,
    search_end: usize,
    hint: usize,
    current_best: usize,
    best_score: &mut usize,
) -> usize {
    let mut best_candidate = current_best;

    for offset in 0..=3 {
        for candidate in [hint.saturating_sub(offset), hint.saturating_add(offset)] {
            if candidate < query.len() && candidate >= search_start && candidate <= search_end {
                let score =
                    matching_prefix_len(query[candidate..].as_bytes(), reference_suffix.as_bytes());
                if score > *best_score || (score == *best_score && candidate > best_candidate) {
                    *best_score = score;
                    best_candidate = candidate;
                }
            }
        }
    }

    best_candidate
}

fn find_cdr3_start_motif(query: &str, search_start: usize, search_end: usize) -> Option<usize> {
    if search_start > search_end || search_end + 9 > query.len() {
        return None;
    }

    for position in (search_start..=search_end).rev() {
        if translate_codon(&query[position..position + 3]) == 'Y'
            && translate_codon(&query[position + 3..position + 6]) == 'Y'
            && translate_codon(&query[position + 6..position + 9]) == 'C'
        {
            return Some(position + 6);
        }
    }

    for position in (search_start..=search_end).rev() {
        if translate_codon(&query[position..position + 3]) == 'Y'
            && translate_codon(&query[position + 6..position + 9]) == 'C'
        {
            return Some(position + 6);
        }
    }

    for position in (search_start..=search_end).rev() {
        if translate_codon(&query[position + 3..position + 6]) == 'Y'
            && translate_codon(&query[position + 6..position + 9]) == 'C'
        {
            return Some(position + 6);
        }
    }

    None
}

fn find_latest_cysteine(query: &str, search_start: usize, search_end: usize) -> Option<usize> {
    if search_start >= search_end || search_end < 3 {
        return None;
    }

    (search_start..=search_end.saturating_sub(3))
        .rev()
        .find(|position| is_cysteine_codon(&query[*position..*position + 3]))
}

fn upstream_overlapping_cysteine_start(query: &str, search_start: usize, position: usize) -> usize {
    let mut start = position;

    while start > search_start {
        let overlap_start = search_start.max(start.saturating_sub(2));
        let upstream = (overlap_start..start)
            .find(|candidate| is_cysteine_codon(&query[*candidate..*candidate + 3]));

        if let Some(upstream) = upstream {
            start = upstream;
        } else {
            break;
        }
    }

    start
}

fn is_cysteine_codon(codon: &str) -> bool {
    matches!(codon, "TGT" | "TGC")
}

fn find_junction_end(
    query: &str,
    junction_start: usize,
    j_call: &SegmentAssignment,
) -> Option<usize> {
    find_junction_end_start(query, junction_start, j_call).map(|position| position + 3)
}

fn find_junction_end_start(
    query: &str,
    junction_start: usize,
    j_call: &SegmentAssignment,
) -> Option<usize> {
    let search_start = j_call.query_start.saturating_sub(18).max(junction_start);
    let search_end = (j_call.query_end + 12).min(query.len());

    if search_start >= search_end || search_end < 12 {
        return None;
    }

    (search_start..=search_end.saturating_sub(12))
        .find(|position| is_junction_end_motif(query, *position))
}

fn find_v_only_junction_end(query: &str, junction_start: usize) -> Option<usize> {
    if junction_start + 3 > query.len() {
        return None;
    }

    for position in (junction_start + 18..=query.len().saturating_sub(3)).step_by(3) {
        if query.len().saturating_sub(position + 3) <= 12
            && matches!(translate_codon(&query[position..position + 3]), 'W' | 'F')
        {
            return Some(position + 3);
        }
    }

    let frame_trim = (query.len() - junction_start) % 3;
    let junction_end = query.len() - frame_trim;

    if junction_end > junction_start {
        Some(junction_end)
    } else {
        None
    }
}

fn is_junction_end_motif(query: &str, position: usize) -> bool {
    let first = translate_codon(&query[position..position + 3]);
    let second = translate_codon(&query[position + 3..position + 6]);
    let fourth = translate_codon(&query[position + 9..position + 12]);

    matches!(first, 'W' | 'F') && second == 'G' && fourth == 'G'
}

fn translate_junction(sequence: &str) -> Result<String, Cdr3poError> {
    if sequence.len() % 3 != 0 {
        return checked::try_string_from_str(
            "out_of_frame",
            "prototype_junction_bytes",
            Cdr3poOperation::Annotation,
        );
    }

    let mut amino_acids = checked::try_string_with_capacity(
        sequence.len() / 3,
        "prototype_junction_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for codon in sequence.as_bytes().chunks_exact(3) {
        checked::try_string_push(
            &mut amino_acids,
            translate_codon(std::str::from_utf8(codon).unwrap_or("NNN")),
            "prototype_junction_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    Ok(amino_acids)
}

fn is_productive_junction(amino_acids: &str) -> bool {
    !amino_acids.is_empty()
        && amino_acids
            .chars()
            .all(|amino_acid| amino_acid.is_ascii_uppercase())
}

fn translate_codon(codon: &str) -> char {
    match codon {
        "AAA" | "AAG" => 'K',
        "AAC" | "AAT" => 'N',
        "ACA" | "ACC" | "ACG" | "ACT" => 'T',
        "AGA" | "AGG" => 'R',
        "AGC" | "AGT" => 'S',
        "ATA" | "ATC" | "ATT" => 'I',
        "ATG" => 'M',
        "CAA" | "CAG" => 'Q',
        "CAC" | "CAT" => 'H',
        "CCA" | "CCC" | "CCG" | "CCT" => 'P',
        "CGA" | "CGC" | "CGG" | "CGT" => 'R',
        "CTA" | "CTC" | "CTG" | "CTT" => 'L',
        "GAA" | "GAG" => 'E',
        "GAC" | "GAT" => 'D',
        "GCA" | "GCC" | "GCG" | "GCT" => 'A',
        "GGA" | "GGC" | "GGG" | "GGT" => 'G',
        "GTA" | "GTC" | "GTG" | "GTT" => 'V',
        "TAA" | "TAG" | "TGA" => '_',
        "TAC" | "TAT" => 'Y',
        "TCA" | "TCC" | "TCG" | "TCT" => 'S',
        "TGC" | "TGT" => 'C',
        "TGG" => 'W',
        "TTA" | "TTG" => 'L',
        "TTC" | "TTT" => 'F',
        _ => '?',
    }
}

#[cfg(test)]
pub(crate) fn normalize_germline_sequence(sequence: &str) -> String {
    normalize_dna(&sequence.replace('.', ""))
}

fn assign_segment(
    query: &str,
    segment_idx: usize,
    segment: &GermlineSegment,
    options: &AnnotationOptions,
) -> Result<Option<SegmentAssignment>, Cdr3poError> {
    if query.len() < options.kmer_size || segment.sequence.len() < options.kmer_size {
        return Ok(None);
    }

    let seeds = collect_seed_hits(query, &segment.sequence, options.kmer_size)?;

    let min_seed_count = match segment.kind {
        GeneSegmentKind::D => 1,
        GeneSegmentKind::V | GeneSegmentKind::J | GeneSegmentKind::C => options.min_seed_count,
    };

    if seeds.len() < min_seed_count {
        return Ok(None);
    }

    let chained_seeds = best_diagonal_seed_chain(&seeds, options.kmer_size)?;

    if chained_seeds.len() < min_seed_count {
        return Ok(None);
    }

    let mut query_start = chained_seeds
        .iter()
        .map(|seed| seed.query_position)
        .min()
        .unwrap_or(0);
    let mut query_end = chained_seeds
        .iter()
        .map(|seed| seed.query_position + options.kmer_size)
        .max()
        .unwrap_or(query.len())
        .min(query.len());
    let mut reference_start = chained_seeds
        .iter()
        .map(|seed| seed.reference_position)
        .min()
        .unwrap_or(0);
    let mut reference_end = chained_seeds
        .iter()
        .map(|seed| seed.reference_position + options.kmer_size)
        .max()
        .unwrap_or(segment.sequence.len())
        .min(segment.sequence.len());
    if segment.kind == GeneSegmentKind::V {
        let left_extension = query_start.min(reference_start);
        query_start -= left_extension;
        reference_start -= left_extension;

        let right_extension = (query.len() - query_end).min(segment.sequence.len() - reference_end);
        query_end += right_extension;
        reference_end += right_extension;
    }

    let alignment = score_banded_global_overlap(
        &query[query_start..query_end],
        &segment.sequence[reference_start..reference_end],
        query_start,
        reference_start,
        options,
    )?;
    let seed_score = checked::usize_to_i32(
        chained_seeds.len(),
        "prototype_seed_count",
        Cdr3poOperation::Annotation,
    )?;

    Ok(Some(SegmentAssignment {
        segment_idx,
        id: checked::try_string_from_str(
            &segment.id,
            "prototype_assignment_bytes",
            Cdr3poOperation::Annotation,
        )?,
        kind: segment.kind,
        score: alignment.score.checked_add(seed_score).ok_or_else(|| {
            Cdr3poError::resource_limit_for_operation(
                "prototype_alignment_score",
                u64::MAX,
                u64::MAX,
                Cdr3poOperation::Annotation,
            )
        })?,
        seed_count: chained_seeds.len(),
        query_start: alignment.query_start,
        query_end: alignment.query_end,
        reference_start: alignment.reference_start,
        reference_end: alignment.reference_end,
        identity_matches: alignment.identity_matches,
        alignment_length: alignment.alignment_length,
    }))
}

fn collect_seed_hits(
    query: &str,
    reference: &str,
    kmer_size: usize,
) -> Result<Vec<SeedHit>, Cdr3poError> {
    let mut reference_index: HashMap<&str, Vec<usize>> = HashMap::new();
    let reference_kmer_count = reference.len() - kmer_size + 1;
    checked::try_hash_map_reserve(
        &mut reference_index,
        reference_kmer_count,
        "prototype_seed_index_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for reference_position in 0..=reference.len() - kmer_size {
        let kmer = &reference[reference_position..reference_position + kmer_size];

        if kmer.contains('N') {
            continue;
        }

        checked::try_hash_map_entry_vec_push(
            &mut reference_index,
            kmer,
            reference_position,
            "prototype_seed_index_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    let mut seeds = checked::try_vec_with_capacity(
        query.len() - kmer_size + 1,
        "prototype_seed_hits_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for query_position in 0..=query.len() - kmer_size {
        let kmer = &query[query_position..query_position + kmer_size];

        if kmer.contains('N') {
            continue;
        }

        if let Some(reference_positions) = reference_index.get(kmer) {
            for reference_position in reference_positions {
                checked::try_push(
                    &mut seeds,
                    SeedHit {
                        query_position,
                        reference_position: *reference_position,
                    },
                    "prototype_seed_hits_bytes",
                    Cdr3poOperation::Annotation,
                )?;
            }
        }
    }

    Ok(seeds)
}

fn best_concordant_seed_chain(
    seeds: &[SeedHit],
    kmer_size: usize,
) -> Result<Vec<SeedHit>, Cdr3poError> {
    let mut diagonal_groups: HashMap<isize, Vec<SeedHit>> = HashMap::new();
    checked::try_hash_map_reserve(
        &mut diagonal_groups,
        seeds.len(),
        "prototype_seed_chain_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for seed in seeds {
        let diagonal = seed_diagonal(seed)?;
        checked::try_hash_map_entry_vec_push(
            &mut diagonal_groups,
            diagonal,
            *seed,
            "prototype_seed_chain_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    let mut best_chain = Vec::new();
    let mut concordant_group = checked::try_vec_with_capacity(
        seeds.len(),
        "prototype_seed_chain_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut previous_diagonal: Option<isize> = None;

    let mut diagonals = checked::try_vec_with_capacity(
        diagonal_groups.len(),
        "prototype_seed_chain_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for entry in diagonal_groups {
        checked::try_push(
            &mut diagonals,
            entry,
            "prototype_seed_chain_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    diagonals.sort_by_key(|(diagonal, _)| *diagonal);

    for (diagonal, diagonal_seeds) in diagonals {
        if previous_diagonal.is_some_and(|previous| diagonal - previous > TRUST4_SEED_CHAIN_RADIUS)
            && !concordant_group.is_empty()
        {
            let candidate = longest_increasing_seed_chain(&concordant_group, kmer_size)?;

            if is_better_seed_chain(&candidate, &best_chain) {
                best_chain = candidate;
            }

            concordant_group.clear();
        }

        checked::try_reserve(
            &mut concordant_group,
            diagonal_seeds.len(),
            "prototype_seed_chain_bytes",
            Cdr3poOperation::Annotation,
        )?;
        concordant_group.extend(diagonal_seeds);
        previous_diagonal = Some(diagonal);
    }

    if !concordant_group.is_empty() {
        let candidate = longest_increasing_seed_chain(&concordant_group, kmer_size)?;

        if is_better_seed_chain(&candidate, &best_chain) {
            best_chain = candidate;
        }
    }

    Ok(best_chain)
}

fn longest_increasing_seed_chain(
    seeds: &[SeedHit],
    kmer_size: usize,
) -> Result<Vec<SeedHit>, Cdr3poError> {
    if seeds.is_empty() {
        return Ok(Vec::new());
    }

    let mut ordered = checked::try_vec_from_slice(
        seeds,
        "prototype_seed_chain_bytes",
        Cdr3poOperation::Annotation,
    )?;
    ordered.sort_by_key(|seed| (seed.reference_position, seed.query_position));

    let mut lengths = checked::try_vec_filled(
        ordered.len(),
        1usize,
        "prototype_seed_chain_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut previous = checked::try_vec_filled(
        ordered.len(),
        None::<usize>,
        "prototype_seed_chain_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for index in 0..ordered.len() {
        for candidate_previous in 0..index {
            if ordered[index].query_position
                >= ordered[candidate_previous].query_position + kmer_size
                && ordered[index].reference_position
                    >= ordered[candidate_previous].reference_position + kmer_size
                && lengths[candidate_previous] + 1 > lengths[index]
            {
                lengths[index] = lengths[candidate_previous] + 1;
                previous[index] = Some(candidate_previous);
            }
        }
    }

    let mut best_index = 0;

    for index in 1..ordered.len() {
        if lengths[index] > lengths[best_index]
            || (lengths[index] == lengths[best_index]
                && (
                    ordered[index].query_position,
                    ordered[index].reference_position,
                ) < (
                    ordered[best_index].query_position,
                    ordered[best_index].reference_position,
                ))
        {
            best_index = index;
        }
    }

    let mut chain = checked::try_vec_with_capacity(
        lengths[best_index],
        "prototype_seed_chain_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut current = Some(best_index);

    while let Some(index) = current {
        checked::try_push(
            &mut chain,
            ordered[index],
            "prototype_seed_chain_bytes",
            Cdr3poOperation::Annotation,
        )?;
        current = previous[index];
    }

    chain.reverse();
    Ok(chain)
}

fn is_better_seed_chain(candidate: &[SeedHit], current: &[SeedHit]) -> bool {
    if candidate.len() != current.len() {
        return candidate.len() > current.len();
    }

    candidate
        .first()
        .map(|seed| (seed.query_position, seed.reference_position))
        < current
            .first()
            .map(|seed| (seed.query_position, seed.reference_position))
}

fn best_diagonal_seed_chain(
    seeds: &[SeedHit],
    kmer_size: usize,
) -> Result<Vec<SeedHit>, Cdr3poError> {
    let mut diagonals: HashMap<isize, Vec<SeedHit>> = HashMap::new();
    checked::try_hash_map_reserve(
        &mut diagonals,
        seeds.len(),
        "prototype_seed_chain_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for seed in seeds {
        let diagonal = seed_diagonal(seed)?;
        checked::try_hash_map_entry_vec_push(
            &mut diagonals,
            diagonal,
            *seed,
            "prototype_seed_chain_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    let mut ordered_diagonals = checked::try_vec_with_capacity(
        diagonals.len(),
        "prototype_seed_chain_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for entry in diagonals {
        checked::try_push(
            &mut ordered_diagonals,
            entry,
            "prototype_seed_chain_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    ordered_diagonals.sort_by_key(|(diagonal, _)| *diagonal);

    let mut best_chain = Vec::new();
    for (_, mut diagonal_seeds) in ordered_diagonals {
        diagonal_seeds.sort_by_key(|seed| (seed.query_position, seed.reference_position));
        let candidate = non_overlapping_seed_chain(&diagonal_seeds, kmer_size)?;
        if candidate.len() > best_chain.len() {
            best_chain = candidate;
        }
    }
    Ok(best_chain)
}

fn seed_diagonal(seed: &SeedHit) -> Result<isize, Cdr3poError> {
    let query_position = checked::usize_to_isize(
        seed.query_position,
        "prototype_seed_coordinate",
        Cdr3poOperation::Annotation,
    )?;
    let reference_position = checked::usize_to_isize(
        seed.reference_position,
        "prototype_seed_coordinate",
        Cdr3poOperation::Annotation,
    )?;
    query_position
        .checked_sub(reference_position)
        .ok_or_else(|| {
            Cdr3poError::resource_limit_for_operation(
                "prototype_seed_coordinate",
                u64::MAX,
                u64::MAX,
                Cdr3poOperation::Annotation,
            )
        })
}

fn non_overlapping_seed_chain(
    seeds: &[SeedHit],
    kmer_size: usize,
) -> Result<Vec<SeedHit>, Cdr3poError> {
    let mut chain = checked::try_vec_with_capacity(
        seeds.len(),
        "prototype_seed_chain_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut last_query_end = 0;
    let mut last_reference_end = 0;

    for seed in seeds {
        if chain.is_empty()
            || (seed.query_position >= last_query_end
                && seed.reference_position >= last_reference_end)
        {
            last_query_end = seed.query_position + kmer_size;
            last_reference_end = seed.reference_position + kmer_size;
            checked::try_push(
                &mut chain,
                *seed,
                "prototype_seed_chain_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    }

    Ok(chain)
}

fn score_banded_global_overlap(
    query_window: &str,
    reference_window: &str,
    query_offset: usize,
    reference_offset: usize,
    options: &AnnotationOptions,
) -> Result<AlignmentScore, Cdr3poError> {
    let query_bytes = query_window.as_bytes();
    let reference_bytes = reference_window.as_bytes();
    let rows = checked::checked_add(
        query_bytes.len(),
        1,
        "prototype_alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let cols = checked::checked_add(
        reference_bytes.len(),
        1,
        "prototype_alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let band_width = options
        .band_width
        .max(query_bytes.len().abs_diff(reference_bytes.len()));
    let unreachable = i32::MIN / 4;
    let matrix_len = prototype_matrix_len(query_bytes.len(), reference_bytes.len())?;
    let mut scores = checked::try_vec_filled(
        matrix_len,
        unreachable,
        "prototype_alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;

    scores[0] = 0;

    for row in 1..rows {
        if within_band(row, 0, band_width) && scores[matrix_index(row - 1, 0, cols)] != unreachable
        {
            let index = matrix_index(row, 0, cols);
            scores[index] = scores[matrix_index(row - 1, 0, cols)] + options.gap_score;
        }
    }

    for col in 1..cols {
        if within_band(0, col, band_width) && scores[matrix_index(0, col - 1, cols)] != unreachable
        {
            let index = matrix_index(0, col, cols);
            scores[index] = scores[matrix_index(0, col - 1, cols)] + options.gap_score;
        }
    }

    for row in 1..rows {
        for col in 1..cols {
            if !within_band(row, col, band_width) {
                continue;
            }

            let substitution = if reference_bytes[col - 1] == query_bytes[row - 1] {
                options.match_score
            } else {
                options.mismatch_score
            };
            let diagonal = add_score(
                scores[matrix_index(row - 1, col - 1, cols)],
                substitution,
                unreachable,
            );
            let deletion = add_score(
                scores[matrix_index(row - 1, col, cols)],
                options.gap_score,
                unreachable,
            );
            let insertion = add_score(
                scores[matrix_index(row, col - 1, cols)],
                options.gap_score,
                unreachable,
            );
            scores[matrix_index(row, col, cols)] = diagonal.max(deletion).max(insertion);
        }
    }

    let mut row = query_bytes.len();
    let mut col = reference_bytes.len();
    let mut identity_matches = 0;
    let mut alignment_length = 0;

    while row > 0 || col > 0 {
        if row > 0 && col > 0 {
            let substitution = if query_bytes[row - 1] == reference_bytes[col - 1] {
                options.match_score
            } else {
                options.mismatch_score
            };

            if scores[matrix_index(row, col, cols)]
                == add_score(
                    scores[matrix_index(row - 1, col - 1, cols)],
                    substitution,
                    unreachable,
                )
            {
                if query_bytes[row - 1] == reference_bytes[col - 1] {
                    identity_matches += 1;
                }
                alignment_length += 1;
                row -= 1;
                col -= 1;
                continue;
            }
        }

        if row > 0
            && scores[matrix_index(row, col, cols)]
                == add_score(
                    scores[matrix_index(row - 1, col, cols)],
                    options.gap_score,
                    unreachable,
                )
        {
            alignment_length += 1;
            row -= 1;
        } else if col > 0 {
            alignment_length += 1;
            col -= 1;
        } else {
            break;
        }
    }

    Ok(AlignmentScore {
        score: scores[matrix_index(query_bytes.len(), reference_bytes.len(), cols)],
        query_start: query_offset,
        query_end: query_offset + query_window.len(),
        reference_start: reference_offset,
        reference_end: reference_offset + reference_window.len(),
        identity_matches,
        alignment_length,
    })
}

fn map_reference_position_to_query(
    query_window: &str,
    reference_window: &str,
    query_offset: usize,
    reference_offset: usize,
    reference_position: usize,
    options: &AnnotationOptions,
) -> Result<Option<usize>, Cdr3poError> {
    let alignment = trace_banded_global_overlap(query_window, reference_window, options)?;
    let mut query_position = query_offset;
    let mut current_reference_position = reference_offset;

    for (step_index, step) in alignment.iter().copied().enumerate() {
        match step {
            AlignmentStep::Aligned => {
                if current_reference_position == reference_position {
                    return Ok(if has_nearby_alignment_indel(&alignment, step_index) {
                        None
                    } else {
                        Some(query_position)
                    });
                }
                query_position += 1;
                current_reference_position += 1;
            }
            AlignmentStep::QueryOnly => {
                query_position += 1;
            }
            AlignmentStep::ReferenceOnly => {
                if current_reference_position == reference_position {
                    return Ok(if has_nearby_alignment_indel(&alignment, step_index) {
                        None
                    } else {
                        Some(query_position)
                    });
                }
                current_reference_position += 1;
            }
        }
    }

    if current_reference_position == reference_position {
        Ok(Some(query_position))
    } else {
        Ok(None)
    }
}

fn has_nearby_alignment_indel(alignment: &[AlignmentStep], step_index: usize) -> bool {
    let window_start = step_index.saturating_sub(6);

    alignment[window_start..=step_index]
        .iter()
        .any(|step| *step != AlignmentStep::Aligned)
}

fn trace_banded_global_overlap(
    query_window: &str,
    reference_window: &str,
    options: &AnnotationOptions,
) -> Result<Vec<AlignmentStep>, Cdr3poError> {
    let query_bytes = query_window.as_bytes();
    let reference_bytes = reference_window.as_bytes();
    let rows = checked::checked_add(
        query_bytes.len(),
        1,
        "prototype_alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let cols = checked::checked_add(
        reference_bytes.len(),
        1,
        "prototype_alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let band_width = options
        .band_width
        .max(query_bytes.len().abs_diff(reference_bytes.len()));
    let unreachable = i32::MIN / 4;
    let matrix_len = prototype_matrix_len(query_bytes.len(), reference_bytes.len())?;
    let mut scores = checked::try_vec_filled(
        matrix_len,
        unreachable,
        "prototype_alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;

    scores[0] = 0;

    for row in 1..rows {
        if within_band(row, 0, band_width) && scores[matrix_index(row - 1, 0, cols)] != unreachable
        {
            let index = matrix_index(row, 0, cols);
            scores[index] = scores[matrix_index(row - 1, 0, cols)] + options.gap_score;
        }
    }

    for col in 1..cols {
        if within_band(0, col, band_width) && scores[matrix_index(0, col - 1, cols)] != unreachable
        {
            let index = matrix_index(0, col, cols);
            scores[index] = scores[matrix_index(0, col - 1, cols)] + options.gap_score;
        }
    }

    for row in 1..rows {
        for col in 1..cols {
            if !within_band(row, col, band_width) {
                continue;
            }

            let substitution = if reference_bytes[col - 1] == query_bytes[row - 1] {
                options.match_score
            } else {
                options.mismatch_score
            };
            let diagonal = add_score(
                scores[matrix_index(row - 1, col - 1, cols)],
                substitution,
                unreachable,
            );
            let deletion = add_score(
                scores[matrix_index(row - 1, col, cols)],
                options.gap_score,
                unreachable,
            );
            let insertion = add_score(
                scores[matrix_index(row, col - 1, cols)],
                options.gap_score,
                unreachable,
            );
            scores[matrix_index(row, col, cols)] = diagonal.max(deletion).max(insertion);
        }
    }

    let mut row = query_bytes.len();
    let mut col = reference_bytes.len();
    let alignment_capacity = checked::checked_add(
        query_bytes.len(),
        reference_bytes.len(),
        "prototype_alignment_trace_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut alignment = checked::try_vec_with_capacity(
        alignment_capacity,
        "prototype_alignment_trace_bytes",
        Cdr3poOperation::Annotation,
    )?;

    while row > 0 || col > 0 {
        if row > 0 && col > 0 {
            let substitution = if query_bytes[row - 1] == reference_bytes[col - 1] {
                options.match_score
            } else {
                options.mismatch_score
            };

            if scores[matrix_index(row, col, cols)]
                == add_score(
                    scores[matrix_index(row - 1, col - 1, cols)],
                    substitution,
                    unreachable,
                )
            {
                checked::try_push(
                    &mut alignment,
                    AlignmentStep::Aligned,
                    "prototype_alignment_trace_bytes",
                    Cdr3poOperation::Annotation,
                )?;
                row -= 1;
                col -= 1;
                continue;
            }
        }

        if row > 0
            && scores[matrix_index(row, col, cols)]
                == add_score(
                    scores[matrix_index(row - 1, col, cols)],
                    options.gap_score,
                    unreachable,
                )
        {
            checked::try_push(
                &mut alignment,
                AlignmentStep::QueryOnly,
                "prototype_alignment_trace_bytes",
                Cdr3poOperation::Annotation,
            )?;
            row -= 1;
        } else if col > 0 {
            checked::try_push(
                &mut alignment,
                AlignmentStep::ReferenceOnly,
                "prototype_alignment_trace_bytes",
                Cdr3poOperation::Annotation,
            )?;
            col -= 1;
        } else {
            break;
        }
    }

    alignment.reverse();
    Ok(alignment)
}

fn score_local_overlap(
    query_window: &str,
    reference_window: &str,
    query_offset: usize,
    reference_offset: usize,
    options: &AnnotationOptions,
) -> Result<Option<AlignmentScore>, Cdr3poError> {
    let query_bytes = query_window.as_bytes();
    let reference_bytes = reference_window.as_bytes();
    let rows = checked::checked_add(
        query_bytes.len(),
        1,
        "prototype_alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let cols = checked::checked_add(
        reference_bytes.len(),
        1,
        "prototype_alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let matrix_len = prototype_matrix_len(query_bytes.len(), reference_bytes.len())?;
    let mut scores = checked::try_vec_filled(
        matrix_len,
        0,
        "prototype_alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut best_score = 0;
    let mut best_row = 0;
    let mut best_col = 0;

    for row in 1..rows {
        for col in 1..cols {
            let substitution = if query_bytes[row - 1] == reference_bytes[col - 1] {
                options.local_match_score
            } else {
                options.local_mismatch_score
            };
            let diagonal = scores[matrix_index(row - 1, col - 1, cols)] + substitution;
            let deletion = scores[matrix_index(row - 1, col, cols)] + options.gap_score;
            let insertion = scores[matrix_index(row, col - 1, cols)] + options.gap_score;
            scores[matrix_index(row, col, cols)] = 0.max(diagonal).max(deletion).max(insertion);

            if scores[matrix_index(row, col, cols)] >= best_score {
                best_score = scores[matrix_index(row, col, cols)];
                best_row = row;
                best_col = col;
            }
        }
    }

    if best_score <= 0 {
        return Ok(None);
    }

    let mut row = best_row;
    let mut col = best_col;
    let mut identity_matches = 0;
    let mut alignment_length = 0;

    while row > 0 && col > 0 && scores[matrix_index(row, col, cols)] > 0 {
        let substitution = if reference_bytes[col - 1] == query_bytes[row - 1] {
            options.local_match_score
        } else {
            options.local_mismatch_score
        };

        if scores[matrix_index(row, col, cols)]
            == scores[matrix_index(row - 1, col - 1, cols)] + substitution
        {
            if query_bytes[row - 1] == reference_bytes[col - 1] {
                identity_matches += 1;
            }
            alignment_length += 1;
            row -= 1;
            col -= 1;
        } else if scores[matrix_index(row, col, cols)]
            == scores[matrix_index(row - 1, col, cols)] + options.gap_score
        {
            alignment_length += 1;
            row -= 1;
        } else {
            alignment_length += 1;
            col -= 1;
        }
    }

    Ok(Some(AlignmentScore {
        score: best_score,
        query_start: query_offset + row,
        query_end: query_offset + best_row,
        reference_start: reference_offset + col,
        reference_end: reference_offset + best_col,
        identity_matches,
        alignment_length,
    }))
}

fn prototype_matrix_len(query_len: usize, reference_len: usize) -> Result<usize, Cdr3poError> {
    checked::matrix_len(
        query_len,
        reference_len,
        "prototype_alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )
}

fn matrix_index(row: usize, col: usize, columns: usize) -> usize {
    row * columns + col
}

fn within_band(row: usize, col: usize, band_width: usize) -> bool {
    row.abs_diff(col) <= band_width
}

fn add_score(score: i32, delta: i32, unreachable: i32) -> i32 {
    if score == unreachable {
        unreachable
    } else {
        score + delta
    }
}

fn best_for_kind(
    database: &GermlineDatabase,
    assignments: &[SegmentAssignment],
    kind: GeneSegmentKind,
    required_chain: Option<&str>,
    max_query_end: Option<usize>,
) -> Result<Option<SegmentAssignment>, Cdr3poError> {
    assignments
        .iter()
        .filter(|assignment| assignment.kind == kind)
        .filter(|assignment| matches_prototype_chain(database, &assignment.id, required_chain))
        .filter(|assignment| max_query_end.is_none_or(|max_end| assignment.query_end <= max_end))
        .fold(None, |best, assignment| match best {
            Some(best_assignment)
                if !is_better_gene_assignment(assignment, best_assignment, &kind) =>
            {
                Some(best_assignment)
            }
            _ => Some(assignment),
        })
        .map(clone_segment_assignment)
        .transpose()
}

fn ranked_candidates_for_kind(
    assignments: &[SegmentAssignment],
    kind: GeneSegmentKind,
    limit: usize,
) -> Result<Vec<SegmentAssignment>, Cdr3poError> {
    let mut candidates = checked::try_vec_with_capacity(
        assignments.len().min(limit),
        "prototype_diagnostic_candidate_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for assignment in assignments
        .iter()
        .filter(|assignment| assignment.kind == kind)
    {
        checked::try_push(
            &mut candidates,
            clone_segment_assignment(assignment)?,
            "prototype_diagnostic_candidate_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    candidates.sort_by(|left, right| compare_gene_assignments(left, right, &kind));
    candidates.truncate(limit);
    Ok(candidates)
}

fn clone_segment_assignment(
    assignment: &SegmentAssignment,
) -> Result<SegmentAssignment, Cdr3poError> {
    Ok(SegmentAssignment {
        segment_idx: assignment.segment_idx,
        id: checked::try_string_from_str(
            &assignment.id,
            "prototype_assignment_bytes",
            Cdr3poOperation::Annotation,
        )?,
        kind: assignment.kind,
        score: assignment.score,
        seed_count: assignment.seed_count,
        query_start: assignment.query_start,
        query_end: assignment.query_end,
        reference_start: assignment.reference_start,
        reference_end: assignment.reference_end,
        identity_matches: assignment.identity_matches,
        alignment_length: assignment.alignment_length,
    })
}

fn compare_gene_assignments(
    left: &SegmentAssignment,
    right: &SegmentAssignment,
    kind: &GeneSegmentKind,
) -> Ordering {
    right
        .identity_matches
        .cmp(&left.identity_matches)
        .then_with(|| alignment_similarity(right).total_cmp(&alignment_similarity(left)))
        .then_with(|| {
            right
                .query_end
                .saturating_sub(right.query_start)
                .cmp(&left.query_end.saturating_sub(left.query_start))
        })
        .then_with(|| {
            if *kind != GeneSegmentKind::C {
                is_trust4_paralog_like(&left.id).cmp(&is_trust4_paralog_like(&right.id))
            } else {
                Ordering::Equal
            }
        })
        .then_with(|| left.id.cmp(&right.id))
}

fn best_j_call(
    query: &str,
    database: &GermlineDatabase,
    assignments: &[SegmentAssignment],
    required_chain: Option<&str>,
    options: &AnnotationOptions,
) -> Result<Option<SegmentAssignment>, Cdr3poError> {
    let Some(initial) = best_for_kind(
        database,
        assignments,
        GeneSegmentKind::J,
        required_chain,
        None,
    )?
    else {
        return Ok(None);
    };
    let family = allele_family(&initial.id).unwrap_or(initial.id.as_str());
    let family = checked::try_string_from_str(
        family,
        "prototype_assignment_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut best = refined_j_assignment(query, database, &initial, options)?.unwrap_or(initial);
    let Some(mut best_score) = extended_assignment_score(query, database, &best, options)? else {
        return Ok(None);
    };

    for assignment in assignments
        .iter()
        .filter(|assignment| assignment.kind == GeneSegmentKind::J)
        .filter(|assignment| matches_prototype_chain(database, &assignment.id, required_chain))
        .filter(|assignment| {
            allele_family(&assignment.id).unwrap_or(assignment.id.as_str()) == family.as_str()
        })
    {
        let candidate = match refined_j_assignment(query, database, assignment, options)? {
            Some(candidate) => candidate,
            None => clone_segment_assignment(assignment)?,
        };
        let Some(candidate_score) =
            extended_assignment_score(query, database, &candidate, options)?
        else {
            continue;
        };

        if is_better_extended_gene_score(&candidate_score, &best_score) {
            best = candidate;
            best_score = candidate_score;
        }
    }

    Ok(Some(best))
}

fn refined_j_assignment(
    query: &str,
    database: &GermlineDatabase,
    assignment: &SegmentAssignment,
    options: &AnnotationOptions,
) -> Result<Option<SegmentAssignment>, Cdr3poError> {
    let Some(segment) = database
        .segment_for_assignment(assignment)
        .filter(|segment| segment.kind == GeneSegmentKind::J)
    else {
        return Ok(None);
    };
    let Some(concordant_assignment) =
        assign_j_segment_with_concordant_chain(query, assignment.segment_idx, segment, options)?
    else {
        return Ok(None);
    };

    if is_better_gene_assignment(&concordant_assignment, assignment, &GeneSegmentKind::J) {
        Ok(Some(concordant_assignment))
    } else {
        clone_segment_assignment(assignment).map(Some)
    }
}

fn assign_j_segment_with_concordant_chain(
    query: &str,
    segment_idx: usize,
    segment: &GermlineSegment,
    options: &AnnotationOptions,
) -> Result<Option<SegmentAssignment>, Cdr3poError> {
    if query.len() < options.kmer_size || segment.sequence.len() < options.kmer_size {
        return Ok(None);
    }

    let seeds = collect_seed_hits(query, &segment.sequence, options.kmer_size)?;

    if seeds.len() < options.min_seed_count {
        return Ok(None);
    }

    let chained_seeds = best_concordant_seed_chain(&seeds, options.kmer_size)?;

    if chained_seeds.len() < options.min_seed_count {
        return Ok(None);
    }

    let mut query_start = chained_seeds
        .iter()
        .map(|seed| seed.query_position)
        .min()
        .unwrap_or(0);
    let mut query_end = chained_seeds
        .iter()
        .map(|seed| seed.query_position + options.kmer_size)
        .max()
        .unwrap_or(query.len())
        .min(query.len());
    let mut reference_start = chained_seeds
        .iter()
        .map(|seed| seed.reference_position)
        .min()
        .unwrap_or(0);
    let mut reference_end = chained_seeds
        .iter()
        .map(|seed| seed.reference_position + options.kmer_size)
        .max()
        .unwrap_or(segment.sequence.len())
        .min(segment.sequence.len());
    let left_extension = query_start.min(reference_start);
    query_start -= left_extension;
    reference_start -= left_extension;

    let right_extension = (query.len() - query_end).min(segment.sequence.len() - reference_end);
    query_end += right_extension;
    reference_end += right_extension;

    let alignment = score_banded_global_overlap(
        &query[query_start..query_end],
        &segment.sequence[reference_start..reference_end],
        query_start,
        reference_start,
        options,
    )?;
    let seed_score = checked::usize_to_i32(
        chained_seeds.len(),
        "prototype_seed_count",
        Cdr3poOperation::Annotation,
    )?;

    Ok(Some(SegmentAssignment {
        segment_idx,
        id: checked::try_string_from_str(
            &segment.id,
            "prototype_assignment_bytes",
            Cdr3poOperation::Annotation,
        )?,
        kind: GeneSegmentKind::J,
        score: alignment.score.checked_add(seed_score).ok_or_else(|| {
            Cdr3poError::resource_limit_for_operation(
                "prototype_alignment_score",
                u64::MAX,
                u64::MAX,
                Cdr3poOperation::Annotation,
            )
        })?,
        seed_count: chained_seeds.len(),
        query_start: alignment.query_start,
        query_end: alignment.query_end,
        reference_start: alignment.reference_start,
        reference_end: alignment.reference_end,
        identity_matches: alignment.identity_matches,
        alignment_length: alignment.alignment_length,
    }))
}

fn allele_family(id: &str) -> Option<&str> {
    id.split_once('*').map(|(family, _)| family)
}

fn extended_assignment_score(
    query: &str,
    database: &GermlineDatabase,
    assignment: &SegmentAssignment,
    options: &AnnotationOptions,
) -> Result<Option<AlignmentScore>, Cdr3poError> {
    let Some(segment) = database.segment_for_assignment(assignment) else {
        return Ok(None);
    };
    let mut query_start = assignment.query_start;
    let mut query_end = assignment.query_end;
    let mut reference_start = assignment.reference_start;
    let mut reference_end = assignment.reference_end;
    let Some(query_tail) = query.len().checked_sub(query_end) else {
        return Ok(None);
    };
    let Some(reference_tail) = segment.sequence.len().checked_sub(reference_end) else {
        return Ok(None);
    };
    if query_start > query_end || reference_start > reference_end {
        return Ok(None);
    }
    let left_extension = query_start.min(reference_start);
    query_start -= left_extension;
    reference_start -= left_extension;

    let right_extension = query_tail.min(reference_tail);
    query_end += right_extension;
    reference_end += right_extension;

    score_banded_global_overlap(
        &query[query_start..query_end],
        &segment.sequence[reference_start..reference_end],
        query_start,
        reference_start,
        options,
    )
    .map(Some)
}

fn is_better_extended_gene_score(candidate: &AlignmentScore, current: &AlignmentScore) -> bool {
    if candidate.identity_matches != current.identity_matches {
        return candidate.identity_matches > current.identity_matches;
    }

    let candidate_similarity = alignment_score_similarity(candidate);
    let current_similarity = alignment_score_similarity(current);

    if candidate_similarity != current_similarity {
        return candidate_similarity > current_similarity;
    }

    candidate.alignment_length > current.alignment_length
}

fn alignment_score_similarity(alignment: &AlignmentScore) -> f64 {
    let denominator = (alignment.reference_end - alignment.reference_start)
        + (alignment.query_end - alignment.query_start);

    if denominator == 0 {
        0.0
    } else {
        (2 * alignment.identity_matches) as f64 / denominator as f64
    }
}

fn is_better_gene_assignment(
    candidate: &SegmentAssignment,
    current: &SegmentAssignment,
    kind: &GeneSegmentKind,
) -> bool {
    if candidate.query_start == current.query_start && candidate.query_end == current.query_end {
        let candidate_similarity = alignment_similarity(candidate);
        let current_similarity = alignment_similarity(current);

        if candidate_similarity > current_similarity {
            return true;
        }

        if candidate_similarity < current_similarity {
            return false;
        }

        if *kind != GeneSegmentKind::C && is_trust4_paralog_like(&current.id) {
            return true;
        }
    }

    if candidate.identity_matches != current.identity_matches {
        return candidate.identity_matches > current.identity_matches;
    }

    let candidate_similarity = alignment_similarity(candidate);
    let current_similarity = alignment_similarity(current);

    if candidate_similarity != current_similarity {
        return candidate_similarity > current_similarity;
    }

    let candidate_query_span = candidate.query_end.saturating_sub(candidate.query_start);
    let current_query_span = current.query_end.saturating_sub(current.query_start);

    candidate_query_span > current_query_span
}

fn is_trust4_paralog_like(id: &str) -> bool {
    id.as_bytes().windows(2).any(|window| {
        ((window[1] == b'-' || window[1] == b'*') && !window[0].is_ascii_digit()) || window == b"OR"
    })
}

fn best_c_call(
    assignments: &[SegmentAssignment],
    j_call: Option<&SegmentAssignment>,
) -> Result<Option<SegmentAssignment>, Cdr3poError> {
    let min_query_start = j_call.map(|assignment| assignment.query_end).unwrap_or(0);

    assignments
        .iter()
        .filter(|assignment| assignment.kind == GeneSegmentKind::C)
        .filter(|assignment| assignment.query_start >= min_query_start.saturating_sub(12))
        .filter(|assignment| {
            assignment.query_end.saturating_sub(assignment.query_start)
                >= TRUST4_HIT_LENGTH_REQUIRED
        })
        .filter(|assignment| assignment.seed_count >= 3)
        .max_by_key(|assignment| {
            (
                assignment.score,
                assignment.seed_count,
                assignment.identity_matches,
            )
        })
        .map(clone_segment_assignment)
        .transpose()
}

fn rescue_terminal_c_call(
    query: &str,
    database: &GermlineDatabase,
    j_call: Option<&SegmentAssignment>,
    options: &AnnotationOptions,
) -> Result<Option<SegmentAssignment>, Cdr3poError> {
    let Some(j_call) = j_call else {
        return Ok(None);
    };
    let query_start = j_call.query_end.min(query.len());
    let query_tail = &query[query_start..];
    let anchor_chain = prototype_chain_prefix(database, &j_call.id);

    if query_tail.len() < TRUST4_HIT_LENGTH_REQUIRED {
        return Ok(None);
    }

    let mut best: Option<SegmentAssignment> = None;
    for (segment_idx, segment) in database
        .segments
        .iter()
        .enumerate()
        .filter(|(_, segment)| segment.kind == GeneSegmentKind::C)
        .filter(|(_, segment)| matches_prototype_chain(database, &segment.id, anchor_chain))
    {
        let match_len = matching_prefix_len(query_tail.as_bytes(), segment.sequence.as_bytes());
        let seed_count = match_len
            .saturating_sub(options.kmer_size)
            .saturating_add(1);

        if match_len < TRUST4_HIT_LENGTH_REQUIRED || seed_count < 3 {
            continue;
        }

        let match_score = checked::usize_to_i32(
            checked::checked_mul(
                2,
                match_len,
                "prototype_alignment_score",
                Cdr3poOperation::Annotation,
            )?,
            "prototype_alignment_score",
            Cdr3poOperation::Annotation,
        )?;
        let seed_score = checked::usize_to_i32(
            seed_count,
            "prototype_seed_count",
            Cdr3poOperation::Annotation,
        )?;
        let score = match_score.checked_add(seed_score).ok_or_else(|| {
            Cdr3poError::resource_limit_for_operation(
                "prototype_alignment_score",
                u64::MAX,
                u64::MAX,
                Cdr3poOperation::Annotation,
            )
        })?;
        let candidate = SegmentAssignment {
            segment_idx,
            id: checked::try_string_from_str(
                &segment.id,
                "prototype_assignment_bytes",
                Cdr3poOperation::Annotation,
            )?,
            kind: GeneSegmentKind::C,
            score,
            seed_count,
            query_start,
            query_end: checked::checked_add(
                query_start,
                match_len,
                "prototype_alignment_coordinate",
                Cdr3poOperation::Annotation,
            )?,
            reference_start: 0,
            reference_end: match_len,
            identity_matches: match_len,
            alignment_length: match_len,
        };
        if best.as_ref().is_none_or(|current| {
            (
                candidate.score,
                candidate.seed_count,
                candidate.identity_matches,
            ) >= (current.score, current.seed_count, current.identity_matches)
        }) {
            best = Some(candidate);
        }
    }
    Ok(best)
}

fn matching_prefix_len(query: &[u8], reference: &[u8]) -> usize {
    query
        .iter()
        .zip(reference.iter())
        .take_while(|(query_base, reference_base)| query_base == reference_base)
        .count()
}

fn best_d_call(
    query: &str,
    database: &GermlineDatabase,
    v_call: Option<&SegmentAssignment>,
    j_call: Option<&SegmentAssignment>,
    junction: Option<&JunctionAnnotation>,
    options: &AnnotationOptions,
) -> Result<Option<SegmentAssignment>, Cdr3poError> {
    Ok(
        ranked_d_candidates(query, database, v_call, j_call, junction, options, 1)?
            .into_iter()
            .next(),
    )
}

fn ranked_d_candidates(
    query: &str,
    database: &GermlineDatabase,
    v_call: Option<&SegmentAssignment>,
    j_call: Option<&SegmentAssignment>,
    junction: Option<&JunctionAnnotation>,
    options: &AnnotationOptions,
    limit: usize,
) -> Result<Vec<SegmentAssignment>, Cdr3poError> {
    let mut candidates = d_candidates(query, database, v_call, j_call, junction, options)?;

    candidates.sort_by(compare_d_assignments);
    candidates.truncate(limit);
    Ok(candidates)
}

fn d_candidates(
    query: &str,
    database: &GermlineDatabase,
    v_call: Option<&SegmentAssignment>,
    j_call: Option<&SegmentAssignment>,
    junction: Option<&JunctionAnnotation>,
    options: &AnnotationOptions,
) -> Result<Vec<SegmentAssignment>, Cdr3poError> {
    let Some(v_call) = v_call else {
        return Ok(Vec::new());
    };
    let Some(j_call) = j_call else {
        return Ok(Vec::new());
    };
    let Some(junction) = junction else {
        return Ok(Vec::new());
    };
    if !trust4_allows_d_gene_annotation(junction) {
        return Ok(Vec::new());
    }

    let j_start = j_call.query_start;
    let query_start = junction.query_start.min(query.len());
    let query_end = junction.query_end.min(query.len()).max(query_start);
    let anchor_chain = prototype_chain_prefix(database, &v_call.id)
        .or_else(|| prototype_chain_prefix(database, &j_call.id));

    let mut candidates = checked::try_vec_with_capacity(
        database.segments.len(),
        "prototype_assignment_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for (segment_idx, segment) in database
        .segments
        .iter()
        .enumerate()
        .filter(|(_, segment)| segment.kind == GeneSegmentKind::D)
        .filter(|(_, segment)| matches_prototype_chain(database, &segment.id, anchor_chain))
    {
        let Some(alignment) = score_local_overlap(
            &query[query_start..query_end],
            &segment.sequence,
            query_start,
            0,
            options,
        )?
        else {
            continue;
        };

        if alignment.query_start >= j_start || alignment.score < options.local_match_score * 5 {
            continue;
        }

        if v_call.query_end >= alignment.query_end || j_call.query_start <= alignment.query_start {
            continue;
        }

        let seed_count = if alignment.query_end - alignment.query_start >= options.kmer_size
            && alignment.reference_end - alignment.reference_start >= options.kmer_size
        {
            collect_seed_hits(
                &query[alignment.query_start..alignment.query_end],
                &segment.sequence[alignment.reference_start..alignment.reference_end],
                options.kmer_size,
            )?
            .len()
        } else {
            0
        };

        checked::try_push(
            &mut candidates,
            SegmentAssignment {
                segment_idx,
                id: checked::try_string_from_str(
                    &segment.id,
                    "prototype_assignment_bytes",
                    Cdr3poOperation::Annotation,
                )?,
                kind: GeneSegmentKind::D,
                score: alignment.score,
                seed_count,
                query_start: alignment.query_start,
                query_end: alignment.query_end,
                reference_start: alignment.reference_start,
                reference_end: alignment.reference_end,
                identity_matches: alignment.identity_matches,
                alignment_length: alignment.alignment_length,
            },
            "prototype_assignment_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    Ok(candidates)
}

fn trust4_allows_d_gene_annotation(junction: &JunctionAnnotation) -> bool {
    trust4::seq_set::cdr3_allows_d_gene_annotation(junction.sequence.as_bytes())
}

fn compare_d_assignments(left: &SegmentAssignment, right: &SegmentAssignment) -> Ordering {
    right
        .identity_matches
        .cmp(&left.identity_matches)
        .then_with(|| alignment_similarity(right).total_cmp(&alignment_similarity(left)))
        .then_with(|| left.id.cmp(&right.id))
}

fn gene_chain_prefix(id: &str) -> Option<&str> {
    id.get(..3)
}

fn prototype_chain_prefix<'a>(database: &GermlineDatabase, id: &'a str) -> Option<&'a str> {
    if database.explicit_gene_types && !trust4::seq_set::has_imgt_chain_prefix(id) {
        return None;
    }
    gene_chain_prefix(id)
}

fn matches_prototype_chain(
    database: &GermlineDatabase,
    id: &str,
    required_chain: Option<&str>,
) -> bool {
    let Some(chain) = required_chain else {
        return true;
    };
    (database.explicit_gene_types && !trust4::seq_set::has_imgt_chain_prefix(id))
        || id.starts_with(chain)
}

fn alignment_similarity(assignment: &SegmentAssignment) -> f64 {
    let denominator = (assignment.reference_end - assignment.reference_start)
        + (assignment.query_end - assignment.query_start);

    if denominator == 0 {
        0.0
    } else {
        (2 * assignment.identity_matches) as f64 / denominator as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Cdr3poErrorCode;

    fn toy_database() -> GermlineDatabase {
        GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-toy*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHD1-toy*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "GGGACGTT".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ-toy*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: "TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("toy database should be valid")
    }

    #[test]
    fn prototype_matrix_models_return_typed_resource_errors_before_allocation() {
        let error = prototype_matrix_len(usize::MAX, 1)
            .expect_err("prototype matrix dimensions must be checked before allocation");

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"]
                ["resource"],
            "prototype_alignment_matrix_cells"
        );
    }

    #[test]
    fn prototype_junction_allocation_failure_is_typed_without_partial_result() {
        let query = "TGTGCCGCCGCCGCCTGG";
        let error = {
            let _failure = checked::inject_allocation_failure("prototype_junction_bytes", 1);
            build_junction_annotation_from_range(query, 0, query.len())
                .expect_err("injected junction allocation must fail")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"]
                ["resource"],
            "prototype_junction_bytes"
        );

        let junction = build_junction_annotation_from_range(query, 0, query.len())
            .expect("junction construction should remain reusable")
            .expect("valid range should produce a junction");
        assert_eq!(junction.sequence, query);
    }

    #[test]
    fn prototype_assignment_copy_failure_is_typed_without_partial_result() {
        let query = "NNNNATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAGNN";
        let database = toy_database();

        let error = {
            let _failure = checked::inject_allocation_failure("prototype_assignment_bytes", 4);
            annotate_sequence(query, &database, &AnnotationOptions::default())
                .expect_err("injected assignment copy allocation must fail")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        assert!(annotate_sequence(query, &database, &AnnotationOptions::default()).is_ok());
    }

    #[test]
    fn assigns_v_d_j_segments_with_toy_database() {
        let query = "NNNNATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAGNN";
        let result = annotate_sequence(query, &toy_database(), &AnnotationOptions::default())
            .expect("annotation should succeed");

        assert_eq!(result.query_length, query.len());
        assert_eq!(result.v_call.as_ref().expect("V call").id, "IGHV-toy*01");
        assert!(result.junction.is_some(), "{result:?}");
        assert_eq!(result.d_call.expect("D call").id, "IGHD1-toy*01");
        assert_eq!(result.j_call.expect("J call").id, "IGHJ-toy*01");
    }

    #[test]
    fn merges_duplicate_reference_sequences_like_trust4() {
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHD-duplicate-a*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "ACTGACTG".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHD-duplicate-b*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "actgactg".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("duplicate database should be valid");

        assert_eq!(database.segments.len(), 1);
        assert_eq!(
            database.segments[0].id,
            "IGHD-duplicate-a*01|IGHD-duplicate-b*01"
        );
    }

    #[test]
    fn filters_non_d_or_reference_segments_like_trust4() {
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV3/OR16-9*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGT".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHD2/OR15-2a*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "ACTGACTG".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("database should keep D OR genes");

        assert_eq!(database.segments.len(), 1);
        assert_eq!(database.segments[0].id, "IGHD2/OR15-2a*01");
    }

    #[test]
    fn deduplicates_reference_sequences_across_kinds_like_trust4() {
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-cross-duplicate*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGT".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ-cross-duplicate*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: "ATGGCTACTGGATCTGGCTTCAGT".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("cross-kind duplicate database should be valid");

        assert_eq!(database.segments.len(), 1);
        assert_eq!(
            database.segments[0].id,
            "IGHV-cross-duplicate*01|IGHJ-cross-duplicate*01"
        );
        assert_eq!(database.segments[0].kind, GeneSegmentKind::V);
    }

    #[test]
    fn chooses_seed_chain_deterministically_when_diagonals_tie() {
        let seeds = vec![
            SeedHit {
                query_position: 10,
                reference_position: 2,
            },
            SeedHit {
                query_position: 20,
                reference_position: 12,
            },
            SeedHit {
                query_position: 10,
                reference_position: 3,
            },
            SeedHit {
                query_position: 20,
                reference_position: 13,
            },
        ];

        let chain = best_concordant_seed_chain(&seeds, 7).expect("seed chaining should succeed");

        assert_eq!(chain.len(), 2);
        assert_eq!(chain[0].reference_position, 2);
        assert_eq!(chain[1].reference_position, 12);
    }

    #[test]
    fn chains_seed_hits_across_small_indels_like_trust4() {
        let seeds = vec![
            SeedHit {
                query_position: 0,
                reference_position: 0,
            },
            SeedHit {
                query_position: 7,
                reference_position: 7,
            },
            SeedHit {
                query_position: 14,
                reference_position: 17,
            },
            SeedHit {
                query_position: 21,
                reference_position: 24,
            },
        ];

        let chain = best_concordant_seed_chain(&seeds, 7).expect("seed chaining should succeed");

        assert_eq!(chain.len(), 4);
        assert_eq!(chain[0].reference_position, 0);
        assert_eq!(chain[3].reference_position, 24);
    }

    #[test]
    fn allows_d_assignment_to_overlap_j_call() {
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-overlap*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHD1-overlap*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "GGGAGCTACTAC".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ-overlap*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: "TCTACTACATGGACGTCTGGGGCAAAGGGACCACGGTCACCGTCTCCTCAG".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("overlap database should be valid");
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGAGTCTACTACATGGACGTCTGGGGCAAAGGGACCACGGTCACCGTCTCCTCAG";
        let result = annotate_sequence(query, &database, &AnnotationOptions::default())
            .expect("annotation should succeed");

        assert_eq!(result.v_call.expect("V call").id, "IGHV-overlap*01");
        assert_eq!(result.d_call.expect("D call").id, "IGHD1-overlap*01");
        assert_eq!(result.j_call.expect("J call").id, "IGHJ-overlap*01");
    }

    #[test]
    fn skips_d_assignment_fully_contained_in_v_call() {
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-contained-d*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGAGTCTACTAC".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHD1-contained-d*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "GGGAGTCTACTAC".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ-contained-d*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: "TCTACTACATGGACGTCTGGGGCAAAGGGACCACGGTCACCGTCTCCTCAG".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("contained D database should be valid");
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTGGGAGTCTACTACATGGACGTCTGGGGCAAAGGGACCACGGTCACCGTCTCCTCAG";
        let result = annotate_sequence(query, &database, &AnnotationOptions::default())
            .expect("annotation should succeed");

        assert_eq!(result.v_call.expect("V call").id, "IGHV-contained-d*01");
        assert_eq!(result.j_call.expect("J call").id, "IGHJ-contained-d*01");
        assert!(result.d_call.is_none());
    }

    #[test]
    fn skips_d_assignment_when_trust4_cdr3_similarity_is_zeroed_by_ns() {
        let database = GermlineDatabase::new(vec![GermlineSegment {
            id: "IGHD1-gap-guard*01".to_string(),
            kind: GeneSegmentKind::D,
            sequence: "GGGACGTT".to_string(),
            annotation: Default::default(),
        }])
        .expect("database should be valid");
        let query = "AAATGTNNGGGACGTTAAATGGCCC";
        let v_call = SegmentAssignment {
            segment_idx: 0,
            id: "IGHV-gap-guard*01".to_string(),
            kind: GeneSegmentKind::V,
            score: 0,
            seed_count: 0,
            query_start: 0,
            query_end: 6,
            reference_start: 0,
            reference_end: 6,
            identity_matches: 6,
            alignment_length: 6,
        };
        let j_call = SegmentAssignment {
            segment_idx: 0,
            id: "IGHJ-gap-guard*01".to_string(),
            kind: GeneSegmentKind::J,
            score: 0,
            seed_count: 0,
            query_start: 23,
            query_end: query.len(),
            reference_start: 0,
            reference_end: query.len() - 23,
            identity_matches: query.len() - 23,
            alignment_length: query.len() - 23,
        };
        let junction = JunctionAnnotation {
            query_start: 3,
            query_end: 23,
            sequence: query[3..23].to_string(),
            amino_acids: "out_of_frame".to_string(),
            productive: false,
        };

        assert!(best_d_call(
            query,
            &database,
            Some(&v_call),
            Some(&j_call),
            Some(&junction),
            &AnnotationOptions::default(),
        )
        .expect("D selection should succeed")
        .is_none());
    }

    #[test]
    fn prefers_d_assignment_with_more_matches_over_higher_local_score() {
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-realish*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "GTCTGGGGCTGAGGTGAAGAAGCCTGGGGCCTCAGTGAAGGTTTCCTGCAAGGCTTCTGGATACACCTTCACTAGCTATGCTATGCATTGGGTGCGCCAGGCCCCCGGACAAAGGCTTGAGTGGATGGGATGGATCAACGCTGGCAATGGTAACACAAAATATTCACAGAAGTTCCAGGGCAGAGTCACCATTACCAGGGACACATCCGCGAGCACAGCCTACATGGAGCTGAGCAGCCTGAGATCTGAAGACACGGCTGTGTATTACTGTGCGAGAGA".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHD1-26*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "GGTATAGTGGGAGCTACTAC".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHD4-17*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "TGACTACGGTGACTAC".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ-realish*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: "CTACTACTACTACTACATGGACGTCTGGGGCAAAGGGACCACGGTCACCGTCTCCTCA".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("database should be valid");
        let query = "GTCTGGGGCTGAGGTGAAGAAGCCTGGGGCCTCAGTGAAGGTTTCCTGCAAGGCTTCTGGATACACCTTCACTAGCTATGCTATGCATTGGGTGCGCCAGGCCCCCGGACAAAGGCTTGAGTGGATGGGATGGATCAACGCTGGCAATGGTAACACAAAATATTCACAGAAGTTCCAGGGCAGAGTCACCATTACCAGGGACACATCCGCGAGCACAGCCTACATGGAGCTGAGCAGCCTGAGATCTGAAGACACGGCTGTGTATTACTGTGCGAGAGGGCAGGACGGTGACTACGTGGGCGAGCCCGGGGAGTCTACTACTACTACTACATGGACGTCTGGGGCAAAGGGACCACGGTCACCGTCTCCTCAG";
        let result = annotate_sequence(query, &database, &AnnotationOptions::default())
            .expect("annotation should succeed");

        assert_eq!(result.d_call.expect("D call").id, "IGHD1-26*01");
    }

    #[test]
    fn skips_d_assignment_when_no_junction_is_annotated() {
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-overextended*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "GGGCCCCTTTTGGGGCCAAGGGACCAC".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHD1-fallback*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "GGGACGTT".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ-fallback*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: "TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("database should be valid");
        let query =
            "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let result = annotate_sequence(query, &database, &AnnotationOptions::default())
            .expect("annotation should succeed");

        assert!(result.d_call.is_none());
    }

    #[test]
    fn skips_v_only_junction_when_v_call_consumes_read() {
        let v_call = SegmentAssignment {
            segment_idx: 0,
            id: "IGHV-full-span*01".to_string(),
            kind: GeneSegmentKind::V,
            score: 42,
            seed_count: 6,
            query_start: 0,
            query_end: 30,
            reference_start: 0,
            reference_end: 30,
            identity_matches: 30,
            alignment_length: 30,
        };
        let database = GermlineDatabase::new(vec![GermlineSegment {
            id: v_call.id.clone(),
            kind: GeneSegmentKind::V,
            sequence: "A".repeat(30),
            annotation: Default::default(),
        }])
        .expect("database should be valid");

        assert!(annotate_v_only_junction(
            &database,
            "AAATACTACTGTGCGAGACCCGGGAA",
            &v_call,
            30,
            None
        )
        .expect("junction construction should not exhaust resources")
        .is_none());
    }

    #[test]
    fn skips_v_only_junction_when_v_call_misses_reference_end() {
        let v_call = SegmentAssignment {
            segment_idx: 0,
            id: "IGHV-partial*01".to_string(),
            kind: GeneSegmentKind::V,
            score: 42,
            seed_count: 6,
            query_start: 0,
            query_end: 24,
            reference_start: 0,
            reference_end: 24,
            identity_matches: 24,
            alignment_length: 24,
        };
        let database = GermlineDatabase::new(vec![GermlineSegment {
            id: v_call.id.clone(),
            kind: GeneSegmentKind::V,
            sequence: "A".repeat(100),
            annotation: Default::default(),
        }])
        .expect("database should be valid");

        assert!(annotate_v_only_junction(
            &database,
            "AAATACTACTGTGCGAGACCCGGGAA",
            &v_call,
            100,
            None
        )
        .expect("junction construction should not exhaust resources")
        .is_none());
    }

    #[test]
    fn shifts_gap_ambiguous_v_start_to_j_anchor_frame() {
        let query = "CAANNNNNNNGTGCGAAAGCCGCATGACTCACGTACAGTAACTCCACATTTGACTACTGG";
        let junction_start = query.find("TGCGAA").expect("cysteine-like start");
        let junction_end = query.len();

        assert_eq!(
            adjust_ambiguous_v_gap_junction_start(query, junction_start, junction_end),
            junction_start + 1
        );
    }

    #[test]
    fn keeps_the_better_v_call_inside_trust4s_31nt_vj_window() {
        let v_a = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT";
        let v_b = &v_a[..33];
        let j_tail = "TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let query = format!("{}{}", v_a, j_tail);
        let j_reference = format!("{}{}", &v_a[27..], j_tail);

        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-testA*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: v_a.to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHV-testB*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: v_b.to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ-test*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: j_reference,
                annotation: Default::default(),
            },
        ])
        .expect("database should be valid");

        let result = annotate_sequence(&query, &database, &AnnotationOptions::default())
            .expect("annotation should succeed");

        assert_eq!(result.v_call.expect("V call").id, "IGHV-testA*01");
        assert_eq!(result.j_call.expect("J call").id, "IGHJ-test*01");
    }

    #[test]
    fn skips_d_assignment_fully_contained_in_j_call() {
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-contained*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACT".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHD1-contained*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "TGGGGCCA".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ-contained*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: "TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("database should be valid");
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let result = annotate_sequence(query, &database, &AnnotationOptions::default())
            .expect("annotation should succeed");

        assert!(result.j_call.is_some());
        assert!(result.d_call.is_none());
    }

    #[test]
    fn annotates_trust4_style_junction_and_productivity() {
        let result = annotate_sequence(
            "GTCTGGGGCTGAGGTGAAGAAGCCTGGGGCCTCAGTGAAGGTTTCCTGCAAGGCTTCTGGATACACCTTCACTAGCTATGCTATGCATTGGGTGCGCCAGGCCCCCGGACAAAGGCTTGAGTGGATGGGATGGATCAACGCTGGCAATGGTAACACAAAATATTCACAGAAGTTCCAGGGCAGAGTCACCATTACCAGGGACACATCCGCGAGCACAGCCTACATGGAGCTGAGCAGCCTGAGATCTGAAGACACGGCTGTGTATTACTGTGCGAGAGGGCAGGACGGTGACTACGTGGGCGAGCCCGGGGAGTCTACTACTACTACTACATGGACGTCTGGGGCAAAGGGACCACGGTCACCGTCTCCTCAGGGGAGTGCATCCGCCC",
            &GermlineDatabase::new(vec![
                GermlineSegment {
                    id: "IGHV1-3*01".to_string(),
                    kind: GeneSegmentKind::V,
                    sequence: "GTCTGGGGCTGAGGTGAAGAAGCCTGGGGCCTCAGTGAAGGTTTCCTGCAAGGCTTCTGGATACACCTTCACTAGCTATGCTATGCATTGGGTGCGCCAGGCCCCCGGACAAAGGCTTGAGTGGATGGGATGGATCAACGCTGGCAATGGTAACACAAAATATTCACAGAAGTTCCAGGGCAGAGTCACCATTACCAGGGACACATCCGCGAGCACAGCCTACATGGAGCTGAGCAGCCTGAGATCTGAAGACACGGCTGTGTATTACTGTGCGAGAGA".to_string(),
                    annotation: Default::default(),
                },
                GermlineSegment {
                    id: "IGHD1-26*01".to_string(),
                    kind: GeneSegmentKind::D,
                    sequence: "GGTATAGTGGGAGCTACTAC".to_string(),
                    annotation: Default::default(),
                },
                GermlineSegment {
                    id: "IGHJ6*03".to_string(),
                    kind: GeneSegmentKind::J,
                    sequence: "CTACTACTACTACTACATGGACGTCTGGGGCAAAGGGACCACGGTCACCGTCTCCTCA".to_string(),
                    annotation: Default::default(),
                },
            ])
            .expect("database should be valid"),
            &AnnotationOptions::default(),
        )
        .expect("annotation should succeed");
        let junction = result.junction.expect("junction should be annotated");

        assert_eq!(
            junction.sequence,
            "TGTGCGAGAGGGCAGGACGGTGACTACGTGGGCGAGCCCGGGGAGTCTACTACTACTACTACATGGACGTCTGG"
        );
        assert_eq!(junction.amino_acids, "out_of_frame");
        assert!(!junction.productive);
    }

    #[test]
    fn reports_reverse_complement_orientation_when_it_scores_better() {
        let query =
            "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let reverse_query = reverse_complement(query);
        let result = annotate_sequence(
            &reverse_query,
            &toy_database(),
            &AnnotationOptions::default(),
        )
        .expect("annotation should succeed");

        assert!(result.rev_comp);
        assert_eq!(result.v_call.expect("V call").id, "IGHV-toy*01");
        assert_eq!(result.d_call.expect("D call").id, "IGHD1-toy*01");
        assert_eq!(result.j_call.expect("J call").id, "IGHJ-toy*01");
    }

    #[test]
    fn assigns_constant_region_after_j_call() {
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-c*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACT".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHD1-c*01".to_string(),
                kind: GeneSegmentKind::D,
                sequence: "GGGACGTT".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ-c*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: "TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHM".to_string(),
                kind: GeneSegmentKind::C,
                sequence: "GGGGAGTGCATCCGCCCAACCCT".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("database should be valid");
        let query = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAGGGGGAGTGCATCCGCCCAACCCT";
        let result = annotate_sequence(query, &database, &AnnotationOptions::default())
            .expect("annotation should succeed");

        assert_eq!(result.c_call.expect("C call").id, "IGHM");
    }

    #[test]
    fn rescues_terminal_constant_region_after_j_call() {
        let database = GermlineDatabase::new(vec![GermlineSegment {
            id: "IGHM".to_string(),
            kind: GeneSegmentKind::C,
            sequence: "GGGAGTGCATCCGCCCCAA".to_string(),
            annotation: Default::default(),
        }])
        .expect("database should be valid");
        let query = "NNNGGGAGTGCATCCGCCCCAA";
        let j_call = SegmentAssignment {
            segment_idx: 0,
            id: "IGHJ-c*01".to_string(),
            kind: GeneSegmentKind::J,
            score: 0,
            seed_count: 0,
            query_start: 0,
            query_end: 3,
            reference_start: 0,
            reference_end: 0,
            identity_matches: 0,
            alignment_length: 0,
        };
        let result = rescue_terminal_c_call(
            query,
            &database,
            Some(&j_call),
            &AnnotationOptions::default(),
        )
        .expect("terminal C rescue should succeed")
        .expect("terminal C call");

        assert_eq!(result.id, "IGHM");
        assert_eq!(result.query_start, 3);
        assert_eq!(result.query_end, query.len());
    }

    #[test]
    fn terminal_constant_region_rescue_selects_the_last_equal_maximum() {
        let query_tail = "GGGAGTGCATCCGCCCCAA";
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHM-first".to_string(),
                kind: GeneSegmentKind::C,
                sequence: format!("{query_tail}A"),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHM-last".to_string(),
                kind: GeneSegmentKind::C,
                sequence: format!("{query_tail}C"),
                annotation: Default::default(),
            },
        ])
        .expect("database should be valid");
        let query = format!("NNN{query_tail}");
        let j_call = SegmentAssignment {
            segment_idx: 0,
            id: "IGHJ-c*01".to_string(),
            kind: GeneSegmentKind::J,
            score: 0,
            seed_count: 0,
            query_start: 0,
            query_end: 3,
            reference_start: 0,
            reference_end: 0,
            identity_matches: 0,
            alignment_length: 0,
        };

        let result = rescue_terminal_c_call(
            &query,
            &database,
            Some(&j_call),
            &AnnotationOptions::default(),
        )
        .expect("terminal C rescue should succeed")
        .expect("terminal C call");

        assert_eq!(result.id, "IGHM-last");
    }

    #[test]
    fn prototype_seed_index_entry_allocation_failure_is_atomic() {
        let error = {
            let _failure = checked::inject_allocation_failure("prototype_seed_index_bytes", 3);
            collect_seed_hits("AAAAAAA", "AAAAAAA", 7)
                .expect_err("prototype seed entry allocation must be returned")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
    }

    #[test]
    fn prototype_seed_group_allocation_failure_is_typed() {
        let seeds = [
            SeedHit {
                query_position: 0,
                reference_position: 0,
            },
            SeedHit {
                query_position: 7,
                reference_position: 7,
            },
        ];

        let error = {
            let _failure = checked::inject_allocation_failure("prototype_seed_chain_bytes", 1);
            best_concordant_seed_chain(&seeds, 7)
                .expect_err("prototype seed grouping allocation must be returned")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
    }

    #[test]
    fn prototype_seed_group_entry_allocation_failure_is_typed() {
        let seeds = [SeedHit {
            query_position: 0,
            reference_position: 0,
        }];

        let error = {
            let _failure = checked::inject_allocation_failure("prototype_seed_chain_bytes", 3);
            best_concordant_seed_chain(&seeds, 7)
                .expect_err("prototype seed entry allocation must be returned")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
    }

    #[test]
    fn parses_imgt_v_cdr1_cdr2_reference_intervals() {
        let mut raw_v = "A".repeat(78);
        raw_v.push_str("C.CG.G");
        raw_v.push_str(&"A".repeat(165 - raw_v.len()));
        raw_v.push_str("TT.TA");
        raw_v.push_str(&"A".repeat(312 - raw_v.len()));
        raw_v.push_str("TGT");

        let normalized = normalize_germline_sequence(&raw_v);
        let annotation = infer_reference_annotation(GeneSegmentKind::V, &raw_v, &normalized);

        assert_eq!(annotation.v_cdr1, Some((78, 111)));
        assert_eq!(annotation.v_cdr2, Some((163, 191)));
        assert_eq!(annotation.v_cdr3_start, Some(306));
    }

    #[test]
    fn reports_missing_segments_as_warnings() {
        let database = GermlineDatabase::new(vec![GermlineSegment {
            id: "IGHV-only*01".to_string(),
            kind: GeneSegmentKind::V,
            sequence: "ATGGCTACTGGATCTGGCTTCAG".to_string(),
            annotation: Default::default(),
        }])
        .expect("database should be valid");
        let result = annotate_sequence(
            "ATGGCTACTGGATCTGGCTTCAG",
            &database,
            &AnnotationOptions::default(),
        )
        .expect("annotation should succeed");

        assert!(result.v_call.is_some());
        assert!(result.j_call.is_none());
        assert!(result
            .warnings
            .iter()
            .any(|warning| warning.contains("no J")));
    }

    #[test]
    fn infer_imgt_v_cdr3_start_returns_none_when_no_ungapped_bases_follow_codon_104() {
        let gap_only = ".".repeat(312);
        let normalized_gap_only = normalize_germline_sequence(&gap_only);
        assert_eq!(
            infer_reference_annotation(GeneSegmentKind::V, &gap_only, &normalized_gap_only)
                .v_cdr3_start,
            None
        );

        let trailing_gap = format!("{}.", "A".repeat(309));
        let normalized_trailing_gap = normalize_germline_sequence(&trailing_gap);
        assert_eq!(
            infer_reference_annotation(GeneSegmentKind::V, &trailing_gap, &normalized_trailing_gap)
                .v_cdr3_start,
            None
        );

        let valid = format!("{}TGT", "A".repeat(309));
        let normalized_valid = normalize_germline_sequence(&valid);
        assert_eq!(
            infer_reference_annotation(GeneSegmentKind::V, &valid, &normalized_valid).v_cdr3_start,
            Some(309)
        );
    }

    #[test]
    fn compare_gene_assignments_is_total_order_for_tied_paralog_like_candidates() {
        let make = |id: &str, matches: usize, q_end: usize, r_end: usize| SegmentAssignment {
            segment_idx: 0,
            id: id.to_string(),
            kind: GeneSegmentKind::V,
            score: matches as i32 * 2,
            seed_count: 1,
            query_start: 0,
            query_end: q_end,
            reference_start: 0,
            reference_end: r_end,
            identity_matches: matches,
            alignment_length: q_end,
        };
        let mut candidates = vec![
            make("IGHV1-NL2*01", 20, 20, 20),
            make("IGHV1-NL1*01", 20, 20, 20),
            make("IGHV1-1*01", 20, 20, 20),
            make("IGHV2-NL1*01", 19, 20, 24),
            make("IGHV2-2*01", 18, 20, 18),
            make("IGHV3-3*01", 18, 21, 18),
        ];

        // Verify antisymmetry and transitivity across all pairs/triples before sorting.
        for a in &candidates {
            assert_eq!(
                compare_gene_assignments(a, a, &GeneSegmentKind::V),
                Ordering::Equal
            );
            for b in &candidates {
                let ab = compare_gene_assignments(a, b, &GeneSegmentKind::V);
                let ba = compare_gene_assignments(b, a, &GeneSegmentKind::V);
                assert_eq!(ab, ba.reverse());
                for c in &candidates {
                    let bc = compare_gene_assignments(b, c, &GeneSegmentKind::V);
                    let ac = compare_gene_assignments(a, c, &GeneSegmentKind::V);
                    if ab == Ordering::Less && bc == Ordering::Less {
                        assert_eq!(ac, Ordering::Less);
                    }
                }
            }
        }

        candidates
            .sort_by(|left, right| compare_gene_assignments(left, right, &GeneSegmentKind::V));
        let top_three: Vec<&str> = candidates.iter().take(3).map(|c| c.id.as_str()).collect();
        assert_eq!(
            top_three,
            vec!["IGHV1-1*01", "IGHV1-NL1*01", "IGHV1-NL2*01"]
        );
    }

    #[test]
    fn compare_d_assignments_is_strict_total_order_for_former_three_cycle() {
        let make = |id: &str, q_start: usize, q_end: usize, r_end: usize, matches: usize| {
            SegmentAssignment {
                segment_idx: 0,
                id: id.to_string(),
                kind: GeneSegmentKind::D,
                score: matches as i32 * 2,
                seed_count: 1,
                query_start: q_start,
                query_end: q_end,
                reference_start: 0,
                reference_end: r_end,
                identity_matches: matches,
                alignment_length: q_end - q_start,
            }
        };
        let a = make("IGHD1-A*01", 10, 50, 40, 38);
        let b = make("IGHD1-B*01", 10, 50, 45, 40);
        let c = make("IGHD1-C*01", 11, 51, 40, 39);
        let tie_hi = make("IGHD1-D*01", 10, 50, 40, 39);
        let tie_lo = make("IGHD1-E*01", 10, 50, 44, 39);
        let candidates = [a, b, c, tie_hi, tie_lo];

        for x in &candidates {
            assert_eq!(compare_d_assignments(x, x), Ordering::Equal);
            for y in &candidates {
                let xy = compare_d_assignments(x, y);
                let yx = compare_d_assignments(y, x);
                assert_eq!(xy, yx.reverse());
                for z in &candidates {
                    let yz = compare_d_assignments(y, z);
                    let xz = compare_d_assignments(x, z);
                    if xy == Ordering::Less && yz == Ordering::Less {
                        assert_eq!(xz, Ordering::Less);
                    }
                }
            }
        }

        let mut sorted = candidates.to_vec();
        sorted.sort_by(compare_d_assignments);
        let ids: Vec<&str> = sorted.iter().map(|entry| entry.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "IGHD1-B*01",
                "IGHD1-C*01",
                "IGHD1-D*01",
                "IGHD1-E*01",
                "IGHD1-A*01",
            ]
        );
    }

    #[test]
    fn prototype_reverse_complement_and_junction_never_emit_nul_for_iupac_bases() {
        let rc = reverse_complement_checked("ACGTRYSWKMBDHVN")
            .expect("reverse_complement_checked should succeed");
        assert!(!rc.contains('\0'));
        assert_eq!(rc, "NNNNNNNNNNNACGT");

        let forward_query = "GTCTGGGGCTGAGGTGAAGAAGCCTGGGGCCTCAGTGAAGGTTTCCTGCAAGGCTTCTGGATACACCTTCACTAGCTATGCTATGCATTGGGTGCGCCAGGCCCCCGGACAAAGGCTTGAGTGGATGGGATGGATCAACGCTGGCAATGGTAACACAAAATATTCACAGAAGTTCCAGGGCAGAGTCACCATTACCAGGGACACATCCGCGAGCACAGCCTACATGGAGCTGAGCAGCCTGAGATCTGAAGACACGGCTGTGTATTACTGTGCGAGAGGGCAGGACGGTGACTACGTGGGCGAGCCCGGGGAGTCTACTACTACTACTACATGGACGTCTGGGGCAAAGGGACCACGGTCACCGTCTCCTCAGGGGAGTGCATCCGCCC";
        // Replace one interior junction base with an IUPAC ambiguity symbol on the reverse strand.
        let mut reverse_bytes = reverse_complement(forward_query).into_bytes();
        let junction_offset = reverse_bytes.len() - 300;
        reverse_bytes[junction_offset] = b'R';
        let reverse_iupac_query = String::from_utf8(reverse_bytes).expect("valid ASCII");
        assert!(reverse_iupac_query.contains('R'));

        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV1-3*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "GTCTGGGGCTGAGGTGAAGAAGCCTGGGGCCTCAGTGAAGGTTTCCTGCAAGGCTTCTGGATACACCTTCACTAGCTATGCTATGCATTGGGTGCGCCAGGCCCCCGGACAAAGGCTTGAGTGGATGGGATGGATCAACGCTGGCAATGGTAACACAAAATATTCACAGAAGTTCCAGGGCAGAGTCACCATTACCAGGGACACATCCGCGAGCACAGCCTACATGGAGCTGAGCAGCCTGAGATCTGAAGACACGGCTGTGTATTACTGTGCGAGAGA".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ6*03".to_string(),
                kind: GeneSegmentKind::J,
                sequence: "CTACTACTACTACTACATGGACGTCTGGGGCAAAGGGACCACGGTCACCGTCTCCTCA".to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("database should be valid");
        let result = annotate_sequence(
            &reverse_iupac_query,
            &database,
            &AnnotationOptions::default(),
        )
        .expect("prototype annotation on reverse IUPAC query should succeed");
        assert!(result.rev_comp);
        let junction = result
            .junction
            .expect("prototype reverse IUPAC query should produce a junction");
        assert!(!junction.sequence.contains('\0'));
        assert!(junction.sequence.contains('N'));
    }

    #[test]
    fn prototype_duplicate_id_j_segments_of_different_lengths_score_assigned_segment_without_panic()
    {
        let short_j = "TGGGGCCAAGGGACCACGGTCA";
        let long_j = "CTACTACTACATGGACGTCTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let v_seq = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT";
        let query = format!("{v_seq}{long_j}");
        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV-dup*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: v_seq.to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHJ-dup*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: short_j.to_string(),
                annotation: GermlineReferenceAnnotation {
                    j_cdr3_anchor: Some(0),
                    ..Default::default()
                },
            },
            GermlineSegment {
                id: "IGHJ-dup*01".to_string(),
                kind: GeneSegmentKind::J,
                sequence: long_j.to_string(),
                annotation: GermlineReferenceAnnotation {
                    j_cdr3_anchor: Some(19),
                    ..Default::default()
                },
            },
        ])
        .expect("database with duplicate-ID J segments should be valid");

        let result = annotate_sequence(&query, &database, &AnnotationOptions::default())
            .expect("duplicate-ID J segments must not panic on subtraction underflow");
        let j_call = result.j_call.expect("J call should be assigned");
        assert_eq!(j_call.id, "IGHJ-dup*01");
        assert_eq!(j_call.segment_idx, 2);
        assert_eq!(j_call.reference_end, long_j.len());
        assert_eq!(
            database
                .reference_annotation_for_assignment(&j_call)
                .and_then(|annotation| annotation.j_cdr3_anchor),
            Some(19)
        );
    }

    #[test]
    fn prototype_reference_id_containing_pipe_retains_its_anchors() {
        let mut raw_v = "A".repeat(309);
        raw_v.push_str("TGTGCGAGA");
        let normalized_v = normalize_germline_sequence(&raw_v);
        let v_annotation = infer_reference_annotation(GeneSegmentKind::V, &raw_v, &normalized_v);
        assert_eq!(v_annotation.v_cdr3_start, Some(309));

        let raw_j = "CTACTACTGGGGCAAAGGGACCACGGTCACCGTCTCCTCAG";
        let normalized_j = normalize_germline_sequence(raw_j);
        let j_annotation = infer_reference_annotation(GeneSegmentKind::J, raw_j, &normalized_j);
        assert!(j_annotation.j_cdr3_anchor.is_some());

        let database = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV1-2*01|custom_tag".to_string(),
                kind: GeneSegmentKind::V,
                sequence: normalized_v.clone(),
                annotation: v_annotation.clone(),
            },
            GermlineSegment {
                id: "IGHJ4*02|custom_tag".to_string(),
                kind: GeneSegmentKind::J,
                sequence: normalized_j.clone(),
                annotation: j_annotation.clone(),
            },
        ])
        .expect("pipe-ID database should be valid");

        let query = format!("{normalized_v}{normalized_j}");
        let result = annotate_sequence(&query, &database, &AnnotationOptions::default())
            .expect("prototype annotation with pipe IDs should succeed");
        let v_call = result.v_call.expect("V call");
        let j_call = result.j_call.expect("J call");
        assert_eq!(v_call.id, "IGHV1-2*01|custom_tag");
        assert_eq!(j_call.id, "IGHJ4*02|custom_tag");
        assert_eq!(
            database.reference_annotation_for_assignment(&v_call),
            Some(&v_annotation)
        );
        assert_eq!(
            database.reference_annotation_for_assignment(&j_call),
            Some(&j_annotation)
        );
        assert!(result.junction.is_some());
    }

    #[test]
    fn germline_database_build_keeps_first_non_default_annotation_when_merging_identical_sequences()
    {
        let first_annotation = GermlineReferenceAnnotation {
            v_cdr3_start: Some(12),
            ..Default::default()
        };
        let second_annotation = GermlineReferenceAnnotation {
            v_cdr3_start: Some(24),
            ..Default::default()
        };

        let merged_first_wins = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV1-1*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGT".to_string(),
                annotation: first_annotation.clone(),
            },
            GermlineSegment {
                id: "IGHV1-2*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "atggctactggatctggcttcagt".to_string(),
                annotation: second_annotation.clone(),
            },
        ])
        .expect("merged database should be valid");
        assert_eq!(merged_first_wins.segments.len(), 1);
        assert_eq!(merged_first_wins.segments[0].annotation, first_annotation);

        let merged_second_fills_default = GermlineDatabase::new(vec![
            GermlineSegment {
                id: "IGHV1-1*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGT".to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "IGHV1-2*01".to_string(),
                kind: GeneSegmentKind::V,
                sequence: "ATGGCTACTGGATCTGGCTTCAGT".to_string(),
                annotation: second_annotation.clone(),
            },
        ])
        .expect("merged database should fill default annotation");
        assert_eq!(merged_second_fills_default.segments.len(), 1);
        assert_eq!(
            merged_second_fills_default.segments[0].annotation,
            second_annotation
        );
    }

    #[test]
    fn prototype_explicit_gene_types_annotates_split_fasta_non_imgt_ids_without_star() {
        let v_seq = "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT";
        let d_seq = "GGGACGTT";
        let j_seq = "TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let c_seq = "GGGAGTGCATCCGCCCCAA";
        let query = format!("{v_seq}AACC{d_seq}TTT{j_seq}{c_seq}");

        let database = GermlineDatabase::new_with_explicit_gene_types(vec![
            GermlineSegment {
                id: "v_1".to_string(),
                kind: GeneSegmentKind::V,
                sequence: v_seq.to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "d_1".to_string(),
                kind: GeneSegmentKind::D,
                sequence: d_seq.to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "j_1".to_string(),
                kind: GeneSegmentKind::J,
                sequence: j_seq.to_string(),
                annotation: Default::default(),
            },
            GermlineSegment {
                id: "c_1".to_string(),
                kind: GeneSegmentKind::C,
                sequence: c_seq.to_string(),
                annotation: Default::default(),
            },
        ])
        .expect("explicit non-IMGT split-FASTA database should be valid");

        let result = annotate_sequence(&query, &database, &AnnotationOptions::default())
            .expect("prototype annotation should succeed for explicit non-IMGT IDs");
        assert_eq!(result.v_call.as_ref().expect("V call").id, "v_1");
        assert_eq!(result.d_call.as_ref().expect("D call").id, "d_1");
        assert_eq!(result.j_call.as_ref().expect("J call").id, "j_1");
        assert_eq!(result.c_call.as_ref().expect("C call").id, "c_1");
        assert!(result.junction.is_some());
    }
}
