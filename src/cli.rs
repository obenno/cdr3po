//! Internal implementation of the native `cdr3po` process adapter.

use std::env;
use std::fs;

use crate::{
    AnnotationEngine, AnnotationRequest, AnnotationRuntime, Cdr3poError, Organism, ProfileId,
    ProfileSelection, QueryScopeEvidence, ReceptorLocus, ReferenceEncoding, ReferenceInput,
    ReferencePackManifest, RuntimeConfig, RuntimeLimitPolicyId,
};

#[derive(Debug)]
enum ReferenceArgs {
    Combined(String),
    Split {
        v_path: String,
        d_path: String,
        j_path: String,
    },
    Verified {
        profile: ProfileId,
        pack_path: String,
        manifest_path: String,
        scope: QueryScopeEvidence,
    },
}

#[derive(Debug)]
struct CliArgs {
    query: String,
    references: ReferenceArgs,
    emit_record: bool,
}

pub(crate) fn run_from_env() -> Result<(), String> {
    let args = parse_args()?;
    let (runtime, scope) = match &args.references {
        ReferenceArgs::Combined(path) => {
            let reference = fs::read(path)
                .map_err(|error| format!("failed to read combined V/D/J/C FASTA: {error}"))?;
            (
                AnnotationRuntime::load(RuntimeConfig {
                    reference: ReferenceInput::custom(&reference, ReferenceEncoding::Fasta),
                    profile: ProfileSelection::Custom,
                    limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
                }),
                QueryScopeEvidence::Unspecified,
            )
        }
        ReferenceArgs::Split {
            v_path,
            d_path,
            j_path,
        } => {
            let v = fs::read(v_path).map_err(|error| format!("failed to read V FASTA: {error}"))?;
            let d = fs::read(d_path).map_err(|error| format!("failed to read D FASTA: {error}"))?;
            let j = fs::read(j_path).map_err(|error| format!("failed to read J FASTA: {error}"))?;
            (
                AnnotationRuntime::load_legacy_split_fastas(&v, &d, &j),
                QueryScopeEvidence::Unspecified,
            )
        }
        ReferenceArgs::Verified {
            profile,
            pack_path,
            manifest_path,
            scope,
        } => {
            let compressed = fs::read(pack_path)
                .map_err(|error| format!("failed to read compressed reference pack: {error}"))?;
            let manifest_json = fs::read_to_string(manifest_path)
                .map_err(|error| format!("failed to read reference manifest: {error}"))?;
            let manifest = ReferencePackManifest::from_json(&manifest_json)
                .map_err(|error| error.to_json().unwrap_or_else(|_| error.to_string()))?;
            let entry = manifest
                .entry_for_profile(*profile)
                .map_err(|error| error.to_json().unwrap_or_else(|_| error.to_string()))?;
            (
                AnnotationRuntime::load(RuntimeConfig {
                    reference: ReferenceInput::verified_pack(&compressed, entry),
                    profile: ProfileSelection::BuiltIn(*profile),
                    limits: RuntimeLimitPolicyId::RuntimeLimitsV1,
                }),
                *scope,
            )
        }
    };
    let typed_errors =
        matches!(args.references, ReferenceArgs::Verified { .. }) || args.emit_record;
    let runtime = runtime.map_err(|error| render_error(error, typed_errors))?;
    let record = runtime
        .annotate(AnnotationRequest {
            sequence: &args.query,
            scope,
        })
        .map_err(|error| render_error(error, typed_errors))?;

    if args.emit_record {
        print!("{}", record.to_json().map_err(|error| error.to_string())?);
    } else {
        print!(
            "{}",
            record
                .result()
                .to_json()
                .map_err(|error| error.to_string())?
        );
    }

    Ok(())
}

fn render_error(error: Cdr3poError, typed: bool) -> String {
    if typed {
        error.to_json().unwrap_or_else(|_| error.to_string())
    } else {
        error.to_string()
    }
}

fn parse_args() -> Result<CliArgs, String> {
    let raw_args: Vec<String> = env::args().collect();
    let program = raw_args.first().map(String::as_str).unwrap_or("cdr3po");
    let mut positional = Vec::new();
    let mut profile = None;
    let mut pack_path = None;
    let mut manifest_path = None;
    let mut organism = None;
    let mut locus = None;
    let mut emit_record = false;
    let mut index = 1usize;

    while index < raw_args.len() {
        match raw_args[index].as_str() {
            "--engine" => {
                index += 1;
                let Some(value) = raw_args.get(index) else {
                    return Err(usage(program));
                };
                parse_engine(value)?;
            }
            value if value.starts_with("--engine=") => {
                let value = value
                    .split_once('=')
                    .map(|(_, value)| value)
                    .unwrap_or_default();
                parse_engine(value)?;
            }
            "--profile" => {
                profile = Some(parse_profile(next_value(&raw_args, &mut index, program)?)?)
            }
            value if value.starts_with("--profile=") => {
                profile = Some(parse_profile(
                    value.split_once('=').map(|pair| pair.1).unwrap_or_default(),
                )?)
            }
            "--reference-pack" => {
                pack_path = Some(next_value(&raw_args, &mut index, program)?.to_string())
            }
            value if value.starts_with("--reference-pack=") => {
                pack_path = Some(
                    value
                        .split_once('=')
                        .map(|pair| pair.1)
                        .unwrap_or_default()
                        .to_string(),
                )
            }
            "--manifest" => {
                manifest_path = Some(next_value(&raw_args, &mut index, program)?.to_string())
            }
            value if value.starts_with("--manifest=") => {
                manifest_path = Some(
                    value
                        .split_once('=')
                        .map(|pair| pair.1)
                        .unwrap_or_default()
                        .to_string(),
                )
            }
            "--organism" => {
                organism = Some(parse_organism(next_value(&raw_args, &mut index, program)?)?)
            }
            value if value.starts_with("--organism=") => {
                organism = Some(parse_organism(
                    value.split_once('=').map(|pair| pair.1).unwrap_or_default(),
                )?)
            }
            "--locus" => locus = Some(parse_locus(next_value(&raw_args, &mut index, program)?)?),
            value if value.starts_with("--locus=") => {
                locus = Some(parse_locus(
                    value.split_once('=').map(|pair| pair.1).unwrap_or_default(),
                )?)
            }
            "--record" => emit_record = true,
            value if value.starts_with('-') => return Err(format!("unknown option {value}")),
            value => positional.push(value.to_string()),
        }
        index += 1;
    }

    let verified_values = profile.is_some() || pack_path.is_some() || manifest_path.is_some();
    let references = if verified_values {
        let (Some(profile), Some(pack_path), Some(manifest_path)) =
            (profile, pack_path, manifest_path)
        else {
            return Err(usage(program));
        };
        let scope = match (organism, locus) {
            (None, None) => QueryScopeEvidence::Unspecified,
            (Some(organism), Some(locus)) => QueryScopeEvidence::Known { organism, locus },
            _ => return Err("--organism and --locus must be provided together".to_string()),
        };
        if positional.len() != 1 {
            return Err(usage(program));
        }
        ReferenceArgs::Verified {
            profile,
            pack_path,
            manifest_path,
            scope,
        }
    } else {
        if organism.is_some() || locus.is_some() {
            return Err(
                "scope evidence requires --profile, --reference-pack, and --manifest".to_string(),
            );
        }
        match positional.as_slice() {
            [_query, combined_path] => ReferenceArgs::Combined(combined_path.clone()),
            [_query, v_path, d_path, j_path] => ReferenceArgs::Split {
                v_path: v_path.clone(),
                d_path: d_path.clone(),
                j_path: j_path.clone(),
            },
            _ => return Err(usage(program)),
        }
    };

    Ok(CliArgs {
        query: positional[0].clone(),
        references,
        emit_record: emit_record || verified_values,
    })
}

fn next_value<'a>(args: &'a [String], index: &mut usize, program: &str) -> Result<&'a str, String> {
    *index += 1;
    args.get(*index)
        .map(String::as_str)
        .ok_or_else(|| usage(program))
}

fn usage(program: &str) -> String {
    format!(
        "usage: {program} [--engine trust4-port] [--record] <query-sequence> <combined-vdj.fasta>\n       {program} [--engine trust4-port] [--record] <query-sequence> <v.fasta> <d.fasta> <j.fasta>\n       {program} --profile <human-bcr|mouse-bcr> --reference-pack <pack.fa.gz> --manifest <manifest.json> [--organism <human|mouse> --locus <IGH|IGK|IGL|TRA|TRB|TRD|TRG>] <query-sequence>"
    )
}

fn parse_engine(value: &str) -> Result<AnnotationEngine, String> {
    AnnotationEngine::parse(value).map_err(|error| error.to_string())
}

fn parse_profile(value: &str) -> Result<ProfileId, String> {
    match value {
        "human-bcr" => Ok(ProfileId::HumanBcr),
        "mouse-bcr" => Ok(ProfileId::MouseBcr),
        #[cfg(feature = "repository-test-profile")]
        "repository-test-bcr" => Ok(ProfileId::RepositoryTestBcr),
        _ => Err(format!("unsupported compatibility profile {value}")),
    }
}

fn parse_organism(value: &str) -> Result<Organism, String> {
    match value {
        "human" => Ok(Organism::Human),
        "mouse" => Ok(Organism::Mouse),
        _ => Err(format!("unsupported organism {value}")),
    }
}

fn parse_locus(value: &str) -> Result<ReceptorLocus, String> {
    match value {
        "IGH" => Ok(ReceptorLocus::Igh),
        "IGK" => Ok(ReceptorLocus::Igk),
        "IGL" => Ok(ReceptorLocus::Igl),
        "TRA" => Ok(ReceptorLocus::Tra),
        "TRB" => Ok(ReceptorLocus::Trb),
        "TRD" => Ok(ReceptorLocus::Trd),
        "TRG" => Ok(ReceptorLocus::Trg),
        _ => Err(format!("unsupported receptor locus {value}")),
    }
}
