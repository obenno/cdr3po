use std::collections::HashSet;
use std::fmt;
use std::io::{BufRead, BufReader, Cursor, Read};

use flate2::bufread::GzDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::trust4::port::{
    annotate_trust4_port_sequence, annotate_trust4_port_sequences, build_trust4_port_context,
    trust4_port_annotation_to_airr_result, trust4_port_annotation_to_calls,
    Trust4PortAnnotationResult, Trust4PortContext,
};
use crate::trust4::seq_set::GeneType;
use crate::{
    annotate_sequence, diagnose_sequence, AirrFields, AnnotationDiagnostics, AnnotationEngine,
    AnnotationOptions, AnnotationResult, GeneCall, GeneSegmentKind, GermlineDatabase,
    GermlineSegment, Junction, PrototypeAnnotationResult,
};

pub(crate) mod checked;
mod reference_fasta;

pub const LEGACY_QUERY_PREPARATION_POLICY_ID: &str = "legacy-query-preparation/1";
pub const IUPAC_QUERY_PREPARATION_POLICY_ID: &str = "iupac-query-preparation/1";
pub(crate) const RESULT_BINDING_SCHEMA: &str = "cdr3po.result-binding/1";
pub const STRICT_CUSTOM_FASTA_POLICY_ID: &str = "strict-custom-reference-fasta/1";
pub const RUNTIME_LIMIT_POLICY_ID: &str = "runtime-limits/2";
const ANNOTATION_SCHEMA: &str = "cdr3po.annotation/2";
const PROVENANCE_SCHEMA: &str = "cdr3po.annotation-provenance/1";
// Private handshake: /3 drops required organism+locus pairing and uses a single qualification contract.
const RUNTIME_VALIDATION_SCHEMA: &str = "cdr3po.runtime-validation/3";
const PROFILE_DESCRIPTOR_SCHEMA: &str = "cdr3po.compatibility-profile/1";
const REFERENCE_MANIFEST_SCHEMA: &str = "cdr3po.reference-manifest/1";
const ACTUAL_ALGORITHM_ID: &str = "trust4-standalone-port";
const SOURCE_BASELINE_VERSION: &str = "v1.1.10";
const SOURCE_BASELINE_COMMIT: &str = "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c";
const TRUST4_BASELINE_VERSION: &str = "v1.1.10";
const TRUST4_BASELINE_COMMIT: &str = "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c";
const QUALIFICATION_CORPUS_ID: &str = "qualification-natural-v1";
const QUALIFICATION_CORPUS_MANIFEST_SHA256: &str =
    "43df2e16b59ca389c438fee5b122b200dfb5565194efd339b060a982adcaf5a3";
const QUALIFICATION_CORPUS_SOURCE_MANIFEST_SHA256: &str =
    "a8952468325d0d876211f5155af94eb4025cc443500c8fb16a1e4fa71dbd8a2d";
const QUALIFICATION_CORPUS_IMPLEMENTATION_SHA256: &str =
    "575efaf05c2879afc7fca859464fda9a384ecf42afbb64d00ec8d5db96700495";
const ORACLE_INVOCATION_ID: &str = "trust4-oracle-isolated-v1";
const ORACLE_INVOCATION: &str =
    "LC_ALL=C TZ=UTC annotator -f {reference} -a {query} --fasta --noImpute --outputFormat 1 -t 1 -o {output_prefix}; one query per new job directory";
const PROFILE_NOT_QUALIFIED: &str = "PROFILE_NOT_QUALIFIED";
const ALGORITHM_BASELINE_MISMATCH: &str = "ALGORITHM_BASELINE_MISMATCH";
const OUTSIDE_QUALIFIED_SCOPE: &str = "OUTSIDE_QUALIFIED_SCOPE";
const CUSTOM_REFERENCE: &str = "CUSTOM_REFERENCE";
pub(crate) const DIAGNOSTIC_BATCH_SIZE_LIMIT: usize = 2_048;
pub(crate) const QUERY_TRANSPORT_BYTES_LIMIT: usize = 32 * 1_024;

pub const COMPARED_FIELDS: [&str; 20] = [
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
];

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProfileId {
    HumanBcr,
    MouseBcr,
    #[cfg(feature = "repository-test-profile")]
    #[doc(hidden)]
    RepositoryTestBcr,
}

impl ProfileId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::HumanBcr => "human-bcr",
            Self::MouseBcr => "mouse-bcr",
            #[cfg(feature = "repository-test-profile")]
            Self::RepositoryTestBcr => "repository-test-bcr",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "human-bcr" => Some(Self::HumanBcr),
            "mouse-bcr" => Some(Self::MouseBcr),
            #[cfg(feature = "repository-test-profile")]
            "repository-test-bcr" => Some(Self::RepositoryTestBcr),
            _ => None,
        }
    }
}

impl fmt::Display for ProfileId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProfileSelection {
    Custom,
    BuiltIn(ProfileId),
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReferenceEncoding {
    Fasta,
    Gzip,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ByteDigest {
    pub bytes: usize,
    pub sha256: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RawReferenceDigest {
    pub bytes: usize,
    pub records: usize,
    pub sha256: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SpeciesDescriptor {
    pub name: String,
    pub taxon: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CompressionDescriptor {
    pub format: ReferenceEncoding,
    pub deterministic: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct UpstreamReferenceDescriptor {
    pub project: String,
    pub tag: String,
    pub commit: String,
    pub file_commit: String,
    pub path: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ComponentRightsDescriptor {
    pub component: String,
    pub status: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReferenceManifestPackageDescriptor {
    pub name: String,
    pub version: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReferenceManifestPublicationDescriptor {
    pub status: String,
    pub research_only: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReferencePackManifestEntry {
    pub id: String,
    pub profile: String,
    pub species: SpeciesDescriptor,
    pub qualified_loci: Vec<ReceptorLocus>,
    pub asset: String,
    pub compression: CompressionDescriptor,
    pub compressed: ByteDigest,
    pub raw: RawReferenceDigest,
    pub fasta_policy: String,
    pub upstream: UpstreamReferenceDescriptor,
    pub rights_decision: String,
    pub rights_evidence_ids: Vec<String>,
    pub component_rights: Vec<ComponentRightsDescriptor>,
    pub license_entries: Vec<String>,
    #[serde(default)]
    pub notices: Vec<String>,
    pub qualification_corpus: String,
    pub research_only: bool,
}

fn validate_manifest_entry_u32_counts(
    entry: &ReferencePackManifestEntry,
    message: &'static str,
) -> Result<(), Cdr3poError> {
    if u32::try_from(entry.compressed.bytes).is_err()
        || u32::try_from(entry.raw.bytes).is_err()
        || u32::try_from(entry.raw.records).is_err()
    {
        return Err(Cdr3poError::new(
            Cdr3poErrorCode::ReferenceManifestInvalid,
            Cdr3poOperation::ReferenceLoad,
            message,
            Cdr3poErrorDetails::Manifest {
                field: "json".to_string(),
            },
        ));
    }
    Ok(())
}

impl ReferencePackManifestEntry {
    pub fn from_json(json: &str) -> Result<Self, Cdr3poError> {
        enforce_limit(
            "reference_manifest_bytes",
            json.len(),
            RUNTIME_LIMITS_V2.reference_manifest_bytes,
            Cdr3poOperation::ReferenceLoad,
        )?;
        let entry: Self = serde_json::from_str(json).map_err(|_| {
            Cdr3poError::new(
                Cdr3poErrorCode::ReferenceManifestInvalid,
                Cdr3poOperation::ReferenceLoad,
                "reference manifest entry is malformed",
                Cdr3poErrorDetails::Manifest {
                    field: "json".to_string(),
                },
            )
        })?;
        validate_manifest_entry_u32_counts(&entry, "reference manifest entry is malformed")?;
        Ok(entry)
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReferencePackManifest {
    pub schema: String,
    pub package: ReferenceManifestPackageDescriptor,
    pub package_version: String,
    pub publication: ReferenceManifestPublicationDescriptor,
    pub notices: Vec<String>,
    pub packs: Vec<ReferencePackManifestEntry>,
}

impl ReferencePackManifest {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Cdr3poError> {
        enforce_limit(
            "reference_manifest_bytes",
            bytes.len(),
            RUNTIME_LIMITS_V2.reference_manifest_bytes,
            Cdr3poOperation::ReferenceLoad,
        )?;
        let json = std::str::from_utf8(bytes).map_err(|_| {
            Cdr3poError::reference_manifest_invalid("utf8", "reference manifest is not valid UTF-8")
        })?;
        Self::from_bounded_json(json)
    }

    pub fn from_json(json: &str) -> Result<Self, Cdr3poError> {
        Self::from_bytes(json.as_bytes())
    }

    fn from_bounded_json(json: &str) -> Result<Self, Cdr3poError> {
        let manifest: Self = serde_json::from_str(json).map_err(|_| {
            Cdr3poError::new(
                Cdr3poErrorCode::ReferenceManifestInvalid,
                Cdr3poOperation::ReferenceLoad,
                "reference manifest is malformed",
                Cdr3poErrorDetails::Manifest {
                    field: "json".to_string(),
                },
            )
        })?;
        for entry in &manifest.packs {
            validate_manifest_entry_u32_counts(entry, "reference manifest is malformed")?;
        }
        if manifest.schema != REFERENCE_MANIFEST_SCHEMA || manifest.packs.is_empty() {
            return Err(Cdr3poError::new(
                Cdr3poErrorCode::ReferenceManifestInvalid,
                Cdr3poOperation::ReferenceLoad,
                "reference manifest schema is unsupported",
                Cdr3poErrorDetails::Manifest {
                    field: "schema".to_string(),
                },
            ));
        }
        if manifest.package_version.trim().is_empty() {
            return Err(Cdr3poError::new(
                Cdr3poErrorCode::ReferenceManifestInvalid,
                Cdr3poOperation::ReferenceLoad,
                "reference manifest package version is required",
                Cdr3poErrorDetails::Manifest {
                    field: "packageVersion".to_string(),
                },
            ));
        }
        if manifest.package.name.trim().is_empty()
            || manifest.package.version.trim().is_empty()
            || manifest.package.version != manifest.package_version
            || manifest.publication.status.trim().is_empty()
            || manifest.notices.is_empty()
            || manifest
                .notices
                .iter()
                .any(|notice| notice.trim().is_empty())
        {
            return Err(Cdr3poError::new(
                Cdr3poErrorCode::ReferenceManifestInvalid,
                Cdr3poOperation::ReferenceLoad,
                "reference manifest package metadata is invalid",
                Cdr3poErrorDetails::Manifest {
                    field: "package".to_string(),
                },
            ));
        }
        let mut ids = HashSet::new();
        checked::try_hash_set_reserve(
            &mut ids,
            manifest.packs.len(),
            "reference_manifest_pack_ids",
            Cdr3poOperation::ReferenceLoad,
        )?;
        if manifest
            .packs
            .iter()
            .any(|entry| !ids.insert(entry.id.as_str()))
        {
            return Err(Cdr3poError::new(
                Cdr3poErrorCode::ReferenceManifestInvalid,
                Cdr3poOperation::ReferenceLoad,
                "reference manifest contains duplicate pack identifiers",
                Cdr3poErrorDetails::Manifest {
                    field: "packs.id".to_string(),
                },
            ));
        }
        Ok(manifest)
    }

    pub fn entry_for_profile(
        &self,
        profile: ProfileId,
    ) -> Result<&ReferencePackManifestEntry, Cdr3poError> {
        let expected = compatibility_profile(profile).reference_pack.id;
        self.packs
            .iter()
            .find(|entry| entry.id == expected && entry.profile == profile.as_str())
            .ok_or_else(|| {
                Cdr3poError::new(
                    Cdr3poErrorCode::ReferenceProfileMismatch,
                    Cdr3poOperation::ReferenceLoad,
                    "reference manifest does not contain the selected profile pack",
                    Cdr3poErrorDetails::Profile { profile },
                )
            })
    }
}

#[derive(Clone, Copy, Debug)]
pub enum ReferenceInput<'a> {
    VerifiedPack {
        compressed_bytes: &'a [u8],
        manifest_entry: &'a ReferencePackManifestEntry,
    },
    Custom {
        bytes: &'a [u8],
        encoding: ReferenceEncoding,
    },
}

impl<'a> ReferenceInput<'a> {
    pub fn verified_pack(
        compressed_bytes: &'a [u8],
        manifest_entry: &'a ReferencePackManifestEntry,
    ) -> Self {
        Self::VerifiedPack {
            compressed_bytes,
            manifest_entry,
        }
    }

    pub fn custom(bytes: &'a [u8], encoding: ReferenceEncoding) -> Self {
        Self::Custom { bytes, encoding }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RuntimeLimitPolicyId {
    RuntimeLimitsV2,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum QueryPreparationPolicyId {
    #[serde(rename = "iupac-query-preparation/1")]
    IupacQueryPreparationV1,
}

impl QueryPreparationPolicyId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::IupacQueryPreparationV1 => IUPAC_QUERY_PREPARATION_POLICY_ID,
        }
    }

    pub(crate) fn prepare(
        self,
        query: &str,
        limits: &RuntimeLimitPolicy,
    ) -> Result<PreparedQuery, Cdr3poError> {
        let _ = self;
        prepare_iupac_query(query, limits)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct PreparedQuery(String);

impl PreparedQuery {
    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl AsRef<str> for PreparedQuery {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl RuntimeLimitPolicyId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::RuntimeLimitsV2 => RUNTIME_LIMIT_POLICY_ID,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeLimitPolicy {
    pub compressed_reference_bytes: usize,
    pub decompressed_reference_bytes: usize,
    pub reference_manifest_bytes: usize,
    pub reference_records: usize,
    pub header_bytes: usize,
    pub reference_record_bases: usize,
    pub total_reference_bases: usize,
    pub query_bytes: usize,
    pub query_transport_bytes: usize,
    pub public_batch_size: usize,
    pub retained_context_estimated_bytes: usize,
}

pub const fn runtime_limits_v2() -> &'static RuntimeLimitPolicy {
    &RUNTIME_LIMITS_V2
}

const RUNTIME_LIMITS_V2: RuntimeLimitPolicy = RuntimeLimitPolicy {
    compressed_reference_bytes: 64 * 1024,
    decompressed_reference_bytes: 512 * 1024,
    reference_manifest_bytes: 64 * 1024,
    reference_records: 2_048,
    header_bytes: 256,
    reference_record_bases: 4_096,
    total_reference_bases: 380_000,
    query_bytes: 8_192,
    query_transport_bytes: QUERY_TRANSPORT_BYTES_LIMIT,
    public_batch_size: 1,
    retained_context_estimated_bytes: 64 * 1024 * 1024,
};

const RETAINED_CONTEXT_BYTES_PER_RECORD: usize = 1_024;
const RETAINED_CONTEXT_BYTES_PER_BASE: usize = 168;

#[derive(Clone, Copy, Debug)]
pub struct RuntimeConfig<'a> {
    pub reference: ReferenceInput<'a>,
    pub profile: ProfileSelection,
    pub limits: RuntimeLimitPolicyId,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Organism {
    Human,
    Mouse,
}

impl Organism {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Human => "human",
            Self::Mouse => "mouse",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "human" => Some(Self::Human),
            "mouse" => Some(Self::Mouse),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum ReceptorLocus {
    #[serde(rename = "IGH")]
    Igh,
    #[serde(rename = "IGK")]
    Igk,
    #[serde(rename = "IGL")]
    Igl,
    #[serde(rename = "TRA")]
    Tra,
    #[serde(rename = "TRB")]
    Trb,
    #[serde(rename = "TRD")]
    Trd,
    #[serde(rename = "TRG")]
    Trg,
}

impl ReceptorLocus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Igh => "IGH",
            Self::Igk => "IGK",
            Self::Igl => "IGL",
            Self::Tra => "TRA",
            Self::Trb => "TRB",
            Self::Trd => "TRD",
            Self::Trg => "TRG",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "IGH" => Some(Self::Igh),
            "IGK" => Some(Self::Igk),
            "IGL" => Some(Self::Igl),
            "TRA" => Some(Self::Tra),
            "TRB" => Some(Self::Trb),
            "TRD" => Some(Self::Trd),
            "TRG" => Some(Self::Trg),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum QueryScopeEvidence {
    Unspecified,
    Organism(Organism),
    Locus(ReceptorLocus),
    Known {
        organism: Organism,
        locus: ReceptorLocus,
    },
}

impl QueryScopeEvidence {
    pub const fn from_parts(organism: Option<Organism>, locus: Option<ReceptorLocus>) -> Self {
        match (organism, locus) {
            (None, None) => Self::Unspecified,
            (Some(organism), None) => Self::Organism(organism),
            (None, Some(locus)) => Self::Locus(locus),
            (Some(organism), Some(locus)) => Self::Known { organism, locus },
        }
    }

    pub const fn organism(self) -> Option<Organism> {
        match self {
            Self::Unspecified | Self::Locus(_) => None,
            Self::Organism(organism) | Self::Known { organism, .. } => Some(organism),
        }
    }

    pub const fn locus(self) -> Option<ReceptorLocus> {
        match self {
            Self::Unspecified | Self::Organism(_) => None,
            Self::Locus(locus) | Self::Known { locus, .. } => Some(locus),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct AnnotationRequest<'a> {
    pub sequence: &'a str,
    pub scope: QueryScopeEvidence,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trust4BaselineDescriptor {
    pub version: &'static str,
    pub commit: &'static str,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferencePackDescriptor {
    pub id: &'static str,
    pub asset: &'static str,
    pub species_name: &'static str,
    pub taxon: u32,
    pub raw_sha256: &'static str,
    pub compressed_sha256: &'static str,
    pub raw_bytes: usize,
    pub compressed_bytes: usize,
    pub records: usize,
    pub fasta_policy: &'static str,
    pub upstream_file_commit: &'static str,
    pub upstream_path: &'static str,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QualificationCorpusDescriptor {
    pub id: &'static str,
    pub records: usize,
    pub manifest_sha256: &'static str,
    pub source_manifest_sha256: &'static str,
    pub selection_implementation_sha256: &'static str,
    pub fasta_files: &'static [QualificationCorpusFileDescriptor],
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QualificationCorpusFileDescriptor {
    pub path: &'static str,
    pub bytes: usize,
    pub sha256: &'static str,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleInvocationDescriptor {
    pub id: &'static str,
    pub command: &'static str,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatibilityProfileDescriptor {
    pub schema: &'static str,
    pub id: ProfileId,
    pub revision: u32,
    pub organism: Organism,
    pub loci: &'static [ReceptorLocus],
    pub reference_pack: ReferencePackDescriptor,
    pub trust4_baseline: Trust4BaselineDescriptor,
    pub qualification_corpus: QualificationCorpusDescriptor,
    pub invocation: OracleInvocationDescriptor,
    pub compared_fields: &'static [&'static str],
    pub query_preparation_policy: &'static str,
    pub runtime_limit_policy: &'static str,
    pub qualification_state: &'static str,
    pub qualification_evidence_id: Option<&'static str>,
    pub research_only: bool,
    pub use_limitation: &'static str,
}

const BCR_LOCI: [ReceptorLocus; 3] = [ReceptorLocus::Igh, ReceptorLocus::Igk, ReceptorLocus::Igl];

const HUMAN_PACK: ReferencePackDescriptor = ReferencePackDescriptor {
    id: "human-bcr@1",
    asset: "references/human-bcr@1.fa.gz",
    species_name: "Homo sapiens",
    taxon: 9_606,
    raw_sha256: "f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2",
    compressed_sha256: "81ec9f11362b52a24d74e79fc57e087014fe162eb5cf69132b4e174ecbcb7327",
    raw_bytes: 346_201,
    compressed_bytes: 35_931,
    records: 1_069,
    fasta_policy: "trust4-human-imgt-c-fasta/1",
    upstream_file_commit: "3ba7cac983ca110eb06d6759085e990440886a09",
    upstream_path: "human_IMGT+C.fa",
};

const MOUSE_PACK: ReferencePackDescriptor = ReferencePackDescriptor {
    id: "mouse-bcr@1",
    asset: "references/mouse-bcr@1.fa.gz",
    species_name: "Mus musculus",
    taxon: 10_090,
    raw_sha256: "76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2",
    compressed_sha256: "f26e3ee7c4e61ace9962aa4a6803e006f6b51eda5a4b776ee7f6c5ce52c00a75",
    raw_bytes: 369_194,
    compressed_bytes: 39_860,
    records: 1_146,
    fasta_policy: "trust4-mouse-imgt-c-fasta/1",
    upstream_file_commit: "cfc3f59a1969a329a075f116e422140ba8436653",
    upstream_path: "mouse/mouse_IMGT+C.fa",
};

#[cfg(feature = "repository-test-profile")]
const REPOSITORY_TEST_PACK: ReferencePackDescriptor = ReferencePackDescriptor {
    id: "repository-test-bcr@1",
    asset: "tests/fixtures/trust4_port_toy.fa.gz",
    species_name: "Synthetic repository fixture",
    taxon: 0,
    raw_sha256: "ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c",
    compressed_sha256: "9db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69",
    raw_bytes: 127,
    compressed_bytes: 100,
    records: 3,
    fasta_policy: "repository-test-bcr-fasta/1",
    upstream_file_commit: "71105c308ebff1a711f6b348ee6fe9dee29a4ec0",
    upstream_path: "packages/annotator-rs/tests/fixtures/trust4_port_toy.fa",
};

const CORPUS: QualificationCorpusDescriptor = QualificationCorpusDescriptor {
    id: QUALIFICATION_CORPUS_ID,
    records: 300,
    manifest_sha256: QUALIFICATION_CORPUS_MANIFEST_SHA256,
    source_manifest_sha256: QUALIFICATION_CORPUS_SOURCE_MANIFEST_SHA256,
    selection_implementation_sha256: QUALIFICATION_CORPUS_IMPLEMENTATION_SHA256,
    fasta_files: &QUALIFICATION_CORPUS_FASTA_FILES,
};

const QUALIFICATION_CORPUS_FASTA_FILES: [QualificationCorpusFileDescriptor; 6] = [
    QualificationCorpusFileDescriptor {
        path: "human-igh.fa",
        bytes: 31_013,
        sha256: "2bee3e236d1a01f66b55b644a94c5da4ef37b4699896d34b17ae18973ddf56d1",
    },
    QualificationCorpusFileDescriptor {
        path: "human-igk.fa",
        bytes: 29_414,
        sha256: "ece148f4cdb882143311d9ffe0c1f2695ddb256f98457cb7db83f0742a4bad82",
    },
    QualificationCorpusFileDescriptor {
        path: "human-igl.fa",
        bytes: 33_683,
        sha256: "37f164ae9d3d50ba9100719dba692d42419b5f3f5dfbeeb9edff8e103058898d",
    },
    QualificationCorpusFileDescriptor {
        path: "mouse-igh.fa",
        bytes: 30_998,
        sha256: "95b5811017138235ccf64cc116bd2eed573fdb026a7fca538b1fe29c4c1e00d7",
    },
    QualificationCorpusFileDescriptor {
        path: "mouse-igk.fa",
        bytes: 27_941,
        sha256: "42295de0e6c113cd50a271b66065c018748d5b1f91683dc29f7d951a6ef027f1",
    },
    QualificationCorpusFileDescriptor {
        path: "mouse-igl.fa",
        bytes: 27_798,
        sha256: "3687165fbdfe59aa6f3129be001dd61e9b47eb850c9b8f86ae5f41587252b614",
    },
];

const INVOCATION: OracleInvocationDescriptor = OracleInvocationDescriptor {
    id: ORACLE_INVOCATION_ID,
    command: ORACLE_INVOCATION,
};

pub fn compatibility_profile(id: ProfileId) -> &'static CompatibilityProfileDescriptor {
    match id {
        ProfileId::HumanBcr => &HUMAN_PROFILE,
        ProfileId::MouseBcr => &MOUSE_PROFILE,
        #[cfg(feature = "repository-test-profile")]
        ProfileId::RepositoryTestBcr => &REPOSITORY_TEST_PROFILE,
    }
}

pub const fn compatibility_profiles() -> &'static [CompatibilityProfileDescriptor] {
    &PUBLIC_PROFILES
}

const HUMAN_PROFILE: CompatibilityProfileDescriptor = CompatibilityProfileDescriptor {
    schema: PROFILE_DESCRIPTOR_SCHEMA,
    id: ProfileId::HumanBcr,
    revision: 5,
    organism: Organism::Human,
    loci: &BCR_LOCI,
    reference_pack: HUMAN_PACK,
    trust4_baseline: Trust4BaselineDescriptor {
        version: TRUST4_BASELINE_VERSION,
        commit: TRUST4_BASELINE_COMMIT,
    },
    qualification_corpus: CORPUS,
    invocation: INVOCATION,
    compared_fields: &COMPARED_FIELDS,
    query_preparation_policy: IUPAC_QUERY_PREPARATION_POLICY_ID,
    runtime_limit_policy: RUNTIME_LIMIT_POLICY_ID,
    qualification_state: "pending",
    qualification_evidence_id: None,
    research_only: true,
    use_limitation: "not-validated-for-clinical-diagnosis-or-treatment",
};

const MOUSE_PROFILE: CompatibilityProfileDescriptor = CompatibilityProfileDescriptor {
    schema: PROFILE_DESCRIPTOR_SCHEMA,
    id: ProfileId::MouseBcr,
    revision: 5,
    organism: Organism::Mouse,
    loci: &BCR_LOCI,
    reference_pack: MOUSE_PACK,
    trust4_baseline: Trust4BaselineDescriptor {
        version: TRUST4_BASELINE_VERSION,
        commit: TRUST4_BASELINE_COMMIT,
    },
    qualification_corpus: CORPUS,
    invocation: INVOCATION,
    compared_fields: &COMPARED_FIELDS,
    query_preparation_policy: IUPAC_QUERY_PREPARATION_POLICY_ID,
    runtime_limit_policy: RUNTIME_LIMIT_POLICY_ID,
    qualification_state: "pending",
    qualification_evidence_id: None,
    research_only: true,
    use_limitation: "not-validated-for-clinical-diagnosis-or-treatment",
};

const PUBLIC_PROFILES: [CompatibilityProfileDescriptor; 2] = [HUMAN_PROFILE, MOUSE_PROFILE];

#[cfg(feature = "repository-test-profile")]
const REPOSITORY_TEST_PROFILE: CompatibilityProfileDescriptor = CompatibilityProfileDescriptor {
    schema: PROFILE_DESCRIPTOR_SCHEMA,
    id: ProfileId::RepositoryTestBcr,
    revision: 3,
    organism: Organism::Human,
    loci: &BCR_LOCI,
    reference_pack: REPOSITORY_TEST_PACK,
    trust4_baseline: Trust4BaselineDescriptor {
        version: SOURCE_BASELINE_VERSION,
        commit: SOURCE_BASELINE_COMMIT,
    },
    qualification_corpus: CORPUS,
    invocation: INVOCATION,
    compared_fields: &COMPARED_FIELDS,
    query_preparation_policy: IUPAC_QUERY_PREPARATION_POLICY_ID,
    runtime_limit_policy: RUNTIME_LIMIT_POLICY_ID,
    qualification_state: "fixture-only",
    qualification_evidence_id: None,
    research_only: true,
    use_limitation: "not-validated-for-clinical-diagnosis-or-treatment",
};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AlgorithmProvenance {
    pub id: String,
    pub source_baseline_version: String,
    pub source_baseline_commit: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Trust4BaselineProvenance {
    pub version: String,
    pub commit: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReferenceProvenanceKind {
    Pack,
    Custom,
}

impl ReferenceProvenanceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pack => "pack",
            Self::Custom => "custom",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReferenceProvenance {
    pub kind: ReferenceProvenanceKind,
    pub pack_id: Option<String>,
    pub raw_sha256: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CompatibilityProfileProvenance {
    pub id: ProfileId,
    pub revision: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum QualificationStatus {
    Qualified,
    Unqualified,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct QualificationProvenance {
    pub status: QualificationStatus,
    pub evidence_id: Option<String>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AnnotationProvenance {
    pub schema: String,
    pub cdr3po_version: String,
    pub algorithm: AlgorithmProvenance,
    pub query_preparation_policy: String,
    pub runtime_limit_policy: String,
    pub compatibility_profile: Option<CompatibilityProfileProvenance>,
    pub reference: ReferenceProvenance,
    pub trust4_baseline: Option<Trust4BaselineProvenance>,
    pub qualification: QualificationProvenance,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct RuntimeValidationInput {
    pub schema: String,
    pub cdr3po_version: String,
    pub algorithm: AlgorithmProvenance,
    pub query_preparation_policy: String,
    pub runtime_limit_policy: String,
    pub compatibility_profile: Option<CompatibilityProfileProvenance>,
    pub reference: ReferenceProvenance,
    pub trust4_baseline: Option<Trust4BaselineProvenance>,
    pub qualification: QualificationProvenance,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeValidationContract<'a> {
    pub schema: &'static str,
    pub cdr3po_version: &'static str,
    pub algorithm: RuntimeAlgorithmContract,
    pub query_preparation_policy: &'static str,
    pub runtime_limit_policy: &'static str,
    pub compatibility_profile: Option<RuntimeCompatibilityProfileContract>,
    pub reference: RuntimeReferenceContract<'a>,
    pub trust4_baseline: Option<RuntimeTrust4BaselineContract>,
    pub qualification: RuntimeQualificationProvenanceContract,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeAlgorithmContract {
    pub id: &'static str,
    pub source_baseline_version: &'static str,
    pub source_baseline_commit: &'static str,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeCompatibilityProfileContract {
    pub id: ProfileId,
    pub revision: u32,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeTrust4BaselineContract {
    pub version: &'static str,
    pub commit: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeReferenceContract<'a> {
    pub kind: ReferenceProvenanceKind,
    pub pack_id: Option<&'a str>,
    pub raw_sha256: &'a str,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeQualificationProvenanceContract {
    pub status: QualificationStatus,
    pub evidence_id: Option<&'static str>,
    pub reason: Option<&'static str>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AnnotationRecord {
    schema: String,
    result: AnnotationResult,
    provenance: AnnotationProvenance,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ResultBinding {
    pub schema: String,
    pub engine: AnnotationEngine,
    pub query: PreparedQueryBinding,
    pub scope: ResultBindingScope,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct PreparedQueryBinding {
    pub schema: &'static str,
    pub query_length: usize,
    #[serde(serialize_with = "serialize_sha256")]
    pub query_sha256: [u8; 32],
    #[serde(serialize_with = "serialize_sha256")]
    pub raw_query_sha256: [u8; 32],
}

impl PreparedQueryBinding {
    fn from_prepared_query(query: &PreparedQuery, raw_query: &str) -> Self {
        Self {
            schema: "cdr3po.prepared-query-binding/1",
            query_length: query.as_str().len(),
            query_sha256: Sha256::digest(query.as_str().as_bytes()).into(),
            raw_query_sha256: Sha256::digest(raw_query.as_bytes()).into(),
        }
    }

    pub(crate) fn to_json(&self) -> Result<String, Cdr3poError> {
        checked::try_serialize_pretty(self, 256, "wasm_output_bytes", Cdr3poOperation::Annotation)
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AnnotationRecordValidationInput {
    record: AnnotationRecord,
    prepared_query_binding: PreparedQueryBindingInput,
    runtime_validation: RuntimeValidationInput,
    scope: ResultBindingScope,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PreparedQueryBindingInput {
    schema: String,
    query_length: usize,
    query_sha256: String,
    raw_query_sha256: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "lowercase")]
pub(crate) enum ResultBindingScope {
    Unspecified,
    Known {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        organism: Option<Organism>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        locus: Option<ReceptorLocus>,
    },
}

impl ResultBindingScope {
    pub(crate) const fn organism(self) -> Option<Organism> {
        match self {
            Self::Unspecified => None,
            Self::Known { organism, .. } => organism,
        }
    }

    pub(crate) const fn locus(self) -> Option<ReceptorLocus> {
        match self {
            Self::Unspecified => None,
            Self::Known { locus, .. } => locus,
        }
    }

    pub(crate) const fn into_query_scope(self) -> QueryScopeEvidence {
        QueryScopeEvidence::from_parts(self.organism(), self.locus())
    }
}

impl From<QueryScopeEvidence> for ResultBindingScope {
    fn from(scope: QueryScopeEvidence) -> Self {
        match scope {
            QueryScopeEvidence::Unspecified => Self::Unspecified,
            QueryScopeEvidence::Organism(organism) => Self::Known {
                organism: Some(organism),
                locus: None,
            },
            QueryScopeEvidence::Locus(locus) => Self::Known {
                organism: None,
                locus: Some(locus),
            },
            QueryScopeEvidence::Known { organism, locus } => Self::Known {
                organism: Some(organism),
                locus: Some(locus),
            },
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) struct BoundAnnotationRecord {
    pub record: AnnotationRecord,
    pub binding: ResultBinding,
}

#[derive(Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct BoundAnnotationRecordRef<'a> {
    record: &'a AnnotationRecord,
    binding: ResultBindingRef<'a>,
}

#[derive(Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ResultBindingRef<'a> {
    schema: &'a str,
    engine: AnnotationEngine,
    query_length: usize,
    #[serde(serialize_with = "serialize_sha256")]
    query_sha256: &'a [u8; 32],
    #[serde(serialize_with = "serialize_sha256")]
    raw_query_sha256: &'a [u8; 32],
    scope: ResultBindingScope,
    raw_reference_sha256: &'a str,
    provenance: &'a AnnotationProvenance,
}

impl AnnotationRecord {
    pub fn schema(&self) -> &str {
        &self.schema
    }

    pub fn result(&self) -> &AnnotationResult {
        &self.result
    }

    pub fn provenance(&self) -> &AnnotationProvenance {
        &self.provenance
    }

    pub fn into_result(self) -> AnnotationResult {
        self.result
    }

    pub fn to_json(&self) -> Result<String, Cdr3poError> {
        checked::try_serialize_pretty(
            self,
            annotation_json_capacity(&self.result)?,
            "annotation_json_bytes",
            Cdr3poOperation::Annotation,
        )
    }
}

impl AnnotationRuntime {
    pub(crate) fn validation_contract(&self) -> RuntimeValidationContract<'_> {
        runtime_validation_contract(
            self.profile,
            self.query_preparation,
            self.limits,
            &self.reference_identity,
        )
    }
}

pub(crate) fn validation_contract_json_for_config(
    config: RuntimeConfig<'_>,
) -> Result<String, Cdr3poError> {
    let profile = config.profile;
    let limits = config.limits;
    let policy = limit_policy(limits);
    let loaded = match config.reference {
        ReferenceInput::VerifiedPack {
            compressed_bytes,
            manifest_entry,
        } => load_verified_pack(compressed_bytes, manifest_entry, profile, policy)?,
        ReferenceInput::Custom { bytes, encoding } => {
            if let ProfileSelection::BuiltIn(profile) = profile {
                return Err(profile_mismatch(profile));
            }
            load_custom_reference(bytes, encoding, policy)?
        }
    };
    verify_expected_ignored_records(loaded.ignored_records, profile)?;
    enforce_retained_context_budget(loaded.records, loaded.total_bases, policy)?;
    verify_has_usable_segments(&loaded.parsed_records)?;
    let validation = runtime_validation_contract(
        profile,
        QueryPreparationPolicyId::IupacQueryPreparationV1,
        limits,
        &loaded.identity,
    );
    checked::try_serialize_pretty(
        &validation,
        1_024,
        "wasm_output_bytes",
        Cdr3poOperation::RuntimeLifecycle,
    )
}

fn runtime_validation_contract<'a>(
    profile: ProfileSelection,
    query_preparation: QueryPreparationPolicyId,
    limits: RuntimeLimitPolicyId,
    reference_identity: &'a LoadedReferenceIdentity,
) -> RuntimeValidationContract<'a> {
    let profile_contract = match profile {
        ProfileSelection::Custom => None,
        ProfileSelection::BuiltIn(profile) => {
            let descriptor = compatibility_profile(profile);
            Some(RuntimeCompatibilityProfileContract {
                id: profile,
                revision: descriptor.revision,
            })
        }
    };
    let trust4_baseline = match profile {
        ProfileSelection::Custom => None,
        ProfileSelection::BuiltIn(profile) => {
            let baseline = compatibility_profile(profile).trust4_baseline;
            Some(RuntimeTrust4BaselineContract {
                version: baseline.version,
                commit: baseline.commit,
            })
        }
    };
    RuntimeValidationContract {
        schema: RUNTIME_VALIDATION_SCHEMA,
        cdr3po_version: env!("CARGO_PKG_VERSION"),
        algorithm: RuntimeAlgorithmContract {
            id: ACTUAL_ALGORITHM_ID,
            source_baseline_version: SOURCE_BASELINE_VERSION,
            source_baseline_commit: SOURCE_BASELINE_COMMIT,
        },
        query_preparation_policy: query_preparation.as_str(),
        runtime_limit_policy: limits.as_str(),
        compatibility_profile: profile_contract,
        reference: RuntimeReferenceContract {
            kind: reference_identity.kind,
            pack_id: reference_identity.pack_id.as_deref(),
            raw_sha256: &reference_identity.raw_sha256,
        },
        trust4_baseline,
        qualification: qualification_contract_for_profile(profile),
    }
}

fn qualification_contract_for_profile(
    profile: ProfileSelection,
) -> RuntimeQualificationProvenanceContract {
    let (status, reason, evidence_id) = match profile {
        ProfileSelection::Custom => (
            QualificationStatus::Unqualified,
            Some(CUSTOM_REFERENCE),
            None,
        ),
        ProfileSelection::BuiltIn(profile) => {
            qualification_contract_for_built_in(compatibility_profile(profile))
        }
    };
    RuntimeQualificationProvenanceContract {
        status,
        evidence_id,
        reason,
    }
}

fn qualification_for_result(
    profile: ProfileSelection,
    scope: ResultBindingScope,
    result: &AnnotationResult,
) -> RuntimeQualificationProvenanceContract {
    qualification_for_result_with_base(
        profile,
        qualification_contract_for_profile(profile),
        scope,
        result,
    )
}

fn qualification_for_result_with_base(
    profile: ProfileSelection,
    base: RuntimeQualificationProvenanceContract,
    scope: ResultBindingScope,
    result: &AnnotationResult,
) -> RuntimeQualificationProvenanceContract {
    if base.status != QualificationStatus::Qualified {
        return base;
    }
    let human_igh = matches!(profile, ProfileSelection::BuiltIn(ProfileId::HumanBcr))
        && scope.locus() == Some(ReceptorLocus::Igh);
    let covered_alphabet = (human_igh && result.rev_comp == "F")
        || result
            .airr
            .sequence
            .bytes()
            .all(|base| matches!(base, b'A' | b'C' | b'G' | b'T'));
    if result.rev_comp == "T" || !covered_alphabet {
        return RuntimeQualificationProvenanceContract {
            status: QualificationStatus::Unqualified,
            evidence_id: None,
            reason: Some(OUTSIDE_QUALIFIED_SCOPE),
        };
    }
    base
}

fn qualification_contract_for_built_in(
    definition: &CompatibilityProfileDescriptor,
) -> (
    QualificationStatus,
    Option<&'static str>,
    Option<&'static str>,
) {
    if definition.trust4_baseline.version != SOURCE_BASELINE_VERSION
        || definition.trust4_baseline.commit != SOURCE_BASELINE_COMMIT
    {
        (
            QualificationStatus::Unqualified,
            Some(ALGORITHM_BASELINE_MISMATCH),
            None,
        )
    } else if let Some(evidence_id) = definition
        .qualification_evidence_id
        .filter(|id| !id.is_empty() && definition.qualification_state == "qualified")
    {
        (QualificationStatus::Qualified, None, Some(evidence_id))
    } else {
        (
            QualificationStatus::Unqualified,
            Some(PROFILE_NOT_QUALIFIED),
            None,
        )
    }
}

impl BoundAnnotationRecord {
    pub(crate) fn binding_json(&self) -> Result<String, Cdr3poError> {
        let binding = ResultBindingRef {
            schema: &self.binding.schema,
            engine: self.binding.engine,
            query_length: self.binding.query.query_length,
            query_sha256: &self.binding.query.query_sha256,
            raw_query_sha256: &self.binding.query.raw_query_sha256,
            scope: self.binding.scope,
            raw_reference_sha256: &self.record.provenance.reference.raw_sha256,
            provenance: &self.record.provenance,
        };
        checked::try_serialize_pretty(
            &binding,
            1_024,
            "annotation_json_bytes",
            Cdr3poOperation::Annotation,
        )
    }

    pub(crate) fn to_json(&self) -> Result<String, Cdr3poError> {
        let binding = ResultBindingRef {
            schema: &self.binding.schema,
            engine: self.binding.engine,
            query_length: self.binding.query.query_length,
            query_sha256: &self.binding.query.query_sha256,
            raw_query_sha256: &self.binding.query.raw_query_sha256,
            scope: self.binding.scope,
            raw_reference_sha256: &self.record.provenance.reference.raw_sha256,
            provenance: &self.record.provenance,
        };
        checked::try_serialize_pretty(
            &BoundAnnotationRecordRef {
                record: &self.record,
                binding,
            },
            annotation_json_capacity(&self.record.result)?,
            "annotation_json_bytes",
            Cdr3poOperation::Annotation,
        )
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Cdr3poErrorCode {
    QueryRequired,
    QueryInvalid,
    ReferenceDecompressionFailed,
    ReferenceIntegrityMismatch,
    ReferenceFormatInvalid,
    ReferenceManifestInvalid,
    ReferenceProfileMismatch,
    ProfileScopeMismatch,
    ProfileUnsupported,
    ContextBuildFailed,
    AnnotationFailed,
    ResultContractViolation,
    ResourceLimitExceeded,
    RuntimeTerminated,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub enum Cdr3poOperation {
    #[serde(rename = "reference.load")]
    ReferenceLoad,
    #[serde(rename = "annotation.annotate")]
    Annotation,
    #[serde(rename = "runtime.lifecycle")]
    RuntimeLifecycle,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all_fields = "camelCase", untagged)]
pub enum Cdr3poErrorDetails {
    Empty {},
    Profile {
        profile: ProfileId,
    },
    WireValue {
        field: String,
        value: u64,
    },
    Manifest {
        field: String,
    },
    Integrity {
        resource: String,
        expected: String,
        actual: String,
    },
    Format {
        line: usize,
        field: String,
    },
    Limit {
        policy: String,
        resource: String,
        actual: u64,
        limit: u64,
    },
    Scope {
        profile: ProfileId,
        expected_organism: Organism,
        actual_organism: Organism,
        locus: Option<ReceptorLocus>,
    },
    Locus {
        profile: ProfileId,
        organism: Option<Organism>,
        locus: ReceptorLocus,
    },
    ContractViolation {
        path: String,
        category: String,
    },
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

    pub(crate) fn to_json_checked(&self) -> Result<String, Cdr3poError> {
        checked::try_serialize_pretty(self, 512, "error_json_bytes", self.operation)
    }

    pub(crate) fn resource_limit(resource: &str, actual: u64, limit: u64) -> Self {
        limit_error(resource, actual, limit, Cdr3poOperation::ReferenceLoad)
    }

    pub(crate) fn resource_limit_for_operation(
        resource: &str,
        actual: u64,
        limit: u64,
        operation: Cdr3poOperation,
    ) -> Self {
        limit_error(resource, actual, limit, operation)
    }

    pub(crate) fn reference_manifest_invalid(field: &str, message: &str) -> Self {
        Self::new(
            Cdr3poErrorCode::ReferenceManifestInvalid,
            Cdr3poOperation::ReferenceLoad,
            message,
            Cdr3poErrorDetails::Manifest {
                field: field.to_string(),
            },
        )
    }

    pub(crate) fn query_invalid(field: &str, message: &str) -> Self {
        Self::new(
            Cdr3poErrorCode::QueryInvalid,
            Cdr3poOperation::Annotation,
            message,
            Cdr3poErrorDetails::Manifest {
                field: field.to_string(),
            },
        )
    }

    pub(crate) fn reference_format_invalid(field: &str, message: &str) -> Self {
        Self::new(
            Cdr3poErrorCode::ReferenceFormatInvalid,
            Cdr3poOperation::ReferenceLoad,
            message,
            Cdr3poErrorDetails::Format {
                line: 1,
                field: field.to_string(),
            },
        )
    }

    pub(crate) fn profile_wire_unsupported(value: u32) -> Self {
        Self::new(
            Cdr3poErrorCode::ProfileUnsupported,
            Cdr3poOperation::ReferenceLoad,
            "compatibility profile wire value is unsupported",
            Cdr3poErrorDetails::WireValue {
                field: "profile".to_string(),
                value: u64::from(value),
            },
        )
    }

    pub(crate) fn reference_wire_invalid(field: &str, value: u32, message: &str) -> Self {
        Self::new(
            Cdr3poErrorCode::ReferenceFormatInvalid,
            Cdr3poOperation::ReferenceLoad,
            message,
            Cdr3poErrorDetails::WireValue {
                field: field.to_string(),
                value: u64::from(value),
            },
        )
    }

    pub(crate) fn query_wire_invalid(field: &str, value: u32, message: &str) -> Self {
        Self::new(
            Cdr3poErrorCode::QueryInvalid,
            Cdr3poOperation::Annotation,
            message,
            Cdr3poErrorDetails::WireValue {
                field: field.to_string(),
                value: u64::from(value),
            },
        )
    }

    pub(crate) fn runtime_terminated() -> Self {
        Self::new(
            Cdr3poErrorCode::RuntimeTerminated,
            Cdr3poOperation::RuntimeLifecycle,
            "annotation runtime is not available",
            Cdr3poErrorDetails::Empty {},
        )
    }

    pub(crate) fn context_build_failed(message: impl Into<String>) -> Self {
        Self::new(
            Cdr3poErrorCode::ContextBuildFailed,
            Cdr3poOperation::ReferenceLoad,
            message,
            Cdr3poErrorDetails::Empty {},
        )
    }

    pub(crate) fn annotation_failed(message: impl Into<String>) -> Self {
        Self::new(
            Cdr3poErrorCode::AnnotationFailed,
            Cdr3poOperation::Annotation,
            message,
            Cdr3poErrorDetails::Empty {},
        )
    }

    pub(crate) fn annotation_invalid(field: &str, message: impl Into<String>) -> Self {
        Self::new(
            Cdr3poErrorCode::AnnotationFailed,
            Cdr3poOperation::Annotation,
            message,
            Cdr3poErrorDetails::Manifest {
                field: field.to_string(),
            },
        )
    }

    pub(crate) fn result_contract_violation(path: &str, category: &str) -> Self {
        Self::new(
            Cdr3poErrorCode::ResultContractViolation,
            Cdr3poOperation::Annotation,
            "annotation runtime returned an invalid Annotation Record",
            Cdr3poErrorDetails::ContractViolation {
                path: path.to_string(),
                category: category.to_string(),
            },
        )
    }
}

pub(crate) fn serialize_annotation_result_checked(
    result: &AnnotationResult,
) -> Result<String, Cdr3poError> {
    checked::try_serialize_pretty(
        result,
        annotation_json_capacity(result)?,
        "annotation_json_bytes",
        Cdr3poOperation::Annotation,
    )
}

fn annotation_json_capacity(result: &AnnotationResult) -> Result<usize, Cdr3poError> {
    let sequence_capacity = checked::checked_mul(
        result.airr.sequence.len(),
        4,
        "annotation_json_bytes",
        Cdr3poOperation::Annotation,
    )?;
    checked::checked_add(
        sequence_capacity,
        8 * 1024,
        "annotation_json_bytes",
        Cdr3poOperation::Annotation,
    )
}

impl fmt::Display for Cdr3poError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for Cdr3poError {}

#[derive(Clone, Debug)]
struct LoadedReferenceIdentity {
    kind: ReferenceProvenanceKind,
    pack_id: Option<String>,
    raw_sha256: String,
}

pub struct AnnotationRuntime {
    context: Trust4PortContext,
    legacy_database: GermlineDatabase,
    options: AnnotationOptions,
    profile: ProfileSelection,
    query_preparation: QueryPreparationPolicyId,
    limits: RuntimeLimitPolicyId,
    reference_identity: LoadedReferenceIdentity,
}

impl fmt::Debug for AnnotationRuntime {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("AnnotationRuntime")
            .field("profile", &self.profile)
            .field("query_preparation", &self.query_preparation)
            .field("limits", &self.limits)
            .field("reference", &self.reference_identity)
            .finish_non_exhaustive()
    }
}

impl AnnotationRuntime {
    pub fn load(config: RuntimeConfig<'_>) -> Result<Self, Cdr3poError> {
        let policy = limit_policy(config.limits);
        let loaded = match config.reference {
            ReferenceInput::VerifiedPack {
                compressed_bytes,
                manifest_entry,
            } => load_verified_pack(compressed_bytes, manifest_entry, config.profile, policy)?,
            ReferenceInput::Custom { bytes, encoding } => {
                if let ProfileSelection::BuiltIn(profile) = config.profile {
                    return Err(profile_mismatch(profile));
                }
                load_custom_reference(bytes, encoding, policy)?
            }
        };
        verify_expected_ignored_records(loaded.ignored_records, config.profile)?;
        let segments = records_to_segments(loaded.parsed_records)?;
        Self::from_parts(
            segments,
            config.profile,
            config.limits,
            loaded.identity,
            loaded.total_bases,
            loaded.records,
            policy,
            false,
        )
    }

    pub fn annotate(
        &self,
        request: AnnotationRequest<'_>,
    ) -> Result<AnnotationRecord, Cdr3poError> {
        let (record, _) = self.annotate_with_prepared_query(request)?;
        Ok(record)
    }

    pub(crate) fn annotate_bound(
        &self,
        request: AnnotationRequest<'_>,
    ) -> Result<BoundAnnotationRecord, Cdr3poError> {
        let (record, prepared_query) = self.annotate_with_prepared_query(request)?;
        let binding = ResultBinding {
            schema: checked::try_string_from_str(
                RESULT_BINDING_SCHEMA,
                "annotation_result_binding_bytes",
                Cdr3poOperation::Annotation,
            )?,
            engine: AnnotationEngine::Trust4Port,
            query: PreparedQueryBinding::from_prepared_query(&prepared_query, request.sequence),
            scope: request.scope.into(),
        };
        Ok(BoundAnnotationRecord { record, binding })
    }

    fn annotate_with_prepared_query(
        &self,
        request: AnnotationRequest<'_>,
    ) -> Result<(AnnotationRecord, PreparedQuery), Cdr3poError> {
        validate_request_scope(self.profile, request.scope)?;
        let prepared_query = self
            .query_preparation
            .prepare(request.sequence, limit_policy(self.limits))?;
        let annotation = annotate_trust4_port_sequence(&prepared_query, &self.context)?;
        let result = annotation_to_result(&annotation, &self.context)?;
        result
            .validate_for_prepared_query(prepared_query.as_str(), AnnotationEngine::Trust4Port)
            .map_err(|error| {
                Cdr3poError::new(
                    Cdr3poErrorCode::ResultContractViolation,
                    Cdr3poOperation::Annotation,
                    error.to_string(),
                    Cdr3poErrorDetails::Empty {},
                )
            })?;
        let qualification = qualification_for_result(self.profile, request.scope.into(), &result);
        let record = AnnotationRecord {
            schema: checked::try_string_from_str(
                ANNOTATION_SCHEMA,
                "annotation_result_bytes",
                Cdr3poOperation::Annotation,
            )?,
            result,
            provenance: self.provenance(qualification)?,
        };
        Ok((record, prepared_query))
    }

    pub fn annotate_batch<'a, I>(&self, requests: I) -> Result<Vec<AnnotationRecord>, Cdr3poError>
    where
        I: IntoIterator<Item = AnnotationRequest<'a>>,
    {
        let limit = limit_policy(self.limits).public_batch_size;
        let mut iter = requests.into_iter();
        let mut pending = checked::try_vec_with_capacity(
            limit,
            "public_batch_request_bytes",
            Cdr3poOperation::Annotation,
        )?;
        for request in iter.by_ref().take(limit) {
            pending.push(request);
        }
        if pending.is_empty() {
            return Err(limit_error(
                "public_batch_size",
                0,
                limit as u64,
                Cdr3poOperation::Annotation,
            ));
        }
        if iter.next().is_some() {
            let actual = checked::checked_add(
                pending.len(),
                1,
                "public_batch_size",
                Cdr3poOperation::Annotation,
            )?;
            enforce_limit(
                "public_batch_size",
                actual,
                limit,
                Cdr3poOperation::Annotation,
            )?;
        }
        let mut records = checked::try_vec_with_capacity(
            pending.len(),
            "public_batch_result_bytes",
            Cdr3poOperation::Annotation,
        )?;
        for request in pending {
            checked::try_push(
                &mut records,
                self.annotate(request)?,
                "public_batch_result_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
        Ok(records)
    }

    pub(crate) fn load_strict_split_fastas(
        v_fasta: &[u8],
        d_fasta: &[u8],
        j_fasta: &[u8],
    ) -> Result<Self, Cdr3poError> {
        let parsed = reference_fasta::parse_split(v_fasta, d_fasta, j_fasta, &RUNTIME_LIMITS_V2)?;
        let segments = records_to_segments(parsed.records)?;
        let records = segments.len();
        let raw_sha256 = sha256_hex_segments(&[v_fasta, d_fasta, j_fasta]);
        Self::from_parts(
            segments,
            ProfileSelection::Custom,
            RuntimeLimitPolicyId::RuntimeLimitsV2,
            LoadedReferenceIdentity {
                kind: ReferenceProvenanceKind::Custom,
                pack_id: None,
                raw_sha256,
            },
            parsed.total_bases,
            records,
            &RUNTIME_LIMITS_V2,
            true,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn from_parts(
        segments: Vec<GermlineSegment>,
        profile: ProfileSelection,
        limits: RuntimeLimitPolicyId,
        reference_identity: LoadedReferenceIdentity,
        total_bases: usize,
        records: usize,
        policy: &RuntimeLimitPolicy,
        preserve_explicit_gene_types: bool,
    ) -> Result<Self, Cdr3poError> {
        enforce_retained_context_budget(records, total_bases, policy)?;
        let database = if preserve_explicit_gene_types {
            GermlineDatabase::new_with_explicit_gene_types(segments)?
        } else {
            GermlineDatabase::new(segments)?
        };
        let options = AnnotationOptions::default();
        let context = build_trust4_port_context(&database, &options)?;

        Ok(Self {
            context,
            legacy_database: database,
            options,
            profile,
            query_preparation: QueryPreparationPolicyId::IupacQueryPreparationV1,
            limits,
            reference_identity,
        })
    }

    fn provenance(
        &self,
        qualification: RuntimeQualificationProvenanceContract,
    ) -> Result<AnnotationProvenance, Cdr3poError> {
        let copy = |value: &str| {
            checked::try_string_from_str(
                value,
                "annotation_provenance_bytes",
                Cdr3poOperation::Annotation,
            )
        };
        let profile_provenance = match self.profile {
            ProfileSelection::BuiltIn(profile) => {
                let definition = compatibility_profile(profile);
                Some(CompatibilityProfileProvenance {
                    id: profile,
                    revision: definition.revision,
                })
            }
            ProfileSelection::Custom => None,
        };
        let trust4_baseline = match self.profile {
            ProfileSelection::BuiltIn(profile) => {
                let baseline = compatibility_profile(profile).trust4_baseline;
                Some(Trust4BaselineProvenance {
                    version: copy(baseline.version)?,
                    commit: copy(baseline.commit)?,
                })
            }
            ProfileSelection::Custom => None,
        };
        Ok(AnnotationProvenance {
            schema: copy(PROVENANCE_SCHEMA)?,
            cdr3po_version: copy(env!("CARGO_PKG_VERSION"))?,
            algorithm: AlgorithmProvenance {
                id: copy(ACTUAL_ALGORITHM_ID)?,
                source_baseline_version: copy(SOURCE_BASELINE_VERSION)?,
                source_baseline_commit: copy(SOURCE_BASELINE_COMMIT)?,
            },
            query_preparation_policy: copy(self.query_preparation.as_str())?,
            runtime_limit_policy: copy(self.limits.as_str())?,
            compatibility_profile: profile_provenance,
            reference: ReferenceProvenance {
                kind: self.reference_identity.kind,
                pack_id: self
                    .reference_identity
                    .pack_id
                    .as_deref()
                    .map(copy)
                    .transpose()?,
                raw_sha256: copy(&self.reference_identity.raw_sha256)?,
            },
            trust4_baseline,
            qualification: QualificationProvenance {
                status: qualification.status,
                evidence_id: qualification.evidence_id.map(copy).transpose()?,
                reason: qualification.reason.map(copy).transpose()?,
            },
        })
    }

    pub(crate) fn diagnostic_batch(
        &self,
        sequences: &[String],
    ) -> Result<Vec<Trust4PortAnnotationResult>, Cdr3poError> {
        let policy = limit_policy(self.limits);
        enforce_limit(
            "diagnostic_batch_size",
            sequences.len(),
            DIAGNOSTIC_BATCH_SIZE_LIMIT,
            Cdr3poOperation::Annotation,
        )?;
        let mut prepared = checked::try_vec_with_capacity(
            sequences.len(),
            "diagnostic_batch_query_bytes",
            Cdr3poOperation::Annotation,
        )?;
        for sequence in sequences {
            checked::try_push(
                &mut prepared,
                self.query_preparation.prepare(sequence, policy)?,
                "diagnostic_batch_query_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
        annotate_trust4_port_sequences(&prepared, &self.context)
    }

    pub(crate) fn diagnostic_context(&self) -> &Trust4PortContext {
        &self.context
    }

    pub(crate) fn prototype_annotation(
        &self,
        sequence: &str,
    ) -> Result<PrototypeAnnotationResult, Cdr3poError> {
        let prepared = self
            .query_preparation
            .prepare(sequence, limit_policy(self.limits))?;
        annotate_sequence(prepared.as_str(), &self.legacy_database, &self.options)
    }

    pub(crate) fn prototype_diagnostics(
        &self,
        sequence: &str,
    ) -> Result<AnnotationDiagnostics, Cdr3poError> {
        let prepared = self
            .query_preparation
            .prepare(sequence, limit_policy(self.limits))?;
        diagnose_sequence(prepared.as_str(), &self.legacy_database, &self.options)
    }
}

pub(crate) fn prepare_query_binding(
    policy: QueryPreparationPolicyId,
    limits: RuntimeLimitPolicyId,
    profile: ProfileSelection,
    request: AnnotationRequest<'_>,
) -> Result<PreparedQueryBinding, Cdr3poError> {
    validate_request_scope(profile, request.scope)?;
    let prepared_query = policy.prepare(request.sequence, limit_policy(limits))?;
    Ok(PreparedQueryBinding::from_prepared_query(
        &prepared_query,
        request.sequence,
    ))
}

fn validate_request_scope(
    selection: ProfileSelection,
    scope: QueryScopeEvidence,
) -> Result<(), Cdr3poError> {
    let ProfileSelection::BuiltIn(profile_id) = selection else {
        return Ok(());
    };
    let profile = compatibility_profile(profile_id);
    if let Some(organism) = scope.organism() {
        if organism != profile.organism {
            return Err(Cdr3poError::new(
                Cdr3poErrorCode::ProfileScopeMismatch,
                Cdr3poOperation::Annotation,
                "query organism is outside the selected compatibility profile",
                Cdr3poErrorDetails::Scope {
                    profile: profile_id,
                    expected_organism: profile.organism,
                    actual_organism: organism,
                    locus: scope.locus(),
                },
            ));
        }
    }
    if let Some(locus) = scope.locus() {
        if !profile.loci.contains(&locus) {
            return Err(Cdr3poError::new(
                Cdr3poErrorCode::ProfileScopeMismatch,
                Cdr3poOperation::Annotation,
                "query receptor locus is outside the selected compatibility profile",
                Cdr3poErrorDetails::Locus {
                    profile: profile_id,
                    organism: scope.organism(),
                    locus,
                },
            ));
        }
    }
    Ok(())
}

pub(crate) fn custom_reference_raw_sha256(
    bytes: &[u8],
    encoding: ReferenceEncoding,
    limits: RuntimeLimitPolicyId,
) -> Result<String, Cdr3poError> {
    let policy = limit_policy(limits);
    let raw = decode_custom_reference_bytes(bytes, encoding, policy)?;
    Ok(sha256_hex(&raw))
}

struct UniqueKeyJsonValue(serde_json::Value);

impl<'de> serde::Deserialize<'de> for UniqueKeyJsonValue {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct UniqueKeyJsonVisitor;

        impl<'de> serde::de::Visitor<'de> for UniqueKeyJsonVisitor {
            type Value = serde_json::Value;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON value without duplicate object keys")
            }

            fn visit_bool<E>(self, value: bool) -> Result<Self::Value, E> {
                Ok(serde_json::Value::Bool(value))
            }

            fn visit_i64<E>(self, value: i64) -> Result<Self::Value, E> {
                Ok(serde_json::Value::Number(value.into()))
            }

            fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E> {
                Ok(serde_json::Value::Number(value.into()))
            }

            fn visit_f64<E>(self, value: f64) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                serde_json::Number::from_f64(value)
                    .map(serde_json::Value::Number)
                    .ok_or_else(|| E::custom("non-finite JSON number"))
            }

            fn visit_str<E>(self, value: &str) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                Ok(serde_json::Value::String(value.to_owned()))
            }

            fn visit_string<E>(self, value: String) -> Result<Self::Value, E> {
                Ok(serde_json::Value::String(value))
            }

            fn visit_none<E>(self) -> Result<Self::Value, E> {
                Ok(serde_json::Value::Null)
            }

            fn visit_unit<E>(self) -> Result<Self::Value, E> {
                Ok(serde_json::Value::Null)
            }

            fn visit_some<D>(self, deserializer: D) -> Result<Self::Value, D::Error>
            where
                D: serde::Deserializer<'de>,
            {
                deserializer.deserialize_any(self)
            }

            fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
            where
                A: serde::de::SeqAccess<'de>,
            {
                let mut values = Vec::new();
                while let Some(element) = seq.next_element::<UniqueKeyJsonValue>()? {
                    values.push(element.0);
                }
                Ok(serde_json::Value::Array(values))
            }

            fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
            where
                A: serde::de::MapAccess<'de>,
            {
                let mut entries = serde_json::Map::new();
                while let Some(key) = map.next_key::<String>()? {
                    if entries.contains_key(&key) {
                        return Err(serde::de::Error::custom("duplicate object key"));
                    }
                    let value = map.next_value::<UniqueKeyJsonValue>()?;
                    entries.insert(key, value.0);
                }
                Ok(serde_json::Value::Object(entries))
            }
        }

        deserializer.deserialize_any(UniqueKeyJsonVisitor).map(Self)
    }
}

pub(crate) fn parse_json_value_rejecting_duplicate_keys(
    json: &str,
) -> Result<serde_json::Value, serde_json::Error> {
    serde_json::from_str::<UniqueKeyJsonValue>(json).map(|parsed| parsed.0)
}

pub(crate) fn validate_annotation_record_json(json: &str) -> Result<AnnotationRecord, Cdr3poError> {
    let value = parse_json_value_rejecting_duplicate_keys(json)
        .map_err(|_| Cdr3poError::result_contract_violation("record", "json"))?;
    validate_annotation_record_input_shape(&value)?;
    let input: AnnotationRecordValidationInput = serde_json::from_value(value)
        .map_err(|_| Cdr3poError::result_contract_violation("record", "fields"))?;
    validate_runtime_validation_contract(&input.runtime_validation)?;
    validate_annotation_record_contract(&input.record, &input.runtime_validation, input.scope)?;
    validate_prepared_query_binding(&input.record, &input.prepared_query_binding)?;
    input
        .record
        .result
        .validate_semantics_with_details()
        .map_err(|violation| {
            Cdr3poError::result_contract_violation(&violation.path, violation.category)
        })?;
    Ok(input.record)
}

fn validate_annotation_record_input_shape(value: &serde_json::Value) -> Result<(), Cdr3poError> {
    let input = contract_object(value, "record")?;
    contract_exact_keys(
        input,
        &[
            "preparedQueryBinding",
            "record",
            "runtimeValidation",
            "scope",
        ],
        "record",
    )?;
    let record = contract_object(contract_field(input, "record", "record")?, "record")?;
    contract_exact_keys(record, &["provenance", "result", "schema"], "record")?;
    contract_string(contract_field(record, "schema", "record")?, "record.schema")?;
    let result = contract_object(contract_field(record, "result", "record")?, "result")?;
    validate_result_shape(result)?;
    let provenance = contract_object(
        contract_field(record, "provenance", "record")?,
        "provenance",
    )?;
    validate_provenance_shape(provenance, "provenance")?;
    let binding = contract_object(
        contract_field(input, "preparedQueryBinding", "record")?,
        "preparedQueryBinding",
    )?;
    validate_prepared_query_binding_shape(binding)?;
    let runtime = contract_object(
        contract_field(input, "runtimeValidation", "record")?,
        "runtime.validation",
    )?;
    validate_runtime_validation_shape(runtime)?;
    validate_result_binding_scope_shape(contract_field(input, "scope", "record")?)
}

fn validate_result_binding_scope_shape(value: &serde_json::Value) -> Result<(), Cdr3poError> {
    let path = "binding.scope";
    let scope = contract_object(value, path)?;
    let kind = contract_field(scope, "kind", path)?;
    contract_one_of(kind, &["known", "unspecified"], &format!("{path}.kind"))?;
    if kind.as_str() == Some("unspecified") {
        return contract_exact_keys(scope, &["kind"], path);
    }
    let has_organism = scope.contains_key("organism");
    let has_locus = scope.contains_key("locus");
    let expected_keys: &[&str] = match (has_organism, has_locus) {
        (true, true) => &["kind", "locus", "organism"],
        (true, false) => &["kind", "organism"],
        (false, true) => &["kind", "locus"],
        (false, false) => return Err(Cdr3poError::result_contract_violation(path, "fields")),
    };
    contract_exact_keys(scope, expected_keys, path)?;
    if let Some(organism_value) = scope.get("organism") {
        let organism_path = format!("{path}.organism");
        let organism = organism_value
            .as_str()
            .ok_or_else(|| Cdr3poError::result_contract_violation(&organism_path, "type"))?;
        require_contract_value(Organism::parse(organism).is_some(), &organism_path, "value")?;
    }
    if let Some(locus_value) = scope.get("locus") {
        let locus_path = format!("{path}.locus");
        let locus = locus_value
            .as_str()
            .ok_or_else(|| Cdr3poError::result_contract_violation(&locus_path, "type"))?;
        require_contract_value(ReceptorLocus::parse(locus).is_some(), &locus_path, "value")?;
    }
    Ok(())
}

fn validate_result_shape(
    result: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), Cdr3poError> {
    contract_exact_keys(
        result,
        &[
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
        ],
        "result",
    )?;
    contract_literal(
        contract_field(result, "engine", "result")?,
        AnnotationEngine::TRUST4_PORT_NAME,
        "result.engine",
    )?;
    contract_positive_integer(
        contract_field(result, "queryLength", "result")?,
        "result.queryLength",
    )?;
    contract_string(
        contract_field(result, "revComp", "result")?,
        "result.revComp",
    )?;
    for field in ["vCall", "dCall", "jCall", "cCall"] {
        validate_optional_gene_call(
            contract_field(result, field, "result")?,
            &format!("result.{field}"),
        )?;
    }
    validate_optional_junction(contract_field(result, "junction", "result")?)?;
    validate_airr_shape(contract_field(result, "airr", "result")?)?;
    validate_warnings_shape(contract_field(result, "warnings", "result")?)
}

fn validate_optional_gene_call(value: &serde_json::Value, path: &str) -> Result<(), Cdr3poError> {
    if value.is_null() {
        return Ok(());
    }
    let call = contract_object(value, path)?;
    contract_exact_keys(
        call,
        &[
            "id",
            "queryEnd",
            "queryStart",
            "referenceEnd",
            "referenceStart",
        ],
        path,
    )?;
    contract_nonempty_string(contract_field(call, "id", path)?, &format!("{path}.id"))?;
    for field in ["queryStart", "queryEnd", "referenceStart", "referenceEnd"] {
        contract_positive_integer(
            contract_field(call, field, path)?,
            &format!("{path}.{field}"),
        )?;
    }
    Ok(())
}

fn validate_optional_junction(value: &serde_json::Value) -> Result<(), Cdr3poError> {
    if value.is_null() {
        return Ok(());
    }
    let path = "result.junction";
    let junction = contract_object(value, path)?;
    contract_exact_keys(
        junction,
        &[
            "aminoAcids",
            "productive",
            "queryEnd",
            "queryStart",
            "sequence",
        ],
        path,
    )?;
    contract_string(
        contract_field(junction, "sequence", path)?,
        "result.junction.sequence",
    )?;
    contract_string(
        contract_field(junction, "aminoAcids", path)?,
        "result.junction.aminoAcids",
    )?;
    let productive = contract_field(junction, "productive", path)?;
    require_contract_value(
        productive.is_null() || productive.is_boolean(),
        "result.junction.productive",
        "type",
    )?;
    for field in ["queryStart", "queryEnd"] {
        let coordinate = contract_field(junction, field, path)?;
        if !coordinate.is_null() {
            contract_positive_integer(coordinate, &format!("{path}.{field}"))?;
        }
    }
    Ok(())
}

fn validate_airr_shape(value: &serde_json::Value) -> Result<(), Cdr3poError> {
    let path = "result.airr";
    let airr = contract_object(value, path)?;
    let fields = [
        "cCigar",
        "cdr1",
        "cdr2",
        "completeVdj",
        "dCigar",
        "germlineAlignment",
        "jCigar",
        "jIdentity",
        "sequence",
        "sequenceAlignment",
        "vCigar",
        "vIdentity",
    ];
    contract_exact_keys(airr, &fields, path)?;
    for field in fields {
        contract_string(
            contract_field(airr, field, path)?,
            &format!("{path}.{field}"),
        )?;
    }
    Ok(())
}

fn validate_warnings_shape(value: &serde_json::Value) -> Result<(), Cdr3poError> {
    let warnings = value
        .as_array()
        .ok_or_else(|| Cdr3poError::result_contract_violation("result.warnings", "type"))?;
    for (index, warning) in warnings.iter().enumerate() {
        contract_string(warning, &format!("result.warnings[{index}]"))?;
    }
    Ok(())
}

fn validate_provenance_shape(
    provenance: &serde_json::Map<String, serde_json::Value>,
    path: &str,
) -> Result<(), Cdr3poError> {
    contract_exact_keys(
        provenance,
        &[
            "algorithm",
            "cdr3poVersion",
            "compatibilityProfile",
            "qualification",
            "queryPreparationPolicy",
            "reference",
            "runtimeLimitPolicy",
            "schema",
            "trust4Baseline",
        ],
        path,
    )?;
    for field in [
        "schema",
        "cdr3poVersion",
        "queryPreparationPolicy",
        "runtimeLimitPolicy",
    ] {
        contract_nonempty_string(
            contract_field(provenance, field, path)?,
            &format!("{path}.{field}"),
        )?;
    }
    validate_algorithm_shape(contract_field(provenance, "algorithm", path)?, path)?;
    validate_optional_profile_shape(
        contract_field(provenance, "compatibilityProfile", path)?,
        &format!("{path}.compatibilityProfile"),
    )?;
    validate_reference_shape(
        contract_field(provenance, "reference", path)?,
        &format!("{path}.reference"),
    )?;
    validate_optional_baseline_shape(
        contract_field(provenance, "trust4Baseline", path)?,
        &format!("{path}.trust4Baseline"),
    )?;
    validate_qualification_shape(
        contract_field(provenance, "qualification", path)?,
        &format!("{path}.qualification"),
    )
}

fn validate_algorithm_shape(value: &serde_json::Value, parent: &str) -> Result<(), Cdr3poError> {
    let path = format!("{parent}.algorithm");
    let algorithm = contract_object(value, &path)?;
    contract_exact_keys(
        algorithm,
        &["id", "sourceBaselineCommit", "sourceBaselineVersion"],
        &path,
    )?;
    for field in ["id", "sourceBaselineCommit", "sourceBaselineVersion"] {
        contract_nonempty_string(
            contract_field(algorithm, field, &path)?,
            &format!("{path}.{field}"),
        )?;
    }
    Ok(())
}

fn validate_optional_profile_shape(
    value: &serde_json::Value,
    path: &str,
) -> Result<(), Cdr3poError> {
    if value.is_null() {
        return Ok(());
    }
    let profile = contract_object(value, path)?;
    contract_exact_keys(profile, &["id", "revision"], path)?;
    let id_path = format!("{path}.id");
    let id = contract_field(profile, "id", path)?
        .as_str()
        .ok_or_else(|| Cdr3poError::result_contract_violation(&id_path, "type"))?;
    require_contract_value(ProfileId::parse(id).is_some(), &id_path, "value")?;
    contract_positive_integer(
        contract_field(profile, "revision", path)?,
        &format!("{path}.revision"),
    )
}

fn validate_reference_shape(value: &serde_json::Value, path: &str) -> Result<(), Cdr3poError> {
    let reference = contract_object(value, path)?;
    contract_exact_keys(reference, &["kind", "packId", "rawSha256"], path)?;
    contract_one_of(
        contract_field(reference, "kind", path)?,
        &["pack", "custom"],
        &format!("{path}.kind"),
    )?;
    let pack_id = contract_field(reference, "packId", path)?;
    if !pack_id.is_null() {
        contract_nonempty_string(pack_id, &format!("{path}.packId"))?;
    }
    contract_nonempty_string(
        contract_field(reference, "rawSha256", path)?,
        &format!("{path}.rawSha256"),
    )
}

fn validate_optional_baseline_shape(
    value: &serde_json::Value,
    path: &str,
) -> Result<(), Cdr3poError> {
    if value.is_null() {
        return Ok(());
    }
    let baseline = contract_object(value, path)?;
    contract_exact_keys(baseline, &["commit", "version"], path)?;
    contract_nonempty_string(
        contract_field(baseline, "version", path)?,
        &format!("{path}.version"),
    )?;
    contract_nonempty_string(
        contract_field(baseline, "commit", path)?,
        &format!("{path}.commit"),
    )
}

fn validate_qualification_shape(value: &serde_json::Value, path: &str) -> Result<(), Cdr3poError> {
    let qualification = contract_object(value, path)?;
    contract_exact_keys(qualification, &["evidenceId", "reason", "status"], path)?;
    contract_one_of(
        contract_field(qualification, "status", path)?,
        &["qualified", "unqualified"],
        &format!("{path}.status"),
    )?;
    for field in ["evidenceId", "reason"] {
        let value = contract_field(qualification, field, path)?;
        if !value.is_null() {
            contract_nonempty_string(value, &format!("{path}.{field}"))?;
        }
    }
    Ok(())
}

fn validate_prepared_query_binding_shape(
    binding: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), Cdr3poError> {
    let path = "preparedQueryBinding";
    contract_exact_keys(
        binding,
        &["queryLength", "querySha256", "rawQuerySha256", "schema"],
        path,
    )?;
    contract_nonempty_string(
        contract_field(binding, "schema", path)?,
        &format!("{path}.schema"),
    )?;
    contract_positive_integer(
        contract_field(binding, "queryLength", path)?,
        &format!("{path}.queryLength"),
    )?;
    for field in ["querySha256", "rawQuerySha256"] {
        contract_nonempty_string(
            contract_field(binding, field, path)?,
            &format!("{path}.{field}"),
        )?;
    }
    Ok(())
}

fn validate_runtime_validation_shape(
    runtime: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), Cdr3poError> {
    let path = "runtime.validation";
    contract_exact_keys(
        runtime,
        &[
            "algorithm",
            "cdr3poVersion",
            "compatibilityProfile",
            "qualification",
            "queryPreparationPolicy",
            "reference",
            "runtimeLimitPolicy",
            "schema",
            "trust4Baseline",
        ],
        path,
    )?;
    contract_literal(
        contract_field(runtime, "schema", path)?,
        RUNTIME_VALIDATION_SCHEMA,
        &format!("{path}.schema"),
    )?;
    for field in [
        "cdr3poVersion",
        "queryPreparationPolicy",
        "runtimeLimitPolicy",
    ] {
        contract_nonempty_string(
            contract_field(runtime, field, path)?,
            &format!("{path}.{field}"),
        )?;
    }
    validate_algorithm_shape(contract_field(runtime, "algorithm", path)?, path)?;
    validate_optional_profile_shape(
        contract_field(runtime, "compatibilityProfile", path)?,
        &format!("{path}.compatibilityProfile"),
    )?;
    validate_reference_shape(
        contract_field(runtime, "reference", path)?,
        &format!("{path}.reference"),
    )?;
    validate_optional_baseline_shape(
        contract_field(runtime, "trust4Baseline", path)?,
        &format!("{path}.trust4Baseline"),
    )?;
    validate_qualification_shape(
        contract_field(runtime, "qualification", path)?,
        "runtime.validation.qualification",
    )
}

fn contract_object<'a>(
    value: &'a serde_json::Value,
    path: &str,
) -> Result<&'a serde_json::Map<String, serde_json::Value>, Cdr3poError> {
    value
        .as_object()
        .ok_or_else(|| Cdr3poError::result_contract_violation(path, "type"))
}

fn contract_field<'a>(
    object: &'a serde_json::Map<String, serde_json::Value>,
    field: &str,
    path: &str,
) -> Result<&'a serde_json::Value, Cdr3poError> {
    object
        .get(field)
        .ok_or_else(|| Cdr3poError::result_contract_violation(path, "fields"))
}

fn contract_exact_keys(
    object: &serde_json::Map<String, serde_json::Value>,
    expected: &[&str],
    path: &str,
) -> Result<(), Cdr3poError> {
    require_contract_value(
        object.len() == expected.len() && expected.iter().all(|field| object.contains_key(*field)),
        path,
        "fields",
    )
}

fn contract_string(value: &serde_json::Value, path: &str) -> Result<(), Cdr3poError> {
    require_contract_value(value.is_string(), path, "type")
}

fn contract_literal(
    value: &serde_json::Value,
    expected: &str,
    path: &str,
) -> Result<(), Cdr3poError> {
    let Some(value) = value.as_str() else {
        return Err(Cdr3poError::result_contract_violation(path, "type"));
    };
    require_contract_value(value == expected, path, "value")
}

fn contract_one_of(
    value: &serde_json::Value,
    expected: &[&str],
    path: &str,
) -> Result<(), Cdr3poError> {
    let Some(value) = value.as_str() else {
        return Err(Cdr3poError::result_contract_violation(path, "type"));
    };
    require_contract_value(expected.contains(&value), path, "value")
}

fn contract_nonempty_string(value: &serde_json::Value, path: &str) -> Result<(), Cdr3poError> {
    let Some(value) = value.as_str() else {
        return Err(Cdr3poError::result_contract_violation(path, "type"));
    };
    require_contract_value(!value.is_empty(), path, "value")
}

fn contract_positive_integer(value: &serde_json::Value, path: &str) -> Result<(), Cdr3poError> {
    let Some(number) = value.as_number() else {
        return Err(Cdr3poError::result_contract_violation(path, "type"));
    };
    if let Some(integer) = number.as_i64().filter(|integer| *integer < 0) {
        if integer < -9_007_199_254_740_991 {
            return Err(Cdr3poError::result_contract_violation(path, "integer"));
        }
        return Err(Cdr3poError::result_contract_violation(path, "range"));
    }
    let Some(integer) = number.as_u64() else {
        return Err(Cdr3poError::result_contract_violation(path, "integer"));
    };
    if integer > u64::from(u32::MAX) {
        return Err(Cdr3poError::result_contract_violation(path, "integer"));
    }
    require_contract_value(integer > 0, path, "range")
}

fn validate_annotation_record_contract(
    record: &AnnotationRecord,
    runtime: &RuntimeValidationInput,
    scope: ResultBindingScope,
) -> Result<(), Cdr3poError> {
    require_contract_value(record.schema == ANNOTATION_SCHEMA, "record.schema", "value")?;
    require_contract_value(
        record.provenance.schema == PROVENANCE_SCHEMA,
        "provenance.schema",
        "value",
    )?;
    require_contract_value(
        record.provenance.cdr3po_version == runtime.cdr3po_version,
        "provenance.cdr3poVersion",
        "value",
    )?;
    require_contract_value(
        record.result.engine == AnnotationEngine::Trust4Port,
        "result.engine",
        "value",
    )?;
    require_contract_value(
        record.provenance.algorithm.id == runtime.algorithm.id,
        "provenance.algorithm.id",
        "value",
    )?;
    require_contract_value(
        record.provenance.algorithm.source_baseline_version
            == runtime.algorithm.source_baseline_version,
        "provenance.algorithm.sourceBaselineVersion",
        "value",
    )?;
    require_contract_value(
        record.provenance.algorithm.source_baseline_commit
            == runtime.algorithm.source_baseline_commit,
        "provenance.algorithm.sourceBaselineCommit",
        "value",
    )?;
    require_contract_value(
        record.provenance.query_preparation_policy == runtime.query_preparation_policy,
        "provenance.queryPreparationPolicy",
        "value",
    )?;
    require_contract_value(
        record.provenance.runtime_limit_policy == runtime.runtime_limit_policy,
        "provenance.runtimeLimitPolicy",
        "value",
    )?;
    validate_profile_against_runtime(
        record.provenance.compatibility_profile.as_ref(),
        runtime.compatibility_profile.as_ref(),
    )?;
    validate_reference_against_runtime(&record.provenance.reference, &runtime.reference)?;
    validate_baseline_against_runtime(
        record.provenance.trust4_baseline.as_ref(),
        runtime.trust4_baseline.as_ref(),
    )?;
    validate_qualification_contract(&record.provenance.qualification)?;
    if let ResultBindingScope::Known {
        organism: None,
        locus: None,
    } = scope
    {
        return Err(Cdr3poError::result_contract_violation(
            "binding.scope",
            "fields",
        ));
    }
    if let Some(profile) = runtime.compatibility_profile.as_ref() {
        validate_request_scope(
            ProfileSelection::BuiltIn(profile.id),
            scope.into_query_scope(),
        )
        .map_err(|_| Cdr3poError::result_contract_violation("binding.scope", "value"))?;
    }
    let profile = runtime
        .compatibility_profile
        .as_ref()
        .map_or(ProfileSelection::Custom, |profile| {
            ProfileSelection::BuiltIn(profile.id)
        });
    validate_qualification_against_runtime(
        &record.provenance.qualification,
        qualification_for_result(profile, scope, &record.result),
    )?;
    require_contract_value(
        record.provenance.algorithm.id == ACTUAL_ALGORITHM_ID,
        "provenance.algorithm.id",
        "value",
    )?;
    require_contract_value(
        record.provenance.algorithm.source_baseline_version == SOURCE_BASELINE_VERSION,
        "provenance.algorithm.sourceBaselineVersion",
        "value",
    )?;
    require_contract_value(
        record.provenance.algorithm.source_baseline_commit == SOURCE_BASELINE_COMMIT,
        "provenance.algorithm.sourceBaselineCommit",
        "value",
    )?;
    require_contract_value(
        record.provenance.query_preparation_policy == IUPAC_QUERY_PREPARATION_POLICY_ID,
        "provenance.queryPreparationPolicy",
        "value",
    )?;
    require_contract_value(
        record.provenance.runtime_limit_policy == RUNTIME_LIMIT_POLICY_ID,
        "provenance.runtimeLimitPolicy",
        "value",
    )?;
    require_contract_value(
        record.result.query_length > 0,
        "result.queryLength",
        "range",
    )?;
    require_contract_value(
        u32::try_from(record.result.query_length).is_ok(),
        "result.queryLength",
        "integer",
    )?;
    require_contract_value(
        is_sha256_hex(&record.provenance.reference.raw_sha256),
        "provenance.reference.rawSha256",
        "format",
    )?;
    Ok(())
}

fn validate_profile_against_runtime(
    profile: Option<&CompatibilityProfileProvenance>,
    expected: Option<&CompatibilityProfileProvenance>,
) -> Result<(), Cdr3poError> {
    match (profile, expected) {
        (None, None) => Ok(()),
        (Some(_), None) => Err(Cdr3poError::result_contract_violation(
            "provenance.compatibilityProfile",
            "value",
        )),
        (None, Some(_)) => Err(Cdr3poError::result_contract_violation(
            "provenance.compatibilityProfile",
            "type",
        )),
        (Some(profile), Some(expected)) => {
            require_contract_value(
                profile.id == expected.id,
                "provenance.compatibilityProfile.id",
                "value",
            )?;
            require_contract_value(
                profile.revision == expected.revision,
                "provenance.compatibilityProfile.revision",
                "mismatch",
            )
        }
    }
}

fn validate_reference_against_runtime(
    reference: &ReferenceProvenance,
    expected: &ReferenceProvenance,
) -> Result<(), Cdr3poError> {
    require_contract_value(
        is_sha256_hex(&reference.raw_sha256),
        "provenance.reference.rawSha256",
        "format",
    )?;
    require_contract_value(
        reference.kind == expected.kind,
        "provenance.reference.kind",
        "value",
    )?;
    require_contract_value(
        reference.pack_id == expected.pack_id,
        "provenance.reference.packId",
        "mismatch",
    )?;
    require_contract_value(
        reference.raw_sha256 == expected.raw_sha256,
        "provenance.reference.rawSha256",
        "mismatch",
    )
}

fn validate_baseline_against_runtime(
    baseline: Option<&Trust4BaselineProvenance>,
    expected: Option<&Trust4BaselineProvenance>,
) -> Result<(), Cdr3poError> {
    match (baseline, expected) {
        (None, None) => Ok(()),
        (Some(_), None) => Err(Cdr3poError::result_contract_violation(
            "provenance.trust4Baseline",
            "value",
        )),
        (None, Some(_)) => Err(Cdr3poError::result_contract_violation(
            "provenance.trust4Baseline",
            "type",
        )),
        (Some(baseline), Some(expected)) => {
            require_contract_value(
                baseline.version == expected.version,
                "provenance.trust4Baseline.version",
                "value",
            )?;
            require_contract_value(
                baseline.commit == expected.commit,
                "provenance.trust4Baseline.commit",
                "value",
            )
        }
    }
}

fn validate_qualification_against_runtime(
    qualification: &QualificationProvenance,
    expected: RuntimeQualificationProvenanceContract,
) -> Result<(), Cdr3poError> {
    require_contract_value(
        qualification.status == expected.status,
        "provenance.qualification.status",
        "value",
    )?;
    require_contract_value(
        qualification.evidence_id.as_deref() == expected.evidence_id,
        "provenance.qualification.evidenceId",
        "mismatch",
    )?;
    require_contract_value(
        qualification.reason.as_deref() == expected.reason,
        "provenance.qualification.reason",
        "mismatch",
    )
}

fn validate_runtime_validation_contract(
    runtime: &RuntimeValidationInput,
) -> Result<(), Cdr3poError> {
    require_contract_value(
        runtime.schema == RUNTIME_VALIDATION_SCHEMA,
        "runtime.validation.schema",
        "value",
    )?;
    require_contract_value(
        runtime.cdr3po_version == env!("CARGO_PKG_VERSION"),
        "runtime.validation.cdr3poVersion",
        "value",
    )?;
    require_contract_value(
        runtime.algorithm.id == ACTUAL_ALGORITHM_ID
            && runtime.algorithm.source_baseline_version == SOURCE_BASELINE_VERSION
            && runtime.algorithm.source_baseline_commit == SOURCE_BASELINE_COMMIT,
        "runtime.validation.algorithm",
        "mismatch",
    )?;
    require_contract_value(
        runtime.query_preparation_policy == IUPAC_QUERY_PREPARATION_POLICY_ID,
        "runtime.validation.queryPreparationPolicy",
        "value",
    )?;
    require_contract_value(
        runtime.runtime_limit_policy == RUNTIME_LIMIT_POLICY_ID,
        "runtime.validation.runtimeLimitPolicy",
        "value",
    )?;
    require_contract_value(
        is_sha256_hex(&runtime.reference.raw_sha256),
        "runtime.validation.reference.rawSha256",
        "format",
    )?;
    validate_qualification_contract(&runtime.qualification)?;

    match runtime.reference.kind {
        ReferenceProvenanceKind::Custom => {
            require_contract_value(
                runtime.reference.pack_id.is_none(),
                "runtime.validation.reference.packId",
                "value",
            )?;
            require_contract_value(
                runtime.compatibility_profile.is_none(),
                "runtime.validation.compatibilityProfile",
                "value",
            )?;
            require_contract_value(
                runtime.trust4_baseline.is_none(),
                "runtime.validation.trust4Baseline",
                "value",
            )?;
            let expected = qualification_contract_for_profile(ProfileSelection::Custom);
            require_contract_value(
                qualification_matches(&runtime.qualification, expected),
                "runtime.validation.qualification",
                "mismatch",
            )?;
        }
        ReferenceProvenanceKind::Pack => {
            let profile = runtime.compatibility_profile.as_ref().ok_or_else(|| {
                Cdr3poError::result_contract_violation(
                    "runtime.validation.compatibilityProfile",
                    "type",
                )
            })?;
            let definition = compatibility_profile(profile.id);
            require_contract_value(
                profile.revision == definition.revision,
                "runtime.validation.compatibilityProfile.revision",
                "mismatch",
            )?;
            require_contract_value(
                runtime.reference.pack_id.as_deref() == Some(definition.reference_pack.id),
                "runtime.validation.reference.packId",
                "mismatch",
            )?;
            require_contract_value(
                runtime.reference.raw_sha256 == definition.reference_pack.raw_sha256,
                "runtime.validation.reference.rawSha256",
                "mismatch",
            )?;
            let baseline = runtime.trust4_baseline.as_ref().ok_or_else(|| {
                Cdr3poError::result_contract_violation("runtime.validation.trust4Baseline", "type")
            })?;
            require_contract_value(
                baseline.version == definition.trust4_baseline.version
                    && baseline.commit == definition.trust4_baseline.commit,
                "runtime.validation.trust4Baseline",
                "mismatch",
            )?;
            require_contract_value(
                qualification_matches(
                    &runtime.qualification,
                    qualification_contract_for_profile(ProfileSelection::BuiltIn(profile.id)),
                ),
                "runtime.validation.qualification",
                "mismatch",
            )?;
        }
    }
    Ok(())
}

fn validate_prepared_query_binding(
    record: &AnnotationRecord,
    binding: &PreparedQueryBindingInput,
) -> Result<(), Cdr3poError> {
    require_contract_value(
        binding.schema == "cdr3po.prepared-query-binding/1",
        "preparedQueryBinding.schema",
        "value",
    )?;
    require_contract_value(
        binding.query_length > 0,
        "preparedQueryBinding.queryLength",
        "range",
    )?;
    require_contract_value(
        u32::try_from(binding.query_length).is_ok(),
        "preparedQueryBinding.queryLength",
        "integer",
    )?;
    require_contract_value(
        is_sha256_hex(&binding.query_sha256),
        "preparedQueryBinding.querySha256",
        "format",
    )?;
    require_contract_value(
        is_sha256_hex(&binding.raw_query_sha256),
        "preparedQueryBinding.rawQuerySha256",
        "format",
    )?;
    require_contract_value(
        record.result.query_length == binding.query_length,
        "result.queryLength",
        "mismatch",
    )?;
    require_contract_value(
        record.result.airr.sequence.len() == binding.query_length,
        "result.airr.sequence",
        "length",
    )?;
    require_contract_value(
        sha256_hex(record.result.airr.sequence.as_bytes()) == binding.query_sha256,
        "result.airr.sequence",
        "mismatch",
    )
}

fn validate_qualification_contract(
    qualification: &QualificationProvenance,
) -> Result<(), Cdr3poError> {
    match qualification.status {
        QualificationStatus::Qualified => require_contract_value(
            qualification
                .evidence_id
                .as_deref()
                .is_some_and(|evidence_id| !evidence_id.is_empty())
                && qualification.reason.is_none(),
            "provenance.qualification",
            "combination",
        ),
        QualificationStatus::Unqualified => require_contract_value(
            qualification.evidence_id.is_none()
                && qualification
                    .reason
                    .as_deref()
                    .is_some_and(|reason| !reason.is_empty()),
            "provenance.qualification",
            "combination",
        ),
    }
}

fn qualification_matches(
    qualification: &QualificationProvenance,
    expected: RuntimeQualificationProvenanceContract,
) -> bool {
    qualification.status == expected.status
        && qualification.evidence_id.as_deref() == expected.evidence_id
        && qualification.reason.as_deref() == expected.reason
}

fn require_contract_value(valid: bool, path: &str, category: &str) -> Result<(), Cdr3poError> {
    if valid {
        Ok(())
    } else {
        Err(Cdr3poError::result_contract_violation(path, category))
    }
}

fn serialize_sha256<S>(digest: &[u8; 32], serializer: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    struct HexDigest<'a>(&'a [u8; 32]);

    impl fmt::Display for HexDigest<'_> {
        fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            for byte in self.0 {
                write!(formatter, "{byte:02x}")?;
            }
            Ok(())
        }
    }

    serializer.collect_str(&HexDigest(digest))
}

struct LoadedReference {
    parsed_records: Vec<reference_fasta::ParsedReferenceRecord>,
    identity: LoadedReferenceIdentity,
    total_bases: usize,
    records: usize,
    ignored_records: usize,
}

fn load_verified_pack(
    compressed_bytes: &[u8],
    manifest: &ReferencePackManifestEntry,
    profile: ProfileSelection,
    limits: &RuntimeLimitPolicy,
) -> Result<LoadedReference, Cdr3poError> {
    enforce_limit(
        "compressed_reference_bytes",
        compressed_bytes.len(),
        limits.compressed_reference_bytes,
        Cdr3poOperation::ReferenceLoad,
    )?;
    let ProfileSelection::BuiltIn(profile_id) = profile else {
        return Err(Cdr3poError::new(
            Cdr3poErrorCode::ReferenceProfileMismatch,
            Cdr3poOperation::ReferenceLoad,
            "a verified reference pack requires its built-in compatibility profile",
            Cdr3poErrorDetails::Empty {},
        ));
    };
    let definition = compatibility_profile(profile_id);
    if manifest.profile != definition.id.as_str() || manifest.id != definition.reference_pack.id {
        return Err(Cdr3poError::new(
            Cdr3poErrorCode::ReferenceProfileMismatch,
            Cdr3poOperation::ReferenceLoad,
            "reference pack does not match the selected compatibility profile",
            Cdr3poErrorDetails::Profile {
                profile: profile_id,
            },
        ));
    }
    if definition.qualification_state == "unsupported" {
        return Err(Cdr3poError::new(
            Cdr3poErrorCode::ProfileUnsupported,
            Cdr3poOperation::ReferenceLoad,
            "compatibility profile is not available in this build",
            Cdr3poErrorDetails::Profile {
                profile: profile_id,
            },
        ));
    }
    validate_manifest(manifest, definition)?;
    verify_integrity(
        "compressed_bytes",
        definition.reference_pack.compressed_bytes.to_string(),
        compressed_bytes.len().to_string(),
    )?;
    validate_deterministic_gzip_header(compressed_bytes)?;
    verify_integrity(
        "compressed_sha256",
        definition.reference_pack.compressed_sha256.to_string(),
        sha256_hex(compressed_bytes),
    )?;
    let raw = decode_single_gzip_member(compressed_bytes, limits.decompressed_reference_bytes)?;
    verify_integrity(
        "raw_bytes",
        definition.reference_pack.raw_bytes.to_string(),
        raw.len().to_string(),
    )?;
    verify_integrity(
        "raw_sha256",
        definition.reference_pack.raw_sha256.to_string(),
        sha256_hex(&raw),
    )?;
    let parsed =
        reference_fasta::parse_combined(&raw, definition.reference_pack.fasta_policy, limits)?;
    verify_integrity(
        "record_count",
        definition.reference_pack.records.to_string(),
        parsed.source_records.to_string(),
    )?;
    let raw_sha256 = sha256_hex(&raw);
    Ok(LoadedReference {
        parsed_records: parsed.records,
        identity: LoadedReferenceIdentity {
            kind: ReferenceProvenanceKind::Pack,
            pack_id: Some(definition.reference_pack.id.to_string()),
            raw_sha256,
        },
        total_bases: parsed.total_bases,
        records: parsed.source_records,
        ignored_records: parsed.ignored_records,
    })
}

fn load_custom_reference(
    bytes: &[u8],
    encoding: ReferenceEncoding,
    limits: &RuntimeLimitPolicy,
) -> Result<LoadedReference, Cdr3poError> {
    let raw = decode_custom_reference_bytes(bytes, encoding, limits)?;
    let parsed = reference_fasta::parse_combined(&raw, STRICT_CUSTOM_FASTA_POLICY_ID, limits)?;
    let raw_sha256 = sha256_hex(&raw);
    Ok(LoadedReference {
        parsed_records: parsed.records,
        identity: LoadedReferenceIdentity {
            kind: ReferenceProvenanceKind::Custom,
            pack_id: None,
            raw_sha256,
        },
        total_bases: parsed.total_bases,
        records: parsed.source_records,
        ignored_records: parsed.ignored_records,
    })
}

fn decode_custom_reference_bytes(
    bytes: &[u8],
    encoding: ReferenceEncoding,
    limits: &RuntimeLimitPolicy,
) -> Result<Vec<u8>, Cdr3poError> {
    match encoding {
        ReferenceEncoding::Fasta => {
            enforce_limit(
                "decompressed_reference_bytes",
                bytes.len(),
                limits.decompressed_reference_bytes,
                Cdr3poOperation::ReferenceLoad,
            )?;
            Ok(checked::try_vec_from_slice(
                bytes,
                "decompressed_reference_bytes",
                Cdr3poOperation::ReferenceLoad,
            )?)
        }
        ReferenceEncoding::Gzip => {
            enforce_limit(
                "compressed_reference_bytes",
                bytes.len(),
                limits.compressed_reference_bytes,
                Cdr3poOperation::ReferenceLoad,
            )?;
            decode_single_gzip_member(bytes, limits.decompressed_reference_bytes)
        }
    }
}

fn expected_ignored_records(profile: ProfileSelection) -> usize {
    match profile {
        ProfileSelection::BuiltIn(ProfileId::MouseBcr) => 1,
        ProfileSelection::BuiltIn(ProfileId::HumanBcr) | ProfileSelection::Custom => 0,
        #[cfg(feature = "repository-test-profile")]
        ProfileSelection::BuiltIn(ProfileId::RepositoryTestBcr) => 0,
    }
}

fn verify_expected_ignored_records(
    ignored_records: usize,
    profile: ProfileSelection,
) -> Result<(), Cdr3poError> {
    let expected = expected_ignored_records(profile);
    if ignored_records != expected {
        return Err(Cdr3poError::new(
            Cdr3poErrorCode::ContextBuildFailed,
            Cdr3poOperation::ReferenceLoad,
            "reference FASTA source-aligned record disposition does not match its policy",
            Cdr3poErrorDetails::Integrity {
                resource: "ignored_reference_records".to_string(),
                expected: expected.to_string(),
                actual: ignored_records.to_string(),
            },
        ));
    }
    Ok(())
}

fn verify_has_usable_segments(
    records: &[reference_fasta::ParsedReferenceRecord],
) -> Result<(), Cdr3poError> {
    if records
        .iter()
        .any(|record| record.kind == GeneSegmentKind::D || !record.identifier.contains("/OR"))
    {
        Ok(())
    } else {
        Err(Cdr3poError::context_build_failed(
            "germline database must contain at least one usable segment",
        ))
    }
}

fn validate_manifest(
    manifest: &ReferencePackManifestEntry,
    definition: &CompatibilityProfileDescriptor,
) -> Result<(), Cdr3poError> {
    let expected = &definition.reference_pack;
    let valid = manifest.id == expected.id
        && manifest.profile == definition.id.as_str()
        && manifest.species.name == expected.species_name
        && manifest.species.taxon == expected.taxon
        && manifest.qualified_loci == definition.loci
        && manifest.asset == expected.asset
        && manifest.compression.format == ReferenceEncoding::Gzip
        && manifest.compression.deterministic
        && manifest.compressed.bytes == expected.compressed_bytes
        && manifest.compressed.sha256 == expected.compressed_sha256
        && manifest.raw.bytes == expected.raw_bytes
        && manifest.raw.records == expected.records
        && manifest.raw.sha256 == expected.raw_sha256
        && manifest.fasta_policy == expected.fasta_policy
        && manifest.upstream.project == "TRUST4"
        && manifest.upstream.tag == TRUST4_BASELINE_VERSION
        && manifest.upstream.commit == TRUST4_BASELINE_COMMIT
        && manifest.upstream.file_commit == expected.upstream_file_commit
        && manifest.upstream.path == expected.upstream_path
        && manifest.qualification_corpus == QUALIFICATION_CORPUS_ID
        && !manifest.rights_decision.trim().is_empty()
        && manifest
            .rights_evidence_ids
            .iter()
            .all(|evidence_id| !evidence_id.trim().is_empty())
        && manifest.component_rights.iter().all(|component| {
            !component.component.trim().is_empty() && !component.status.trim().is_empty()
        })
        && manifest
            .license_entries
            .iter()
            .all(|entry| !entry.trim().is_empty())
        && manifest
            .notices
            .iter()
            .all(|notice| !notice.trim().is_empty());
    if valid {
        Ok(())
    } else {
        Err(Cdr3poError::new(
            Cdr3poErrorCode::ReferenceManifestInvalid,
            Cdr3poOperation::ReferenceLoad,
            "reference manifest entry does not match the immutable pack definition",
            Cdr3poErrorDetails::Manifest {
                field: "technical_identity".to_string(),
            },
        ))
    }
}

fn validate_deterministic_gzip_header(bytes: &[u8]) -> Result<(), Cdr3poError> {
    if bytes.len() < 18
        || bytes[0..3] != [0x1f, 0x8b, 0x08]
        || bytes[3] != 0
        || bytes[4..8] != [0, 0, 0, 0]
        || bytes[8] != 2
        || bytes[9] != 3
    {
        return Err(Cdr3poError::new(
            Cdr3poErrorCode::ReferenceIntegrityMismatch,
            Cdr3poOperation::ReferenceLoad,
            "reference transport is not the deterministic gzip encoding",
            Cdr3poErrorDetails::Integrity {
                resource: "gzip_header".to_string(),
                expected: "method=deflate,flags=0,mtime=0,xfl=2,os=3".to_string(),
                actual: "unexpected".to_string(),
            },
        ));
    }
    Ok(())
}

fn decode_single_gzip_member(bytes: &[u8], ceiling: usize) -> Result<Vec<u8>, Cdr3poError> {
    let reader = BufReader::with_capacity(1, Cursor::new(bytes));
    let mut decoder = GzDecoder::new(reader);
    let mut raw = checked::try_vec_with_capacity(
        ceiling.min(512 * 1024),
        "decompressed_reference_bytes",
        Cdr3poOperation::ReferenceLoad,
    )?;
    let mut chunk = [0u8; 16 * 1024];
    loop {
        let count = decoder.read(&mut chunk).map_err(|_| {
            Cdr3poError::new(
                Cdr3poErrorCode::ReferenceDecompressionFailed,
                Cdr3poOperation::ReferenceLoad,
                "reference gzip stream could not be decompressed",
                Cdr3poErrorDetails::Empty {},
            )
        })?;
        if count == 0 {
            break;
        }
        let next = raw.len().checked_add(count).ok_or_else(|| {
            limit_error(
                "decompressed_reference_bytes",
                u64::MAX,
                checked::usize_as_u64(ceiling),
                Cdr3poOperation::ReferenceLoad,
            )
        })?;
        if next > ceiling {
            return Err(limit_error(
                "decompressed_reference_bytes",
                checked::usize_as_u64(next),
                checked::usize_as_u64(ceiling),
                Cdr3poOperation::ReferenceLoad,
            ));
        }
        checked::try_extend_from_slice(
            &mut raw,
            &chunk[..count],
            "decompressed_reference_bytes",
            Cdr3poOperation::ReferenceLoad,
        )?;
    }
    let mut reader = decoder.into_inner();
    if !reader
        .fill_buf()
        .map_err(|_| {
            Cdr3poError::new(
                Cdr3poErrorCode::ReferenceDecompressionFailed,
                Cdr3poOperation::ReferenceLoad,
                "reference gzip stream could not be inspected",
                Cdr3poErrorDetails::Empty {},
            )
        })?
        .is_empty()
    {
        return Err(Cdr3poError::new(
            Cdr3poErrorCode::ReferenceDecompressionFailed,
            Cdr3poOperation::ReferenceLoad,
            "reference gzip stream contains trailing data or multiple members",
            Cdr3poErrorDetails::Empty {},
        ));
    }
    Ok(raw)
}

fn records_to_segments(
    records: Vec<reference_fasta::ParsedReferenceRecord>,
) -> Result<Vec<GermlineSegment>, Cdr3poError> {
    let mut segments = checked::try_vec_with_capacity(
        records.len(),
        "reference_segment_bytes",
        Cdr3poOperation::ReferenceLoad,
    )?;

    for record in records {
        let normalized_sequence = normalize_germline_sequence_checked(&record.sequence)?;
        let annotation =
            crate::infer_reference_annotation(record.kind, &record.sequence, &normalized_sequence);
        checked::try_push(
            &mut segments,
            GermlineSegment {
                id: record.identifier,
                kind: record.kind,
                sequence: normalized_sequence,
                annotation,
            },
            "reference_segment_bytes",
            Cdr3poOperation::ReferenceLoad,
        )?;
    }

    Ok(segments)
}

fn normalize_germline_sequence_checked(sequence: &str) -> Result<String, Cdr3poError> {
    let mut normalized = checked::try_string_with_capacity(
        sequence.len(),
        "reference_normalization_bytes",
        Cdr3poOperation::ReferenceLoad,
    )?;
    for character in sequence.chars() {
        if character != '.' {
            checked::try_string_push(
                &mut normalized,
                crate::normalize_dna_base(character),
                "reference_normalization_bytes",
                Cdr3poOperation::ReferenceLoad,
            )?;
        }
    }
    Ok(normalized)
}

fn enforce_retained_context_budget(
    records: usize,
    total_bases: usize,
    limits: &RuntimeLimitPolicy,
) -> Result<(), Cdr3poError> {
    let estimate = checked_retained_context_estimate(records, total_bases, limits)?;
    enforce_limit(
        "retained_context_estimated_bytes",
        estimate,
        limits.retained_context_estimated_bytes,
        Cdr3poOperation::ReferenceLoad,
    )
}

fn checked_retained_context_estimate(
    records: usize,
    total_bases: usize,
    limits: &RuntimeLimitPolicy,
) -> Result<usize, Cdr3poError> {
    let overflow = || {
        limit_error(
            "retained_context_estimated_bytes",
            u64::MAX,
            checked::usize_as_u64(limits.retained_context_estimated_bytes),
            Cdr3poOperation::ReferenceLoad,
        )
    };
    let segment_bytes = records
        .checked_mul(RETAINED_CONTEXT_BYTES_PER_RECORD)
        .ok_or_else(overflow)?;
    let base_bytes = total_bases
        .checked_mul(RETAINED_CONTEXT_BYTES_PER_BASE)
        .ok_or_else(overflow)?;
    segment_bytes.checked_add(base_bytes).ok_or_else(overflow)
}

#[cfg(test)]
mod checked_retained_context_tests {
    use super::*;

    #[test]
    fn retained_context_estimate_uses_checked_overflow_models() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/runtime_limits_v2.json"))
                .expect("runtime limit fixture should parse");
        let retained = &fixture["retainedEstimate"];
        assert_eq!(
            retained["bytesPerRecord"],
            RETAINED_CONTEXT_BYTES_PER_RECORD
        );
        assert_eq!(retained["bytesPerBase"], RETAINED_CONTEXT_BYTES_PER_BASE);

        let limits = runtime_limits_v2();
        let maximum_legal_estimate = checked_retained_context_estimate(
            retained["maximumLegalRecords"]
                .as_u64()
                .and_then(|value| usize::try_from(value).ok())
                .expect("fixture records should fit usize"),
            retained["maximumLegalBases"]
                .as_u64()
                .and_then(|value| usize::try_from(value).ok())
                .expect("fixture bases should fit usize"),
            limits,
        )
        .expect("the maximum otherwise-legal reference should have a checked estimate");
        assert_eq!(
            maximum_legal_estimate,
            retained["maximumLegalEstimatedBytes"]
                .as_u64()
                .and_then(|value| usize::try_from(value).ok())
                .expect("fixture estimate should fit usize")
        );
        assert!(maximum_legal_estimate <= limits.retained_context_estimated_bytes);

        let error = checked_retained_context_estimate(usize::MAX, usize::MAX, limits)
            .expect_err("retained estimate overflow must be typed");

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"],
            serde_json::json!({
                "policy": "runtime-limits/2",
                "resource": "retained_context_estimated_bytes",
                "actual": u64::MAX,
                "limit": checked::usize_as_u64(limits.retained_context_estimated_bytes),
            })
        );
    }

    #[test]
    fn retained_context_estimate_rejects_the_first_aligned_value_over_the_budget() {
        let limits = runtime_limits_v2();
        let exact_bases = limits.retained_context_estimated_bytes / RETAINED_CONTEXT_BYTES_PER_BASE;
        let exact_estimate = checked_retained_context_estimate(0, exact_bases, limits)
            .expect("exact retained estimate should be representable");
        assert!(exact_estimate <= limits.retained_context_estimated_bytes);
        enforce_retained_context_budget(0, exact_bases, limits)
            .expect("the largest aligned estimate at or below the budget should pass");

        let over_bases = exact_bases + 1;
        let over_estimate = checked_retained_context_estimate(0, over_bases, limits)
            .expect("just-over retained estimate should be representable");
        assert!(over_estimate > limits.retained_context_estimated_bytes);
        let error = enforce_retained_context_budget(0, over_bases, limits)
            .expect_err("the first aligned estimate over the budget must fail");

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"],
            serde_json::json!({
                "policy": "runtime-limits/2",
                "resource": "retained_context_estimated_bytes",
                "actual": checked::usize_as_u64(over_estimate),
                "limit": checked::usize_as_u64(limits.retained_context_estimated_bytes),
            })
        );
    }

    #[test]
    fn reference_normalization_reserve_failure_is_a_stable_resource_error() {
        let _failure = checked::inject_allocation_failure("reference_normalization_bytes", 1);
        let error = normalize_germline_sequence_checked("A.CG")
            .expect_err("injected reference normalization allocation must fail");

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize"),
            serde_json::json!({
                "schema": "cdr3po.error/1",
                "code": "RESOURCE_LIMIT_EXCEEDED",
                "operation": "reference.load",
                "message": "runtime resource limit exceeded",
                "details": {
                    "policy": "runtime-limits/2",
                    "resource": "reference_normalization_bytes",
                    "actual": 4,
                    "limit": u64::MAX,
                },
            })
        );
    }

    #[test]
    fn reference_segment_allocation_failure_is_typed_without_partial_conversion() {
        let records = vec![reference_fasta::ParsedReferenceRecord {
            identifier: "IGHV-test*01".to_string(),
            sequence: format!("{}TGT", "ACG".repeat(104)),
            kind: crate::GeneSegmentKind::V,
        }];

        let error = {
            let _failure = checked::inject_allocation_failure("reference_segment_bytes", 1);
            records_to_segments(records)
                .expect_err("injected reference segment allocation must fail")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"]
                ["resource"],
            "reference_segment_bytes"
        );
    }

    #[test]
    fn manifest_duplicate_id_set_allocation_failure_is_typed() {
        let manifest = br#"{
  "schema": "cdr3po.reference-manifest/1",
  "package": { "name": "@obenno/cdr3po", "version": "1.3.0" },
  "packageVersion": "1.3.0",
  "publication": { "status": "APPROVED_FOR_PUBLIC_NPM", "researchOnly": true },
  "notices": ["LICENSE", "NOTICE", "README.md"],
  "packs": [
    {
      "id": "human-bcr@1",
      "profile": "human-bcr",
      "species": { "name": "Homo sapiens", "taxon": 9606 },
      "qualifiedLoci": ["IGH", "IGK", "IGL"],
      "asset": "references/human-bcr@1.fa.gz",
      "compression": { "format": "gzip", "deterministic": true },
      "compressed": { "bytes": 100, "sha256": "9db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69" },
      "raw": { "bytes": 127, "records": 3, "sha256": "ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c" },
      "fastaPolicy": "trust4-human-imgt-c-fasta/1",
      "upstream": {
        "project": "TRUST4",
        "tag": "v1.1.10",
        "commit": "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c",
        "fileCommit": "3ba7cac983ca110eb06d6759085e990440886a09",
        "path": "human_IMGT+C.fa"
      },
      "rightsDecision": "APPROVED_FOR_PUBLIC_NPM",
      "rightsEvidenceIds": ["trust4-npm-rights-review-2026-12-03"],
      "componentRights": [{ "component": "imgt-derived-vdj", "status": "APPROVED_FOR_PUBLIC_NPM" }],
      "licenseEntries": ["cdr3po-software-mit"],
      "qualificationCorpus": "qualification-natural-v1",
      "researchOnly": true
    }
  ]
}"#;
        let error = {
            let _failure = checked::inject_allocation_failure("reference_manifest_pack_ids", 1);
            ReferencePackManifest::from_bytes(manifest)
                .expect_err("manifest ID-set allocation failure must be returned")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"]
                ["resource"],
            "reference_manifest_pack_ids"
        );
    }

    #[test]
    fn annotation_result_allocation_failure_is_typed_and_runtime_remains_reusable() {
        let reference = include_bytes!("../tests/fixtures/trust4_port_toy.fa");
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("fixture runtime should load");
        let request = AnnotationRequest {
            sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG",
            scope: QueryScopeEvidence::Unspecified,
        };

        let error = {
            let _failure = checked::inject_allocation_failure("annotation_result_bytes", 1);
            runtime
                .annotate(request)
                .expect_err("injected result allocation must fail")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        assert!(runtime.annotate(request).is_ok());
    }

    #[test]
    fn annotation_json_allocation_failure_is_typed_and_record_remains_reusable() {
        let reference = include_bytes!("../tests/fixtures/trust4_port_toy.fa");
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("fixture runtime should load");
        let record = runtime
            .annotate(AnnotationRequest {
                sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG",
                scope: QueryScopeEvidence::Unspecified,
            })
            .expect("fixture query should annotate");

        let error = {
            let _failure = checked::inject_allocation_failure("annotation_json_bytes", 1);
            record
                .to_json()
                .expect_err("injected JSON allocation must fail")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        assert!(record.to_json().is_ok());
    }

    #[test]
    fn bound_annotation_json_allocation_failure_is_typed_and_runtime_remains_reusable() {
        let reference = include_bytes!("../tests/fixtures/trust4_port_toy.fa");
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("fixture runtime should load");
        let request = AnnotationRequest {
            sequence: "ATGC",
            scope: QueryScopeEvidence::Unspecified,
        };
        let bound = runtime
            .annotate_bound(request)
            .expect("bound annotation should succeed");

        let error = {
            let _failure = checked::inject_allocation_failure("annotation_json_bytes", 1);
            bound
                .to_json()
                .expect_err("injected bound JSON allocation must fail")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        let binding_error = {
            let _failure = checked::inject_allocation_failure("annotation_json_bytes", 1);
            bound
                .binding_json()
                .expect_err("injected binding JSON allocation must fail")
        };
        assert_eq!(binding_error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(binding_error.operation(), Cdr3poOperation::Annotation);
        assert!(bound.to_json().is_ok());
        assert!(bound.binding_json().is_ok());
        assert!(runtime.annotate_bound(request).is_ok());
    }

    #[test]
    fn error_json_allocation_failure_is_typed_and_error_remains_reusable() {
        let error = Cdr3poError::query_invalid("query", "fixture query error");
        let serialization_error = {
            let _failure = checked::inject_allocation_failure("error_json_bytes", 1);
            error
                .to_json_checked()
                .expect_err("injected error JSON allocation must fail")
        };

        assert_eq!(
            serialization_error.code(),
            Cdr3poErrorCode::ResourceLimitExceeded
        );
        assert_eq!(serialization_error.operation(), Cdr3poOperation::Annotation);
        assert!(error.to_json_checked().is_ok());
    }

    #[test]
    fn annotation_assignment_copy_failure_is_typed_and_runtime_remains_reusable() {
        let reference = include_bytes!("../tests/fixtures/trust4_port_toy.fa");
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("fixture runtime should load");
        let request = AnnotationRequest {
            sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG",
            scope: QueryScopeEvidence::Unspecified,
        };

        let error = {
            let _failure = checked::inject_allocation_failure("annotation_assignment_bytes", 1);
            runtime
                .annotate(request)
                .expect_err("injected assignment allocation must fail")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        assert!(runtime.annotate(request).is_ok());
    }

    #[test]
    fn annotation_provenance_allocation_failure_is_typed_and_runtime_remains_reusable() {
        let reference = include_bytes!("../tests/fixtures/trust4_port_toy.fa");
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("fixture runtime should load");
        let request = AnnotationRequest {
            sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG",
            scope: QueryScopeEvidence::Unspecified,
        };

        let error = {
            let _failure = checked::inject_allocation_failure("annotation_provenance_bytes", 1);
            runtime
                .annotate(request)
                .expect_err("injected provenance allocation must fail")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        assert!(runtime.annotate(request).is_ok());
    }

    #[test]
    fn prototype_diagnostics_receive_the_preserved_query_without_a_second_normalization_pass() {
        let reference = include_bytes!("../tests/fixtures/trust4_port_toy.fa");
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("fixture runtime should load");

        let prepared_len = "ACGTRYSWKMBDHVN".len();
        assert_eq!(
            runtime
                .prototype_annotation(" acgtryswkmbdhvn\n")
                .expect("prototype annotation should accept the prepared alphabet")
                .query_length,
            prepared_len
        );
        assert_eq!(
            runtime
                .prototype_diagnostics(" acgtryswkmbdhvn\n")
                .expect("prototype diagnostics should accept the prepared alphabet")
                .result
                .query_length,
            prepared_len
        );
    }

    #[test]
    fn split_fasta_preserves_explicit_gene_types_for_non_imgt_identifiers() {
        let v_fasta = b">legacy-v\nATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT\n";
        let d_fasta = b">legacy-d\nGGGACGTT\n";
        let j_fasta = b">legacy-j\nTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG\n";
        let runtime = AnnotationRuntime::load_strict_split_fastas(v_fasta, d_fasta, j_fasta)
            .expect("split FASTA runtime should load");

        let seq_types: Vec<(&str, Option<crate::trust4::seq_set::GeneType>)> = runtime
            .context
            .seqs
            .iter()
            .map(|seq| (seq.name.as_str(), seq.gene_type()))
            .collect();
        assert_eq!(
            seq_types,
            vec![
                ("legacy-v", Some(crate::trust4::seq_set::GeneType::V)),
                ("legacy-d", Some(crate::trust4::seq_set::GeneType::D)),
                ("legacy-j", Some(crate::trust4::seq_set::GeneType::J)),
            ]
        );

        let record = runtime
            .annotate(AnnotationRequest {
                sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG",
                scope: QueryScopeEvidence::Unspecified,
            })
            .expect("split FASTA query should annotate");
        let result = record.result();
        assert_eq!(
            result.v_call.as_ref().map(|call| call.id.as_str()),
            Some("legacy-v")
        );
        assert_eq!(
            result.d_call.as_ref().map(|call| call.id.as_str()),
            Some("legacy-d")
        );
        assert_eq!(
            result.j_call.as_ref().map(|call| call.id.as_str()),
            Some("legacy-j")
        );
        assert_eq!(result.c_call, None);
    }

    #[test]
    fn strict_fasta_rejects_gap_only_records() {
        let error = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(b">IGHV1*01\n....\n", ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect_err("gap-only sequence must be rejected");

        assert_eq!(error.code(), Cdr3poErrorCode::ReferenceFormatInvalid);
        assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"]["field"],
            "sequence"
        );
    }

    #[test]
    fn split_fasta_assigns_v_d_and_j_with_distinct_non_imgt_prefixes() {
        let v_fasta = b">v1\nATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT\n";
        let d_fasta = b">d1\nGGGACGTT\n";
        let j_fasta = b">j1\nTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG\n";
        let runtime = AnnotationRuntime::load_strict_split_fastas(v_fasta, d_fasta, j_fasta)
            .expect("split FASTA runtime should load");

        let record = runtime
            .annotate(AnnotationRequest {
                sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG",
                scope: QueryScopeEvidence::Unspecified,
            })
            .expect("split FASTA query with distinct non-IMGT prefixes should annotate");
        let result = record.result();
        assert_eq!(
            result.v_call.as_ref().map(|call| call.id.as_str()),
            Some("v1")
        );
        assert_eq!(
            result.d_call.as_ref().map(|call| call.id.as_str()),
            Some("d1")
        );
        assert_eq!(
            result.j_call.as_ref().map(|call| call.id.as_str()),
            Some("j1")
        );
        assert_eq!(result.c_call, None);
    }

    #[test]
    fn three_contig_inverted_query_never_panics_or_violates_result_contract() {
        let gene = "ATGCTAGTCGATCGATCGTACGCTAGCTGATCGTAGCTAGCTGATCGATCGATGCTAGTC";
        assert!(gene.len() >= 60);
        let reference = format!(
            ">IGHV1-1*01\n{gene}\n>IGHV1-1*02\n{gene}\n>IGHJ1*01\n{gene}\n>IGHJ2*01\n{gene}\n"
        );
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference.as_bytes(), ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("custom reference should load");

        let query = format!(
            "{}NNNNNNN{}NNNNNNN{}",
            &gene[30..47],
            &gene[18..35],
            &gene[6..23]
        );
        let record = runtime
            .annotate(AnnotationRequest {
                sequence: &query,
                scope: QueryScopeEvidence::Unspecified,
            })
            .expect("3-contig inverted query must produce a contract-valid result");
        let result = record.result();
        if let Some(call) = &result.v_call {
            assert!(call.reference_start <= call.reference_end);
            assert!(call.query_start <= call.query_end);
        }
        if let Some(call) = &result.j_call {
            assert!(call.reference_start <= call.reference_end);
            assert!(call.query_start <= call.query_end);
        }
    }

    #[test]
    fn two_contig_forward_overlap_clamps_identity_within_contract_bounds() {
        let gene = "ATGCTAGTCGATCGATCGTACGCTAGCTGATCGTAGCTAGCTGATCGATCGATGCTAGTC";
        assert_eq!(gene.len(), 60);
        let reference = format!(">IGHV1-1*01\n{gene}\n");
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference.as_bytes(), ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("custom reference should load");

        let query = format!("{}NNNNNNN{}", &gene[0..40], &gene[20..60]);
        let record = runtime
            .annotate(AnnotationRequest {
                sequence: &query,
                scope: QueryScopeEvidence::Unspecified,
            })
            .expect("2-contig forward overlap must not fail with ResultContractViolation");
        let result = record.result();
        let v_call = result.v_call.as_ref().expect("V gene should be assigned");
        assert_eq!(v_call.id, "IGHV1-1*01");
        assert!(v_call.reference_start <= v_call.reference_end);
        assert_eq!(result.airr.v_identity, "100.00");
    }

    #[test]
    fn contract_positive_integer_enforces_u32_ceiling_and_negative_safe_integer_order() {
        let expect_violation = |value: serde_json::Value, expected_category: &str| {
            let error = contract_positive_integer(&value, "test.field")
                .expect_err("invalid integer must fail");
            assert_eq!(error.code(), Cdr3poErrorCode::ResultContractViolation);
            let details = serde_json::to_value(error).expect("error should serialize");
            assert_eq!(details["details"]["path"], "test.field");
            assert_eq!(details["details"]["category"], expected_category);
        };

        contract_positive_integer(&serde_json::json!(1), "test.field").expect("1 must be accepted");
        contract_positive_integer(&serde_json::json!(u32::MAX), "test.field")
            .expect("u32::MAX must be accepted");

        expect_violation(serde_json::json!(4_294_967_296_u64), "integer");
        expect_violation(serde_json::json!(-9_007_199_254_740_992_i64), "integer");
        expect_violation(serde_json::json!(-9_007_199_254_740_991_i64), "range");
        expect_violation(serde_json::json!(-1), "range");
        expect_violation(serde_json::json!(0), "range");
    }

    #[test]
    fn validate_annotation_record_json_rejects_u32_overflow_and_unsafe_negative_before_deserialize()
    {
        let reference = include_bytes!("../tests/fixtures/trust4_port_toy.fa");
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(reference, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("fixture runtime should load");
        let bound = runtime
            .annotate_bound(AnnotationRequest {
                sequence: "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG",
                scope: QueryScopeEvidence::Unspecified,
            })
            .expect("fixture query should annotate");
        let base_envelope = serde_json::json!({
            "record": bound.record,
            "preparedQueryBinding": bound.binding.query,
            "runtimeValidation": runtime.validation_contract(),
            "scope": { "kind": "unspecified" },
        });

        let assert_mutation = |mutate: fn(&mut serde_json::Value), path: &str, category: &str| {
            let mut mutated = base_envelope.clone();
            mutate(&mut mutated);
            let error = validate_annotation_record_json(&mutated.to_string())
                .expect_err("mutated record must fail");
            assert_eq!(error.code(), Cdr3poErrorCode::ResultContractViolation);
            let value = serde_json::to_value(error).expect("error should serialize");
            assert_eq!(value["details"]["path"], path);
            assert_eq!(value["details"]["category"], category);
        };

        assert_mutation(
            |envelope| {
                envelope["record"]["result"]["vCall"]["referenceStart"] =
                    serde_json::json!(4_294_967_296_u64);
                envelope["record"]["result"]["vCall"]["referenceEnd"] =
                    serde_json::json!(4_294_967_296_u64);
            },
            "result.vCall.referenceStart",
            "integer",
        );
        assert_mutation(
            |envelope| {
                envelope["record"]["result"]["queryLength"] = serde_json::json!(4_294_967_296_u64);
            },
            "result.queryLength",
            "integer",
        );
        assert_mutation(
            |envelope| {
                envelope["record"]["provenance"]["compatibilityProfile"] = serde_json::json!({
                    "id": "human-bcr",
                    "revision": 4_294_967_296_u64,
                });
            },
            "provenance.compatibilityProfile.revision",
            "integer",
        );
        assert_mutation(
            |envelope| {
                envelope["record"]["result"]["queryLength"] =
                    serde_json::json!(-9_007_199_254_740_992_i64);
            },
            "result.queryLength",
            "integer",
        );
    }

    #[test]
    fn validation_only_reference_loading_rejects_orphan_only_fasta_like_runtime_load() {
        let orphan_only = b">IGHV1/OR15-1*01\nACGT\n";
        let config = RuntimeConfig {
            reference: ReferenceInput::custom(orphan_only, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        };

        let validation_error = validation_contract_json_for_config(config)
            .expect_err("validation-only load must reject /OR-only non-D references");
        let load_error = AnnotationRuntime::load(config)
            .expect_err("runtime load must reject /OR-only non-D references");

        assert_eq!(validation_error.code(), Cdr3poErrorCode::ContextBuildFailed);
        assert_eq!(load_error.code(), Cdr3poErrorCode::ContextBuildFailed);
        assert_eq!(validation_error.message(), load_error.message());

        let d_orphan = b">IGHD1/OR15-1a*01\nACGT\n";
        validation_contract_json_for_config(RuntimeConfig {
            reference: ReferenceInput::custom(d_orphan, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("D-segment /OR references remain usable");
    }

    #[test]
    fn qualification_excludes_uncovered_results_even_with_a_matching_profile() {
        let runtime = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(
                include_bytes!("../tests/fixtures/trust4_port_toy.fa"),
                ReferenceEncoding::Fasta,
            ),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .unwrap();
        let qualified_base = RuntimeQualificationProvenanceContract {
            status: QualificationStatus::Qualified,
            evidence_id: Some("synthetic-qualified-evidence"),
            reason: None,
        };
        for (profile, organism) in [
            (ProfileId::HumanBcr, Organism::Human),
            (ProfileId::MouseBcr, Organism::Mouse),
        ] {
            let scopes = [
                ResultBindingScope::Unspecified,
                ResultBindingScope::Known {
                    organism: Some(organism),
                    locus: None,
                },
                ResultBindingScope::Known {
                    organism: None,
                    locus: Some(ReceptorLocus::Igh),
                },
                ResultBindingScope::Known {
                    organism: None,
                    locus: Some(ReceptorLocus::Igk),
                },
                ResultBindingScope::Known {
                    organism: Some(organism),
                    locus: Some(ReceptorLocus::Igh),
                },
                ResultBindingScope::Known {
                    organism: Some(organism),
                    locus: Some(ReceptorLocus::Igk),
                },
                ResultBindingScope::Known {
                    organism: Some(organism),
                    locus: Some(ReceptorLocus::Igl),
                },
            ];
            for scope in scopes {
                for sequence in ["ACGT", "ACGR", "ACGN", "ACG?"] {
                    let mut result = runtime
                        .annotate(AnnotationRequest {
                            sequence,
                            scope: QueryScopeEvidence::Unspecified,
                        })
                        .unwrap()
                        .result;
                    let check = |result: &AnnotationResult| {
                        qualification_for_result_with_base(
                            ProfileSelection::BuiltIn(profile),
                            qualified_base,
                            scope,
                            result,
                        )
                    };
                    result.rev_comp.clear();
                    if sequence == "ACGT" {
                        assert_eq!(check(&result).status, QualificationStatus::Qualified);
                    } else {
                        assert_eq!(check(&result).reason, Some(OUTSIDE_QUALIFIED_SCOPE));
                    }
                    result.rev_comp = "F".into();
                    let qualification = check(&result);
                    let human_igh =
                        profile == ProfileId::HumanBcr && scope.locus() == Some(ReceptorLocus::Igh);
                    if sequence == "ACGT" || human_igh {
                        assert_eq!(qualification.status, QualificationStatus::Qualified);
                    } else {
                        assert_eq!(qualification.status, QualificationStatus::Unqualified);
                        assert_eq!(qualification.evidence_id, None);
                        assert_eq!(qualification.reason, Some(OUTSIDE_QUALIFIED_SCOPE));
                    }
                    result.rev_comp = "T".into();
                    assert_eq!(check(&result).reason, Some(OUTSIDE_QUALIFIED_SCOPE));
                }
            }
        }
    }

    #[test]
    fn validate_annotation_record_json_rejects_known_scope_outside_profile() {
        let profile = compatibility_profile(ProfileId::HumanBcr);
        let identity = LoadedReferenceIdentity {
            kind: ReferenceProvenanceKind::Pack,
            pack_id: Some(profile.reference_pack.id.to_string()),
            raw_sha256: profile.reference_pack.raw_sha256.to_string(),
        };
        let validation = runtime_validation_contract(
            ProfileSelection::BuiltIn(ProfileId::HumanBcr),
            QueryPreparationPolicyId::IupacQueryPreparationV1,
            RuntimeLimitPolicyId::RuntimeLimitsV2,
            &identity,
        );
        let query = "ATGC";
        let query_sha = sha256_hex(query.as_bytes());
        let build_envelope = |scope: serde_json::Value| {
            serde_json::json!({
                "record": {
                    "schema": ANNOTATION_SCHEMA,
                    "result": {
                        "engine": "trust4-port",
                        "queryLength": query.len(),
                        "revComp": "F",
                        "vCall": null,
                        "dCall": null,
                        "jCall": null,
                        "cCall": null,
                        "junction": null,
                        "airr": {
                            "sequence": query,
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
                            "completeVdj": "F",
                        },
                        "warnings": [],
                    },
                    "provenance": {
                        "schema": PROVENANCE_SCHEMA,
                        "cdr3poVersion": env!("CARGO_PKG_VERSION"),
                        "algorithm": {
                            "id": ACTUAL_ALGORITHM_ID,
                            "sourceBaselineVersion": SOURCE_BASELINE_VERSION,
                            "sourceBaselineCommit": SOURCE_BASELINE_COMMIT,
                        },
                        "queryPreparationPolicy": IUPAC_QUERY_PREPARATION_POLICY_ID,
                        "runtimeLimitPolicy": RUNTIME_LIMIT_POLICY_ID,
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
                            "reason": PROFILE_NOT_QUALIFIED,
                        },
                    },
                },
                "preparedQueryBinding": {
                    "schema": "cdr3po.prepared-query-binding/1",
                    "queryLength": query.len(),
                    "querySha256": query_sha,
                    "rawQuerySha256": query_sha,
                },
                "runtimeValidation": validation,
                "scope": scope,
            })
        };

        for valid_scope in [
            serde_json::json!({ "kind": "unspecified" }),
            serde_json::json!({ "kind": "known", "organism": "human" }),
            serde_json::json!({ "kind": "known", "locus": "IGH" }),
            serde_json::json!({ "kind": "known", "organism": "human", "locus": "IGH" }),
        ] {
            let valid = build_envelope(valid_scope);
            validate_annotation_record_json(&valid.to_string())
                .expect("in-profile unspecified, partial, and paired scopes must pass");
        }

        let mut forged_downgrade = build_envelope(serde_json::json!({ "kind": "unspecified" }));
        forged_downgrade["record"]["provenance"]["qualification"] = serde_json::json!({
            "status": "unqualified", "evidenceId": null, "reason": "OUTSIDE_QUALIFIED_SCOPE"
        });
        assert_eq!(
            validate_annotation_record_json(&forged_downgrade.to_string())
                .expect_err("pending profile must reject forged OUTSIDE_QUALIFIED_SCOPE")
                .code(),
            Cdr3poErrorCode::ResultContractViolation
        );

        let dual_mismatch = validate_request_scope(
            ProfileSelection::BuiltIn(ProfileId::HumanBcr),
            QueryScopeEvidence::Known {
                organism: Organism::Mouse,
                locus: ReceptorLocus::Tra,
            },
        )
        .expect_err("dual organism+locus conflict must fail deterministically");
        assert_eq!(dual_mismatch.code(), Cdr3poErrorCode::ProfileScopeMismatch);
        assert_eq!(
            serde_json::to_value(&dual_mismatch).expect("error should serialize")["details"],
            serde_json::json!({
                "profile": "human-bcr",
                "expectedOrganism": "human",
                "actualOrganism": "mouse",
                "locus": "TRA",
            })
        );

        let empty_known = build_envelope(serde_json::json!({ "kind": "known" }));
        let empty_err = validate_annotation_record_json(&empty_known.to_string())
            .expect_err("known scope with neither organism nor locus must fail");
        let empty_details = serde_json::to_value(empty_err).expect("error should serialize");
        assert_eq!(empty_details["details"]["path"], "binding.scope");
        assert_eq!(empty_details["details"]["category"], "fields");

        for (malformed_scope, expected_path, expected_category) in [
            (
                serde_json::json!({ "kind": "known", "organism": null }),
                "binding.scope.organism",
                "type",
            ),
            (
                serde_json::json!({ "kind": "known", "organism": "human", "locus": null }),
                "binding.scope.locus",
                "type",
            ),
            (
                serde_json::json!({ "kind": "unspecified", "organism": "human" }),
                "binding.scope",
                "fields",
            ),
            (
                serde_json::json!({ "kind": "known", "organism": "human", "extra": 1 }),
                "binding.scope",
                "fields",
            ),
        ] {
            let envelope = build_envelope(malformed_scope);
            let error = validate_annotation_record_json(&envelope.to_string())
                .expect_err("malformed scope must fail");
            let details = serde_json::to_value(error).expect("error should serialize");
            assert_eq!(details["details"]["path"], expected_path);
            assert_eq!(details["details"]["category"], expected_category);
        }

        let mut authentic_v2 = build_envelope(serde_json::json!({ "kind": "unspecified" }));
        authentic_v2["runtimeValidation"]["schema"] = "cdr3po.runtime-validation/2".into();
        authentic_v2["runtimeValidation"]["qualification"] = serde_json::json!({
            "unspecifiedScope": { "status": "unqualified", "evidenceId": null, "reason": "SCOPE_UNVERIFIED" },
            "knownScope": { "status": "unqualified", "evidenceId": null, "reason": "PROFILE_NOT_QUALIFIED" },
        });
        let v2_error = validate_annotation_record_json(&authentic_v2.to_string())
            .expect_err("authentic v2 runtimeValidation must fail on schema");
        let v2_details = serde_json::to_value(v2_error).expect("error should serialize");
        assert_eq!(v2_details["details"]["path"], "runtime.validation.schema");
        assert_eq!(v2_details["details"]["category"], "value");

        for invalid_scope in [
            serde_json::json!({ "kind": "known", "organism": "mouse" }),
            serde_json::json!({ "kind": "known", "locus": "TRA" }),
            serde_json::json!({ "kind": "known", "organism": "mouse", "locus": "TRA" }),
            serde_json::json!({ "kind": "known", "organism": "mouse", "locus": "IGH" }),
            serde_json::json!({ "kind": "known", "organism": "human", "locus": "TRA" }),
        ] {
            let envelope = build_envelope(invalid_scope);
            let error = validate_annotation_record_json(&envelope.to_string())
                .expect_err("out-of-profile known scope must fail");
            assert_eq!(error.code(), Cdr3poErrorCode::ResultContractViolation);
            let details = serde_json::to_value(error).expect("error should serialize");
            assert_eq!(details["details"]["path"], "binding.scope");
            assert_eq!(details["details"]["category"], "value");
        }
    }

    #[test]
    fn split_fasta_provenance_hash_domain_separates_boundaries_and_combined_fasta() {
        let seg1 = b">IGHV1*01\nATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGT\n";
        let seg2 = b">IGHD1*01\nGGGACGTT\n";
        let seg3 = b">IGHD2*01\nGGGACGTAG\n";
        let seg4 = b">IGHJ1*01\nTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG\n";

        let mut split_a_v = Vec::new();
        split_a_v.extend_from_slice(seg1);
        split_a_v.extend_from_slice(seg2);
        let split_a_d = seg3.as_slice();
        let split_a_j = seg4.as_slice();

        let split_b_v = seg1.as_slice();
        let mut split_b_d = Vec::new();
        split_b_d.extend_from_slice(seg2);
        split_b_d.extend_from_slice(seg3);
        let split_b_j = seg4.as_slice();

        let mut combined_bytes = Vec::new();
        combined_bytes.extend_from_slice(seg1);
        combined_bytes.extend_from_slice(seg2);
        combined_bytes.extend_from_slice(seg3);
        combined_bytes.extend_from_slice(seg4);

        let mut concat_a = Vec::new();
        concat_a.extend_from_slice(&split_a_v);
        concat_a.extend_from_slice(split_a_d);
        concat_a.extend_from_slice(split_a_j);
        let mut concat_b = Vec::new();
        concat_b.extend_from_slice(split_b_v);
        concat_b.extend_from_slice(&split_b_d);
        concat_b.extend_from_slice(split_b_j);
        assert_eq!(concat_a, combined_bytes);
        assert_eq!(concat_b, combined_bytes);

        let runtime_a =
            AnnotationRuntime::load_strict_split_fastas(&split_a_v, split_a_d, split_a_j)
                .expect("split A should load");
        let runtime_b =
            AnnotationRuntime::load_strict_split_fastas(split_b_v, &split_b_d, split_b_j)
                .expect("split B should load");
        let runtime_combined = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(&combined_bytes, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect("combined FASTA should load");

        let hash_a = runtime_a.validation_contract().reference.raw_sha256;
        let hash_b = runtime_b.validation_contract().reference.raw_sha256;
        let hash_combined = runtime_combined.validation_contract().reference.raw_sha256;

        assert_ne!(
            hash_a, hash_b,
            "distinct V/D/J boundaries must produce distinct hashes"
        );
        assert_ne!(
            hash_a, hash_combined,
            "split FASTA hash must not collide with combined FASTA"
        );
        assert_ne!(
            hash_b, hash_combined,
            "split FASTA hash must not collide with combined FASTA"
        );
        assert_eq!(
            hash_combined,
            sha256_hex(&combined_bytes),
            "combined FASTA rawSha256 must remain raw SHA-256 of the combined bytes"
        );
    }

    #[test]
    fn validate_annotation_record_json_reports_targeted_enum_value_diagnostics() {
        let profile = compatibility_profile(ProfileId::HumanBcr);
        let query = "ATGC";
        let query_sha = sha256_hex(query.as_bytes());
        let base_envelope = serde_json::json!({
            "record": {
                "schema": ANNOTATION_SCHEMA,
                "result": {
                    "engine": AnnotationEngine::TRUST4_PORT_NAME,
                    "queryLength": query.len(),
                    "revComp": "F",
                    "vCall": null,
                    "dCall": null,
                    "jCall": null,
                    "cCall": null,
                    "junction": null,
                    "airr": {
                        "sequence": query,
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
                        "completeVdj": "F",
                    },
                    "warnings": [],
                },
                "provenance": {
                    "schema": PROVENANCE_SCHEMA,
                    "cdr3poVersion": env!("CARGO_PKG_VERSION"),
                    "algorithm": {
                        "id": ACTUAL_ALGORITHM_ID,
                        "sourceBaselineVersion": SOURCE_BASELINE_VERSION,
                        "sourceBaselineCommit": SOURCE_BASELINE_COMMIT,
                    },
                    "queryPreparationPolicy": IUPAC_QUERY_PREPARATION_POLICY_ID,
                    "runtimeLimitPolicy": RUNTIME_LIMIT_POLICY_ID,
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
                        "reason": PROFILE_NOT_QUALIFIED,
                    },
                },
            },
            "preparedQueryBinding": {
                "schema": "cdr3po.prepared-query-binding/1",
                "queryLength": query.len(),
                "querySha256": query_sha,
                "rawQuerySha256": query_sha,
            },
            "runtimeValidation": {
                "schema": "cdr3po.runtime-validation/3",
                "cdr3poVersion": env!("CARGO_PKG_VERSION"),
                "algorithm": {
                    "id": ACTUAL_ALGORITHM_ID,
                    "sourceBaselineVersion": SOURCE_BASELINE_VERSION,
                    "sourceBaselineCommit": SOURCE_BASELINE_COMMIT,
                },
                "queryPreparationPolicy": IUPAC_QUERY_PREPARATION_POLICY_ID,
                "runtimeLimitPolicy": RUNTIME_LIMIT_POLICY_ID,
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
                    "reason": PROFILE_NOT_QUALIFIED,
                },
            },
            "scope": {
                "kind": "known",
                "organism": "human",
                "locus": "IGH",
            },
        });

        validate_annotation_record_json(&base_envelope.to_string())
            .expect("baseline profile envelope should validate");

        let cases: [(&str, fn(&mut serde_json::Value)); 8] = [
            ("binding.scope.kind", |envelope| {
                envelope["scope"] = serde_json::json!({ "kind": "bogus" });
            }),
            ("binding.scope.kind", |envelope| {
                envelope["scope"] = serde_json::json!({
                    "kind": "bogus",
                    "organism": "human",
                    "locus": "IGH",
                });
            }),
            ("binding.scope.organism", |envelope| {
                envelope["scope"] = serde_json::json!({
                    "kind": "known",
                    "organism": "dog",
                    "locus": "IGH",
                });
            }),
            ("binding.scope.locus", |envelope| {
                envelope["scope"] = serde_json::json!({
                    "kind": "known",
                    "organism": "human",
                    "locus": "BOGUS",
                });
            }),
            ("provenance.reference.kind", |envelope| {
                envelope["record"]["provenance"]["reference"]["kind"] = serde_json::json!("bogus");
            }),
            ("runtime.validation.reference.kind", |envelope| {
                envelope["runtimeValidation"]["reference"]["kind"] = serde_json::json!("bogus");
            }),
            ("provenance.compatibilityProfile.id", |envelope| {
                envelope["record"]["provenance"]["compatibilityProfile"]["id"] =
                    serde_json::json!("bogus");
            }),
            ("runtime.validation.compatibilityProfile.id", |envelope| {
                envelope["runtimeValidation"]["compatibilityProfile"]["id"] =
                    serde_json::json!("bogus");
            }),
        ];

        for (expected_path, mutate) in cases {
            let mut mutated = base_envelope.clone();
            mutate(&mut mutated);
            let error = validate_annotation_record_json(&mutated.to_string())
                .expect_err("invalid enum value must fail with targeted violation");
            assert_eq!(error.code(), Cdr3poErrorCode::ResultContractViolation);
            let value = serde_json::to_value(error).expect("error should serialize");
            assert_eq!(value["details"]["path"], expected_path);
            assert_eq!(value["details"]["category"], "value");
        }
    }

    #[test]
    fn qualification_contract_for_built_in_enforces_status_and_evidence_invariants() {
        let base = *compatibility_profile(ProfileId::HumanBcr);
        let check_valid = |status: QualificationStatus,
                           reason: Option<&'static str>,
                           evidence_id: Option<&'static str>| {
            let provenance = QualificationProvenance {
                status,
                evidence_id: evidence_id.map(str::to_string),
                reason: reason.map(str::to_string),
            };
            validate_qualification_contract(&provenance)
                .expect("emitted qualification contract must always satisfy validator invariants");
        };

        let qualified = CompatibilityProfileDescriptor {
            qualification_state: "qualified",
            qualification_evidence_id: Some("qual-evidence-1"),
            ..base
        };
        let (status, reason, evidence) = qualification_contract_for_built_in(&qualified);
        assert_eq!(
            (status, reason, evidence),
            (
                QualificationStatus::Qualified,
                None,
                Some("qual-evidence-1")
            )
        );
        check_valid(status, reason, evidence);

        let qualified_missing_evidence = CompatibilityProfileDescriptor {
            qualification_state: "qualified",
            qualification_evidence_id: None,
            ..base
        };
        let (status, reason, evidence) =
            qualification_contract_for_built_in(&qualified_missing_evidence);
        assert_eq!(
            (status, reason, evidence),
            (
                QualificationStatus::Unqualified,
                Some(PROFILE_NOT_QUALIFIED),
                None
            )
        );
        check_valid(status, reason, evidence);

        let qualified_empty_evidence = CompatibilityProfileDescriptor {
            qualification_state: "qualified",
            qualification_evidence_id: Some(""),
            ..base
        };
        let (status, reason, evidence) =
            qualification_contract_for_built_in(&qualified_empty_evidence);
        assert_eq!(
            (status, reason, evidence),
            (
                QualificationStatus::Unqualified,
                Some(PROFILE_NOT_QUALIFIED),
                None
            )
        );
        check_valid(status, reason, evidence);

        let pending_with_stale_evidence = CompatibilityProfileDescriptor {
            qualification_state: "pending",
            qualification_evidence_id: Some("revoked-evidence-1"),
            ..base
        };
        let (status, reason, evidence) =
            qualification_contract_for_built_in(&pending_with_stale_evidence);
        assert_eq!(
            (status, reason, evidence),
            (
                QualificationStatus::Unqualified,
                Some(PROFILE_NOT_QUALIFIED),
                None
            )
        );
        check_valid(status, reason, evidence);

        let mismatched_baseline = CompatibilityProfileDescriptor {
            qualification_state: "qualified",
            qualification_evidence_id: Some("qual-evidence-1"),
            trust4_baseline: Trust4BaselineDescriptor {
                version: "v0.0.0",
                commit: "0000000",
            },
            ..base
        };
        let (status, reason, evidence) = qualification_contract_for_built_in(&mismatched_baseline);
        assert_eq!(
            (status, reason, evidence),
            (
                QualificationStatus::Unqualified,
                Some(ALGORITHM_BASELINE_MISMATCH),
                None
            )
        );
        check_valid(status, reason, evidence);
    }

    #[test]
    fn duplicate_id_reference_records_keep_distinct_cdr3_anchors_in_trust4_port() {
        let v_first = format!("{}...{}TGTGCG", "A".repeat(100), "A".repeat(206));
        let v_second = format!("{}......{}TGTCCC", "C".repeat(100), "C".repeat(203));
        let j_first = "AAACCCGGGTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let j_second = "GCTACTACATGGACGTCTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let fasta = format!(
            ">IGHV-dup*01\n{v_first}\n>IGHV-dup*01\n{v_second}\n>IGHJ-dup*01\n{j_first}\n>IGHJ-dup*01\n{j_second}\n"
        );

        let parsed = reference_fasta::parse_combined(
            fasta.as_bytes(),
            "trust4-human-imgt-c-fasta/1",
            &RUNTIME_LIMITS_V2,
        )
        .expect("trust4-human-imgt-c-fasta/1 allows duplicate IDs");
        let segments = records_to_segments(parsed.records).expect("records should convert");
        assert_eq!(segments.len(), 4);
        assert_eq!(segments[0].annotation.v_cdr3_start, Some(306));
        assert_eq!(segments[1].annotation.v_cdr3_start, Some(303));
        assert_ne!(
            segments[2].annotation.j_cdr3_anchor,
            segments[3].annotation.j_cdr3_anchor
        );

        let database = GermlineDatabase::new(segments).expect("database should build");
        let context = build_trust4_port_context(&database, &AnnotationOptions::default())
            .expect("trust4-port context should build");
        assert_eq!(context.seqs.len(), 4);
        assert_eq!(context.seqs[0].name, "IGHV-dup*01");
        assert_eq!(context.seqs[1].name, "IGHV-dup*01");
        assert_eq!(context.seqs[0].info[2].start, Some(306));
        assert_eq!(context.seqs[1].info[2].start, Some(303));
        assert_eq!(
            context.seqs[2].info[2].start,
            database.segments[2].annotation.j_cdr3_anchor
        );
        assert_eq!(
            context.seqs[3].info[2].start,
            database.segments[3].annotation.j_cdr3_anchor
        );
        assert_ne!(context.seqs[2].info[2].start, context.seqs[3].info[2].start);
    }

    #[test]
    fn validate_annotation_record_json_rejects_top_level_and_nested_duplicate_keys() {
        let top_level_duplicate = r#"{"scope":{"kind":"unspecified"},"scope":{"kind":"unspecified"},"record":{},"preparedQueryBinding":{},"runtimeValidation":{}}"#;
        let error = validate_annotation_record_json(top_level_duplicate)
            .expect_err("top-level duplicate JSON keys must be rejected");
        assert_eq!(error.code(), Cdr3poErrorCode::ResultContractViolation);
        let details = serde_json::to_value(error).expect("error should serialize");
        assert_eq!(details["details"]["path"], "record");
        assert_eq!(details["details"]["category"], "json");

        let nested_duplicate = r#"{"scope":{"kind":"unspecified","kind":"unspecified"},"record":{},"preparedQueryBinding":{},"runtimeValidation":{}}"#;
        let error = validate_annotation_record_json(nested_duplicate)
            .expect_err("nested duplicate JSON keys must be rejected");
        assert_eq!(error.code(), Cdr3poErrorCode::ResultContractViolation);
        let details = serde_json::to_value(error).expect("error should serialize");
        assert_eq!(details["details"]["path"], "record");
        assert_eq!(details["details"]["category"], "json");

        let array_nested_duplicate = r#"{"scope":{"kind":"unspecified"},"record":{"items":[{"a":1,"a":2}]},"preparedQueryBinding":{},"runtimeValidation":{}}"#;
        let error = validate_annotation_record_json(array_nested_duplicate)
            .expect_err("duplicate JSON keys inside arrays must be rejected");
        assert_eq!(error.code(), Cdr3poErrorCode::ResultContractViolation);
        let details = serde_json::to_value(error).expect("error should serialize");
        assert_eq!(details["details"]["path"], "record");
        assert_eq!(details["details"]["category"], "json");
    }

    #[test]
    fn reference_pack_manifest_rejects_u32_overflow_on_64_bit_native() {
        let base_manifest: serde_json::Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/references/manifest.json"
        )))
        .expect("repository manifest should be valid JSON");

        for (section, field) in [
            ("compressed", "bytes"),
            ("raw", "bytes"),
            ("raw", "records"),
        ] {
            let mut mutated_entry = base_manifest["packs"][0].clone();
            mutated_entry[section][field] = serde_json::json!(4_294_967_296_u64);
            let error = ReferencePackManifestEntry::from_json(&mutated_entry.to_string())
                .expect_err("entry count > u32::MAX must fail");
            assert_eq!(error.code(), Cdr3poErrorCode::ReferenceManifestInvalid);
            let details = serde_json::to_value(error).expect("error should serialize");
            assert_eq!(details["details"]["field"], "json");

            let mut mutated_manifest = base_manifest.clone();
            mutated_manifest["packs"][0][section][field] = serde_json::json!(4_294_967_296_u64);
            let error = ReferencePackManifest::from_json(&mutated_manifest.to_string())
                .expect_err("manifest pack count > u32::MAX must fail");
            assert_eq!(error.code(), Cdr3poErrorCode::ReferenceManifestInvalid);
            let details = serde_json::to_value(error).expect("error should serialize");
            assert_eq!(details["details"]["field"], "json");
        }
    }

    #[test]
    fn reference_pack_manifest_rejects_blank_top_level_and_pack_level_notices() {
        let base_manifest: serde_json::Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/references/manifest.json"
        )))
        .expect("repository manifest should be valid JSON");

        for blank_notice in ["", "   ", "\t\n"] {
            let mut mutated_manifest = base_manifest.clone();
            mutated_manifest["notices"] = serde_json::json!(["LICENSE", blank_notice]);
            let error = ReferencePackManifest::from_json(&mutated_manifest.to_string())
                .expect_err("blank top-level manifest notice must fail");
            assert_eq!(error.code(), Cdr3poErrorCode::ReferenceManifestInvalid);
            let details = serde_json::to_value(error).expect("error should serialize");
            assert_eq!(details["details"]["field"], "package");

            let mut pack_entry: ReferencePackManifestEntry =
                serde_json::from_value(base_manifest["packs"][0].clone())
                    .expect("pack entry should deserialize");
            pack_entry.notices.push(blank_notice.to_string());
            let definition = compatibility_profile(ProfileId::HumanBcr);
            let error = validate_manifest(&pack_entry, definition)
                .expect_err("blank pack-level notice must fail validate_manifest");
            assert_eq!(error.code(), Cdr3poErrorCode::ReferenceManifestInvalid);
            let details = serde_json::to_value(error).expect("error should serialize");
            assert_eq!(details["details"]["field"], "technical_identity");
        }
    }
}

fn prepare_iupac_query(
    query: &str,
    limits: &RuntimeLimitPolicy,
) -> Result<PreparedQuery, Cdr3poError> {
    enforce_limit(
        "query_transport_bytes",
        query.len(),
        limits.query_transport_bytes,
        Cdr3poOperation::Annotation,
    )?;
    let mut normalized_query = checked::try_string_with_capacity(
        query.len().min(limits.query_bytes),
        "query_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut prepared_bytes = 0usize;
    for character in query.chars() {
        if is_ecmascript_whitespace(character) {
            continue;
        }
        let normalized = normalize_iupac_query_base(character);
        let next = prepared_bytes
            .checked_add(normalized.len_utf8())
            .ok_or_else(|| {
                limit_error(
                    "query_bytes",
                    u64::MAX,
                    checked::usize_as_u64(limits.query_bytes),
                    Cdr3poOperation::Annotation,
                )
            })?;
        if next > limits.query_bytes {
            return Err(limit_error(
                "query_bytes",
                checked::usize_as_u64(next),
                checked::usize_as_u64(limits.query_bytes),
                Cdr3poOperation::Annotation,
            ));
        }
        checked::try_string_push(
            &mut normalized_query,
            normalized,
            "query_bytes",
            Cdr3poOperation::Annotation,
        )?;
        prepared_bytes = next;
    }
    if normalized_query.is_empty() {
        return Err(Cdr3poError::new(
            Cdr3poErrorCode::QueryRequired,
            Cdr3poOperation::Annotation,
            "annotation sequence is required",
            Cdr3poErrorDetails::Empty {},
        ));
    }
    if normalized_query.len() > i32::MAX as usize {
        return Err(limit_error(
            "query_bytes",
            checked::usize_as_u64(normalized_query.len()),
            i32::MAX as u64,
            Cdr3poOperation::Annotation,
        ));
    }
    Ok(PreparedQuery(normalized_query))
}

fn normalize_iupac_query_base(base: char) -> char {
    match base.to_ascii_uppercase() {
        supported @ ('A' | 'C' | 'G' | 'T' | 'R' | 'Y' | 'S' | 'W' | 'K' | 'M' | 'B' | 'D'
        | 'H' | 'V' | 'N') => supported,
        _ => 'N',
    }
}

pub(crate) fn is_ecmascript_whitespace(character: char) -> bool {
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

fn limit_policy(id: RuntimeLimitPolicyId) -> &'static RuntimeLimitPolicy {
    match id {
        RuntimeLimitPolicyId::RuntimeLimitsV2 => &RUNTIME_LIMITS_V2,
    }
}

fn enforce_limit(
    resource: &str,
    actual: usize,
    limit: usize,
    operation: Cdr3poOperation,
) -> Result<(), Cdr3poError> {
    if actual <= limit {
        Ok(())
    } else {
        Err(limit_error(
            resource,
            checked::usize_as_u64(actual),
            checked::usize_as_u64(limit),
            operation,
        ))
    }
}

fn limit_error(resource: &str, actual: u64, limit: u64, operation: Cdr3poOperation) -> Cdr3poError {
    Cdr3poError::new(
        Cdr3poErrorCode::ResourceLimitExceeded,
        operation,
        "runtime resource limit exceeded",
        Cdr3poErrorDetails::Limit {
            policy: RUNTIME_LIMIT_POLICY_ID.to_string(),
            resource: resource.to_string(),
            actual,
            limit,
        },
    )
}

fn profile_mismatch(profile: ProfileId) -> Cdr3poError {
    Cdr3poError::new(
        Cdr3poErrorCode::ReferenceProfileMismatch,
        Cdr3poOperation::ReferenceLoad,
        "a custom reference cannot be bound to a built-in compatibility profile",
        Cdr3poErrorDetails::Profile { profile },
    )
}

fn verify_integrity(resource: &str, expected: String, actual: String) -> Result<(), Cdr3poError> {
    if expected == actual {
        Ok(())
    } else {
        Err(Cdr3poError::new(
            Cdr3poErrorCode::ReferenceIntegrityMismatch,
            Cdr3poOperation::ReferenceLoad,
            "reference integrity does not match its immutable definition",
            Cdr3poErrorDetails::Integrity {
                resource: resource.to_string(),
                expected,
                actual,
            },
        ))
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .as_bytes()
            .iter()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn sha256_hex_segments(segments: &[&[u8]]) -> String {
    let mut digest = Sha256::new();
    digest.update(b"cdr3po.split-fasta/1\0");
    for segment in segments {
        digest.update(checked::usize_as_u64(segment.len()).to_le_bytes());
        digest.update(segment);
    }
    format!("{:x}", digest.finalize())
}

fn format_error(line: usize, field: &str, message: &str) -> Cdr3poError {
    Cdr3poError::new(
        Cdr3poErrorCode::ReferenceFormatInvalid,
        Cdr3poOperation::ReferenceLoad,
        message,
        Cdr3poErrorDetails::Format {
            line,
            field: field.to_string(),
        },
    )
}

fn annotation_to_result(
    annotation: &Trust4PortAnnotationResult,
    context: &Trust4PortContext,
) -> Result<AnnotationResult, Cdr3poError> {
    let calls = trust4_port_annotation_to_calls(annotation, context)?;
    let airr = trust4_port_annotation_to_airr_result(annotation, context)?;
    let assignment = |gene_type: GeneType| -> Result<Option<GeneCall>, Cdr3poError> {
        let overlap = &annotation.result.gene_overlaps[gene_type as usize];
        let Some(sequence) = overlap
            .seq_idx
            .and_then(|sequence_index| context.seqs.get(sequence_index))
        else {
            return Ok(None);
        };
        Ok(Some(GeneCall {
            id: checked::try_string_from_str(
                &sequence.name,
                "annotation_assignment_bytes",
                Cdr3poOperation::Annotation,
            )?,
            query_start: overlap.read_start + 1,
            query_end: overlap.read_end + 1,
            reference_start: overlap.seq_start + 1,
            reference_end: overlap.seq_end + 1,
        }))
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
        v_call: assignment(GeneType::V)?,
        d_call: assignment(GeneType::D)?,
        j_call: assignment(GeneType::J)?,
        c_call: assignment(GeneType::C)?,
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
