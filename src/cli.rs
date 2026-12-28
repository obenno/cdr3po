//! Internal implementation of the native `cdr3po` process adapter.

use std::borrow::Cow;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use crate::{
    compatibility_profile,
    runtime::{checked, CustomPack},
    runtime_limits_v2, AnnotationRequest, AnnotationRuntime, Cdr3poError, Cdr3poOperation,
    ProfileId, ProfileSelection, ReferenceEncoding, ReferenceInput, ReferencePackManifest,
    RuntimeConfig, RuntimeLimitPolicyId,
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
    CustomDirectory {
        directory: PathBuf,
        pack_id: Option<String>,
    },
    Split {
        v_path: PathBuf,
        d_path: PathBuf,
        j_path: PathBuf,
    },
    Verified {
        profile: ProfileId,
        files: Option<ProfileFiles>,
    },
}

#[derive(Debug)]
struct ProfileFiles {
    pack: PathBuf,
    manifest: PathBuf,
}

#[derive(Debug)]
enum ProfileSource {
    Files(ProfileFiles),
    #[cfg(cdr3po_embedded_references)]
    Embedded {
        pack: &'static [u8],
        manifest: &'static [u8],
    },
}

#[cfg(cdr3po_embedded_references)]
fn embedded_profile(profile: ProfileId) -> Option<(&'static [u8], &'static [u8])> {
    static EMBEDDED_MANIFEST: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/manifest.json"));
    static EMBEDDED_HUMAN_BCR: &[u8] =
        include_bytes!(concat!(env!("OUT_DIR"), "/human-bcr@1.fa.gz"));
    static EMBEDDED_MOUSE_BCR: &[u8] =
        include_bytes!(concat!(env!("OUT_DIR"), "/mouse-bcr@1.fa.gz"));
    match profile {
        ProfileId::HumanBcr => Some((EMBEDDED_HUMAN_BCR, EMBEDDED_MANIFEST)),
        ProfileId::MouseBcr => Some((EMBEDDED_MOUSE_BCR, EMBEDDED_MANIFEST)),
        #[cfg(feature = "repository-test-profile")]
        ProfileId::RepositoryTestBcr => None,
    }
}

impl ProfileFiles {
    fn in_directory(profile: ProfileId, directory: PathBuf) -> Result<Self, Cdr3poError> {
        // Use the compiled profile's filename. The runtime validates the manifest
        // against this same identity before it accepts any pack bytes.
        let asset = Path::new(compatibility_profile(profile).reference_pack.asset);
        let name = asset.file_name().ok_or_else(|| {
            Cdr3poError::reference_manifest_invalid("asset", "profile has no pack file name")
        })?;
        let pack = directory.join(name);
        let manifest = directory.join("manifest.json");
        if !manifest.is_file() {
            return Err(Cdr3poError::reference_manifest_invalid(
                "io",
                "cannot find manifest.json; set CDR3PO_REFERENCES_DIR to the installed references directory",
            ));
        }
        if !pack.is_file() {
            return Err(Cdr3poError::reference_format_invalid(
                "io",
                "profile pack is missing; install it beside manifest.json or set CDR3PO_REFERENCES_DIR",
            ));
        }
        Ok(Self { pack, manifest })
    }
}

impl ProfileSource {
    fn discover(profile: ProfileId) -> Result<Self, Cdr3poError> {
        if let Some(path) = env::var_os("CDR3PO_REFERENCES_DIR") {
            if path.is_empty() {
                return Err(Cdr3poError::reference_manifest_invalid(
                    "io",
                    "CDR3PO_REFERENCES_DIR must name a directory",
                ));
            }
            return ProfileFiles::in_directory(profile, PathBuf::from(path)).map(Self::Files);
        }
        let executable = env::current_exe().map_err(|_| {
            Cdr3poError::reference_manifest_invalid(
                "io",
                "cannot locate executable; set CDR3PO_REFERENCES_DIR",
            )
        })?;
        let executable = executable.canonicalize().unwrap_or(executable);
        let adjacent = executable.with_file_name("references");
        // An incomplete or unreadable installation must not silently select a
        // different manifest. Only absence permits using embedded or project packs.
        match adjacent.join("manifest.json").symlink_metadata() {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                #[cfg(cdr3po_embedded_references)]
                if let Some((pack, manifest)) = embedded_profile(profile) {
                    return Ok(Self::Embedded { pack, manifest });
                }
                ProfileFiles::in_directory(
                    profile,
                    PathBuf::from("node_modules/@axonflux/cdr3po-wasm/references"),
                )
                .map(Self::Files)
            }
            _ => ProfileFiles::in_directory(profile, adjacent).map(Self::Files),
        }
    }

    fn load_bytes(self) -> Result<(Cow<'static, [u8]>, Cow<'static, [u8]>), String> {
        match self {
            Self::Files(files) => Ok((
                Cow::Owned(read_pack(&files.pack)?),
                Cow::Owned(read_manifest(&files.manifest)?),
            )),
            #[cfg(cdr3po_embedded_references)]
            Self::Embedded { pack, manifest } => Ok((Cow::Borrowed(pack), Cow::Borrowed(manifest))),
        }
    }
}

#[derive(Debug)]
struct CliArgs {
    query: String,
    references: ReferenceArgs,
    emit_record: bool,
}

pub(crate) fn run_from_env() -> Result<(), String> {
    let raw_args = collect_arguments(env::args_os()).map_err(render_typed_error)?;
    if let [program, option] = raw_args.as_slice() {
        if option == "--help" || option == "-h" {
            println!("{}", usage(&program.to_string_lossy()));
            return Ok(());
        }
        if option == "--version" || option == "-V" {
            println!("cdr3po {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
    }
    let args = parse_args_from(raw_args)?;
    let runtime = load_reference(args.references, args.emit_record)?;
    let record = runtime
        .annotate(AnnotationRequest {
            sequence: &args.query,
        })
        .map_err(|error| render_error(error, args.emit_record))?;

    let output = if args.emit_record {
        record.to_json()
    } else {
        crate::runtime::serialize_annotation_result_checked(record.result())
    };
    print!(
        "{}",
        output.map_err(|error| render_error(error, args.emit_record))?
    );
    Ok(())
}

fn load_reference(
    references: ReferenceArgs,
    typed_errors: bool,
) -> Result<AnnotationRuntime, String> {
    let runtime = match references {
        ReferenceArgs::Combined(path) => {
            let reference = read_file_bounded(
                &path,
                runtime_limits_v2().decompressed_reference_bytes,
                0,
                "decompressed_reference_bytes",
                "combined V/D/J/C FASTA",
            )
            .map_err(|error| error.render_reference(typed_errors))?;
            AnnotationRuntime::load(RuntimeConfig {
                reference: ReferenceInput::custom(&reference, ReferenceEncoding::Fasta),
                profile: ProfileSelection::Custom,
                limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
            })
        }
        ReferenceArgs::Split {
            v_path,
            d_path,
            j_path,
        } => {
            let limit = runtime_limits_v2().decompressed_reference_bytes;
            let mut total = 0usize;
            let v = read_split_fasta_bounded(&v_path, limit, &mut total, "V FASTA")
                .map_err(|error| error.render_reference(typed_errors))?;
            let d = read_split_fasta_bounded(&d_path, limit, &mut total, "D FASTA")
                .map_err(|error| error.render_reference(typed_errors))?;
            let j = read_split_fasta_bounded(&j_path, limit, &mut total, "J FASTA")
                .map_err(|error| error.render_reference(typed_errors))?;
            AnnotationRuntime::load_strict_split_fastas(&v, &d, &j)
        }
        ReferenceArgs::CustomDirectory { directory, pack_id } => {
            let manifest = directory.join("manifest.json");
            if !is_regular_file(&manifest) {
                return Err(render_typed_error(Cdr3poError::reference_manifest_invalid(
                    "io",
                    "--references-dir requires a regular manifest.json file",
                )));
            }
            let pack = CustomPack::from_manifest(&read_manifest(&manifest)?, pack_id.as_deref())
                .map_err(render_typed_error)?;
            let path = custom_asset_path(&directory, &pack.asset).map_err(render_typed_error)?;
            let compressed = read_pack(&path)?;
            AnnotationRuntime::load_custom_pack(&compressed, &pack)
        }
        ReferenceArgs::Verified { profile, files } => {
            let source = match files {
                Some(files) => ProfileSource::Files(files),
                None => ProfileSource::discover(profile).map_err(render_typed_error)?,
            };
            let (compressed, manifest_bytes) = source.load_bytes()?;
            let manifest =
                ReferencePackManifest::from_bytes(&manifest_bytes).map_err(render_typed_error)?;
            let entry = manifest
                .entry_for_profile(profile)
                .map_err(render_typed_error)?;
            AnnotationRuntime::load(RuntimeConfig {
                reference: ReferenceInput::verified_pack(&compressed, entry),
                profile: ProfileSelection::BuiltIn(profile),
                limits: RuntimeLimitPolicyId::RuntimeLimitsV2,
            })
        }
    };
    runtime.map_err(|error| render_error(error, typed_errors))
}

fn is_regular_file(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|meta| meta.is_file())
}

fn custom_asset_path(directory: &Path, asset: &str) -> Result<PathBuf, Cdr3poError> {
    // Package manifests use a package-relative `references/` prefix. Both
    // supported spellings name a single file beside the selected manifest.
    let name = asset.strip_prefix("references/").unwrap_or(asset);
    if matches!(name, "" | "." | "..") || name.contains(['/', '\\', ':', '\0']) {
        return Err(Cdr3poError::reference_manifest_invalid(
            "asset",
            "reference asset must be a file name in the references directory",
        ));
    }
    let path = directory.join(name);
    if !is_regular_file(&path) {
        return Err(Cdr3poError::reference_format_invalid(
            "io",
            "custom reference pack must be a regular file beside manifest.json",
        ));
    }
    Ok(path)
}

fn read_manifest(path: &Path) -> Result<Vec<u8>, String> {
    read_file_bounded(
        path,
        runtime_limits_v2().reference_manifest_bytes,
        0,
        "reference_manifest_bytes",
        "reference manifest",
    )
    .map_err(BoundedReadError::render_manifest)
}

fn read_pack(path: &Path) -> Result<Vec<u8>, String> {
    read_file_bounded(
        path,
        runtime_limits_v2().compressed_reference_bytes,
        0,
        "compressed_reference_bytes",
        "compressed reference pack",
    )
    .map_err(BoundedReadError::render_reference_pack)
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
    // Decide the error format even when parsing fails before the record flag.
    let typed_errors = raw_args
        .iter()
        .skip(1)
        .take_while(|arg| *arg != "--")
        .any(|arg| {
            let name = arg.as_encoded_bytes().split(|&byte| byte == b'=').next();
            arg == "--record"
                || matches!(
                    name,
                    Some(
                        b"--profile"
                            | b"--reference-pack"
                            | b"--manifest"
                            | b"--reference"
                            | b"--references-dir"
                            | b"--pack-id"
                    )
                )
        });
    let invalid = |message: &str| {
        if typed_errors {
            render_typed_error(Cdr3poError::annotation_invalid("arguments", message))
        } else {
            message.to_owned()
        }
    };
    let program = raw_args
        .first()
        .map(|arg| arg.to_string_lossy())
        .unwrap_or(Cow::Borrowed("cdr3po"));
    let usage_error = || {
        if typed_errors {
            invalid("missing or incompatible CLI arguments")
        } else {
            usage(&program)
        }
    };
    let next_value_index = |index: &mut usize| {
        *index += 1;
        raw_args
            .get(*index)
            .filter(|value| !value.is_empty() && !has_ascii_prefix(value, "--"))
            .map(|_| *index)
            .ok_or_else(|| {
                invalid("option requires a value; use --name=value for a path starting with --")
            })
    };
    let mut positional = checked::try_vec_with_capacity(
        raw_args.len().min(4),
        "cli_positional_arguments",
        Cdr3poOperation::Annotation,
    )
    .map_err(render_typed_error)?;
    let mut profile = None;
    let mut reference = None;
    let mut directory = None;
    let mut pack_id = None;
    let mut pack_path = None::<(usize, usize)>;
    let mut manifest_path = None::<(usize, usize)>;
    let mut record_seen = false;
    let mut end_of_options = false;
    let mut index = 1usize;

    while index < raw_args.len() {
        let current = raw_args[index].as_os_str();
        if end_of_options || !has_ascii_prefix(current, "-") {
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

        if current == OsStr::new("--") {
            end_of_options = true;
            index += 1;
            continue;
        }

        // Match path options before UTF-8 conversion, including --name=PATH.
        let bytes = current.as_encoded_bytes();
        let name = bytes.split(|&b| b == b'=').next().unwrap_or_default();
        let path_slot = match name {
            b"--reference" => Some(&mut reference),
            b"--references-dir" => Some(&mut directory),
            b"--reference-pack" => Some(&mut pack_path),
            b"--manifest" => Some(&mut manifest_path),
            _ => None,
        };
        if let Some(slot) = path_slot {
            if slot.is_some() {
                return Err(invalid("reference path option supplied more than once"));
            }
            *slot = Some(if name.len() == bytes.len() {
                (next_value_index(&mut index)?, 0)
            } else if name.len() + 1 == bytes.len() {
                return Err(invalid("reference path cannot be empty"));
            } else {
                (index, name.len() + 1)
            });
            index += 1;
            continue;
        }

        let option = require_utf8_option(current)?;
        let (name, inline) = option
            .split_once('=')
            .map_or((option, None), |(name, value)| (name, Some(value)));
        let mut value = || match inline {
            Some("") => Err(invalid("option value cannot be empty")),
            Some(value) => Ok(value),
            None => require_utf8_option(&raw_args[next_value_index(&mut index)?]),
        };
        match name {
            "--profile" if profile.is_none() => {
                profile = Some(parse_profile(value()?).map_err(invalid)?)
            }
            "--pack-id" if pack_id.is_none() => {
                pack_id = Some(
                    checked::try_string_from_str(
                        value()?,
                        "cli_argument_vector",
                        Cdr3poOperation::Annotation,
                    )
                    .map_err(render_typed_error)?,
                );
            }
            "--record" if inline.is_some() => return Err(invalid("--record takes no value")),
            "--record" if !record_seen => record_seen = true,
            "--profile" | "--record" | "--pack-id" => {
                return Err(invalid(&format!("{name} supplied more than once")));
            }
            _ if typed_errors => return Err(invalid("unknown CLI option")),
            _ => return Err(format!("unknown option {option}")),
        }
        index += 1;
    }

    if directory.is_none() && pack_id.is_some() {
        return Err(invalid("--pack-id requires --references-dir"));
    }
    if (pack_path.is_some() || manifest_path.is_some()) && profile.is_none() {
        return Err(invalid("--reference-pack and --manifest require --profile"));
    }
    let references = match (profile, reference, directory) {
        (None, None, None) => match positional.as_slice() {
            [_query, combined_path] => ReferenceArgs::Combined(PathBuf::from(std::mem::take(
                &mut raw_args[*combined_path],
            ))),
            [_query, v_path, d_path, j_path] => ReferenceArgs::Split {
                v_path: PathBuf::from(std::mem::take(&mut raw_args[*v_path])),
                d_path: PathBuf::from(std::mem::take(&mut raw_args[*d_path])),
                j_path: PathBuf::from(std::mem::take(&mut raw_args[*j_path])),
            },
            _ => return Err(usage_error()),
        },
        (Some(profile), None, None) => {
            let files = match (pack_path, manifest_path) {
                (None, None) => None,
                (Some(pack), Some(manifest)) => Some(ProfileFiles {
                    pack: take_path_argument(&mut raw_args, pack)?,
                    manifest: take_path_argument(&mut raw_args, manifest)?,
                }),
                _ => {
                    return Err(invalid(
                        "supply --reference-pack and --manifest together or omit both",
                    ))
                }
            };
            ReferenceArgs::Verified { profile, files }
        }
        (None, Some(path), None) => {
            ReferenceArgs::Combined(take_path_argument(&mut raw_args, path)?)
        }
        (None, None, Some(path)) => ReferenceArgs::CustomDirectory {
            directory: take_path_argument(&mut raw_args, path)?,
            pack_id,
        },
        _ => {
            return Err(invalid(
                "choose only one of --profile, --reference or --references-dir",
            ))
        }
    };
    if (profile.is_some() || reference.is_some() || directory.is_some()) && positional.len() != 1 {
        return Err(invalid(
            "a named reference requires exactly one query argument",
        ));
    }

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
    #[cfg(cdr3po_embedded_references)]
    let profile_note = "Profiles: human-bcr and mouse-bcr are embedded in this binary. Set
CDR3PO_REFERENCES_DIR or place manifest.json and packs in references/ beside
the executable to override. No automatic downloads.";
    #[cfg(not(cdr3po_embedded_references))]
    let profile_note =
        "Profiles: set CDR3PO_REFERENCES_DIR or install manifest.json and the pack in
references/ beside the executable or node_modules/@axonflux/cdr3po-wasm/references/
in the working directory. The first manifest wins. No automatic downloads.";
    format!(
        "usage: {program} --profile <human-bcr|mouse-bcr> [options] QUERY
       {program} --reference FILE.fa QUERY
       {program} --references-dir DIR [--pack-id ID] QUERY
       {program} [--record] QUERY COMBINED.fa
       {program} [--record] QUERY V.fa D.fa J.fa

{profile_note}
  --reference-pack FILE.fa.gz --manifest FILE   Override both installed paths

Custom references: use --reference for plain FASTA or --references-dir for
manifest.json and gzip files. Supply --pack-id for multiple custom packs.
Named references emit a full JSON record. Custom references have no profile.
  --record               Include provenance with positional FASTA inputs
  --                     End options before QUERY
  -h, --help             Show usage
  -V, --version          Show version"
    )
}

fn parse_profile(value: &str) -> Result<ProfileId, &'static str> {
    match value {
        "human-bcr" => Ok(ProfileId::HumanBcr),
        "mouse-bcr" => Ok(ProfileId::MouseBcr),
        #[cfg(feature = "repository-test-profile")]
        "repository-test-bcr" => Ok(ProfileId::RepositoryTestBcr),
        _ => Err("unsupported compatibility profile"),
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
