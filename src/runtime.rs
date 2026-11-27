use std::collections::{HashMap, HashSet};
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
    AnnotationOptions, AnnotationResult, GeneCall, GermlineDatabase, GermlineReferenceAnnotation,
    GermlineSegment, Junction, PrototypeAnnotationResult,
};

pub(crate) mod checked;
mod reference_fasta;

pub const LEGACY_QUERY_PREPARATION_POLICY_ID: &str = "legacy-query-preparation/1";
pub const IUPAC_QUERY_PREPARATION_POLICY_ID: &str = "iupac-query-preparation/1";
pub const STRICT_CUSTOM_FASTA_POLICY_ID: &str = "strict-custom-reference-fasta/1";
pub const RUNTIME_LIMIT_POLICY_ID: &str = "runtime-limits/1";
const ANNOTATION_SCHEMA: &str = "cdr3po.annotation/2";
const PROVENANCE_SCHEMA: &str = "cdr3po.annotation-provenance/1";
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
const SCOPE_UNVERIFIED: &str = "SCOPE_UNVERIFIED";
const CUSTOM_REFERENCE: &str = "CUSTOM_REFERENCE";
pub(crate) const DIAGNOSTIC_BATCH_SIZE_LIMIT: usize = 2_048;
pub(crate) const QUERY_TRANSPORT_BYTES_LIMIT: usize = 4 * 1_024;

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

impl ReferencePackManifestEntry {
    pub fn from_json(json: &str) -> Result<Self, Cdr3poError> {
        enforce_limit(
            "reference_manifest_bytes",
            json.len(),
            RUNTIME_LIMITS_V1.reference_manifest_bytes,
            Cdr3poOperation::ReferenceLoad,
        )?;
        serde_json::from_str(json).map_err(|_| {
            Cdr3poError::new(
                Cdr3poErrorCode::ReferenceManifestInvalid,
                Cdr3poOperation::ReferenceLoad,
                "reference manifest entry is malformed",
                Cdr3poErrorDetails::Manifest {
                    field: "json".to_string(),
                },
            )
        })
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
            RUNTIME_LIMITS_V1.reference_manifest_bytes,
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
    RuntimeLimitsV1,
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
            Self::RuntimeLimitsV1 => RUNTIME_LIMIT_POLICY_ID,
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

pub const fn runtime_limits_v1() -> &'static RuntimeLimitPolicy {
    &RUNTIME_LIMITS_V1
}

const RUNTIME_LIMITS_V1: RuntimeLimitPolicy = RuntimeLimitPolicy {
    compressed_reference_bytes: 64 * 1024,
    decompressed_reference_bytes: 512 * 1024,
    reference_manifest_bytes: 64 * 1024,
    reference_records: 2_048,
    header_bytes: 256,
    reference_record_bases: 4_096,
    total_reference_bases: 380_000,
    query_bytes: 1_024,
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
    revision: 2,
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
    revision: 2,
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
    revision: 2,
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
pub struct AnnotationRecord {
    schema: String,
    result: AnnotationResult,
    provenance: AnnotationProvenance,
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
#[serde(untagged)]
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
        locus: ReceptorLocus,
    },
    Locus {
        profile: ProfileId,
        organism: Organism,
        locus: ReceptorLocus,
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
        if loaded.ignored_records != expected_ignored_records(config.profile) {
            return Err(Cdr3poError::new(
                Cdr3poErrorCode::ContextBuildFailed,
                Cdr3poOperation::ReferenceLoad,
                "reference FASTA source-aligned record disposition does not match its policy",
                Cdr3poErrorDetails::Integrity {
                    resource: "ignored_reference_records".to_string(),
                    expected: expected_ignored_records(config.profile).to_string(),
                    actual: loaded.ignored_records.to_string(),
                },
            ));
        }
        let (segments, reference_annotations) = records_to_segments(loaded.parsed_records)?;
        Self::from_parts(
            segments,
            reference_annotations,
            config.profile,
            config.limits,
            loaded.identity,
            loaded.total_bases,
            loaded.records,
            policy,
        )
    }

    pub fn annotate(
        &self,
        request: AnnotationRequest<'_>,
    ) -> Result<AnnotationRecord, Cdr3poError> {
        let scope_qualification = self.validate_scope(request.scope)?;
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

        Ok(AnnotationRecord {
            schema: checked::try_string_from_str(
                ANNOTATION_SCHEMA,
                "annotation_result_bytes",
                Cdr3poOperation::Annotation,
            )?,
            result,
            provenance: self.provenance(scope_qualification)?,
        })
    }

    pub fn annotate_batch<'a, I>(&self, requests: I) -> Result<Vec<AnnotationRecord>, Cdr3poError>
    where
        I: IntoIterator<Item = AnnotationRequest<'a>>,
    {
        let mut records = checked::try_vec_with_capacity(
            limit_policy(self.limits).public_batch_size,
            "public_batch_result_bytes",
            Cdr3poOperation::Annotation,
        )?;
        for request in requests {
            let next = checked::checked_add(
                records.len(),
                1,
                "public_batch_size",
                Cdr3poOperation::Annotation,
            )?;
            enforce_limit(
                "public_batch_size",
                next,
                limit_policy(self.limits).public_batch_size,
                Cdr3poOperation::Annotation,
            )?;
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
        let parsed = reference_fasta::parse_split(v_fasta, d_fasta, j_fasta, &RUNTIME_LIMITS_V1)?;
        let (segments, reference_annotations) = records_to_segments(parsed.records)?;
        let records = segments.len();
        let raw_sha256 = sha256_hex_segments(&[v_fasta, d_fasta, j_fasta]);
        Self::from_parts(
            segments,
            reference_annotations,
            ProfileSelection::Custom,
            RuntimeLimitPolicyId::RuntimeLimitsV1,
            LoadedReferenceIdentity {
                kind: ReferenceProvenanceKind::Custom,
                pack_id: None,
                raw_sha256,
            },
            parsed.total_bases,
            records,
            &RUNTIME_LIMITS_V1,
        )
    }

    fn from_parts(
        segments: Vec<GermlineSegment>,
        reference_annotations: HashMap<String, GermlineReferenceAnnotation>,
        profile: ProfileSelection,
        limits: RuntimeLimitPolicyId,
        reference_identity: LoadedReferenceIdentity,
        total_bases: usize,
        records: usize,
        policy: &RuntimeLimitPolicy,
    ) -> Result<Self, Cdr3poError> {
        enforce_retained_context_budget(records, total_bases, policy)?;
        let database =
            GermlineDatabase::new_with_reference_annotations(segments, reference_annotations)?;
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

    fn validate_scope(&self, scope: QueryScopeEvidence) -> Result<bool, Cdr3poError> {
        let ProfileSelection::BuiltIn(profile_id) = self.profile else {
            return Ok(false);
        };
        let profile = compatibility_profile(profile_id);
        match scope {
            QueryScopeEvidence::Unspecified => Ok(false),
            QueryScopeEvidence::Known { organism, locus } => {
                if organism != profile.organism {
                    return Err(Cdr3poError::new(
                        Cdr3poErrorCode::ProfileScopeMismatch,
                        Cdr3poOperation::Annotation,
                        "query organism is outside the selected compatibility profile",
                        Cdr3poErrorDetails::Scope {
                            profile: profile_id,
                            expected_organism: profile.organism,
                            actual_organism: organism,
                            locus,
                        },
                    ));
                }
                if !profile.loci.contains(&locus) {
                    return Err(Cdr3poError::new(
                        Cdr3poErrorCode::ProfileScopeMismatch,
                        Cdr3poOperation::Annotation,
                        "query receptor locus is outside the selected compatibility profile",
                        Cdr3poErrorDetails::Locus {
                            profile: profile_id,
                            organism,
                            locus,
                        },
                    ));
                }
                Ok(true)
            }
        }
    }

    fn provenance(&self, scope_verified: bool) -> Result<AnnotationProvenance, Cdr3poError> {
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
        let (reason, evidence_id) = match self.profile {
            ProfileSelection::Custom => (CUSTOM_REFERENCE, None),
            ProfileSelection::BuiltIn(_) if !scope_verified => (SCOPE_UNVERIFIED, None),
            ProfileSelection::BuiltIn(profile) => {
                let definition = compatibility_profile(profile);
                if definition.trust4_baseline.version != SOURCE_BASELINE_VERSION
                    || definition.trust4_baseline.commit != SOURCE_BASELINE_COMMIT
                {
                    (ALGORITHM_BASELINE_MISMATCH, None)
                } else {
                    (
                        PROFILE_NOT_QUALIFIED,
                        definition.qualification_evidence_id.map(copy).transpose()?,
                    )
                }
            }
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
                status: QualificationStatus::Unqualified,
                evidence_id,
                reason: Some(copy(reason)?),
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
    let raw = match encoding {
        ReferenceEncoding::Fasta => {
            enforce_limit(
                "decompressed_reference_bytes",
                bytes.len(),
                limits.decompressed_reference_bytes,
                Cdr3poOperation::ReferenceLoad,
            )?;
            checked::try_vec_from_slice(
                bytes,
                "decompressed_reference_bytes",
                Cdr3poOperation::ReferenceLoad,
            )?
        }
        ReferenceEncoding::Gzip => {
            enforce_limit(
                "compressed_reference_bytes",
                bytes.len(),
                limits.compressed_reference_bytes,
                Cdr3poOperation::ReferenceLoad,
            )?;
            decode_single_gzip_member(bytes, limits.decompressed_reference_bytes)?
        }
    };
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

fn expected_ignored_records(profile: ProfileSelection) -> usize {
    match profile {
        ProfileSelection::BuiltIn(ProfileId::MouseBcr) => 1,
        ProfileSelection::BuiltIn(ProfileId::HumanBcr) | ProfileSelection::Custom => 0,
        #[cfg(feature = "repository-test-profile")]
        ProfileSelection::BuiltIn(ProfileId::RepositoryTestBcr) => 0,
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
        && manifest
            .component_rights
            .iter()
            .all(|component| !component.component.is_empty() && !component.status.is_empty());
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
) -> Result<
    (
        Vec<GermlineSegment>,
        HashMap<String, GermlineReferenceAnnotation>,
    ),
    Cdr3poError,
> {
    let mut segments = checked::try_vec_with_capacity(
        records.len(),
        "reference_segment_bytes",
        Cdr3poOperation::ReferenceLoad,
    )?;
    let mut reference_annotations = HashMap::new();
    checked::try_hash_map_reserve(
        &mut reference_annotations,
        records.len(),
        "reference_annotation_bytes",
        Cdr3poOperation::ReferenceLoad,
    )?;

    for record in records {
        let normalized_sequence = normalize_germline_sequence_checked(&record.sequence)?;
        let annotation =
            crate::infer_reference_annotation(record.kind, &record.sequence, &normalized_sequence);
        if annotation != GermlineReferenceAnnotation::default() {
            let identifier = checked::try_string_from_str(
                &record.identifier,
                "reference_annotation_bytes",
                Cdr3poOperation::ReferenceLoad,
            )?;
            reference_annotations.insert(identifier, annotation);
        }
        checked::try_push(
            &mut segments,
            GermlineSegment {
                id: record.identifier,
                kind: record.kind,
                sequence: normalized_sequence,
            },
            "reference_segment_bytes",
            Cdr3poOperation::ReferenceLoad,
        )?;
    }

    Ok((segments, reference_annotations))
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
            serde_json::from_str(include_str!("../tests/fixtures/runtime_limits_v1.json"))
                .expect("runtime limit fixture should parse");
        let retained = &fixture["retainedEstimate"];
        assert_eq!(
            retained["bytesPerRecord"],
            RETAINED_CONTEXT_BYTES_PER_RECORD
        );
        assert_eq!(retained["bytesPerBase"], RETAINED_CONTEXT_BYTES_PER_BASE);

        let limits = runtime_limits_v1();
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
                "policy": "runtime-limits/1",
                "resource": "retained_context_estimated_bytes",
                "actual": u64::MAX,
                "limit": checked::usize_as_u64(limits.retained_context_estimated_bytes),
            })
        );
    }

    #[test]
    fn retained_context_estimate_rejects_the_first_aligned_value_over_the_budget() {
        let limits = runtime_limits_v1();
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
                "policy": "runtime-limits/1",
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
                    "policy": "runtime-limits/1",
                    "resource": "reference_normalization_bytes",
                    "actual": 4,
                    "limit": u64::MAX,
                },
            })
        );
    }

    #[test]
    fn reference_annotation_key_allocation_failure_is_typed_without_partial_conversion() {
        let records = vec![reference_fasta::ParsedReferenceRecord {
            identifier: "IGHV-test*01".to_string(),
            sequence: format!("{}TGT", "ACG".repeat(104)),
            kind: crate::GeneSegmentKind::V,
        }];

        let error = {
            let _failure = checked::inject_allocation_failure("reference_annotation_bytes", 2);
            records_to_segments(records)
                .expect_err("injected reference annotation key allocation must fail")
        };

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"]
                ["resource"],
            "reference_annotation_bytes"
        );
    }

    #[test]
    fn manifest_duplicate_id_set_allocation_failure_is_typed() {
        let manifest = include_bytes!("../references/manifest.json");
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
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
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
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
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
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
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
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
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
            limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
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

fn limit_policy(id: RuntimeLimitPolicyId) -> &'static RuntimeLimitPolicy {
    match id {
        RuntimeLimitPolicyId::RuntimeLimitsV1 => &RUNTIME_LIMITS_V1,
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

fn sha256_hex_segments(segments: &[&[u8]]) -> String {
    let mut digest = Sha256::new();
    for segment in segments {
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
