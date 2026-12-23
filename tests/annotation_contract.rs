use std::fs;
use std::io::Write;
use std::path::PathBuf;

use cdr3po::{
    compatibility_profile, AnnotationEngine, AnnotationRequest, AnnotationResult,
    AnnotationResultErrorCode, AnnotationRuntime, Annotator, Cdr3poErrorCode, Cdr3poOperation,
    Organism, ProfileId, ProfileSelection, QualificationStatus, QueryPreparationPolicyId,
    QueryScopeEvidence, ReceptorLocus, ReferenceEncoding, ReferenceInput,
    ReferencePackManifestEntry, RuntimeConfig, RuntimeLimitPolicyId,
};
use flate2::write::GzEncoder;
use flate2::Compression;
use sha2::{Digest, Sha256};

#[path = "support/query_preparation_cases.rs"]
mod query_preparation_cases;
#[path = "support/runtime_limit_cases.rs"]
mod runtime_limit_cases;
#[path = "support/strict_fasta_cases.rs"]
mod strict_fasta_cases;

const QUERY: &str =
    "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";

const TRUST4_V110_J_ANCHOR_QUERY: &str =
    "ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTTTTTTTTTTTTTTTTTTTTTTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAATGGAGGTAAAGGTCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";

#[test]
fn typed_query_preparation_policy_uses_the_public_identity() {
    assert_eq!(
        QueryPreparationPolicyId::IupacQueryPreparationV1.as_str(),
        "iupac-query-preparation/1",
    );
}

#[test]
fn typed_query_preparation_policy_serializes_as_the_public_identity() {
    assert_eq!(
        serde_json::to_string(&QueryPreparationPolicyId::IupacQueryPreparationV1)
            .expect("query-preparation policy should serialize"),
        r#""iupac-query-preparation/1""#,
    );
}

#[test]
fn typed_query_preparation_policy_deserializes_only_the_public_identity() {
    assert_eq!(
        serde_json::from_str::<QueryPreparationPolicyId>(r#""iupac-query-preparation/1""#)
            .expect("public query-preparation policy should deserialize"),
        QueryPreparationPolicyId::IupacQueryPreparationV1,
    );
    assert!(
        serde_json::from_str::<QueryPreparationPolicyId>(r#""iupac-query-preparation-v1""#)
            .is_err(),
        "the incidental legacy Serde spelling must remain rejected",
    );
}

fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

fn annotation_result() -> AnnotationResult {
    let reference =
        fs::read_to_string(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let annotator = Annotator::from_combined_fasta(&reference).expect("reference should load");

    annotator.annotate(QUERY).expect("query should annotate")
}

fn fixture_manifest() -> ReferencePackManifestEntry {
    ReferencePackManifestEntry::from_json(
        r#"{
  "id": "repository-test-bcr@1",
  "profile": "repository-test-bcr",
  "species": {"name":"Synthetic repository fixture","taxon":0},
  "qualifiedLoci": ["IGH","IGK","IGL"],
  "asset": "tests/fixtures/trust4_port_toy.fa.gz",
  "compression": {"format":"gzip","deterministic":true},
  "compressed": {
    "bytes": 100,
    "sha256": "9db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69"
  },
  "raw": {
    "bytes": 127,
    "records": 3,
    "sha256": "ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"
  },
  "fastaPolicy": "repository-test-bcr-fasta/1",
  "upstream": {"project":"TRUST4","tag":"v1.1.10","commit":"4032f90b82b3cca6d56aaa7645cc7ee51dd3889c","fileCommit":"71105c308ebff1a711f6b348ee6fe9dee29a4ec0","path":"packages/annotator-rs/tests/fixtures/trust4_port_toy.fa"},
  "rightsDecision": "PUBLICATION_BLOCKED_PENDING_QUALIFICATION",
  "rightsEvidenceIds": [],
  "componentRights": [{"component":"repository-owned-synthetic-fixture","status":"repository-test-only"}],
  "licenseEntries": ["cdr3po-software-mit"],
  "qualificationCorpus": "qualification-natural-v1",
  "researchOnly": true
}"#,
    )
    .expect("fixture manifest should parse")
}

#[test]
fn top_level_manifest_requires_schema_version_packs_and_unique_pack_ids() {
    for json in [
        r#"{"schema":"cdr3po.reference-manifest/0","packageVersion":"0.1.0","packs":[]}"#,
        r#"{"schema":"cdr3po.reference-manifest/1","package":{"name":"x","version":""},"packageVersion":"","publication":{"status":"x","researchOnly":true},"notices":["NOTICE"],"packs":[{"id":"x","profile":"x","species":{"name":"x","taxon":0},"qualifiedLoci":[],"asset":"x","compression":{"format":"gzip","deterministic":true},"compressed":{"bytes":1,"sha256":"x"},"raw":{"bytes":1,"records":1,"sha256":"x"},"fastaPolicy":"x","upstream":{"project":"x","tag":"x","commit":"x","fileCommit":"x","path":"x"},"rightsDecision":"x","rightsEvidenceIds":[],"componentRights":[],"licenseEntries":[],"qualificationCorpus":"x","researchOnly":true}]}"#,
        r#"{"schema":"cdr3po.reference-manifest/1","package":{"name":"x","version":"0.1.0"},"packageVersion":"0.1.0","publication":{"status":"x","researchOnly":true},"notices":["NOTICE"],"packs":[{"id":"x","profile":"x","species":{"name":"x","taxon":0},"qualifiedLoci":[],"asset":"x","compression":{"format":"gzip","deterministic":true},"compressed":{"bytes":1,"sha256":"x"},"raw":{"bytes":1,"records":1,"sha256":"x"},"fastaPolicy":"x","upstream":{"project":"x","tag":"x","commit":"x","fileCommit":"x","path":"x"},"rightsDecision":"x","rightsEvidenceIds":[],"componentRights":[],"licenseEntries":[],"qualificationCorpus":"x","researchOnly":true},{"id":"x","profile":"y","species":{"name":"y","taxon":0},"qualifiedLoci":[],"asset":"y","compression":{"format":"gzip","deterministic":true},"compressed":{"bytes":1,"sha256":"y"},"raw":{"bytes":1,"records":1,"sha256":"y"},"fastaPolicy":"y","upstream":{"project":"y","tag":"y","commit":"y","fileCommit":"y","path":"y"},"rightsDecision":"y","rightsEvidenceIds":[],"componentRights":[],"licenseEntries":[],"qualificationCorpus":"y","researchOnly":true}]}"#,
    ] {
        let error = cdr3po::ReferencePackManifest::from_json(json)
            .expect_err("invalid top-level manifest must fail");
        assert_eq!(error.code(), Cdr3poErrorCode::ReferenceManifestInvalid);
    }
}

#[test]
fn canonical_package_manifest_parses_package_publication_and_notice_metadata() {
    let bytes = fs::read(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("references")
            .join("manifest.json"),
    )
    .expect("tracked canonical manifest source should be readable");
    let manifest = cdr3po::ReferencePackManifest::from_bytes(&bytes)
        .expect("canonical package manifest should parse through the public runtime contract");

    assert_eq!(manifest.package.name, "@obenno/cdr3po");
    assert_eq!(manifest.package.version, env!("CARGO_PKG_VERSION"));
    assert_eq!(manifest.package_version, env!("CARGO_PKG_VERSION"));
    assert_eq!(manifest.publication.status, "APPROVED_FOR_PUBLIC_NPM");
    assert!(manifest.publication.research_only);
    assert_eq!(
        manifest.notices,
        ["LICENSE", "LICENSES.md", "NOTICE", "README.md"]
    );
    assert_eq!(manifest.packs.len(), 2);
    assert_eq!(manifest.packs[0].notices, manifest.notices);
    assert_eq!(manifest.packs[1].notices, manifest.notices);
}

#[test]
fn top_level_manifest_enforces_the_runtime_input_ceiling_before_json_parsing() {
    let limit = cdr3po::runtime_limits_v2().reference_manifest_bytes;
    let oversized = vec![0xff; limit + 1];
    let error = cdr3po::ReferencePackManifest::from_bytes(&oversized)
        .expect_err("manifest over the runtime ceiling must fail before UTF-8 or JSON parsing");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
    assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
    let value: serde_json::Value =
        serde_json::from_str(&error.to_json().expect("typed error should serialize"))
            .expect("typed error JSON should parse");
    assert_eq!(value["schema"], "cdr3po.error/1");
    assert_eq!(value["details"]["policy"], "runtime-limits/2");
    assert_eq!(value["details"]["resource"], "reference_manifest_bytes");
    assert_eq!(value["details"]["actual"], limit + 1);
    assert_eq!(value["details"]["limit"], limit);

    let oversized_entry = " ".repeat(limit + 1);
    let error = ReferencePackManifestEntry::from_json(&oversized_entry)
        .expect_err("manifest entry over the runtime ceiling must fail before JSON parsing");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);

    let error = cdr3po::ReferencePackManifest::from_bytes(&[0xff])
        .expect_err("manifest UTF-8 validation must use the typed contract");
    assert_eq!(error.code(), Cdr3poErrorCode::ReferenceManifestInvalid);
    assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
    let value: serde_json::Value =
        serde_json::from_str(&error.to_json().expect("typed error should serialize"))
            .expect("typed error JSON should parse");
    assert_eq!(value["details"]["field"], "utf8");
}

fn gzip(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(bytes).expect("payload should compress");
    encoder.finish().expect("gzip should finish")
}

fn verified_fixture_runtime() -> AnnotationRuntime {
    let compressed =
        fs::read(fixture_path("trust4_port_toy.fa.gz")).expect("fixture should be readable");
    let manifest = fixture_manifest();
    AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::verified_pack(&compressed, &manifest),
        profile: ProfileSelection::BuiltIn(ProfileId::RepositoryTestBcr),
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect("verified fixture should load")
}

#[test]
fn profile_descriptors_bind_the_approved_compatibility_contract() {
    let human = compatibility_profile(ProfileId::HumanBcr);
    assert_eq!(human.id, ProfileId::HumanBcr);
    assert_eq!(human.revision, 5);
    assert_eq!(human.query_preparation_policy, "iupac-query-preparation/1");
    assert_eq!(human.qualification_state, "pending");
    assert_eq!(human.qualification_evidence_id, None);
    assert_eq!(human.organism, Organism::Human);
    assert_eq!(
        human.loci,
        &[ReceptorLocus::Igh, ReceptorLocus::Igk, ReceptorLocus::Igl]
    );
    assert_eq!(human.reference_pack.id, "human-bcr@1");
    assert_eq!(
        human.reference_pack.raw_sha256,
        "f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2"
    );
    assert_eq!(human.trust4_baseline.version, "v1.1.10");
    assert_eq!(
        human.trust4_baseline.commit,
        "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c"
    );
    assert_eq!(human.qualification_corpus.id, "qualification-natural-v1");
    assert_eq!(
        human.qualification_corpus.manifest_sha256,
        "43df2e16b59ca389c438fee5b122b200dfb5565194efd339b060a982adcaf5a3"
    );
    assert_eq!(
        human.qualification_corpus.source_manifest_sha256,
        "a8952468325d0d876211f5155af94eb4025cc443500c8fb16a1e4fa71dbd8a2d"
    );
    assert_eq!(
        human.qualification_corpus.selection_implementation_sha256,
        "575efaf05c2879afc7fca859464fda9a384ecf42afbb64d00ec8d5db96700495"
    );
    assert_eq!(human.qualification_corpus.fasta_files.len(), 6);
    assert_eq!(
        human.qualification_corpus.fasta_files[0].path,
        "human-igh.fa"
    );
    assert_eq!(human.qualification_corpus.fasta_files[0].bytes, 31_013);
    assert_eq!(
        human.qualification_corpus.fasta_files[0].sha256,
        "2bee3e236d1a01f66b55b644a94c5da4ef37b4699896d34b17ae18973ddf56d1"
    );
    assert_eq!(
        human.qualification_corpus.fasta_files[5].path,
        "mouse-igl.fa"
    );
    assert_eq!(human.qualification_corpus.fasta_files[5].bytes, 27_798);
    assert_eq!(
        human.qualification_corpus.fasta_files[5].sha256,
        "3687165fbdfe59aa6f3129be001dd61e9b47eb850c9b8f86ae5f41587252b614"
    );
    assert_eq!(human.invocation.id, "trust4-oracle-isolated-v1");
    assert_eq!(
        human.invocation.command,
        "LC_ALL=C TZ=UTC annotator -f {reference} -a {query} --fasta --noImpute --outputFormat 1 -t 1 -o {output_prefix}; one query per new job directory"
    );
    assert_eq!(human.compared_fields.len(), 20);
    assert_eq!(human.compared_fields[0], "sequence");
    assert_eq!(human.compared_fields[19], "complete_vdj");
    assert!(human.research_only);
    assert_eq!(
        human.use_limitation,
        "not-validated-for-clinical-diagnosis-or-treatment"
    );

    let mouse = compatibility_profile(ProfileId::MouseBcr);
    assert_eq!(mouse.revision, 5);
    assert_eq!(mouse.query_preparation_policy, "iupac-query-preparation/1");
    assert_eq!(mouse.qualification_state, "pending");
    assert_eq!(mouse.qualification_evidence_id, None);
    assert_eq!(mouse.organism, Organism::Mouse);
    assert_eq!(mouse.reference_pack.id, "mouse-bcr@1");
    assert_eq!(
        mouse.reference_pack.raw_sha256,
        "76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2"
    );
}

#[test]
fn verified_profile_annotation_returns_deterministic_annotation_2_provenance() {
    let runtime = verified_fixture_runtime();
    let annotate = || {
        runtime
            .annotate(AnnotationRequest {
                sequence: QUERY,
                scope: QueryScopeEvidence::Known {
                    organism: Organism::Human,
                    locus: ReceptorLocus::Igh,
                },
            })
            .expect("fixture query should annotate")
    };

    let first = annotate();
    let second = annotate();
    assert_eq!(first, second);
    assert_eq!(first.schema(), "cdr3po.annotation/2");
    assert_eq!(first.result(), &annotation_result());
    assert_eq!(first.result().airr.sequence, QUERY);
    assert_eq!(
        first.provenance().algorithm.source_baseline_version,
        "v1.1.10"
    );
    assert_eq!(
        first.provenance().algorithm.source_baseline_commit,
        "4032f90b82b3cca6d56aaa7645cc7ee51dd3889c"
    );
    assert_eq!(
        first.provenance().reference.raw_sha256,
        fixture_manifest().raw.sha256
    );
    assert_eq!(
        first.provenance().reference.pack_id.as_deref(),
        Some("repository-test-bcr@1")
    );
    assert_eq!(
        first.provenance().query_preparation_policy,
        "iupac-query-preparation/1"
    );
    assert_eq!(
        first
            .provenance()
            .compatibility_profile
            .as_ref()
            .map(|profile| profile.revision),
        Some(3)
    );
    assert_eq!(
        first.provenance().qualification.status,
        QualificationStatus::Unqualified
    );
    assert_eq!(
        first.provenance().qualification.reason.as_deref(),
        Some("PROFILE_NOT_QUALIFIED")
    );

    let json = first.to_json().expect("record should serialize");
    let value: serde_json::Value = serde_json::from_str(&json).expect("record JSON should parse");
    assert_eq!(value["schema"], "cdr3po.annotation/2");
    assert_eq!(value["result"]["engine"], "trust4-port");
    assert_eq!(
        value["provenance"]["schema"],
        "cdr3po.annotation-provenance/1"
    );
    assert_eq!(
        value["provenance"]["qualification"]["status"],
        "unqualified"
    );
}

#[test]
fn runtime_manifest_parses_rights_metadata_without_using_it_as_loading_policy() {
    let compressed =
        fs::read(fixture_path("trust4_port_toy.fa.gz")).expect("fixture should be readable");
    let mut manifest = fixture_manifest();
    manifest.rights_decision = "TEST_ONLY_DIFFERENT_RELEASE_DECISION".to_string();
    manifest.rights_evidence_ids = vec!["test-evidence-id".to_string()];
    manifest.component_rights.clear();
    manifest.license_entries.clear();
    manifest.research_only = false;

    AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::verified_pack(&compressed, &manifest),
        profile: ProfileSelection::BuiltIn(ProfileId::RepositoryTestBcr),
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect("publication-rights values must not control biological loading");
}

#[test]
fn prepared_query_limit_counts_only_normalized_non_whitespace_bytes() {
    let runtime = verified_fixture_runtime();
    let limit = cdr3po::runtime_limits_v2().query_bytes;
    let formatted = format!("{}{}", " \n\t\u{feff}".repeat(100), "A".repeat(limit));
    let record = runtime
        .annotate(AnnotationRequest {
            sequence: &formatted,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect("discarded ECMAScript whitespace must not consume the prepared-byte budget");
    assert_eq!(record.result().query_length, limit);

    let over = format!("{}A", formatted);
    let error = runtime
        .annotate(AnnotationRequest {
            sequence: &over,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect_err("one additional prepared base must exceed the limit");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
}

#[test]
fn runtime_preserves_the_supported_iupac_alphabet_and_maps_unsupported_scalars_once() {
    let runtime = verified_fixture_runtime();
    let raw_query = "\u{feff} acgtryswkmbdhvn-5\u{0085}é\n";
    let expected = "ACGTRYSWKMBDHVNNNNN";

    let record = runtime
        .annotate(AnnotationRequest {
            sequence: raw_query,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect("the runtime should apply the preserving query preparation policy");

    assert_eq!(record.result().airr.sequence, expected);
    assert_eq!(record.result().query_length, expected.len());
    assert_eq!(
        record.provenance().query_preparation_policy,
        "iupac-query-preparation/1"
    );
}

#[test]
fn rust_runtime_applies_the_shared_query_preparation_matrix() {
    let runtime = verified_fixture_runtime();

    for case in query_preparation_cases::expanded_success_cases() {
        let record = runtime
            .annotate(AnnotationRequest {
                sequence: case.raw,
                scope: QueryScopeEvidence::Unspecified,
            })
            .unwrap_or_else(|error| panic!("case {} failed: {error}", case.id));
        assert_eq!(
            record.result().airr.sequence,
            case.prepared,
            "case {}",
            case.id
        );
        assert_eq!(
            record.result().query_length,
            case.prepared.len(),
            "case {}",
            case.id
        );
    }

    let error = runtime
        .annotate(AnnotationRequest {
            sequence: query_preparation_cases::EMPTY_AFTER_REMOVAL,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect_err("formatting-only input should be rejected");
    assert_eq!(error.code(), Cdr3poErrorCode::QueryRequired);
}

#[test]
fn rust_runtime_applies_the_shared_query_limit_matrix() {
    let runtime = verified_fixture_runtime();
    let limits = cdr3po::runtime_limits_v2();

    for case in
        query_preparation_cases::limit_cases(limits.query_bytes, limits.query_transport_bytes)
    {
        let result = runtime.annotate(AnnotationRequest {
            sequence: &case.raw,
            scope: QueryScopeEvidence::Unspecified,
        });
        match case.expectation {
            query_preparation_cases::QueryLimitExpectation::Success => {
                let record =
                    result.unwrap_or_else(|error| panic!("case {} failed: {error}", case.id));
                let expected = case
                    .raw
                    .chars()
                    .filter(|character| *character != ' ')
                    .count();
                assert_eq!(record.result().query_length, expected, "case {}", case.id);
                assert_eq!(
                    record.result().airr.sequence.len(),
                    expected,
                    "case {}",
                    case.id
                );
            }
            query_preparation_cases::QueryLimitExpectation::ResourceLimitExceeded {
                resource,
                actual,
                limit,
            } => {
                let error = result.unwrap_err();
                assert_eq!(
                    error.code(),
                    Cdr3poErrorCode::ResourceLimitExceeded,
                    "case {}",
                    case.id
                );
                assert_eq!(
                    serde_json::to_value(&error).expect("error should serialize")["details"],
                    serde_json::json!({
                        "policy": "runtime-limits/2",
                        "resource": resource,
                        "actual": actual,
                        "limit": limit,
                    }),
                    "case {}",
                    case.id,
                );
            }
        }
    }
}

#[test]
fn public_result_checker_requires_the_exact_prepared_query() {
    let raw_query = "acgtryswkmbdhvn";
    let prepared_query = "ACGTRYSWKMBDHVN";
    let mut result = annotation_result();
    result.query_length = prepared_query.len();
    result.airr.sequence = prepared_query.to_string();
    result.v_call = None;
    result.d_call = None;
    result.j_call = None;
    result.c_call = None;
    result.junction = None;

    result
        .validate_for_prepared_query(prepared_query, AnnotationEngine::Trust4Port)
        .expect("the public checker should accept the exact prepared query");

    assert_eq!(
        result
            .validate_for_prepared_query(raw_query, AnnotationEngine::Trust4Port)
            .expect_err("the checker must not prepare raw input independently")
            .code(),
        AnnotationResultErrorCode::AirrSequenceMismatch
    );

    result.airr.sequence = "ACGTNNNNNNNNNNN".to_string();
    assert_eq!(
        result
            .validate_for_prepared_query(prepared_query, AnnotationEngine::Trust4Port)
            .expect_err("collapsed ambiguity must not validate")
            .code(),
        AnnotationResultErrorCode::AirrSequenceMismatch
    );
}

#[test]
fn rust_runtime_shared_matrix_matches_complete_records_and_typed_errors() {
    let runtime = verified_fixture_runtime();

    for case in query_preparation_cases::expanded_success_cases() {
        let expected = runtime
            .annotate(AnnotationRequest {
                sequence: case.prepared,
                scope: QueryScopeEvidence::Unspecified,
            })
            .unwrap_or_else(|error| panic!("prepared case {} failed: {error}", case.id));

        for run in 0..2 {
            let actual = runtime
                .annotate(AnnotationRequest {
                    sequence: case.raw,
                    scope: QueryScopeEvidence::Unspecified,
                })
                .unwrap_or_else(|error| panic!("raw case {} run {run} failed: {error}", case.id));
            assert_eq!(actual, expected, "case {} run {run}", case.id);
        }
    }

    let expected_error = runtime
        .annotate(AnnotationRequest {
            sequence: "",
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect_err("empty input should fail");
    for run in 0..2 {
        let actual_error = runtime
            .annotate(AnnotationRequest {
                sequence: query_preparation_cases::EMPTY_AFTER_REMOVAL,
                scope: QueryScopeEvidence::Unspecified,
            })
            .expect_err("formatting-only input should fail");
        assert_eq!(
            serde_json::to_value(actual_error).expect("typed error should serialize"),
            serde_json::to_value(&expected_error).expect("typed error should serialize"),
            "formatting-only run {run}",
        );
    }
}

#[test]
fn repository_test_profile_stays_out_of_the_public_descriptor_list() {
    assert_eq!(cdr3po::compatibility_profiles().len(), 2);
}

#[test]
fn profile_scope_uses_caller_evidence_and_fails_known_mismatches() {
    let runtime = verified_fixture_runtime();
    for scope in [
        QueryScopeEvidence::Organism(Organism::Mouse),
        QueryScopeEvidence::Locus(ReceptorLocus::Tra),
        QueryScopeEvidence::Known {
            organism: Organism::Mouse,
            locus: ReceptorLocus::Igh,
        },
        QueryScopeEvidence::Known {
            organism: Organism::Human,
            locus: ReceptorLocus::Tra,
        },
    ] {
        let error = runtime
            .annotate(AnnotationRequest {
                sequence: QUERY,
                scope,
            })
            .expect_err("out-of-profile scope must fail");
        assert_eq!(error.code(), Cdr3poErrorCode::ProfileScopeMismatch);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
    }

    for scope in [
        QueryScopeEvidence::Unspecified,
        QueryScopeEvidence::Organism(Organism::Human),
        QueryScopeEvidence::Locus(ReceptorLocus::Igh),
        QueryScopeEvidence::Known {
            organism: Organism::Human,
            locus: ReceptorLocus::Igh,
        },
    ] {
        let record = runtime
            .annotate(AnnotationRequest {
                sequence: QUERY,
                scope,
            })
            .expect("unspecified, partial, and paired in-profile scopes must annotate");
        assert_eq!(
            record.provenance().qualification.reason.as_deref(),
            Some("PROFILE_NOT_QUALIFIED")
        );
    }
}

#[test]
fn custom_reference_is_strict_hash_identified_and_unqualified() {
    let reference =
        fs::read(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let runtime = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(&reference, ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect("strict custom reference should load");
    let record = runtime
        .annotate(AnnotationRequest {
            sequence: QUERY,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect("custom reference should annotate");

    assert_eq!(record.provenance().compatibility_profile, None);
    assert_eq!(record.provenance().reference.kind.as_str(), "custom");
    assert_eq!(
        record.provenance().reference.raw_sha256,
        "ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"
    );
    assert_eq!(
        record.provenance().qualification.reason.as_deref(),
        Some("CUSTOM_REFERENCE")
    );
}

#[test]
fn verified_pack_rejects_manifest_integrity_format_and_policy_mutations() {
    let compressed =
        fs::read(fixture_path("trust4_port_toy.fa.gz")).expect("fixture should be readable");

    let cases = [
        (
            r#"{
  "id":"repository-test-bcr@1","profile":"repository-test-bcr","species":{"name":"Synthetic repository fixture","taxon":0},"qualifiedLoci":["IGH","IGK","IGL"],"asset":"tests/fixtures/trust4_port_toy.fa.gz","compression":{"format":"gzip","deterministic":true},
  "compressed":{"bytes":100,"sha256":"0db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69"},
  "raw":{"bytes":127,"records":3,"sha256":"ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"},"fastaPolicy":"repository-test-bcr-fasta/1","upstream":{"project":"TRUST4","tag":"v1.1.10","commit":"4032f90b82b3cca6d56aaa7645cc7ee51dd3889c","fileCommit":"71105c308ebff1a711f6b348ee6fe9dee29a4ec0","path":"packages/annotator-rs/tests/fixtures/trust4_port_toy.fa"},"rightsDecision":"PUBLICATION_BLOCKED_PENDING_QUALIFICATION","rightsEvidenceIds":[],"componentRights":[{"component":"repository-owned-synthetic-fixture","status":"repository-test-only"}],"licenseEntries":["cdr3po-software-mit"],"qualificationCorpus":"qualification-natural-v1","researchOnly":true}"#,
            Cdr3poErrorCode::ReferenceManifestInvalid,
        ),
        (
            r#"{
  "id":"repository-test-bcr@1","profile":"repository-test-bcr","species":{"name":"Synthetic repository fixture","taxon":0},"qualifiedLoci":["IGH","IGK","IGL"],"asset":"tests/fixtures/trust4_port_toy.fa.gz","compression":{"format":"gzip","deterministic":true},
  "compressed":{"bytes":100,"sha256":"9db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69"},
  "raw":{"bytes":127,"records":4,"sha256":"ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"},"fastaPolicy":"repository-test-bcr-fasta/1","upstream":{"project":"TRUST4","tag":"v1.1.10","commit":"4032f90b82b3cca6d56aaa7645cc7ee51dd3889c","fileCommit":"71105c308ebff1a711f6b348ee6fe9dee29a4ec0","path":"packages/annotator-rs/tests/fixtures/trust4_port_toy.fa"},"rightsDecision":"PUBLICATION_BLOCKED_PENDING_QUALIFICATION","rightsEvidenceIds":[],"componentRights":[{"component":"repository-owned-synthetic-fixture","status":"repository-test-only"}],"licenseEntries":["cdr3po-software-mit"],"qualificationCorpus":"qualification-natural-v1","researchOnly":true}"#,
            Cdr3poErrorCode::ReferenceManifestInvalid,
        ),
        (
            r#"{
  "id":"repository-test-bcr@1","profile":"repository-test-bcr","species":{"name":"Synthetic repository fixture","taxon":0},"qualifiedLoci":["IGH","IGK","IGL"],"asset":"tests/fixtures/trust4_port_toy.fa.gz","compression":{"format":"gzip","deterministic":true},
  "compressed":{"bytes":100,"sha256":"9db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69"},
  "raw":{"bytes":127,"records":3,"sha256":"bd63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"},"fastaPolicy":"repository-test-bcr-fasta/1","upstream":{"project":"TRUST4","tag":"v1.1.10","commit":"4032f90b82b3cca6d56aaa7645cc7ee51dd3889c","fileCommit":"71105c308ebff1a711f6b348ee6fe9dee29a4ec0","path":"packages/annotator-rs/tests/fixtures/trust4_port_toy.fa"},"rightsDecision":"PUBLICATION_BLOCKED_PENDING_QUALIFICATION","rightsEvidenceIds":[],"componentRights":[{"component":"repository-owned-synthetic-fixture","status":"repository-test-only"}],"licenseEntries":["cdr3po-software-mit"],"qualificationCorpus":"qualification-natural-v1","researchOnly":true}"#,
            Cdr3poErrorCode::ReferenceManifestInvalid,
        ),
        (
            r#"{
  "id":"repository-test-bcr@1","profile":"repository-test-bcr","species":{"name":"Synthetic repository fixture","taxon":0},"qualifiedLoci":["IGH","IGK","IGL"],"asset":"tests/fixtures/trust4_port_toy.fa.gz","compression":{"format":"gzip","deterministic":true},
  "compressed":{"bytes":101,"sha256":"9db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69"},
  "raw":{"bytes":127,"records":3,"sha256":"ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"},"fastaPolicy":"repository-test-bcr-fasta/1","upstream":{"project":"TRUST4","tag":"v1.1.10","commit":"4032f90b82b3cca6d56aaa7645cc7ee51dd3889c","fileCommit":"71105c308ebff1a711f6b348ee6fe9dee29a4ec0","path":"packages/annotator-rs/tests/fixtures/trust4_port_toy.fa"},"rightsDecision":"PUBLICATION_BLOCKED_PENDING_QUALIFICATION","rightsEvidenceIds":[],"componentRights":[{"component":"repository-owned-synthetic-fixture","status":"repository-test-only"}],"licenseEntries":["cdr3po-software-mit"],"qualificationCorpus":"qualification-natural-v1","researchOnly":true}"#,
            Cdr3poErrorCode::ReferenceManifestInvalid,
        ),
        (
            r#"{
  "id":"repository-test-bcr@1","profile":"repository-test-bcr","species":{"name":"Synthetic repository fixture","taxon":0},"qualifiedLoci":["IGH","IGK","IGL"],"asset":"tests/fixtures/trust4_port_toy.fa.gz","compression":{"format":"gzip","deterministic":true},
  "compressed":{"bytes":100,"sha256":"9db119d92b54221e8dddc5726645946debe82bb832ed349e04c5d9fcd663ad69"},
  "raw":{"bytes":127,"records":3,"sha256":"ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c"},"fastaPolicy":"strict-custom-reference-fasta/1","upstream":{"project":"TRUST4","tag":"v1.1.10","commit":"4032f90b82b3cca6d56aaa7645cc7ee51dd3889c","fileCommit":"71105c308ebff1a711f6b348ee6fe9dee29a4ec0","path":"packages/annotator-rs/tests/fixtures/trust4_port_toy.fa"},"rightsDecision":"PUBLICATION_BLOCKED_PENDING_QUALIFICATION","rightsEvidenceIds":[],"componentRights":[{"component":"repository-owned-synthetic-fixture","status":"repository-test-only"}],"licenseEntries":["cdr3po-software-mit"],"qualificationCorpus":"qualification-natural-v1","researchOnly":true}"#,
            Cdr3poErrorCode::ReferenceManifestInvalid,
        ),
    ];

    for (json, code) in cases {
        let manifest = ReferencePackManifestEntry::from_json(json).expect("manifest should parse");
        let error = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::verified_pack(&compressed, &manifest),
            profile: ProfileSelection::BuiltIn(ProfileId::RepositoryTestBcr),
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect_err("mutated manifest must fail");
        assert_eq!(error.code(), code);
    }

    let manifest = fixture_manifest();
    let mut truncated = compressed.clone();
    truncated.pop();
    let error = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::verified_pack(&truncated, &manifest),
        profile: ProfileSelection::BuiltIn(ProfileId::RepositoryTestBcr),
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect_err("truncated transport must fail");
    assert_eq!(error.code(), Cdr3poErrorCode::ReferenceIntegrityMismatch);

    let wrong_profile = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::verified_pack(&compressed, &manifest),
        profile: ProfileSelection::BuiltIn(ProfileId::HumanBcr),
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect_err("wrong profile/pack binding must fail");
    assert_eq!(
        wrong_profile.code(),
        Cdr3poErrorCode::ReferenceProfileMismatch
    );
}

#[test]
fn verified_pack_rejects_raw_byte_drift_under_an_existing_pack_id() {
    let mut raw = fs::read(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let position = raw
        .iter()
        .position(|byte| *byte == b'A')
        .expect("fixture should contain A");
    raw[position] = b'C';
    let drifted = gzip(&raw);
    let mut manifest = fixture_manifest();
    manifest.compressed.bytes = drifted.len();
    manifest.compressed.sha256 = format!("{:x}", Sha256::digest(&drifted));

    let error = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::verified_pack(&drifted, &manifest),
        profile: ProfileSelection::BuiltIn(ProfileId::RepositoryTestBcr),
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect_err("raw-byte drift must not retain an existing pack identity");
    assert_eq!(error.code(), Cdr3poErrorCode::ReferenceManifestInvalid);
}

#[test]
fn strict_custom_loader_rejects_the_shared_malformed_fasta_matrix() {
    for case in strict_fasta_cases::strict_fasta_cases() {
        let error = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(&case.bytes, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect_err("invalid strict FASTA must fail");
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize"),
            case.expected,
            "strict FASTA case {}",
            case.id
        );
    }
}

#[test]
fn runtime_limits_fail_before_unbounded_reference_or_query_work() {
    assert_eq!(cdr3po::runtime_limits_v2().reference_manifest_bytes, 65_536);
    let oversized_compressed =
        vec![0u8; cdr3po::runtime_limits_v2().compressed_reference_bytes + 1];
    let manifest = fixture_manifest();
    let error = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::verified_pack(&oversized_compressed, &manifest),
        profile: ProfileSelection::BuiltIn(ProfileId::RepositoryTestBcr),
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect_err("compressed input over the ceiling must fail first");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);

    let runtime = verified_fixture_runtime();
    let oversized_query = "A".repeat(cdr3po::runtime_limits_v2().query_bytes + 1);
    let error = runtime
        .annotate(AnnotationRequest {
            sequence: &oversized_query,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect_err("query over the ceiling must fail before annotation");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
}

#[test]
fn generated_runtime_limit_fixture_matches_the_public_policy_and_runtime_seams() {
    let fixture = runtime_limit_cases::runtime_limit_fixture();
    let limits = cdr3po::runtime_limits_v2();
    assert_eq!(
        fixture.limits.compressed_reference_bytes,
        limits.compressed_reference_bytes
    );
    assert_eq!(
        fixture.limits.decompressed_reference_bytes,
        limits.decompressed_reference_bytes
    );
    assert_eq!(
        fixture.limits.reference_manifest_bytes,
        limits.reference_manifest_bytes
    );
    assert_eq!(fixture.limits.reference_records, limits.reference_records);
    assert_eq!(fixture.limits.header_bytes, limits.header_bytes);
    assert_eq!(
        fixture.limits.reference_record_bases,
        limits.reference_record_bases
    );
    assert_eq!(
        fixture.limits.total_reference_bases,
        limits.total_reference_bases
    );
    assert_eq!(fixture.limits.query_bytes, limits.query_bytes);
    assert_eq!(fixture.limits.query_transport_bytes, limits.query_bytes * 4);
    assert_eq!(fixture.limits.public_batch_size, limits.public_batch_size);
    assert_eq!(
        fixture.limits.retained_context_estimated_bytes,
        limits.retained_context_estimated_bytes
    );

    for id in [
        "decompressed-reference-bytes-over-limit",
        "reference-records-over-limit",
        "header-bytes-over-limit",
        "reference-record-bases-over-limit",
        "total-reference-bases-over-limit",
    ] {
        let case = runtime_limit_cases::case(&fixture, id);
        let bytes = runtime_limit_cases::materialize(case);
        let error = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(&bytes, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect_err("generated reference limit case must fail");
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize"),
            runtime_limit_cases::expected_error(case),
            "runtime limit case {id}"
        );
    }

    let compressed = runtime_limit_cases::case(&fixture, "compressed-reference-bytes-over-limit");
    let compressed_bytes = runtime_limit_cases::materialize(compressed);
    let error = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(&compressed_bytes, ReferenceEncoding::Gzip),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect_err("compressed transport limit case must fail");
    assert_eq!(
        serde_json::to_value(error).expect("typed error should serialize"),
        runtime_limit_cases::expected_error(compressed)
    );

    let decompressed =
        runtime_limit_cases::case(&fixture, "gzip-decompressed-reference-bytes-over-limit");
    let decompressed_bytes = runtime_limit_cases::materialize(decompressed);
    let error = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(&decompressed_bytes, ReferenceEncoding::Gzip),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect_err("decompressed payload limit case must fail");
    assert_eq!(
        serde_json::to_value(error).expect("typed error should serialize"),
        runtime_limit_cases::expected_error(decompressed)
    );

    let manifest = runtime_limit_cases::case(&fixture, "reference-manifest-bytes-over-limit");
    let manifest_bytes = runtime_limit_cases::materialize(manifest);
    let error = cdr3po::ReferencePackManifest::from_bytes(&manifest_bytes)
        .expect_err("manifest transport limit case must fail");
    assert_eq!(
        serde_json::to_value(error).expect("typed error should serialize"),
        runtime_limit_cases::expected_error(manifest)
    );

    let runtime = verified_fixture_runtime();
    let query = runtime_limit_cases::case(&fixture, "query-bytes-over-limit");
    let query_bytes = runtime_limit_cases::materialize(query);
    let query_text = std::str::from_utf8(&query_bytes).expect("query fixture should be ASCII");
    let error = runtime
        .annotate(AnnotationRequest {
            sequence: query_text,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect_err("query limit case must fail");
    assert_eq!(
        serde_json::to_value(error).expect("typed error should serialize"),
        runtime_limit_cases::expected_error(query)
    );

    let public_batch = runtime_limit_cases::case(&fixture, "public-batch-size-over-limit");
    let requests = (0..runtime_limit_cases::count(public_batch)).map(|_| AnnotationRequest {
        sequence: QUERY,
        scope: QueryScopeEvidence::Unspecified,
    });
    let error = runtime
        .annotate_batch(requests)
        .expect_err("public batch limit case must fail");
    assert_eq!(
        serde_json::to_value(error).expect("typed error should serialize"),
        runtime_limit_cases::expected_error(public_batch)
    );
}

#[test]
fn public_batch_requires_one_request_even_for_an_empty_iterator() {
    let error = verified_fixture_runtime()
        .annotate_batch(std::iter::empty())
        .expect_err("an empty batch is not a singleton annotation");
    let error = serde_json::to_value(error).unwrap();
    assert_eq!(error["code"], "RESOURCE_LIMIT_EXCEEDED");
    assert_eq!(error["details"]["resource"], "public_batch_size");
    assert_eq!(error["details"]["actual"], 0);
    assert_eq!(error["details"]["limit"], 1);
}

#[test]
fn public_batch_size_one_matches_singleton_annotation() {
    let runtime = verified_fixture_runtime();
    let singleton = runtime
        .annotate(AnnotationRequest {
            sequence: QUERY,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect("singleton annotation should succeed");
    let batch = runtime
        .annotate_batch([AnnotationRequest {
            sequence: QUERY,
            scope: QueryScopeEvidence::Unspecified,
        }])
        .expect("one-request public batch should succeed");
    assert_eq!(batch, [singleton]);
}

#[test]
fn strict_reference_limits_accept_boundaries_and_reject_each_just_over_boundary() {
    let limits = cdr3po::runtime_limits_v2();
    let load = |bytes: &[u8]| {
        AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(bytes, ReferenceEncoding::Fasta),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
    };

    let header_at_limit = format!(">IGHV{}*01\nACGT\n", "A".repeat(limits.header_bytes - 7));
    load(header_at_limit.as_bytes()).expect("header at the ceiling should load");
    let header_over = format!(">IGHV{}*01\nACGT\n", "A".repeat(limits.header_bytes - 6));
    let error = load(header_over.as_bytes()).expect_err("header over the ceiling must fail");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);

    let sequence_at_limit = format!(
        ">IGHV-a*01\n{}\n",
        "A".repeat(limits.reference_record_bases)
    );
    load(sequence_at_limit.as_bytes()).expect("record at the ceiling should load");
    let sequence_over = format!(
        ">IGHV-a*01\n{}\n",
        "A".repeat(limits.reference_record_bases + 1)
    );
    let error = load(sequence_over.as_bytes()).expect_err("record over the ceiling must fail");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);

    let records_at_limit = (0..limits.reference_records)
        .map(|index| format!(">IGHV{index}*01\nA\n"))
        .collect::<String>();
    load(records_at_limit.as_bytes()).expect("record count at the ceiling should load");
    let records_over = format!(
        "{records_at_limit}>IGHV{}*01\nA\n",
        limits.reference_records
    );
    let error = load(records_over.as_bytes()).expect_err("record count over the ceiling must fail");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);

    let full_records = limits.total_reference_bases / limits.reference_record_bases;
    let remainder = limits.total_reference_bases % limits.reference_record_bases;
    let mut total_at_limit = (0..full_records)
        .map(|index| {
            format!(
                ">IGHV-total-{index}*01\n{}\n",
                "A".repeat(limits.reference_record_bases)
            )
        })
        .collect::<String>();
    if remainder > 0 {
        total_at_limit.push_str(&format!(
            ">IGHV-total-{full_records}*01\n{}\n",
            "A".repeat(remainder)
        ));
    }
    load(total_at_limit.as_bytes()).expect("total bases at the ceiling should load");
    total_at_limit.push_str(&format!(">IGHV-total-over*01\n{}\n", "A"));
    let error =
        load(total_at_limit.as_bytes()).expect_err("total bases over the ceiling must fail");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);

    let runtime = verified_fixture_runtime();
    let query_at_limit = "A".repeat(limits.query_bytes);
    runtime
        .annotate(AnnotationRequest {
            sequence: &query_at_limit,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect("query at the ceiling should annotate");
}

#[test]
fn verified_pack_rejects_corrupt_trailing_and_multi_member_gzip() {
    let compressed =
        fs::read(fixture_path("trust4_port_toy.fa.gz")).expect("fixture should be readable");
    let load = |bytes: &[u8]| {
        AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::custom(bytes, ReferenceEncoding::Gzip),
            profile: ProfileSelection::Custom,
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
    };

    let mut corrupt = compressed.clone();
    let last = corrupt.len() - 1;
    corrupt[last] ^= 1;
    let error = load(&corrupt).expect_err("corrupt gzip must fail");
    assert_eq!(error.code(), Cdr3poErrorCode::ReferenceDecompressionFailed);

    let manifest = fixture_manifest();
    for index in [3, 4] {
        let mut non_deterministic = compressed.clone();
        non_deterministic[index] ^= 1;
        let error = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::verified_pack(&non_deterministic, &manifest),
            profile: ProfileSelection::BuiltIn(ProfileId::RepositoryTestBcr),
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect_err("non-deterministic gzip header must fail");
        assert_eq!(error.code(), Cdr3poErrorCode::ReferenceIntegrityMismatch);
    }

    for mutated in [
        [compressed.as_slice(), b"trailing"].concat(),
        [compressed.as_slice(), compressed.as_slice()].concat(),
    ] {
        let error = load(&mutated).expect_err("trailing data and multiple members must fail");
        assert_eq!(error.code(), Cdr3poErrorCode::ReferenceDecompressionFailed);
    }

    let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
    encoder
        .write_all(&vec![
            b'A';
            cdr3po::runtime_limits_v2()
                .decompressed_reference_bytes
                + 1
        ])
        .expect("oversized payload should compress");
    let oversized = encoder.finish().expect("gzip should finish");
    let error = load(&oversized).expect_err("decompressed limit breach must fail");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
}

#[test]
fn runtime_uses_the_v110_j_anchor_alignment_endpoint() {
    let reference = fs::read_to_string(fixture_path("trust4_v110_j_anchor.fa"))
        .expect("fixture should be readable");
    let runtime = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(reference.as_bytes(), ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect("reference should load");

    let result = runtime
        .annotate(AnnotationRequest {
            sequence: TRUST4_V110_J_ANCHOR_QUERY,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect("query should annotate")
        .into_result();

    let junction = result
        .junction
        .expect("TRUST4 v1.1.10 should retain the aligned J endpoint");
    assert_eq!(junction.query_start, Some(37));
    assert_eq!(junction.query_end, Some(96));
    assert_eq!(junction.sequence, TRUST4_V110_J_ANCHOR_QUERY[36..96]);
    assert_eq!(junction.amino_acids, "CFFFFFFFKKKKKKKKKKKW");
    assert_eq!(junction.productive, Some(true));
    assert_eq!(result.airr.complete_vdj, "T");
}

#[test]
fn runtime_loads_a_custom_reference_and_returns_a_checked_singleton_record() {
    let reference =
        fs::read(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let runtime = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(&reference, ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect("reference should load through the runtime");

    let record = runtime
        .annotate(AnnotationRequest {
            sequence: QUERY,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect("query should annotate through the runtime");

    assert_eq!(record.result().engine, AnnotationEngine::Trust4Port);
    assert_eq!(record.result().airr.sequence, QUERY);
    record
        .result()
        .validate_for_prepared_query(QUERY, AnnotationEngine::Trust4Port)
        .expect("runtime output should satisfy the checked result contract");
}

#[test]
fn runtime_reuses_one_retained_reference_without_cross_query_state() {
    let reference =
        fs::read(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let runtime = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(&reference, ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect("reference should load through the runtime");
    let annotate = |sequence| {
        runtime
            .annotate(AnnotationRequest {
                sequence,
                scope: QueryScopeEvidence::Unspecified,
            })
            .expect("query should annotate")
            .into_result()
    };

    let first = annotate(QUERY);
    let unrelated = annotate("ATGC");
    let repeated = annotate(QUERY);

    assert_eq!(repeated, first);
    assert_ne!(unrelated.airr.sequence, first.airr.sequence);
}

#[test]
fn runtime_reports_typed_construction_and_annotation_failures() {
    let invalid_utf8 = [0xff];
    let error = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(&invalid_utf8, ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect_err("invalid UTF-8 must fail construction");
    assert_eq!(error.code(), Cdr3poErrorCode::ReferenceFormatInvalid);
    assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
    let value: serde_json::Value =
        serde_json::from_str(&error.to_json().expect("typed error should serialize"))
            .expect("typed error JSON should parse");
    assert_eq!(value["schema"], "cdr3po.error/1");
    assert_eq!(value["code"], "REFERENCE_FORMAT_INVALID");
    assert_eq!(value["operation"], "reference.load");
    assert_eq!(value["details"]["line"], 1);
    assert_eq!(value["details"]["field"], "utf8");

    let reference =
        fs::read(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let error = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(&reference, ReferenceEncoding::Fasta),
        profile: ProfileSelection::BuiltIn(ProfileId::HumanBcr),
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect_err("legacy custom references cannot bind a built-in profile");
    assert_eq!(error.code(), Cdr3poErrorCode::ReferenceProfileMismatch);
    assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);

    let runtime = AnnotationRuntime::load(RuntimeConfig {
        reference: ReferenceInput::custom(&reference, ReferenceEncoding::Fasta),
        profile: ProfileSelection::Custom,
        limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
    })
    .expect("reference should load through the runtime");
    let error = runtime
        .annotate(AnnotationRequest {
            sequence: "\u{feff} \n\t",
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect_err("an empty prepared query must fail");
    assert_eq!(error.code(), Cdr3poErrorCode::QueryRequired);
    assert_eq!(error.operation(), Cdr3poOperation::Annotation);
    assert_eq!(error.message(), "annotation sequence is required");
}

#[test]
fn library_annotates_through_the_product_neutral_interface() {
    let result = annotation_result();

    assert_eq!(result.engine, AnnotationEngine::Trust4Port);
    assert_eq!(result.query_length, QUERY.len());
    assert_eq!(result.rev_comp, "F");
    assert_eq!(
        result.v_call.as_ref().map(|call| call.id.as_str()),
        Some("IGHV-port*01")
    );
    assert_eq!(
        result.d_call.as_ref().map(|call| call.id.as_str()),
        Some("IGHD1-port*01")
    );
    assert_eq!(
        result.j_call.as_ref().map(|call| call.id.as_str()),
        Some("IGHJ-port*01")
    );
    assert_eq!(result.airr.sequence, QUERY);
    assert_eq!(result.airr.complete_vdj, "T");
    result
        .validate_for_prepared_query(QUERY, AnnotationEngine::Trust4Port)
        .expect("generated result should satisfy its public contract");
}

#[test]
fn result_json_round_trips_through_the_checked_contract() {
    let result = annotation_result();
    let json = result.to_json().expect("result should serialize");
    let parsed =
        AnnotationResult::from_json_for_prepared_query(&json, QUERY, AnnotationEngine::Trust4Port)
            .expect("serialized result should validate");

    assert_eq!(parsed, result);
}

#[test]
fn result_checker_rejects_query_and_engine_mismatches() {
    let result = annotation_result();

    let error = result
        .validate_for_prepared_query("ATGC", AnnotationEngine::Trust4Port)
        .expect_err("query length mismatch must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::QueryLengthMismatch);

    let mut wrong_sequence = result.clone();
    wrong_sequence.airr.sequence = "TACG".to_string();
    let error = wrong_sequence
        .validate_for_prepared_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("AIRR sequence mismatch must fail");
    assert_eq!(
        error.code(),
        AnnotationResultErrorCode::AirrSequenceMismatch
    );

    let json = result
        .to_json()
        .expect("result should serialize")
        .replace("\"trust4-port\"", "\"prototype\"");
    let error =
        AnnotationResult::from_json_for_prepared_query(&json, QUERY, AnnotationEngine::Trust4Port)
            .expect_err("wrong engine must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::EngineMismatch);
}

#[test]
fn result_checker_accepts_the_runtime_prepared_query() {
    let reference =
        fs::read_to_string(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let annotator = Annotator::from_combined_fasta(&reference).expect("reference should load");
    let lower_query = QUERY.to_ascii_lowercase();
    let result = annotator
        .annotate(&lower_query)
        .expect("lowercase query should annotate");

    assert_eq!(result.airr.sequence, QUERY);
    result
        .validate_for_prepared_query(QUERY, AnnotationEngine::Trust4Port)
        .expect("validation should use the runtime-prepared query");
}

#[test]
fn library_ignores_query_whitespace_at_the_public_boundary() {
    let reference =
        fs::read_to_string(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let annotator = Annotator::from_combined_fasta(&reference).expect("reference should load");
    let query_with_whitespace = format!("\u{feff}  {}\n{}\t\u{feff}", &QUERY[..40], &QUERY[40..]);

    let canonical = annotator
        .annotate(QUERY)
        .expect("canonical query should annotate");
    let normalized = annotator
        .annotate(&query_with_whitespace)
        .expect("whitespace-formatted query should annotate");

    assert_eq!(normalized, canonical);
    normalized
        .validate_for_prepared_query(QUERY, AnnotationEngine::Trust4Port)
        .expect("validation should use the exact prepared value returned by the runtime");
}

#[test]
fn library_does_not_strip_non_ecmascript_unicode_whitespace() {
    let reference =
        fs::read_to_string(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let annotator = Annotator::from_combined_fasta(&reference).expect("reference should load");
    let query_with_next_line = format!("{}\u{0085}{}", &QUERY[..40], &QUERY[40..]);

    let result = annotator
        .annotate(&query_with_next_line)
        .expect("non-ECMAScript whitespace should remain an ambiguous base");

    assert_eq!(result.query_length, QUERY.len() + 1);
    assert_eq!(result.airr.sequence.as_bytes()[40], b'N');
}

#[test]
fn library_rejects_a_query_empty_after_public_normalization() {
    let reference =
        fs::read_to_string(fixture_path("trust4_port_toy.fa")).expect("fixture should be readable");
    let annotator = Annotator::from_combined_fasta(&reference).expect("reference should load");

    let error = annotator
        .annotate("\u{feff} \n\t")
        .expect_err("an empty normalized query must fail");

    assert_eq!(error, "annotation sequence is required");
}

#[test]
fn result_checker_rejects_malformed_gene_and_junction_coordinates() {
    let mut result = annotation_result();
    let v_call = result
        .v_call
        .as_mut()
        .expect("fixture should have a V call");
    v_call.query_start = v_call.query_end + 1;
    let error = result
        .validate_for_prepared_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("reversed gene coordinates must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::GeneCallCoordinates);

    let mut result = annotation_result();
    let j_call = result
        .j_call
        .as_mut()
        .expect("fixture should have a J call");
    j_call.query_end = QUERY.len() + 1;
    let error = result
        .validate_for_prepared_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("out-of-range gene coordinates must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::GeneCallCoordinates);

    let mut result = annotation_result();
    let junction = result
        .junction
        .as_mut()
        .expect("fixture should have a junction");
    junction.query_end = Some(QUERY.len() + 1);
    let error = result
        .validate_for_prepared_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("out-of-range junction coordinates must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::JunctionCoordinates);

    let mut result = annotation_result();
    let junction = result
        .junction
        .as_mut()
        .expect("fixture should have a junction");
    junction.query_end = None;
    let error = result
        .validate_for_prepared_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("incomplete junction coordinates must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::JunctionCoordinates);

    let mut result = annotation_result();
    let junction = result
        .junction
        .as_mut()
        .expect("fixture should have a junction");
    junction.query_start = junction.query_end.map(|end| end + 1);
    let error = result
        .validate_for_prepared_query(QUERY, AnnotationEngine::Trust4Port)
        .expect_err("reversed junction coordinates must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::JunctionCoordinates);
}

#[test]
fn result_checker_rejects_missing_or_extra_contract_fields() {
    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value
        .as_object_mut()
        .expect("result should be an object")
        .remove("airr");
    let error = AnnotationResult::from_json_for_prepared_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("missing AIRR fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);

    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value
        .as_object_mut()
        .expect("result should be an object")
        .insert("unexpected".to_string(), serde_json::Value::Bool(true));
    let error = AnnotationResult::from_json_for_prepared_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("extra fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);

    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value["airr"]
        .as_object_mut()
        .expect("AIRR fields should be an object")
        .remove("vCigar");
    let error = AnnotationResult::from_json_for_prepared_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("missing AIRR fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);

    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value["airr"]
        .as_object_mut()
        .expect("AIRR fields should be an object")
        .insert(
            "unexpected".to_string(),
            serde_json::Value::String(String::new()),
        );
    let error = AnnotationResult::from_json_for_prepared_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("extra AIRR fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);

    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value["junction"]
        .as_object_mut()
        .expect("junction should be an object")
        .remove("productive");
    let error = AnnotationResult::from_json_for_prepared_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("missing junction fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);

    let result = annotation_result();
    let mut value = serde_json::to_value(result).expect("result should become JSON");
    value["junction"]
        .as_object_mut()
        .expect("junction should be an object")
        .insert("unexpected".to_string(), serde_json::Value::Bool(true));
    let error = AnnotationResult::from_json_for_prepared_query(
        &value.to_string(),
        QUERY,
        AnnotationEngine::Trust4Port,
    )
    .expect_err("extra junction fields must fail");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedJson);
}

#[test]
fn result_checker_rejects_zero_query_length_with_empty_prepared_query() {
    let mut result = annotation_result();
    result.query_length = 0;
    result.v_call = None;
    result.d_call = None;
    result.j_call = None;
    result.c_call = None;
    result.junction = None;
    result.airr.sequence.clear();

    let error = result
        .validate_for_prepared_query("", AnnotationEngine::Trust4Port)
        .expect_err("empty prepared query / zero queryLength must be rejected");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedResult);

    let json = serde_json::to_string(&result).expect("zero-length result should serialize");
    let error =
        AnnotationResult::from_json_for_prepared_query(&json, "", AnnotationEngine::Trust4Port)
            .expect_err("zero-length JSON result must be rejected");
    assert_eq!(error.code(), AnnotationResultErrorCode::MalformedResult);
}

#[test]
fn verified_pack_rejects_malformed_blank_rights_metadata_fields() {
    let compressed =
        fs::read(fixture_path("trust4_port_toy.fa.gz")).expect("fixture should be readable");

    let mut blank_decision = fixture_manifest();
    blank_decision.rights_decision = "   ".to_string();

    let mut blank_evidence = fixture_manifest();
    blank_evidence.rights_evidence_ids = vec![" ".to_string()];

    let mut blank_license = fixture_manifest();
    blank_license.license_entries = vec!["".to_string()];

    let mut blank_component = fixture_manifest();
    blank_component.component_rights[0].status = " \t ".to_string();

    for manifest in [
        blank_decision,
        blank_evidence,
        blank_license,
        blank_component,
    ] {
        let error = AnnotationRuntime::load(RuntimeConfig {
            reference: ReferenceInput::verified_pack(&compressed, &manifest),
            profile: ProfileSelection::BuiltIn(ProfileId::RepositoryTestBcr),
            limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
        })
        .expect_err("malformed blank rights metadata must fail");
        assert_eq!(error.code(), Cdr3poErrorCode::ReferenceManifestInvalid);
    }
}

#[test]
fn public_batch_enforces_size_limit_before_executing_item_zero() {
    let runtime = verified_fixture_runtime();

    for invalid_first in [
        AnnotationRequest {
            sequence: "",
            scope: QueryScopeEvidence::Unspecified,
        },
        AnnotationRequest {
            sequence: QUERY,
            scope: QueryScopeEvidence::Known {
                organism: Organism::Mouse,
                locus: ReceptorLocus::Tra,
            },
        },
    ] {
        let error = runtime
            .annotate_batch([
                invalid_first,
                AnnotationRequest {
                    sequence: QUERY,
                    scope: QueryScopeEvidence::Unspecified,
                },
            ])
            .expect_err("oversized batch must fail before executing item 0");
        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        let value = serde_json::to_value(error).expect("error should serialize");
        assert_eq!(value["details"]["resource"], "public_batch_size");
        assert_eq!(value["details"]["actual"], 2);
        assert_eq!(value["details"]["limit"], 1);
    }
}

#[test]
fn runtime_limits_v2_accepts_exact_8192_bp_query_and_rejects_8193_bp() {
    let runtime = verified_fixture_runtime();
    let limits = cdr3po::runtime_limits_v2();
    assert_eq!(limits.query_bytes, 8_192);
    assert_eq!(limits.query_transport_bytes, 32_768);

    let mut exact_8192 = String::with_capacity(limits.query_bytes);
    exact_8192.push_str(QUERY);
    while exact_8192.len() < limits.query_bytes {
        exact_8192.push('A');
    }
    assert_eq!(exact_8192.len(), 8_192);

    let record = runtime
        .annotate(AnnotationRequest {
            sequence: &exact_8192,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect("exact 8,192 bp query must succeed under runtime-limits/2");
    assert_eq!(record.result().airr.sequence.len(), 8_192);
    assert_eq!(record.provenance().runtime_limit_policy, "runtime-limits/2");

    let mut over_8193 = exact_8192;
    over_8193.push('C');
    let error = runtime
        .annotate(AnnotationRequest {
            sequence: &over_8193,
            scope: QueryScopeEvidence::Unspecified,
        })
        .expect_err("8,193 bp query must fail under runtime-limits/2");
    assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
    let value = serde_json::to_value(error).expect("error should serialize");
    assert_eq!(value["details"]["policy"], "runtime-limits/2");
    assert_eq!(value["details"]["resource"], "query_bytes");
    assert_eq!(value["details"]["actual"], 8_193);
    assert_eq!(value["details"]["limit"], 8_192);
}
