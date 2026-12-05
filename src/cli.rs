//! Internal implementation of the native `cdr3po` process adapter.

use std::borrow::Cow;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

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

    fn render_reference(self, typed: bool) -> String {
        if typed {
            match self {
                Self::Limit(error) => render_typed_error(error),
                Self::Io(_) | Self::InvalidLimit => {
                    render_typed_error(Cdr3poError::reference_format_invalid(
                        "io",
                        "reference input could not be read",
                    ))
                }
            }
        } else {
            self.render()
        }
    }

    fn render_reference_pack(self) -> String {
        match self {
            Self::Limit(error) => render_typed_error(error),
            Self::Io(_) | Self::InvalidLimit => {
                render_typed_error(Cdr3poError::reference_format_invalid(
                    "io",
                    "compressed reference pack could not be read",
                ))
            }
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
    Combined(PathBuf),
    Split {
        v_path: PathBuf,
        d_path: PathBuf,
        j_path: PathBuf,
    },
    Verified {
        profile: ProfileId,
        pack_path: PathBuf,
        manifest_path: PathBuf,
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
    let typed_errors =
        matches!(args.references, ReferenceArgs::Verified { .. }) || args.emit_record;
    let (runtime, scope) = match &args.references {
        ReferenceArgs::Combined(path) => {
            let reference = read_file_bounded(
                path,
                runtime_limits_v1().decompressed_reference_bytes,
                0,
                "decompressed_reference_bytes",
                "combined V/D/J/C FASTA",
            )
            .map_err(|error| error.render_reference(typed_errors))?;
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
                .map_err(|error| error.render_reference(typed_errors))?;
            let d = read_split_fasta_bounded(d_path, limit, &mut total, "D FASTA")
                .map_err(|error| error.render_reference(typed_errors))?;
            let j = read_split_fasta_bounded(j_path, limit, &mut total, "J FASTA")
                .map_err(|error| error.render_reference(typed_errors))?;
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
            .map_err(BoundedReadError::render_reference_pack)?;
            let manifest_bytes = read_file_bounded(
                manifest_path,
                runtime_limits_v1().reference_manifest_bytes,
                0,
                "reference_manifest_bytes",
                "reference manifest",
            )
            .map_err(BoundedReadError::render_manifest)?;
            let manifest =
                ReferencePackManifest::from_bytes(&manifest_bytes).map_err(render_typed_error)?;
            let entry = manifest
                .entry_for_profile(*profile)
                .map_err(render_typed_error)?;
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
    path: &Path,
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
        let count = match limited.read(&mut chunk) {
            Ok(count) => count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => {
                return Err(BoundedReadError::Io(format!(
                    "failed to read {label}: {error}"
                )));
            }
        };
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
    path: &Path,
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
    error
        .to_json_checked()
        .unwrap_or_else(|_| error.to_string())
}

fn render_error(error: Cdr3poError, typed: bool) -> String {
    if typed {
        render_typed_error(error)
    } else {
        error.to_string()
    }
}

fn parse_args() -> Result<CliArgs, String> {
    let raw_args = collect_arguments(env::args_os()).map_err(render_typed_error)?;
    parse_args_from(raw_args)
}

fn collect_arguments<I>(arguments: I) -> Result<Vec<OsString>, Cdr3poError>
where
    I: IntoIterator<Item = OsString>,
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

fn parse_args_from(mut raw_args: Vec<OsString>) -> Result<CliArgs, String> {
    let program = raw_args
        .first()
        .map(|arg| arg.to_string_lossy())
        .unwrap_or(Cow::Borrowed("cdr3po"));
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
    let mut end_of_options = false;
    let mut index = 1usize;

    while index < raw_args.len() {
        if end_of_options {
            checked::try_push(
                &mut positional,
                index,
                "cli_positional_arguments",
                Cdr3poOperation::Annotation,
            )
            .map_err(render_typed_error)?;
            index += 1;
            continue;
        }

        let current = raw_args[index].as_os_str();
        if current == OsStr::new("--") {
            end_of_options = true;
            index += 1;
            continue;
        }

        if has_ascii_prefix(current, "--reference-pack=") {
            pack_path = Some((index, "--reference-pack=".len()));
            index += 1;
            continue;
        }
        if has_ascii_prefix(current, "--manifest=") {
            manifest_path = Some((index, "--manifest=".len()));
            index += 1;
            continue;
        }

        if has_ascii_prefix(current, "-") {
            let value = require_utf8_option(current)?;
            match value {
                "--engine" => {
                    let value_index = next_value_index(&raw_args, &mut index, &program)?;
                    parse_engine(require_utf8_option(&raw_args[value_index])?)?;
                }
                value if value.starts_with("--engine=") => {
                    let value = value
                        .split_once('=')
                        .map(|(_, value)| value)
                        .unwrap_or_default();
                    parse_engine(value)?;
                }
                "--profile" => {
                    let value_index = next_value_index(&raw_args, &mut index, &program)?;
                    profile = Some(parse_profile(require_utf8_option(&raw_args[value_index])?)?);
                }
                value if value.starts_with("--profile=") => {
                    profile = Some(parse_profile(
                        value.split_once('=').map(|pair| pair.1).unwrap_or_default(),
                    )?);
                }
                "--reference-pack" => {
                    pack_path = Some((next_value_index(&raw_args, &mut index, &program)?, 0));
                }
                "--manifest" => {
                    manifest_path = Some((next_value_index(&raw_args, &mut index, &program)?, 0));
                }
                "--organism" => {
                    let value_index = next_value_index(&raw_args, &mut index, &program)?;
                    organism = Some(parse_organism(require_utf8_option(
                        &raw_args[value_index],
                    )?)?);
                }
                value if value.starts_with("--organism=") => {
                    organism = Some(parse_organism(
                        value.split_once('=').map(|pair| pair.1).unwrap_or_default(),
                    )?);
                }
                "--locus" => {
                    let value_index = next_value_index(&raw_args, &mut index, &program)?;
                    locus = Some(parse_locus(require_utf8_option(&raw_args[value_index])?)?);
                }
                value if value.starts_with("--locus=") => {
                    locus = Some(parse_locus(
                        value.split_once('=').map(|pair| pair.1).unwrap_or_default(),
                    )?);
                }
                "--record" => emit_record = true,
                _ => return Err(format!("unknown option {value}")),
            }
        } else {
            checked::try_push(
                &mut positional,
                index,
                "cli_positional_arguments",
                Cdr3poOperation::Annotation,
            )
            .map_err(render_typed_error)?;
        }
        index += 1;
    }

    let verified_values = profile.is_some() || pack_path.is_some() || manifest_path.is_some();
    let typed_errors = emit_record || verified_values;
    let references = if verified_values {
        let (Some(profile), Some(pack_path), Some(manifest_path)) =
            (profile, pack_path, manifest_path)
        else {
            return Err(usage(&program));
        };
        let scope = match (organism, locus) {
            (None, None) => QueryScopeEvidence::Unspecified,
            (Some(organism), Some(locus)) => QueryScopeEvidence::Known { organism, locus },
            _ => return Err("--organism and --locus must be provided together".to_string()),
        };
        if positional.len() != 1 {
            return Err(usage(&program));
        }
        ReferenceArgs::Verified {
            profile,
            pack_path: take_path_argument(&mut raw_args, pack_path)?,
            manifest_path: take_path_argument(&mut raw_args, manifest_path)?,
            scope,
        }
    } else {
        if organism.is_some() || locus.is_some() {
            return Err(
                "scope evidence requires --profile, --reference-pack, and --manifest".to_string(),
            );
        }
        match positional.as_slice() {
            [_query, combined_path] => ReferenceArgs::Combined(PathBuf::from(std::mem::take(
                &mut raw_args[*combined_path],
            ))),
            [_query, v_path, d_path, j_path] => ReferenceArgs::Split {
                v_path: PathBuf::from(std::mem::take(&mut raw_args[*v_path])),
                d_path: PathBuf::from(std::mem::take(&mut raw_args[*d_path])),
                j_path: PathBuf::from(std::mem::take(&mut raw_args[*j_path])),
            },
            _ => return Err(usage(&program)),
        }
    };

    let query = std::mem::take(&mut raw_args[positional[0]])
        .into_string()
        .map_err(|_| {
            render_error(
                Cdr3poError::query_invalid("query", "query argument is not valid UTF-8"),
                typed_errors,
            )
        })?;

    Ok(CliArgs {
        query,
        references,
        emit_record: typed_errors,
    })
}

fn next_value_index(args: &[OsString], index: &mut usize, program: &str) -> Result<usize, String> {
    *index += 1;
    args.get(*index)
        .map(|_| *index)
        .ok_or_else(|| usage(program))
}

fn has_ascii_prefix(argument: &OsStr, prefix: &str) -> bool {
    argument.as_encoded_bytes().starts_with(prefix.as_bytes())
}

fn require_utf8_option(argument: &OsStr) -> Result<&str, String> {
    argument.to_str().ok_or_else(|| {
        render_typed_error(Cdr3poError::query_invalid(
            "arguments",
            "CLI option argument is not valid UTF-8",
        ))
    })
}

fn take_path_argument(
    arguments: &mut [OsString],
    location: (usize, usize),
) -> Result<PathBuf, String> {
    let (index, prefix_bytes) = location;
    let argument = std::mem::take(&mut arguments[index]);
    if prefix_bytes == 0 {
        return Ok(PathBuf::from(argument));
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::{OsStrExt, OsStringExt};
        let rest = checked::try_vec_from_slice(
            &argument.as_bytes()[prefix_bytes..],
            "cli_argument_vector",
            Cdr3poOperation::Annotation,
        )
        .map_err(render_typed_error)?;
        Ok(PathBuf::from(OsString::from_vec(rest)))
    }
    #[cfg(not(unix))]
    {
        let rest = checked::try_vec_from_slice(
            &argument.as_encoded_bytes()[prefix_bytes..],
            "cli_argument_vector",
            Cdr3poOperation::Annotation,
        )
        .map_err(render_typed_error)?;
        // SAFETY: `prefix_bytes` is the length of a verified ASCII prefix, so the
        // remaining slice preserves valid `OsStr` encoded bytes.
        Ok(PathBuf::from(unsafe {
            OsString::from_encoded_bytes_unchecked(rest)
        }))
    }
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
        let error = collect_arguments([OsString::from("cdr3po")])
            .expect_err("injected argument-vector allocation must fail");

        assert_eq!(error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
    }

    #[test]
    fn cli_positional_storage_failure_is_typed_without_partial_arguments() {
        let raw_args = vec![
            OsString::from("cdr3po"),
            OsString::from("ATGC"),
            OsString::from("reference.fa"),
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
            &path,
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

    #[test]
    fn cli_supports_double_dash_end_of_options_separator() {
        let parsed = parse_args_from(vec![
            OsString::from("cdr3po"),
            OsString::from("--record"),
            OsString::from("--"),
            OsString::from("-ACGT"),
            OsString::from("-ref.fa"),
        ])
        .expect("arguments after `--` should parse as positional");

        assert_eq!(parsed.query, "-ACGT");
        assert!(parsed.emit_record);
        match parsed.references {
            ReferenceArgs::Combined(path) => assert_eq!(path, PathBuf::from("-ref.fa")),
            other => panic!("expected combined reference path, got {other:?}"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn cli_handles_non_utf8_paths_and_rejects_non_utf8_query_and_flags_cleanly() {
        use std::os::unix::ffi::OsStringExt;

        let non_utf8_path = OsString::from_vec(b"/tmp/ref-\xff.fa".to_vec());
        let parsed = parse_args_from(vec![
            OsString::from("cdr3po"),
            OsString::from("ACGT"),
            non_utf8_path.clone(),
        ])
        .expect("non-UTF-8 file path should be preserved");
        match parsed.references {
            ReferenceArgs::Combined(path) => assert_eq!(path.into_os_string(), non_utf8_path),
            other => panic!("expected combined reference path, got {other:?}"),
        }

        let non_utf8_flag = OsString::from_vec(b"--bad-\xff".to_vec());
        let flag_err = parse_args_from(vec![OsString::from("cdr3po"), non_utf8_flag])
            .expect_err("non-UTF-8 option must fail cleanly");
        let flag_json: serde_json::Value =
            serde_json::from_str(&flag_err).expect("non-UTF-8 option error should be typed JSON");
        assert_eq!(flag_json["code"], "QUERY_INVALID");
        assert_eq!(flag_json["details"]["field"], "arguments");

        let non_utf8_query = OsString::from_vec(b"AC\xffGT".to_vec());
        let query_err = parse_args_from(vec![
            OsString::from("cdr3po"),
            OsString::from("--record"),
            non_utf8_query,
            OsString::from("ref.fa"),
        ])
        .expect_err("non-UTF-8 query must fail cleanly");
        let query_json: serde_json::Value =
            serde_json::from_str(&query_err).expect("non-UTF-8 query error should be typed JSON");
        assert_eq!(query_json["code"], "QUERY_INVALID");
        assert_eq!(query_json["details"]["field"], "query");
    }
}
