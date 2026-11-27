//! Internal implementation of the native `cdr3po` process adapter.

use std::env;
use std::fs::File;
use std::io::Read;

use crate::{
    runtime::checked, runtime_limits_v1, AnnotationEngine, AnnotationRequest, AnnotationRuntime,
    Cdr3poError, Cdr3poOperation, Organism, ProfileId, ProfileSelection, QueryScopeEvidence,
    ReceptorLocus, ReferenceEncoding, ReferenceInput, ReferencePackManifest, RuntimeConfig,
    RuntimeLimitPolicyId,
};

#[derive(Debug)]
enum BoundedReadError {
    Io(String),
    InvalidLimit,
    Limit(Cdr3poError),
}

impl BoundedReadError {
    fn render(self) -> String {
        match self {
            Self::Io(message) => message,
            Self::InvalidLimit => "runtime file-read limit is invalid".to_string(),
            Self::Limit(error) => render_typed_error(error),
        }
    }

    fn render_manifest(self) -> String {
        match self {
            Self::Limit(error) => render_typed_error(error),
            Self::Io(_) | Self::InvalidLimit => {
                render_typed_error(Cdr3poError::reference_manifest_invalid(
                    "io",
                    "reference manifest could not be read",
                ))
            }
        }
    }
}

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
            let reference = read_file_bounded(
                path,
                runtime_limits_v1().decompressed_reference_bytes,
                0,
                "decompressed_reference_bytes",
                "combined V/D/J/C FASTA",
            )
            .map_err(BoundedReadError::render)?;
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
            let limit = runtime_limits_v1().decompressed_reference_bytes;
            let mut total = 0usize;
            let v = read_split_fasta_bounded(v_path, limit, &mut total, "V FASTA")
                .map_err(BoundedReadError::render)?;
            let d = read_split_fasta_bounded(d_path, limit, &mut total, "D FASTA")
                .map_err(BoundedReadError::render)?;
            let j = read_split_fasta_bounded(j_path, limit, &mut total, "J FASTA")
                .map_err(BoundedReadError::render)?;
            (
                AnnotationRuntime::load_strict_split_fastas(&v, &d, &j),
                QueryScopeEvidence::Unspecified,
            )
        }
        ReferenceArgs::Verified {
            profile,
            pack_path,
            manifest_path,
            scope,
        } => {
            let compressed = read_file_bounded(
                pack_path,
                runtime_limits_v1().compressed_reference_bytes,
                0,
                "compressed_reference_bytes",
                "compressed reference pack",
            )
            .map_err(BoundedReadError::render)?;
            let manifest_bytes = read_file_bounded(
                manifest_path,
                runtime_limits_v1().reference_manifest_bytes,
                0,
                "reference_manifest_bytes",
                "reference manifest",
            )
            .map_err(BoundedReadError::render_manifest)?;
            let manifest = ReferencePackManifest::from_bytes(&manifest_bytes)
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
        print!(
            "{}",
            record
                .to_json()
                .map_err(|error| render_error(error, true))?
        );
    } else {
        print!(
            "{}",
            crate::runtime::serialize_annotation_result_checked(record.result())
                .map_err(|error| render_error(error, typed_errors))?
        );
    }

    Ok(())
}

fn read_file_bounded(
    path: &str,
    limit: usize,
    consumed: usize,
    resource: &str,
    label: &str,
) -> Result<Vec<u8>, BoundedReadError> {
    let remaining = limit.checked_sub(consumed).ok_or_else(|| {
        BoundedReadError::Limit(Cdr3poError::resource_limit(
            resource,
            checked::usize_as_u64(consumed),
            checked::usize_as_u64(limit),
        ))
    })?;
    let mut file = File::open(path)
        .map_err(|error| BoundedReadError::Io(format!("failed to read {label}: {error}")))?;
    let sentinel_limit = remaining
        .checked_add(1)
        .ok_or(BoundedReadError::InvalidLimit)?;
    let mut bytes = checked::try_vec_with_capacity(
        remaining.min(8 * 1024),
        resource,
        Cdr3poOperation::ReferenceLoad,
    )
    .map_err(BoundedReadError::Limit)?;
    let mut limited = file.by_ref().take(checked::usize_as_u64(sentinel_limit));
    let mut chunk = [0u8; 8 * 1024];
    loop {
        let count = limited
            .read(&mut chunk)
            .map_err(|error| BoundedReadError::Io(format!("failed to read {label}: {error}")))?;
        if count == 0 {
            break;
        }
        checked::try_extend_from_slice(
            &mut bytes,
            &chunk[..count],
            resource,
            Cdr3poOperation::ReferenceLoad,
        )
        .map_err(BoundedReadError::Limit)?;
    }
    if bytes.len() > remaining {
        let actual = consumed
            .checked_add(bytes.len())
            .map(checked::usize_as_u64)
            .unwrap_or(u64::MAX);
        return Err(BoundedReadError::Limit(Cdr3poError::resource_limit(
            resource,
            actual,
            checked::usize_as_u64(limit),
        )));
    }
    Ok(bytes)
}

fn read_split_fasta_bounded(
    path: &str,
    total_limit: usize,
    total_read: &mut usize,
    label: &str,
) -> Result<Vec<u8>, BoundedReadError> {
    let bytes = read_file_bounded(
        path,
        total_limit,
        *total_read,
        "decompressed_reference_bytes",
        label,
    )?;
    *total_read = total_read.checked_add(bytes.len()).ok_or_else(|| {
        BoundedReadError::Limit(Cdr3poError::resource_limit(
            "decompressed_reference_bytes",
            u64::MAX,
            checked::usize_as_u64(total_limit),
        ))
    })?;
    Ok(bytes)
}

fn render_typed_error(error: Cdr3poError) -> String {
    error.to_json().unwrap_or_else(|_| error.to_string())
}

fn render_error(error: Cdr3poError, typed: bool) -> String {
    if typed {
        error.to_json().unwrap_or_else(|_| error.to_string())
    } else {
        error.to_string()
    }
}

fn parse_args() -> Result<CliArgs, String> {
    let raw_args = collect_arguments(env::args()).map_err(render_typed_error)?;
    parse_args_from(raw_args)
}

fn collect_arguments<I>(arguments: I) -> Result<Vec<String>, Cdr3poError>
where
    I: IntoIterator<Item = String>,
{
    let arguments = arguments.into_iter();
    let mut collected = checked::try_vec_with_capacity(
        arguments.size_hint().0,
        "cli_argument_vector",
        Cdr3poOperation::Annotation,
    )?;
    for argument in arguments {
        checked::try_push(
            &mut collected,
            argument,
            "cli_argument_vector",
            Cdr3poOperation::Annotation,
        )?;
    }
    Ok(collected)
}

fn parse_args_from(mut raw_args: Vec<String>) -> Result<CliArgs, String> {
    let program = raw_args.first().map(String::as_str).unwrap_or("cdr3po");
    let mut positional = checked::try_vec_with_capacity(
        raw_args.len().min(4),
        "cli_positional_arguments",
        Cdr3poOperation::Annotation,
    )
    .map_err(render_typed_error)?;
    let mut profile = None;
    let mut pack_path = None::<(usize, usize)>;
    let mut manifest_path = None::<(usize, usize)>;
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
                let value_index = next_value_index(&raw_args, &mut index, program)?;
                profile = Some(parse_profile(&raw_args[value_index])?)
            }
            value if value.starts_with("--profile=") => {
                profile = Some(parse_profile(
                    value.split_once('=').map(|pair| pair.1).unwrap_or_default(),
                )?)
            }
            "--reference-pack" => {
                pack_path = Some((next_value_index(&raw_args, &mut index, program)?, 0))
            }
            value if value.starts_with("--reference-pack=") => {
                pack_path = Some((index, "--reference-pack=".len()))
            }
            "--manifest" => {
                manifest_path = Some((next_value_index(&raw_args, &mut index, program)?, 0))
            }
            value if value.starts_with("--manifest=") => {
                manifest_path = Some((index, "--manifest=".len()))
            }
            "--organism" => {
                let value_index = next_value_index(&raw_args, &mut index, program)?;
                organism = Some(parse_organism(&raw_args[value_index])?)
            }
            value if value.starts_with("--organism=") => {
                organism = Some(parse_organism(
                    value.split_once('=').map(|pair| pair.1).unwrap_or_default(),
                )?)
            }
            "--locus" => {
                let value_index = next_value_index(&raw_args, &mut index, program)?;
                locus = Some(parse_locus(&raw_args[value_index])?)
            }
            value if value.starts_with("--locus=") => {
                locus = Some(parse_locus(
                    value.split_once('=').map(|pair| pair.1).unwrap_or_default(),
                )?)
            }
            "--record" => emit_record = true,
            value if value.starts_with('-') => return Err(format!("unknown option {value}")),
            _ => checked::try_push(
                &mut positional,
                index,
                "cli_positional_arguments",
                Cdr3poOperation::Annotation,
            )
            .map_err(render_typed_error)?,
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
            pack_path: take_argument(&mut raw_args, pack_path),
            manifest_path: take_argument(&mut raw_args, manifest_path),
            scope,
        }
    } else {
        if organism.is_some() || locus.is_some() {
            return Err(
                "scope evidence requires --profile, --reference-pack, and --manifest".to_string(),
            );
        }
        match positional.as_slice() {
            [_query, combined_path] => {
                ReferenceArgs::Combined(std::mem::take(&mut raw_args[*combined_path]))
            }
            [_query, v_path, d_path, j_path] => ReferenceArgs::Split {
                v_path: std::mem::take(&mut raw_args[*v_path]),
                d_path: std::mem::take(&mut raw_args[*d_path]),
                j_path: std::mem::take(&mut raw_args[*j_path]),
            },
            _ => return Err(usage(program)),
        }
    };

    Ok(CliArgs {
        query: std::mem::take(&mut raw_args[positional[0]]),
        references,
        emit_record: emit_record || verified_values,
    })
}

fn next_value_index(args: &[String], index: &mut usize, program: &str) -> Result<usize, String> {
    *index += 1;
    args.get(*index)
        .map(|_| *index)
        .ok_or_else(|| usage(program))
}

fn take_argument(arguments: &mut [String], location: (usize, usize)) -> String {
    let (index, prefix_bytes) = location;
    let mut argument = std::mem::take(&mut arguments[index]);
    if prefix_bytes > 0 {
        argument.drain(..prefix_bytes);
    }
    argument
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Cdr3poErrorCode;

    #[test]
    fn cli_argument_collection_failure_is_typed_without_partial_arguments() {
        let _failure = checked::inject_allocation_failure("cli_argument_vector", 1);
        let error = collect_arguments(["cdr3po".to_string()])
            .expect_err("injected argument-vector allocation must fail");

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
    }

    #[test]
    fn cli_positional_storage_failure_is_typed_without_partial_arguments() {
        let raw_args = vec![
            "cdr3po".to_string(),
            "ATGC".to_string(),
            "reference.fa".to_string(),
        ];
        let _failure = checked::inject_allocation_failure("cli_positional_arguments", 1);
        let error = parse_args_from(raw_args)
            .expect_err("injected positional-argument allocation must fail");
        let envelope: serde_json::Value =
            serde_json::from_str(&error).expect("allocation failure should be typed JSON");

        assert_eq!(envelope["code"], "RESOURCE_LIMIT_EXCEEDED");
        assert_eq!(envelope["operation"], "annotation.annotate");
        assert_eq!(envelope["details"]["resource"], "cli_positional_arguments");
    }

    #[test]
    fn cli_reader_growth_failure_is_typed_without_returning_partial_bytes() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("trust4_port_toy.fa");
        let _failure = checked::inject_allocation_failure("decompressed_reference_bytes", 2);

        let error = read_file_bounded(
            path.to_str().expect("UTF-8 path"),
            512,
            0,
            "decompressed_reference_bytes",
            "combined V/D/J/C FASTA",
        )
        .expect_err("injected reader growth allocation must fail");

        let BoundedReadError::Limit(error) = error else {
            panic!("allocation failure should retain the typed limit error");
        };
        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::ReferenceLoad);
    }
}
