use serde::Deserialize;

use super::{
    bounded_manifest_json, decode_single_gzip_member, enforce_limit, is_sha256_hex, limit_policy,
    parse_custom_reference, parse_json_value_rejecting_duplicate_keys, sha256_hex,
    verify_integrity, AnnotationRuntime, ByteDigest, Cdr3poError, Cdr3poOperation,
    ProfileSelection, RawReferenceDigest, ReferenceEncoding, ReferencePackManifest,
    RuntimeLimitPolicyId, REFERENCE_MANIFEST_SCHEMA,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    schema: String,
    packs: Vec<Entry>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: String,
    asset: String,
    compressed: ByteDigest,
    raw: RawReferenceDigest,
}

// Only validated integrity metadata survives selection, even for a full package manifest.
pub(crate) struct CustomPack {
    pub(crate) asset: String,
    compressed: ByteDigest,
    raw: RawReferenceDigest,
}

fn malformed() -> Cdr3poError {
    Cdr3poError::reference_manifest_invalid("json", "reference manifest is malformed")
}

impl CustomPack {
    pub(crate) fn from_manifest(bytes: &[u8], pack_id: Option<&str>) -> Result<Self, Cdr3poError> {
        let json = bounded_manifest_json(bytes)?;
        let value = parse_json_value_rejecting_duplicate_keys(json).map_err(|_| malformed())?;
        let full_manifest = value["schema"] == REFERENCE_MANIFEST_SCHEMA;
        // Require JSON objects even where a positional array could decode as a struct.
        let packs = value["packs"].as_array().ok_or_else(malformed)?;
        if packs.is_empty()
            || packs.iter().any(|pack| {
                pack["compressed"].as_object().is_none()
                    || pack["raw"].as_object().is_none()
                    || (full_manifest && pack["compression"].as_object().is_none())
            })
        {
            return Err(malformed());
        }

        if full_manifest {
            let manifest = ReferencePackManifest::from_bounded_json(json)?;
            if manifest
                .packs
                .iter()
                .any(|pack| pack.compression.format != ReferenceEncoding::Gzip)
            {
                return Err(Cdr3poError::reference_manifest_invalid(
                    "packs.compression.format",
                    "custom reference packs require gzip compression",
                ));
            }
            let entries = manifest.packs.into_iter().map(|pack| Entry {
                id: pack.id,
                asset: pack.asset,
                compressed: pack.compressed,
                raw: pack.raw,
            });
            return Self::select(entries, pack_id);
        }

        let mut manifest: Manifest = serde_json::from_value(value).map_err(|_| malformed())?;
        if manifest.schema != "cdr3po.custom-reference-manifest/1" {
            return Err(Cdr3poError::reference_manifest_invalid(
                "schema",
                "reference manifest schema is unsupported",
            ));
        }
        manifest.packs.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        if manifest
            .packs
            .windows(2)
            .any(|pair| pair[0].id == pair[1].id)
        {
            return Err(Cdr3poError::reference_manifest_invalid(
                "packs.id",
                "reference manifest contains duplicate pack identifiers",
            ));
        }
        Self::select(manifest.packs.into_iter(), pack_id)
    }

    fn select(
        entries: impl ExactSizeIterator<Item = Entry>,
        pack_id: Option<&str>,
    ) -> Result<Self, Cdr3poError> {
        let ambiguous = pack_id.is_none() && entries.len() > 1;
        let mut selected = None;
        for entry in entries {
            let counts = [entry.compressed.bytes, entry.raw.bytes, entry.raw.records];
            if entry.id.trim().is_empty()
                || entry.asset.trim().is_empty()
                || counts.iter().any(|&n| n == 0 || u32::try_from(n).is_err())
                || !is_sha256_hex(&entry.compressed.sha256)
                || !is_sha256_hex(&entry.raw.sha256)
            {
                return Err(malformed());
            }
            if pack_id.is_none_or(|id| id == entry.id) {
                selected = Some(Self {
                    asset: entry.asset,
                    compressed: entry.compressed,
                    raw: entry.raw,
                });
            }
        }
        if ambiguous {
            return Err(Cdr3poError::reference_manifest_invalid(
                "packs.id",
                "reference manifest contains multiple packs; select one with --pack-id",
            ));
        }
        selected.ok_or_else(|| {
            Cdr3poError::reference_manifest_invalid(
                "packs.id",
                "reference manifest does not contain the requested --pack-id",
            )
        })
    }
}

impl AnnotationRuntime {
    pub(crate) fn load_custom_pack(bytes: &[u8], pack: &CustomPack) -> Result<Self, Cdr3poError> {
        let limits = RuntimeLimitPolicyId::RuntimeLimitsV2;
        let policy = limit_policy(limits);
        enforce_limit(
            "compressed_reference_bytes",
            bytes.len(),
            policy.compressed_reference_bytes,
            Cdr3poOperation::ReferenceLoad,
        )?;
        verify_integrity(
            "compressed_bytes",
            pack.compressed.bytes.to_string(),
            bytes.len().to_string(),
        )?;
        verify_integrity(
            "compressed_sha256",
            pack.compressed.sha256.clone(),
            sha256_hex(bytes),
        )?;
        let raw = decode_single_gzip_member(bytes, policy.decompressed_reference_bytes)?;
        verify_integrity(
            "raw_bytes",
            pack.raw.bytes.to_string(),
            raw.len().to_string(),
        )?;
        let digest = sha256_hex(&raw);
        verify_integrity("raw_sha256", pack.raw.sha256.clone(), digest.clone())?;
        let loaded = parse_custom_reference(&raw, digest, policy)?;
        verify_integrity(
            "record_count",
            pack.raw.records.to_string(),
            loaded.records.to_string(),
        )?;
        Self::from_loaded_reference(loaded, ProfileSelection::Custom, limits)
    }
}
