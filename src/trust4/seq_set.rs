//! Rust port of selected TRUST4 `SeqSet.hpp` helpers used by annotation.

use super::align_algo::{
    get_align_stats, global_alignment, global_alignment_one_end, local_alignment,
    locate_partial_suf_pref_exact_match, locate_partial_suf_suf_exact_match, Edit,
    SCORE_MATCH_LOCAL,
};
use std::cmp::Ordering;
use std::collections::HashMap;

use crate::runtime::checked;
use crate::{Cdr3poError, Cdr3poOperation};

pub const GAP_N: usize = 7;
pub const TRUST4_REPEAT_LIMIT: usize = 10_000;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Pair {
    pub a: usize,
    pub b: usize,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct IndexHit {
    pub idx: usize,
    pub offset: usize,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Hit {
    pub index_hit: IndexHit,
    pub read_offset: usize,
    pub strand: i8,
    pub repeats: usize,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OverlapDiscoveryConfig {
    pub kmer_length: usize,
    pub hit_len_required: usize,
    pub radius: usize,
    pub is_long_seq_set: bool,
    pub novel_seq_similarity: f64,
    pub ref_seq_similarity: f64,
    pub repeat_similarity: f64,
}

impl Default for OverlapDiscoveryConfig {
    fn default() -> Self {
        Self {
            kmer_length: 7,
            hit_len_required: 17,
            radius: 10,
            is_long_seq_set: false,
            novel_seq_similarity: 0.9,
            ref_seq_similarity: 0.75,
            repeat_similarity: 0.95,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReadType {
    SequencingRead,
    SequenceSet,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GeneType {
    V = 0,
    D = 1,
    J = 2,
    C = 3,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ContigInterval {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CdrInfo {
    pub start: Option<usize>,
    pub end: Option<usize>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SeqWrapper {
    pub name: String,
    pub consensus: Vec<u8>,
    pub is_ref: bool,
    pub info: [CdrInfo; 3],
    pub explicit_gene_type: Option<GeneType>,
}

impl SeqWrapper {
    pub fn gene_type(&self) -> Option<GeneType> {
        self.explicit_gene_type
            .or_else(|| get_gene_type(&self.name))
    }

    pub fn is_explicit_non_imgt(&self) -> bool {
        self.explicit_gene_type.is_some() && !has_imgt_chain_prefix(&self.name)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmerIndex {
    kmer_length: usize,
    entries: HashMap<u64, Vec<IndexHit>>,
}

impl KmerIndex {
    pub fn from_seqs(seqs: &[SeqWrapper], kmer_length: usize) -> Result<Self, Cdr3poError> {
        let mut index = Self {
            kmer_length,
            entries: HashMap::new(),
        };

        let possible_kmers = seqs.iter().try_fold(0usize, |total, seq| {
            let sequence_kmers = if kmer_length == 0 {
                0
            } else {
                seq.consensus.len().saturating_sub(kmer_length - 1)
            };
            checked::checked_add(
                total,
                sequence_kmers,
                "reference_index_entries",
                Cdr3poOperation::ReferenceLoad,
            )
        })?;
        let reserve_capacity = match kmer_length.checked_mul(2) {
            Some(bits) if bits < usize::BITS as usize => possible_kmers.min(1usize << bits),
            _ => possible_kmers,
        };
        checked::try_hash_map_reserve(
            &mut index.entries,
            reserve_capacity,
            "reference_index_bytes",
            Cdr3poOperation::ReferenceLoad,
        )?;

        for (seq_idx, seq) in seqs.iter().enumerate() {
            index.build_index_from_read(&seq.consensus, seq_idx, 0)?;
        }

        Ok(index)
    }

    /// TRUST4 `KmerIndex::BuildIndexFromRead` for annotation reference indexing.
    pub fn build_index_from_read(
        &mut self,
        read: &[u8],
        seq_idx: usize,
        shift: usize,
    ) -> Result<(), Cdr3poError> {
        if read.len() < self.kmer_length || self.kmer_length == 0 {
            return Ok(());
        }

        let mut kmer_code = KmerCode::new(self.kmer_length);
        let mut prev_kmer_code = KmerCode::new(self.kmer_length);

        for base in read.iter().take(self.kmer_length - 1) {
            kmer_code.append(*base);
        }

        for (i, base) in read.iter().enumerate().skip(self.kmer_length - 1) {
            kmer_code.append(*base);
            // TRUST4 4032f90 KmerIndex.hpp `BuildIndexFromRead` checks `i == kmerLength`
            // (unlike `SeqSet::GetHitsFromRead`, which checks `i == kmerLength - 1`);
            // preserve that exact indexing condition for upstream parity.
            if kmer_code.is_valid()
                && (i == self.kmer_length || !kmer_code.is_equal(&prev_kmer_code))
            {
                let offset = checked::checked_add(
                    i + 1 - self.kmer_length,
                    shift,
                    "reference_index_coordinate",
                    Cdr3poOperation::ReferenceLoad,
                )?;
                checked::try_hash_map_entry_vec_push(
                    &mut self.entries,
                    kmer_code.code(),
                    IndexHit {
                        idx: seq_idx,
                        offset,
                    },
                    "reference_index_bytes",
                    Cdr3poOperation::ReferenceLoad,
                )?;
            }
            prev_kmer_code = kmer_code;
        }
        Ok(())
    }

    fn search(&self, kmer_code: KmerCode) -> &[IndexHit] {
        if !kmer_code.is_valid() {
            return &[];
        }

        self.entries
            .get(&kmer_code.code())
            .map(Vec::as_slice)
            .unwrap_or(&[])
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct KmerCode {
    kmer_length: usize,
    invalid_pos: Option<usize>,
    code: u64,
    mask: u64,
}

impl KmerCode {
    fn new(kmer_length: usize) -> Self {
        let mask = if kmer_length < 32 {
            (1_u64 << (2 * kmer_length)) - 1
        } else {
            u64::MAX
        };

        Self {
            kmer_length,
            invalid_pos: None,
            code: 0,
            mask,
        }
    }

    fn code(self) -> u64 {
        self.code
    }

    fn is_valid(self) -> bool {
        self.invalid_pos.is_none()
    }

    fn append(&mut self, base: u8) {
        if let Some(invalid_pos) = self.invalid_pos.as_mut() {
            *invalid_pos += 1;
        }

        self.code = ((self.code << 2) & self.mask) | u64::from(nuc_to_kmer_code(base));

        if base == b'N' {
            self.invalid_pos = Some(0);
        }

        if self
            .invalid_pos
            .is_some_and(|invalid_pos| invalid_pos >= self.kmer_length)
        {
            self.invalid_pos = None;
        }
    }

    fn is_equal(&self, other: &Self) -> bool {
        self.code == other.code
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Overlap {
    pub seq_idx: Option<usize>,
    pub strand: i8,
    pub read_start: usize,
    pub read_end: usize,
    pub seq_start: usize,
    pub seq_end: usize,
    pub match_count: i32,
    pub similarity: f64,
    pub indel_count: i32,
    pub info_from_hits: i32,
    pub hit_coords: Vec<Pair>,
}

fn clone_overlap(overlap: &Overlap, resource: &str) -> Result<Overlap, Cdr3poError> {
    Ok(Overlap {
        seq_idx: overlap.seq_idx,
        strand: overlap.strand,
        read_start: overlap.read_start,
        read_end: overlap.read_end,
        seq_start: overlap.seq_start,
        seq_end: overlap.seq_end,
        match_count: overlap.match_count,
        similarity: overlap.similarity,
        indel_count: overlap.indel_count,
        info_from_hits: overlap.info_from_hits,
        hit_coords: checked::try_vec_from_slice(
            &overlap.hit_coords,
            resource,
            Cdr3poOperation::Annotation,
        )?,
    })
}

fn clone_overlap_vec(overlaps: &[Overlap], resource: &str) -> Result<Vec<Overlap>, Cdr3poError> {
    let mut copy =
        checked::try_vec_with_capacity(overlaps.len(), resource, Cdr3poOperation::Annotation)?;
    for overlap in overlaps {
        checked::try_push(
            &mut copy,
            clone_overlap(overlap, resource)?,
            resource,
            Cdr3poOperation::Annotation,
        )?;
    }
    Ok(copy)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Cdr3SearchWindow {
    pub candidate_start: isize,
    pub candidate_end: isize,
    pub bound_start: isize,
    pub bound_end: isize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Cdr3StartLocation {
    pub position: Option<usize>,
    pub strong: bool,
    pub extend_start: Option<isize>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Cdr3EndLocation {
    pub position: Option<usize>,
    pub strong: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cdr3ScoredRegion {
    pub cdr3: Overlap,
    pub score: f64,
    pub left_anchor_count: usize,
    pub right_anchor_count: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cdr3EndpointReconciliation {
    pub start_location: Cdr3StartLocation,
    pub end_location: Cdr3EndLocation,
    pub remove_start: bool,
    pub remove_end: bool,
    pub force_partial: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cdr3AnchorRescueResult {
    pub start_location: Cdr3StartLocation,
    pub end_location: Cdr3EndLocation,
    pub remove_start: bool,
    pub remove_end: bool,
    pub force_partial: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AnnotateReadInitialOverlaps {
    pub gene_overlaps: [Overlap; 4],
    pub all_overlaps: Vec<Overlap>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AnnotateReadResult {
    pub success: bool,
    pub contigs: Vec<ContigInterval>,
    pub contig_overlaps: Vec<Vec<Overlap>>,
    pub filtered_overlaps: Vec<Overlap>,
    pub all_overlaps: Vec<Overlap>,
    pub gene_overlaps: [Overlap; 4],
    pub cdr: [Overlap; 3],
    pub secondary_gene_overlaps: Vec<Overlap>,
}

impl Default for Overlap {
    fn default() -> Self {
        Self::unassigned()
    }
}

impl Overlap {
    pub fn unassigned() -> Self {
        Self {
            seq_idx: None,
            strand: 1,
            read_start: 0,
            read_end: 0,
            seq_start: 0,
            seq_end: 0,
            match_count: -1,
            similarity: 0.0,
            indel_count: 0,
            info_from_hits: 0,
            hit_coords: Vec::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Triple {
    a: usize,
    b: usize,
    c: isize,
    repeats: usize,
}

/// TRUST4 `SeqSet::GetGeneType`.
pub fn get_gene_type(name: &str) -> Option<GeneType> {
    let bytes = name.as_bytes();
    if bytes.starts_with(b"No") {
        return None;
    }

    match *bytes.get(3)? {
        b'V' => Some(GeneType::V),
        b'D' if bytes.get(4).is_some_and(u8::is_ascii_digit) => Some(GeneType::D),
        b'D' => Some(GeneType::C),
        b'J' => Some(GeneType::J),
        b'L' if get_chain_type(name) == 2 => None,
        _ => Some(GeneType::C),
    }
}

/// TRUST4 `SeqSet::GetChainType`.
pub fn get_chain_type(name: &str) -> i32 {
    let bytes = name.as_bytes();

    if bytes.first() == Some(&b'I') {
        match bytes.get(2) {
            Some(b'H') => 0,
            Some(b'K') => 1,
            Some(b'L') => 2,
            _ => 8,
        }
    } else if bytes.first() == Some(&b'T') {
        match bytes.get(2) {
            Some(b'A') => 3,
            Some(b'B') => 4,
            Some(b'G') => 5,
            Some(b'D') => 6,
            _ => 8,
        }
    } else {
        8
    }
}

/// Returns `true` when `name` starts with an explicit 3-byte IMGT receptor chain prefix.
pub fn has_imgt_chain_prefix(name: &str) -> bool {
    matches!(
        name.as_bytes().get(0..3),
        Some(b"IGH" | b"IGK" | b"IGL" | b"TRA" | b"TRB" | b"TRD" | b"TRG")
    )
}

/// TRUST4 `v1.1.10` (`4032f90`) `SeqSet.hpp::IsSameGeneAllele`.
///
/// Upstream compares bytes only until either operand reaches `'*'` or end-of-string
/// (`for (i = 0; name[i] && name2[i] && name[i] != '*' && name2[i] != '*'; ++i)`),
/// returning `true` when one name's pre-`'*'` prefix terminates before the other's
/// (for example `"IGHV1-2*01"` vs `"IGHV1-20*01"` or `"IGHV1-2"` vs `"IGHV1-20*01"`).
/// This prefix-termination behavior is intentionally preserved verbatim for TRUST4 parity.
pub fn is_same_gene_allele(left: &str, right: &str) -> bool {
    for (left_base, right_base) in left.bytes().zip(right.bytes()) {
        if left_base == b'*' || right_base == b'*' {
            break;
        }
        if left_base != right_base {
            return false;
        }
    }

    true
}

/// TRUST4 `SeqSet::IsSameChainType`.
pub fn is_same_chain_type(left: &str, right: &str) -> bool {
    left.as_bytes()
        .get(0..3)
        .zip(right.as_bytes().get(0..3))
        .is_some_and(|(left_prefix, right_prefix)| left_prefix == right_prefix)
}

fn seqs_share_chain_or_explicit_non_imgt(left: &SeqWrapper, right: &SeqWrapper) -> bool {
    left.is_explicit_non_imgt()
        || right.is_explicit_non_imgt()
        || is_same_chain_type(&left.name, &right.name)
}

/// TRUST4 `SeqSet::GetContigIntervals`.
pub fn get_contig_intervals(read: &[u8]) -> Result<Vec<ContigInterval>, Cdr3poError> {
    let mut contigs = checked::try_vec_with_capacity(
        read.len(),
        "annotation_contig_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let gap_n = annotation_coordinate(GAP_N)?;
    let mut i = 0usize;

    // TRUST4 4032f90 SeqSet.hpp:5297-5329 parity: keep the exact `j = i + 1` window scan
    // (including `read[i] == b'N'` behavior) to match upstream contig splitting verbatim.
    while i < read.len() {
        let mut n_count = 0isize;
        let mut j = i + 1;

        while j < read.len() {
            if j >= i + GAP_N && read[j - GAP_N] == b'N' {
                n_count -= 1;
            }
            if read[j] == b'N' {
                n_count += 1;
            }
            if n_count >= gap_n {
                break;
            }
            j += 1;
        }

        checked::try_push(
            &mut contigs,
            ContigInterval {
                start: i,
                end: if j < read.len() { j - GAP_N } else { j - 1 },
            },
            "annotation_contig_bytes",
            Cdr3poOperation::Annotation,
        )?;

        if j >= read.len() {
            break;
        }
        i = j + 1;
    }

    Ok(contigs)
}

/// TRUST4 `SeqSet::GetContigIdx`.
pub fn get_contig_idx(position: usize, contigs: &[ContigInterval]) -> usize {
    contigs
        .iter()
        .position(|contig| contig.start <= position && position <= contig.end)
        .unwrap_or(0)
}

/// TRUST4 `SeqSet::SortHits` for the non-bucket path.
pub fn sort_hits(hits: &mut [Hit]) {
    hits.sort_by(|left, right| {
        left.strand
            .cmp(&right.strand)
            .then_with(|| left.index_hit.idx.cmp(&right.index_hit.idx))
            .then_with(|| left.read_offset.cmp(&right.read_offset))
            .then_with(|| left.index_hit.offset.cmp(&right.index_hit.offset))
    });
}

/// TRUST4 `SeqSet::GetHitsFromRead` for annotation references.
pub fn get_hits_from_read(
    read: &[u8],
    strand: i8,
    allow_total_skip: bool,
    seqs: &[SeqWrapper],
    index: &KmerIndex,
    config: OverlapDiscoveryConfig,
    use_filter: Option<&[bool]>,
) -> Result<Vec<Hit>, Cdr3poError> {
    let mut hits = checked::try_vec_with_capacity(
        read.len(),
        "overlap_hit_bytes",
        Cdr3poOperation::Annotation,
    )?;
    if read.len() < config.kmer_length || config.kmer_length == 0 {
        return Ok(hits);
    }

    let mut prev_kmer_code = KmerCode::new(config.kmer_length);
    if strand != -1 {
        append_hits_for_strand(
            read,
            1,
            allow_total_skip,
            seqs,
            index,
            config,
            use_filter,
            &mut prev_kmer_code,
            &mut hits,
        )?;
    }

    let reverse_complemented_read = reverse_complement_bytes(read)?;
    if strand != 1 {
        append_hits_for_strand(
            &reverse_complemented_read,
            -1,
            allow_total_skip,
            seqs,
            index,
            config,
            use_filter,
            &mut prev_kmer_code,
            &mut hits,
        )?;
    }

    Ok(hits)
}

/// TRUST4 `SeqSet::GetOverlapsFromRead`, split at the overlap-discovery boundary.
pub fn get_overlaps_from_read(
    read: &[u8],
    strand: i8,
    read_type: ReadType,
    skip_repeats: bool,
    seqs: &[SeqWrapper],
    index: &KmerIndex,
    config: OverlapDiscoveryConfig,
    use_filter: Option<&[bool]>,
) -> Result<Vec<Overlap>, Cdr3poError> {
    if read.len() < config.kmer_length || config.kmer_length == 0 {
        return Ok(Vec::new());
    }

    let mut hits = Vec::new();
    let mut overlaps = Vec::new();

    if skip_repeats && use_filter.is_none() {
        hits = get_hits_from_read(read, strand, true, seqs, index, config, use_filter)?;
        sort_hits(&mut hits);
        overlaps = get_overlaps_from_hits(&hits, config.hit_len_required, 0, false, seqs, config)?;

        if overlaps.is_empty() {
            hits.clear();
        }
    }

    if overlaps.is_empty() {
        hits = get_hits_from_read(read, strand, false, seqs, index, config, use_filter)?;
        sort_hits(&mut hits);
        let filter_hits = if read_type == ReadType::SequencingRead {
            1
        } else {
            0
        };
        overlaps = get_overlaps_from_hits(
            &hits,
            config.hit_len_required,
            filter_hits,
            read_type == ReadType::SequenceSet,
            seqs,
            config,
        )?;
    }

    if overlaps.is_empty() {
        overlaps = get_vj_overlaps_from_hits(&hits, seqs, config)?;
        if overlaps.is_empty() {
            return Ok(overlaps);
        }
    }

    overlaps.sort_by(compare_overlaps);
    retain_trust4_strand(&mut overlaps, read_type);
    compute_overlap_similarity(read, &mut overlaps, seqs, config)?;
    overlaps.retain(|overlap| {
        let Some(seq_idx) = overlap.seq_idx else {
            return false;
        };
        let Some(seq) = seqs.get(seq_idx) else {
            return false;
        };
        if seq.is_ref {
            overlap.similarity >= config.ref_seq_similarity
        } else {
            overlap.similarity >= config.novel_seq_similarity
        }
    });
    Ok(overlaps)
}

/// TRUST4 `SeqSet::AnnotateRead` per-contig overlap collection.
pub fn get_annotate_read_contig_overlaps(
    read: &[u8],
    detail_level: usize,
    seqs: &[SeqWrapper],
    index: &KmerIndex,
    config: OverlapDiscoveryConfig,
) -> Result<(Vec<ContigInterval>, Vec<Vec<Overlap>>), Cdr3poError> {
    let contigs = get_contig_intervals(read)?;
    let read_type = if detail_level == 0 {
        ReadType::SequencingRead
    } else {
        ReadType::SequenceSet
    };

    let mut contig_overlaps = checked::try_vec_with_capacity(
        contigs.len(),
        "annotation_contig_overlap_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for contig in &contigs {
        let mut overlaps = get_overlaps_from_read(
            &read[contig.start..=contig.end],
            0,
            read_type,
            false,
            seqs,
            index,
            config,
            None,
        )?;
        for overlap in &mut overlaps {
            overlap.read_start = checked::checked_add(
                overlap.read_start,
                contig.start,
                "overlap_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            overlap.read_end = checked::checked_add(
                overlap.read_end,
                contig.start,
                "overlap_coordinate",
                Cdr3poOperation::Annotation,
            )?;
        }
        overlaps.sort_by(compare_overlaps);
        checked::try_push(
            &mut contig_overlaps,
            overlaps,
            "annotation_contig_overlap_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    Ok((contigs, contig_overlaps))
}

/// TRUST4 `SeqSet::AnnotateRead` cross-contig same-reference overlap extension.
pub fn extend_annotate_read_contig_overlaps(
    contig_overlaps: &[Vec<Overlap>],
    contigs: &[ContigInterval],
    seq_count: usize,
    detail_level: usize,
) -> Result<Vec<Vec<Overlap>>, Cdr3poError> {
    let mut extended_overlaps = checked::try_vec_with_capacity(
        contig_overlaps.len(),
        "annotation_contig_overlap_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for overlaps in contig_overlaps {
        checked::try_push(
            &mut extended_overlaps,
            clone_overlap_vec(overlaps, "annotation_overlap_bytes")?,
            "annotation_contig_overlap_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    if detail_level < 1 {
        return Ok(extended_overlaps);
    }

    for k in 0..contigs.len() {
        let mut seq_used = checked::try_vec_filled(
            seq_count,
            None,
            "annotation_sequence_selection_bytes",
            Cdr3poOperation::Annotation,
        )?;
        let overlap_count = contig_overlaps.get(k).map(Vec::len).unwrap_or(0);
        // TRUST4 4032f90 SeqSet.hpp:6089 parity: `extendedTimes` is intentionally scoped per
        // contig `k` rather than reset per overlap `i`.
        let mut extended_times = 0usize;

        for i in 0..overlap_count {
            let Some(seq_idx) = extended_overlaps[k][i].seq_idx else {
                continue;
            };
            if seq_idx >= seq_count
                || seq_used[seq_idx].is_some()
                || extended_overlaps[k][i].similarity < 0.95
            {
                continue;
            }

            let mut effective_len = overlap_read_seq_len(&extended_overlaps[k][i]);

            for j in (0..k).rev() {
                let mut extended = false;
                for candidate in &contig_overlaps[j] {
                    if candidate.seq_idx == Some(seq_idx)
                        && candidate.read_start <= extended_overlaps[k][i].read_end
                        && candidate.seq_start <= extended_overlaps[k][i].seq_start
                        && candidate.seq_start <= extended_overlaps[k][i].seq_end
                        && candidate.seq_end
                            < checked::checked_add(
                                extended_overlaps[k][i].seq_start,
                                31,
                                "overlap_coordinate",
                                Cdr3poOperation::Annotation,
                            )?
                        && extended_overlaps[k][i].read_start
                            <= checked::checked_add(
                                contigs[j + 1].start,
                                10,
                                "overlap_coordinate",
                                Cdr3poOperation::Annotation,
                            )?
                        && candidate.read_end.saturating_add(10) >= contigs[j].end
                        && candidate.similarity >= 0.95
                    {
                        extended_overlaps[k][i].read_start = candidate.read_start;
                        extended_overlaps[k][i].seq_start = candidate.seq_start;
                        extended_overlaps[k][i].match_count = checked::checked_i32_add(
                            extended_overlaps[k][i].match_count,
                            candidate.match_count,
                            "overlap_match_score",
                            Cdr3poOperation::Annotation,
                        )?;
                        effective_len = checked::checked_add(
                            effective_len,
                            overlap_read_seq_len(candidate),
                            "overlap_length",
                            Cdr3poOperation::Annotation,
                        )?;
                        extended = true;
                        extended_times = checked::checked_add(
                            extended_times,
                            1,
                            "overlap_extension_count",
                            Cdr3poOperation::Annotation,
                        )?;
                        break;
                    }
                }

                if !extended {
                    break;
                }
            }

            for j in k + 1..contigs.len() {
                let mut extended = false;
                for candidate in &contig_overlaps[j] {
                    if candidate.seq_idx == Some(seq_idx)
                        && candidate.read_end >= extended_overlaps[k][i].read_start
                        && candidate.seq_end >= extended_overlaps[k][i].seq_end
                        && candidate.seq_end >= extended_overlaps[k][i].seq_start
                        && candidate.seq_start.saturating_add(31) > extended_overlaps[k][i].seq_end
                        && extended_overlaps[k][i].read_end.saturating_add(10) >= contigs[j - 1].end
                        && candidate.read_start
                            <= checked::checked_add(
                                contigs[j].start,
                                10,
                                "overlap_coordinate",
                                Cdr3poOperation::Annotation,
                            )?
                        && candidate.similarity >= 0.95
                    {
                        extended_overlaps[k][i].read_end = candidate.read_end;
                        extended_overlaps[k][i].seq_end = candidate.seq_end;
                        extended_overlaps[k][i].match_count = checked::checked_i32_add(
                            extended_overlaps[k][i].match_count,
                            candidate.match_count,
                            "overlap_match_score",
                            Cdr3poOperation::Annotation,
                        )?;
                        effective_len = checked::checked_add(
                            effective_len,
                            overlap_read_seq_len(candidate),
                            "overlap_length",
                            Cdr3poOperation::Annotation,
                        )?;
                        extended = true;
                        extended_times = checked::checked_add(
                            extended_times,
                            1,
                            "overlap_extension_count",
                            Cdr3poOperation::Annotation,
                        )?;
                        break;
                    }
                }

                if !extended {
                    break;
                }
            }

            if effective_len > 0 {
                extended_overlaps[k][i].similarity =
                    (extended_overlaps[k][i].match_count.max(0) as f64 / effective_len as f64)
                        .min(1.0);
            }
            if extended_times > 0 {
                seq_used[seq_idx] = Some(i);
            }
        }
    }

    Ok(extended_overlaps)
}

/// TRUST4 `SeqSet::AnnotateRead` preliminary non-D gene overlap filtering.
pub fn filter_annotate_read_gene_overlaps(
    contig_overlaps: &[Vec<Overlap>],
    seqs: &[SeqWrapper],
    detail_level: usize,
    hit_len_required: usize,
) -> Result<Vec<Overlap>, Cdr3poError> {
    let overlap_count = contig_overlaps.iter().try_fold(0usize, |total, overlaps| {
        checked::checked_add(
            total,
            overlaps.len(),
            "annotation_overlap_count",
            Cdr3poOperation::Annotation,
        )
    })?;
    let mut overlaps = checked::try_vec_with_capacity(
        overlap_count,
        "annotation_overlap_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for contig in contig_overlaps {
        for overlap in contig {
            checked::try_push(
                &mut overlaps,
                clone_overlap(overlap, "annotation_overlap_bytes")?,
                "annotation_overlap_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    }
    overlaps.sort_by(compare_overlaps);

    let mut seq_used = checked::try_vec_filled(
        seqs.len(),
        None,
        "annotation_sequence_selection_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut gene_similarity = [0.8_f64; 4];

    if detail_level >= 1 {
        let mut gene_used: [Option<usize>; 4] = [None; 4];
        let mut gene_compared = [false; 4];

        for (overlap_index, overlap) in overlaps.iter().enumerate() {
            let Some(gene_type) = overlap_gene_type(overlap, seqs) else {
                continue;
            };
            let gene_index = gene_type as usize;
            if gene_compared[gene_index] {
                continue;
            }

            if gene_used[gene_index].is_none() {
                gene_used[gene_index] = Some(overlap_index);
            } else if overlap.similarity >= gene_similarity[gene_index] {
                let used_index = gene_used[gene_index].expect("gene was just checked as used");
                let threshold_adjust = checked::usize_to_i32_scaled(
                    hit_len_required,
                    4,
                    "overlap_match_score",
                    Cdr3poOperation::Annotation,
                )?;
                if overlaps[used_index].similarity < gene_similarity[gene_index]
                    && overlap.match_count
                        <= overlaps[used_index]
                            .match_count
                            .checked_sub(threshold_adjust)
                            .ok_or_else(|| {
                                Cdr3poError::resource_limit_for_operation(
                                    "overlap_match_score",
                                    u64::MAX,
                                    u64::MAX,
                                    Cdr3poOperation::Annotation,
                                )
                            })?
                {
                    gene_similarity[gene_index] = overlaps[used_index].similarity;
                }
                gene_compared[gene_index] = true;
            }
        }
    }

    let mut filtered = checked::try_vec_with_capacity(
        overlaps.len(),
        "annotation_overlap_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for overlap in overlaps {
        let Some(seq_idx) = overlap.seq_idx else {
            continue;
        };
        if seq_idx >= seqs.len() {
            continue;
        }
        let Some(gene_type) = seqs[seq_idx].gene_type() else {
            continue;
        };
        if gene_type == GeneType::D {
            continue;
        }

        let gene_index = gene_type as usize;
        if seq_used[seq_idx].is_none() && overlap.similarity >= gene_similarity[gene_index] {
            seq_used[seq_idx] = Some(filtered.len());
            checked::try_push(
                &mut filtered,
                overlap,
                "annotation_overlap_bytes",
                Cdr3poOperation::Annotation,
            )?;
        } else if let Some(baseline_index) = seq_used[seq_idx] {
            if gene_type == GeneType::J
                && overlap.match_count == filtered[baseline_index].match_count
                && overlap.similarity == filtered[baseline_index].similarity
            {
                if let Some(c_index) = filtered
                    .iter()
                    .position(|candidate| overlap_gene_type(candidate, seqs) == Some(GeneType::C))
                {
                    let c_read_start = filtered[c_index].read_start;
                    if overlap.read_end <= c_read_start + 3
                        && (filtered[baseline_index].read_end > c_read_start + 3
                            || overlap.read_end.abs_diff(c_read_start)
                                < filtered[baseline_index].read_end.abs_diff(c_read_start))
                    {
                        filtered[baseline_index] = overlap;
                    }
                }
            }
        }
    }

    Ok(filtered)
}

/// TRUST4 `SeqSet::AnnotateRead` initial `geneOverlap` and `allOverlaps` selection.
pub fn select_annotate_read_initial_overlaps(
    overlaps: &[Overlap],
    seqs: &[SeqWrapper],
    read_len: usize,
    detail_level: usize,
    kmer_length: usize,
) -> Result<AnnotateReadInitialOverlaps, Cdr3poError> {
    let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
    let mut all_overlaps = checked::try_vec_with_capacity(
        overlaps.len(),
        "annotation_overlap_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut b_or_t = None;
    let mut chain = None;

    for overlap in overlaps {
        let Some(seq_idx) = overlap.seq_idx else {
            continue;
        };
        let Some(seq) = seqs.get(seq_idx) else {
            continue;
        };
        let name = seq.name.as_bytes();
        if !seq.is_explicit_non_imgt() {
            if b_or_t.is_some_and(|cell_type| name.first() != Some(&cell_type)) {
                continue;
            }
            b_or_t = name.first().copied();

            if chain.is_some_and(|selected_chain| {
                !matches!(
                    name.get(2),
                    Some(chain_base)
                        if *chain_base == selected_chain
                            || (*chain_base == b'D' && selected_chain == b'A')
                            || (*chain_base == b'A' && selected_chain == b'D')
                )
            }) {
                continue;
            }
            chain = name.get(2).copied();
        }

        let Some(gene_type) = seq.gene_type() else {
            continue;
        };
        let gene_index = gene_type as usize;

        if gene_overlaps[gene_index].seq_idx.is_none() {
            gene_overlaps[gene_index] = clone_overlap(overlap, "annotation_overlap_bytes")?;
        }

        if is_better_gene_match(overlap, &gene_overlaps[gene_index], seqs, kmer_length, 0.95)?
            || (gene_overlaps[gene_index].seq_idx.is_some()
                && overlap.similarity - 0.1 > gene_overlaps[gene_index].similarity)
        {
            checked::try_push(
                &mut all_overlaps,
                clone_overlap(overlap, "annotation_overlap_bytes")?,
                "annotation_overlap_bytes",
                Cdr3poOperation::Annotation,
            )?;
        } else if gene_overlaps[gene_index].seq_idx.is_some()
            && (overlap.read_end < gene_overlaps[gene_index].read_start
                || overlap.read_start > gene_overlaps[gene_index].read_end)
            && is_better_gene_match(overlap, &gene_overlaps[gene_index], seqs, kmer_length, 0.9)?
        {
            checked::try_push(
                &mut all_overlaps,
                clone_overlap(overlap, "annotation_overlap_bytes")?,
                "annotation_overlap_bytes",
                Cdr3poOperation::Annotation,
            )?;
        } else if gene_overlaps[gene_index].seq_idx.is_some()
            && overlap.info_from_hits < gene_overlaps[gene_index].info_from_hits
        {
            checked::try_push(
                &mut all_overlaps,
                clone_overlap(overlap, "annotation_overlap_bytes")?,
                "annotation_overlap_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    }

    filter_annotate_read_random_constant_overlap(
        &mut gene_overlaps,
        &mut all_overlaps,
        seqs,
        read_len,
        detail_level,
    )?;

    if detail_level >= 1 {
        filter_annotate_read_inconsistent_gene_overlaps(
            &mut gene_overlaps,
            &mut all_overlaps,
            seqs,
        );
    }

    Ok(AnnotateReadInitialOverlaps {
        gene_overlaps,
        all_overlaps,
    })
}

/// TRUST4 `SeqSet::AnnotateRead` gap marking before one-end overlap extension.
pub fn mark_annotate_read_contig_gaps(
    read: &[u8],
    contigs: &[ContigInterval],
) -> Result<Vec<u8>, Cdr3poError> {
    let mut marked_read =
        checked::try_vec_from_slice(read, "annotation_read_bytes", Cdr3poOperation::Annotation)?;
    for contig_pair in contigs.windows(2) {
        let left = contig_pair[0];
        let right = contig_pair[1];
        for base in marked_read.iter_mut().take(right.start).skip(left.end + 1) {
            *base = b'M';
        }
    }
    Ok(marked_read)
}

/// TRUST4 `SeqSet::AnnotateRead` one-end extension and gap-boundary exact-match repair.
pub fn extend_annotate_read_all_overlaps(
    read: &[u8],
    contigs: &[ContigInterval],
    all_overlaps: &[Overlap],
    seqs: &[SeqWrapper],
    detail_level: usize,
    config: OverlapDiscoveryConfig,
) -> Result<Vec<Overlap>, Cdr3poError> {
    if detail_level < 1 {
        return clone_overlap_vec(all_overlaps, "annotation_overlap_bytes");
    }

    let marked_read = mark_annotate_read_contig_gaps(read, contigs)?;
    let mut extended_overlaps = clone_overlap_vec(all_overlaps, "annotation_overlap_bytes")?;

    for overlap in &mut extended_overlaps {
        let Some(seq_idx) = overlap.seq_idx else {
            continue;
        };
        let Some(seq) = seqs.get(seq_idx) else {
            continue;
        };
        let Some(gene_type) = seq.gene_type() else {
            continue;
        };

        extend_annotate_read_overlap_right(&marked_read, seq, gene_type, overlap, config.radius)?;
        force_annotate_read_overlap_right(&marked_read, seq, gene_type, overlap);
        extend_annotate_read_overlap_left(&marked_read, seq, gene_type, overlap, config.radius)?;
        force_annotate_read_overlap_left(&marked_read, seq, gene_type, overlap);
        update_overlap_similarity_from_match_count(overlap);
    }

    if detail_level >= 2 {
        improve_annotate_read_gap_boundary_overlaps(
            &marked_read,
            contigs,
            &mut extended_overlaps,
            seqs,
            8,
        )?;
    }

    extended_overlaps.sort_by(compare_overlaps);
    Ok(extended_overlaps)
}

/// TRUST4 `SeqSet::AnnotateRead` final non-D gene selection after overlap extension.
pub fn select_annotate_read_gene_overlaps(
    all_overlaps: &[Overlap],
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    kmer_length: usize,
) -> Result<[Overlap; 4], Cdr3poError> {
    let mut sorted_overlaps = clone_overlap_vec(all_overlaps, "annotation_overlap_bytes")?;
    sorted_overlaps.sort_by(compare_overlaps);

    let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
    for overlap in &sorted_overlaps {
        let Some(gene_type) = overlap_gene_type(overlap, seqs) else {
            continue;
        };
        if is_better_gene_match(
            overlap,
            &gene_overlaps[gene_type as usize],
            seqs,
            kmer_length,
            1.0,
        )? {
            gene_overlaps[gene_type as usize] = clone_overlap(overlap, "annotation_overlap_bytes")?;
        }
    }

    correct_annotate_read_v_coordinate(
        &sorted_overlaps,
        seqs,
        contigs,
        kmer_length,
        &mut gene_overlaps,
    )?;
    Ok(gene_overlaps)
}

/// TRUST4 `SeqSet::AnnotateRead` CDR1/CDR2 interval projection through the V alignment.
pub fn infer_annotate_read_cdr1_cdr2(
    read: &[u8],
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    detail_level: usize,
) -> Result<[Overlap; 2], Cdr3poError> {
    let mut cdrs: [Overlap; 2] = std::array::from_fn(|_| Overlap::unassigned());
    if detail_level < 2 {
        return Ok(cdrs);
    }

    let vgene = &gene_overlaps[GeneType::V as usize];
    let Some(v_seq_idx) = vgene.seq_idx else {
        return Ok(cdrs);
    };
    if gene_overlaps[GeneType::J as usize]
        .seq_idx
        .is_some_and(|_| vgene.read_start >= gene_overlaps[GeneType::J as usize].read_start)
    {
        return Ok(cdrs);
    }

    let Some(v_seq) = seqs.get(v_seq_idx) else {
        return Ok(cdrs);
    };
    if vgene.read_end >= read.len()
        || vgene.read_start > vgene.read_end
        || vgene.seq_end >= v_seq.consensus.len()
        || vgene.seq_start > vgene.seq_end
    {
        return Ok(cdrs);
    }

    let alignment = global_alignment(
        &v_seq.consensus[vgene.seq_start..=vgene.seq_end],
        &read[vgene.read_start..=vgene.read_end],
    )?;

    for cdr_idx in 0..=1 {
        let Some(seq_range_start) = v_seq.info[cdr_idx].start else {
            continue;
        };
        let Some(seq_range_end) = v_seq.info[cdr_idx].end else {
            continue;
        };
        if !(vgene.seq_start <= seq_range_start && vgene.seq_end >= seq_range_end) {
            continue;
        }

        if let Some(cdr) = project_v_reference_interval_to_read(
            vgene,
            v_seq_idx,
            seq_range_start,
            seq_range_end,
            &alignment.edits,
        )? {
            cdrs[cdr_idx] = cdr;
        }
    }

    Ok(cdrs)
}

/// TRUST4 `SeqSet::AnnotateRead` secondary non-D gene overlap reporting.
pub fn collect_annotate_read_secondary_gene_overlaps(
    all_overlaps: &[Overlap],
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    kmer_length: usize,
) -> Result<Vec<Overlap>, Cdr3poError> {
    let capacity = checked::checked_mul(
        3,
        2,
        "annotation_secondary_overlap_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut secondary_gene_overlaps = checked::try_vec_with_capacity(
        capacity,
        "annotation_secondary_overlap_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for gene_index in 0..=3 {
        if gene_index == GeneType::D as usize {
            continue;
        }
        let primary = &gene_overlaps[gene_index];
        let Some(primary_seq_idx) = primary.seq_idx else {
            continue;
        };
        let Some(primary_seq) = seqs.get(primary_seq_idx) else {
            continue;
        };

        let mut used_seq_indices: Vec<usize> = checked::try_vec_with_capacity(
            2,
            "annotation_secondary_overlap_bytes",
            Cdr3poOperation::Annotation,
        )?;
        let mut report_count = 0usize;
        for overlap in all_overlaps {
            let Some(seq_idx) = overlap.seq_idx else {
                continue;
            };
            let Some(seq) = seqs.get(seq_idx) else {
                continue;
            };
            if overlap_gene_type(overlap, seqs).map(|gene_type| gene_type as usize)
                != Some(gene_index)
            {
                continue;
            }
            if seq_idx == primary_seq_idx
                || !is_better_gene_match(overlap, primary, seqs, kmer_length, 0.95)?
                || is_same_gene_allele(&primary_seq.name, &seq.name)
            {
                continue;
            }
            if used_seq_indices
                .iter()
                .any(|used_seq_idx| is_same_gene_allele(&seqs[*used_seq_idx].name, &seq.name))
            {
                continue;
            }

            checked::try_push(
                &mut secondary_gene_overlaps,
                clone_overlap(overlap, "annotation_secondary_overlap_bytes")?,
                "annotation_secondary_overlap_bytes",
                Cdr3poOperation::Annotation,
            )?;
            checked::try_push(
                &mut used_seq_indices,
                seq_idx,
                "annotation_secondary_overlap_bytes",
                Cdr3poOperation::Annotation,
            )?;
            report_count += 1;
            if report_count >= 2 {
                break;
            }
        }
    }

    Ok(secondary_gene_overlaps)
}

/// TRUST4 `Annotator.cpp::AnnotationTieBreak` batch-level abundance tie-break.
pub fn annotation_tie_break(
    annotations: &mut [AnnotateReadResult],
    sequence_weights: &[f64],
    seqs: &[SeqWrapper],
) -> Result<(), Cdr3poError> {
    let mut abundance = checked::try_vec_filled(
        seqs.len(),
        0.0,
        "diagnostic_batch_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for (annotation, sequence_weight) in annotations.iter().zip(sequence_weights.iter()) {
        for gene_overlap in &annotation.gene_overlaps {
            if let Some(seq_idx) = gene_overlap.seq_idx {
                if let Some(gene_abundance) = abundance.get_mut(seq_idx) {
                    *gene_abundance += sequence_weight;
                }
            }
        }
    }

    for annotation in annotations {
        for gene_index in 0..=3 {
            let Some(mut primary_seq_idx) = annotation.gene_overlaps[gene_index].seq_idx else {
                continue;
            };

            for secondary_index in 0..annotation.secondary_gene_overlaps.len() {
                let secondary = &annotation.secondary_gene_overlaps[secondary_index];
                if overlap_gene_type(secondary, seqs).map(|gene_type| gene_type as usize)
                    != Some(gene_index)
                {
                    continue;
                }

                let Some(secondary_seq_idx) = secondary.seq_idx else {
                    continue;
                };
                if secondary.read_end.saturating_sub(secondary.read_start)
                    == annotation.gene_overlaps[gene_index]
                        .read_end
                        .saturating_sub(annotation.gene_overlaps[gene_index].read_start)
                    && secondary.similarity == annotation.gene_overlaps[gene_index].similarity
                    && abundance.get(secondary_seq_idx).copied().unwrap_or(0.0)
                        > abundance.get(primary_seq_idx).copied().unwrap_or(0.0)
                {
                    std::mem::swap(
                        &mut annotation.gene_overlaps[gene_index],
                        &mut annotation.secondary_gene_overlaps[secondary_index],
                    );
                    primary_seq_idx = annotation.gene_overlaps[gene_index]
                        .seq_idx
                        .expect("swapped overlap remains assigned");
                }
            }
        }
    }

    Ok(())
}

/// TRUST4 `SeqSet::AnnotateRead` orchestration used by the active `trust4-port` path.
pub fn annotate_read(
    read: &[u8],
    detail_level: usize,
    seqs: &[SeqWrapper],
    index: &KmerIndex,
    config: OverlapDiscoveryConfig,
) -> Result<AnnotateReadResult, Cdr3poError> {
    let mut result = AnnotateReadResult {
        success: false,
        contigs: Vec::new(),
        contig_overlaps: Vec::new(),
        filtered_overlaps: Vec::new(),
        all_overlaps: Vec::new(),
        gene_overlaps: std::array::from_fn(|_| Overlap::unassigned()),
        cdr: std::array::from_fn(|_| Overlap::unassigned()),
        secondary_gene_overlaps: Vec::new(),
    };

    let (contigs, contig_overlaps) =
        get_annotate_read_contig_overlaps(read, detail_level, seqs, index, config)?;
    let contig_overlaps =
        extend_annotate_read_contig_overlaps(&contig_overlaps, &contigs, seqs.len(), detail_level)?;
    let filtered_overlaps = filter_annotate_read_gene_overlaps(
        &contig_overlaps,
        seqs,
        detail_level,
        config.hit_len_required,
    )?;

    result.contigs = contigs;
    result.contig_overlaps = contig_overlaps;
    result.filtered_overlaps = clone_overlap_vec(&filtered_overlaps, "annotation_overlap_bytes")?;

    if filtered_overlaps.is_empty() {
        return Ok(result);
    }

    let initial = select_annotate_read_initial_overlaps(
        &filtered_overlaps,
        seqs,
        read.len(),
        detail_level,
        config.kmer_length,
    )?;
    let mut all_overlaps = extend_annotate_read_all_overlaps(
        read,
        &result.contigs,
        &initial.all_overlaps,
        seqs,
        detail_level,
        config,
    )?;
    let mut gene_overlaps = if detail_level >= 1 {
        select_annotate_read_gene_overlaps(
            &all_overlaps,
            seqs,
            &result.contigs,
            config.kmer_length,
        )?
    } else {
        initial.gene_overlaps
    };

    let marked_read = if detail_level >= 1 {
        mark_annotate_read_contig_gaps(read, &result.contigs)?
    } else {
        checked::try_vec_from_slice(read, "annotation_read_bytes", Cdr3poOperation::Annotation)?
    };

    let mut cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::unassigned());
    if detail_level >= 2 {
        let cdr1_cdr2 =
            infer_annotate_read_cdr1_cdr2(&marked_read, &gene_overlaps, seqs, detail_level)?;
        cdr[0] = clone_overlap(&cdr1_cdr2[0], "annotation_overlap_bytes")?;
        cdr[1] = clone_overlap(&cdr1_cdr2[1], "annotation_overlap_bytes")?;

        if let Some(cdr3_region) = infer_annotate_read_cdr3(
            &marked_read,
            &mut gene_overlaps,
            &mut all_overlaps,
            seqs,
            &result.contigs,
            8,
        )? {
            cdr[2] = cdr3_region.cdr3;
        }

        if cdr[2].similarity > 0.0 {
            annotate_read_d_gene(
                &marked_read,
                seqs,
                &mut gene_overlaps,
                &cdr,
                config.kmer_length,
            )?;
        }
    }

    let secondary_gene_overlaps = collect_annotate_read_secondary_gene_overlaps(
        &all_overlaps,
        &gene_overlaps,
        seqs,
        config.kmer_length,
    )?;

    result.success = true;
    result.all_overlaps = all_overlaps;
    result.gene_overlaps = gene_overlaps;
    result.cdr = cdr;
    result.secondary_gene_overlaps = secondary_gene_overlaps;
    Ok(result)
}

/// TRUST4 `_overlap::operator<` ordering.
pub fn compare_overlaps(left: &Overlap, right: &Overlap) -> Ordering {
    right
        .match_count
        .cmp(&left.match_count)
        .then_with(|| compare_f64_desc(left.similarity, right.similarity))
        .then_with(|| overlap_read_len(right).cmp(&overlap_read_len(left)))
        .then_with(|| left.seq_idx.cmp(&right.seq_idx))
        .then_with(|| left.strand.cmp(&right.strand))
        .then_with(|| left.read_start.cmp(&right.read_start))
        .then_with(|| left.read_end.cmp(&right.read_end))
        .then_with(|| left.seq_start.cmp(&right.seq_start))
        .then_with(|| left.seq_end.cmp(&right.seq_end))
}

/// TRUST4 `SeqSet::DnaToAa`.
pub fn dna_to_aa(a: u8, b: u8, c: u8) -> char {
    if a == b'N' || b == b'N' || c == b'N' {
        return '?';
    }
    if a == b'M' || b == b'M' || c == b'M' {
        return '?';
    }

    match a {
        b'A' => match b {
            b'A' => {
                if c == b'A' || c == b'G' {
                    'K'
                } else {
                    'N'
                }
            }
            b'C' => 'T',
            b'G' => {
                if c == b'A' || c == b'G' {
                    'R'
                } else {
                    'S'
                }
            }
            _ => {
                if c == b'G' {
                    'M'
                } else {
                    'I'
                }
            }
        },
        b'C' => match b {
            b'A' => {
                if c == b'A' || c == b'G' {
                    'Q'
                } else {
                    'H'
                }
            }
            b'C' => 'P',
            b'G' => 'R',
            _ => 'L',
        },
        b'G' => match b {
            b'A' => {
                if c == b'A' || c == b'G' {
                    'E'
                } else {
                    'D'
                }
            }
            b'C' => 'A',
            b'G' => 'G',
            _ => 'V',
        },
        _ => match b {
            b'A' => {
                if c == b'A' || c == b'G' {
                    '_'
                } else {
                    'Y'
                }
            }
            b'C' => 'S',
            b'G' => {
                if c == b'A' {
                    '_'
                } else if c == b'G' {
                    'W'
                } else {
                    'C'
                }
            }
            _ => {
                if c == b'A' || c == b'G' {
                    'L'
                } else {
                    'F'
                }
            }
        },
    }
}

/// TRUST4 `SeqSet::GetGeneOverlapAlignment`.
pub fn get_gene_overlap_alignment(
    read: &[u8],
    gene: &Overlap,
    seqs: &[SeqWrapper],
) -> Result<Option<Vec<Edit>>, Cdr3poError> {
    let Some(seq_idx) = gene.seq_idx else {
        return Ok(None);
    };
    let Some(seq) = seqs.get(seq_idx) else {
        return Ok(None);
    };
    if gene.read_end < gene.read_start || gene.seq_end < gene.seq_start {
        return Ok(None);
    }
    if gene.read_end >= read.len() || gene.seq_end >= seq.consensus.len() {
        return Ok(None);
    }

    Ok(Some(
        global_alignment(
            &seq.consensus[gene.seq_start..=gene.seq_end],
            &read[gene.read_start..=gene.read_end],
        )?
        .edits,
    ))
}

/// TRUST4 `SeqSet::GetGeneAlignmentAirrCigar`.
pub fn get_gene_alignment_airr_cigar(
    read: &[u8],
    gene: &Overlap,
    align: &[Edit],
    reference_len: usize,
) -> Result<String, Cdr3poError> {
    if gene.seq_idx.is_none() || align.is_empty() {
        return Ok(String::new());
    }

    let mut cigar = checked::try_string_with_capacity(
        align.len(),
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    if gene.read_start > 0 {
        push_cigar_operation(&mut cigar, gene.read_start, 'S')?;
    }
    if gene.seq_start > 0 {
        push_cigar_operation(&mut cigar, gene.seq_start, 'N')?;
    }

    let mut i = 0usize;
    while i < align.len() {
        let mut j = i + 1;
        while j < align.len() {
            let same_op = matches!(align[i], Edit::Match | Edit::Mismatch)
                && matches!(align[j], Edit::Match | Edit::Mismatch)
                || align[i] == align[j];
            if !same_op {
                break;
            }
            j += 1;
        }

        let op = match align[i] {
            Edit::Insert => 'D',
            Edit::Delete => 'I',
            Edit::Match | Edit::Mismatch => 'M',
        };
        push_cigar_operation(&mut cigar, j - i, op)?;
        i = j;
    }

    if gene.read_end < read.len().saturating_sub(1) {
        push_cigar_operation(&mut cigar, read.len() - 1 - gene.read_end, 'S')?;
    }
    if gene.seq_end < reference_len.saturating_sub(1) {
        push_cigar_operation(&mut cigar, reference_len - 1 - gene.seq_end, 'N')?;
    }

    Ok(cigar)
}

fn push_cigar_operation(
    cigar: &mut String,
    length: usize,
    operation: char,
) -> Result<(), Cdr3poError> {
    let length = checked::try_format(
        format_args!("{length}"),
        20,
        "annotation_airr_numeric_bytes",
        Cdr3poOperation::Annotation,
    )?;
    checked::try_string_push_str(
        cigar,
        &length,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    checked::try_string_push(
        cigar,
        operation,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )
}

/// TRUST4 `SeqSet::AnnotationToAirrAlign`.
pub fn annotation_to_airr_align(
    read: &[u8],
    gene_overlaps: &[Overlap; 4],
    cdr: &[Overlap; 3],
    include_cdr3_coordinate: bool,
    seqs: &[SeqWrapper],
) -> Result<String, Cdr3poError> {
    let mut fields =
        checked::try_vec_with_capacity(8, "annotation_airr_bytes", Cdr3poOperation::Annotation)?;
    let mut alignments = checked::try_vec_with_capacity(
        gene_overlaps.len(),
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for gene in gene_overlaps {
        let alignment = get_gene_overlap_alignment(read, gene, seqs)?;
        checked::try_push(
            &mut alignments,
            alignment,
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    for (gene, alignment) in gene_overlaps.iter().zip(alignments.iter()) {
        let cigar = match alignment.as_ref() {
            Some(align) => {
                let reference_len = gene
                    .seq_idx
                    .and_then(|seq_idx| seqs.get(seq_idx))
                    .map(|seq| seq.consensus.len())
                    .unwrap_or(0);
                get_gene_alignment_airr_cigar(read, gene, align, reference_len)
            }
            None => Ok(String::new()),
        }?;
        checked::try_push(
            &mut fields,
            cigar,
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    let alignment_capacity = checked::checked_mul(
        read.len(),
        2,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut sequence_alignment = checked::try_string_with_capacity(
        alignment_capacity,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut germline_alignment = checked::try_string_with_capacity(
        alignment_capacity,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut cdr3_adjusted_start = -1isize;
    let mut cdr3_adjusted_end = -1isize;
    let mut prev_read_end: isize = -1;

    for k in 0..3 {
        let gene = &gene_overlaps[k];
        if gene.seq_idx.is_none() {
            continue;
        }

        if prev_read_end != -1 {
            let gap_start = checked::checked_add(
                checked::isize_to_usize(
                    prev_read_end,
                    "annotation_airr_coordinate",
                    Cdr3poOperation::Annotation,
                )?,
                1,
                "annotation_airr_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            for read_index in gap_start..gene.read_start {
                checked::try_string_push(
                    &mut sequence_alignment,
                    char::from(read[read_index]),
                    "annotation_airr_bytes",
                    Cdr3poOperation::Annotation,
                )?;
                checked::try_string_push(
                    &mut germline_alignment,
                    char::from(read[read_index]),
                    "annotation_airr_bytes",
                    Cdr3poOperation::Annotation,
                )?;
                if cdr[2].seq_idx.is_some() && cdr[2].read_start == read_index {
                    cdr3_adjusted_start = checked::usize_to_isize(
                        sequence_alignment.len() - 1,
                        "annotation_airr_coordinate",
                        Cdr3poOperation::Annotation,
                    )?;
                }
                if cdr[2].seq_idx.is_some() && cdr[2].read_end == read_index {
                    cdr3_adjusted_end = checked::usize_to_isize(
                        sequence_alignment.len() - 1,
                        "annotation_airr_coordinate",
                        Cdr3poOperation::Annotation,
                    )?;
                }
            }
        }

        let Some(seq_idx) = gene.seq_idx else {
            continue;
        };
        let Some(seq) = seqs.get(seq_idx) else {
            continue;
        };

        let mut jstart = gene.read_start;
        let mut jend_open = checked::checked_add(
            gene.read_end,
            1,
            "annotation_airr_coordinate",
            Cdr3poOperation::Annotation,
        )?;

        let gene_read_end_signed = checked::usize_to_isize(
            gene.read_end,
            "annotation_airr_coordinate",
            Cdr3poOperation::Annotation,
        )?;
        if prev_read_end >= gene_read_end_signed {
            continue;
        }
        let jstart_signed = checked::usize_to_isize(
            jstart,
            "annotation_airr_coordinate",
            Cdr3poOperation::Annotation,
        )?;
        if prev_read_end >= jstart_signed {
            jstart = checked::isize_to_usize(
                checked::checked_isize_add(
                    prev_read_end,
                    1,
                    "annotation_airr_coordinate",
                    Cdr3poOperation::Annotation,
                )?,
                "annotation_airr_coordinate",
                Cdr3poOperation::Annotation,
            )?;
        }
        if k == 1 {
            for next_k in (k + 1)..3 {
                let next_gene = &gene_overlaps[next_k];
                if next_gene.seq_idx.is_some() && next_gene.read_start < jend_open {
                    jend_open = next_gene.read_start;
                }
            }
        }

        let jend = checked::usize_to_isize(
            jend_open,
            "annotation_airr_coordinate",
            Cdr3poOperation::Annotation,
        )? - 1;
        if jend > prev_read_end {
            prev_read_end = jend;
        } else {
            continue;
        }

        let alignment = alignments[k].as_ref();
        let mut j = gene.read_start;
        let mut m = gene.seq_start;
        let Some(alignment) = alignment else {
            continue;
        };

        for edit in alignment {
            if j >= jend_open {
                break;
            }

            // TRUST4 4032f90 SeqSet.hpp:8828-8852 skips advancing reference cursor `m` while
            // `j < jstart` on overlapping genes; preserve exact upstream alignment behavior.
            match edit {
                Edit::Delete => {
                    if j < jstart {
                        continue;
                    }
                    let Some(&ref_base) = seq.consensus.get(m) else {
                        break;
                    };
                    checked::try_string_push(
                        &mut sequence_alignment,
                        '-',
                        "annotation_airr_bytes",
                        Cdr3poOperation::Annotation,
                    )?;
                    checked::try_string_push(
                        &mut germline_alignment,
                        char::from(ref_base),
                        "annotation_airr_bytes",
                        Cdr3poOperation::Annotation,
                    )?;
                    m += 1;
                }
                Edit::Insert | Edit::Match | Edit::Mismatch => {
                    if j < jstart {
                        j += 1;
                        continue;
                    }
                    let Some(&read_base) = read.get(j) else {
                        break;
                    };
                    let ref_base = if *edit == Edit::Insert {
                        None
                    } else {
                        let Some(&base) = seq.consensus.get(m) else {
                            break;
                        };
                        Some(base)
                    };

                    checked::try_string_push(
                        &mut sequence_alignment,
                        char::from(read_base),
                        "annotation_airr_bytes",
                        Cdr3poOperation::Annotation,
                    )?;
                    if cdr[2].seq_idx.is_some() && cdr[2].read_start == j {
                        cdr3_adjusted_start = checked::usize_to_isize(
                            sequence_alignment.len() - 1,
                            "annotation_airr_coordinate",
                            Cdr3poOperation::Annotation,
                        )?;
                    }
                    if cdr[2].seq_idx.is_some() && cdr[2].read_end == j {
                        cdr3_adjusted_end = checked::usize_to_isize(
                            sequence_alignment.len() - 1,
                            "annotation_airr_coordinate",
                            Cdr3poOperation::Annotation,
                        )?;
                    }

                    if let Some(ref_base) = ref_base {
                        checked::try_string_push(
                            &mut germline_alignment,
                            char::from(ref_base),
                            "annotation_airr_bytes",
                            Cdr3poOperation::Annotation,
                        )?;
                        m += 1;
                    } else {
                        checked::try_string_push(
                            &mut germline_alignment,
                            '-',
                            "annotation_airr_bytes",
                            Cdr3poOperation::Annotation,
                        )?;
                    }
                    j += 1;
                }
            }
        }
    }

    checked::try_push(
        &mut fields,
        sequence_alignment,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    checked::try_push(
        &mut fields,
        germline_alignment,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    if include_cdr3_coordinate {
        checked::try_push(
            &mut fields,
            checked::try_format(
                format_args!("{cdr3_adjusted_start}"),
                20,
                "annotation_airr_numeric_bytes",
                Cdr3poOperation::Annotation,
            )?,
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )?;
        checked::try_push(
            &mut fields,
            checked::try_format(
                format_args!("{cdr3_adjusted_end}"),
                20,
                "annotation_airr_numeric_bytes",
                Cdr3poOperation::Annotation,
            )?,
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    let output_capacity = fields.iter().try_fold(0usize, |total, field| {
        checked::checked_add(
            total,
            field.len(),
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )
    })?;
    let separator_bytes = fields.len().saturating_sub(1);
    let output_capacity = checked::checked_add(
        output_capacity,
        separator_bytes,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut output = checked::try_string_with_capacity(
        output_capacity,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for (index, field) in fields.iter().enumerate() {
        if index != 0 {
            checked::try_string_push(
                &mut output,
                '\t',
                "annotation_airr_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
        checked::try_string_push_str(
            &mut output,
            field,
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    Ok(output)
}

/// TRUST4 `SeqSet::AnnotationToAirrString`.
pub fn annotation_to_airr_string(
    read: &[u8],
    gene_overlaps: &[Overlap; 4],
    cdr: &[Overlap; 3],
    seqs: &[SeqWrapper],
) -> Result<String, Cdr3poError> {
    let read_text = std::str::from_utf8(read).map_err(|_| {
        Cdr3poError::annotation_invalid("read", "annotation read is not valid UTF-8")
    })?;
    let airr_capacity = checked::checked_mul(
        read.len(),
        4,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut buffer = checked::try_string_with_capacity(
        airr_capacity,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    checked::try_string_push_str(
        &mut buffer,
        read_text,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;

    let first_gene_index = gene_overlaps
        .iter()
        .position(|overlap| overlap.seq_idx.is_some());

    if first_gene_index.is_none() && cdr[2].seq_idx.is_none() {
        for _ in 1..19 {
            checked::try_string_push(
                &mut buffer,
                '\t',
                "annotation_airr_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
        return Ok(buffer);
    }

    let rev_comp = first_gene_index
        .and_then(|index| gene_overlaps.get(index))
        .map(|gene| if gene.strand == -1 { 'T' } else { 'F' })
        .unwrap_or('F');
    checked::try_string_push(
        &mut buffer,
        '\t',
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    checked::try_string_push(
        &mut buffer,
        rev_comp,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for gene in gene_overlaps {
        checked::try_string_push(
            &mut buffer,
            '\t',
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )?;
        if let Some(seq_idx) = gene
            .seq_idx
            .and_then(|seq_idx| seqs.get(seq_idx).map(|_| seq_idx))
        {
            checked::try_string_push_str(
                &mut buffer,
                &seqs[seq_idx].name,
                "annotation_airr_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    }

    checked::try_string_push(
        &mut buffer,
        '\t',
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let airr_align = annotation_to_airr_align(read, gene_overlaps, cdr, false, seqs)?;
    checked::try_string_push_str(
        &mut buffer,
        &airr_align,
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for cdr_index in 0..=1 {
        checked::try_string_push(
            &mut buffer,
            '\t',
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )?;
        let Some(cdr_overlap) = cdr.get(cdr_index) else {
            continue;
        };
        let Some(seq_idx) = cdr_overlap.seq_idx else {
            continue;
        };
        let Some(_) = seqs.get(seq_idx) else {
            continue;
        };
        if cdr_overlap.read_end < cdr_overlap.read_start || cdr_overlap.read_end >= read.len() {
            continue;
        }

        let cdr_sequence = std::str::from_utf8(
            &read[cdr_overlap.read_start..=cdr_overlap.read_end],
        )
        .map_err(|_| Cdr3poError::annotation_invalid("cdr", "CDR sequence is not valid UTF-8"))?;
        checked::try_string_push_str(
            &mut buffer,
            cdr_sequence,
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    checked::try_string_push(
        &mut buffer,
        '\t',
        "annotation_airr_bytes",
        Cdr3poOperation::Annotation,
    )?;
    if let Some(cdr3) = cdr.get(2).filter(|cdr3| cdr3.seq_idx.is_some()) {
        if cdr3.read_end >= cdr3.read_start && cdr3.read_end < read.len() {
            let sequence = &read[cdr3.read_start..=cdr3.read_end];
            let sequence_text = std::str::from_utf8(sequence).map_err(|_| {
                Cdr3poError::annotation_invalid("junction", "junction sequence is not valid UTF-8")
            })?;
            checked::try_string_push_str(
                &mut buffer,
                sequence_text,
                "annotation_airr_bytes",
                Cdr3poOperation::Annotation,
            )?;

            if sequence.len() % 3 != 0 {
                checked::try_string_push_str(
                    &mut buffer,
                    "\tout_of_frame\tF",
                    "annotation_airr_bytes",
                    Cdr3poOperation::Annotation,
                )?;
            } else {
                let mut amino_acids = checked::try_string_with_capacity(
                    sequence.len() / 3,
                    "annotation_airr_bytes",
                    Cdr3poOperation::Annotation,
                )?;
                let mut productive = 'T';
                for codon in sequence.chunks_exact(3) {
                    let aa = dna_to_aa(codon[0], codon[1], codon[2]);
                    if !aa.is_ascii_uppercase() {
                        productive = 'F';
                    }
                    checked::try_string_push(
                        &mut amino_acids,
                        aa,
                        "annotation_airr_bytes",
                        Cdr3poOperation::Annotation,
                    )?;
                }
                checked::try_string_push(
                    &mut buffer,
                    '\t',
                    "annotation_airr_bytes",
                    Cdr3poOperation::Annotation,
                )?;
                checked::try_string_push_str(
                    &mut buffer,
                    &amino_acids,
                    "annotation_airr_bytes",
                    Cdr3poOperation::Annotation,
                )?;
                checked::try_string_push(
                    &mut buffer,
                    '\t',
                    "annotation_airr_bytes",
                    Cdr3poOperation::Annotation,
                )?;
                checked::try_string_push(
                    &mut buffer,
                    productive,
                    "annotation_airr_bytes",
                    Cdr3poOperation::Annotation,
                )?;
            }
        } else {
            checked::try_string_push_str(
                &mut buffer,
                "\t\t",
                "annotation_airr_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    } else {
        checked::try_string_push_str(
            &mut buffer,
            "\t\t",
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    for index in [0usize, 2usize] {
        checked::try_string_push(
            &mut buffer,
            '\t',
            "annotation_airr_bytes",
            Cdr3poOperation::Annotation,
        )?;
        if let Some(gene) = gene_overlaps
            .get(index)
            .filter(|gene| gene.seq_idx.is_some())
        {
            let identity = checked::try_format(
                format_args!("{:.2}", gene.similarity * 100.0),
                32,
                "annotation_airr_numeric_bytes",
                Cdr3poOperation::Annotation,
            )?;
            checked::try_string_push_str(
                &mut buffer,
                &identity,
                "annotation_airr_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    }

    Ok(buffer)
}

/// TRUST4 `SeqSet::GetOverlapsFromHits`.
pub fn get_overlaps_from_hits(
    hits: &[Hit],
    hit_len_required: usize,
    filter: i32,
    conservative_chain: bool,
    seqs: &[SeqWrapper],
    config: OverlapDiscoveryConfig,
) -> Result<Vec<Overlap>, Cdr3poError> {
    if hits.is_empty() || config.kmer_length == 0 {
        return Ok(Vec::new());
    }

    let mut hits =
        checked::try_vec_from_slice(hits, "overlap_hit_bytes", Cdr3poOperation::Annotation)?;
    sort_hits(&mut hits);

    let mut overlaps = checked::try_vec_with_capacity(
        hits.len(),
        "annotation_overlap_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut novel_min_hit_required = [3usize, 3usize];
    let ref_min_hit_required = [3usize, 3usize];
    let mut remove_only_repeats = [false, false];
    let mut possible_overlap_count = [0usize, 0usize];

    if filter == 1 {
        let mut longest_hits = [0usize, 0usize];
        let mut i = 0usize;
        while i < hits.len() {
            let j = next_hit_group(&hits, i);
            let Some(seq) = seqs.get(hits[i].index_hit.idx) else {
                i = j;
                continue;
            };
            let strand_idx = strand_index(hits[i].strand);
            let group_len = j - i;

            if !seq.is_ref {
                if group_len > novel_min_hit_required[strand_idx] {
                    possible_overlap_count[strand_idx] += 1;
                }
                longest_hits[strand_idx] = longest_hits[strand_idx].max(group_len);
            }

            if !remove_only_repeats[strand_idx] {
                let unique_count = hits[i..j]
                    .iter()
                    .filter(|hit| hit.repeats <= TRUST4_REPEAT_LIMIT)
                    .count();
                if unique_count >= novel_min_hit_required[strand_idx] {
                    remove_only_repeats[strand_idx] = true;
                }
            }

            i = j;
        }

        for strand_idx in 0..=1 {
            if possible_overlap_count[strand_idx] > 100_000 {
                novel_min_hit_required[strand_idx] = longest_hits[strand_idx] * 3 / 4;
            } else if possible_overlap_count[strand_idx] > 10_000 {
                novel_min_hit_required[strand_idx] = longest_hits[strand_idx] / 2;
            } else if possible_overlap_count[strand_idx] > 1_000 {
                novel_min_hit_required[strand_idx] = longest_hits[strand_idx] / 3;
            } else if possible_overlap_count[strand_idx] > 100 {
                novel_min_hit_required[strand_idx] = longest_hits[strand_idx] / 4;
            }
        }
    }

    let mut i = 0usize;
    while i < hits.len() {
        let j = next_hit_group(&hits, i);
        let Some(seq) = seqs.get(hits[i].index_hit.idx) else {
            i = j;
            continue;
        };
        let strand_idx = strand_index(hits[i].strand);
        let min_hit_required = if seq.is_ref {
            ref_min_hit_required[strand_idx]
        } else {
            novel_min_hit_required[strand_idx]
        };

        if j - i < min_hit_required {
            i = j;
            continue;
        }

        if remove_only_repeats[strand_idx]
            && !hits[i..j]
                .iter()
                .any(|hit| hit.repeats <= TRUST4_REPEAT_LIMIT)
        {
            i = j;
            continue;
        }

        let mut hit_coord_diff = checked::try_vec_with_capacity(
            j - i,
            "overlap_coordinate_bytes",
            Cdr3poOperation::Annotation,
        )?;
        for hit in &hits[i..j] {
            checked::try_push(
                &mut hit_coord_diff,
                Triple {
                    a: hit.read_offset,
                    b: hit.index_hit.offset,
                    c: checked::usize_to_isize(
                        hit.read_offset,
                        "overlap_coordinate",
                        Cdr3poOperation::Annotation,
                    )? - checked::usize_to_isize(
                        hit.index_hit.offset,
                        "overlap_coordinate",
                        Cdr3poOperation::Annotation,
                    )?,
                    repeats: hit.repeats,
                },
                "overlap_coordinate_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
        hit_coord_diff.sort_by(|left, right| {
            left.c
                .cmp(&right.c)
                .then_with(|| left.b.cmp(&right.b))
                .then_with(|| left.a.cmp(&right.a))
        });

        let adjust_radius = if seq.is_ref { config.radius } else { 0 };
        let mut s = 0usize;
        while s < hit_coord_diff.len() {
            let mut e = s + 1;
            while e < hit_coord_diff.len() {
                if hit_coord_diff[e].c.abs_diff(hit_coord_diff[e - 1].c) > adjust_radius {
                    break;
                }
                e += 1;
            }

            if e - s < min_hit_required
                || checked::checked_mul(
                    e - s,
                    config.kmer_length,
                    "overlap_hit_length",
                    Cdr3poOperation::Annotation,
                )? < hit_len_required
            {
                s = e;
                continue;
            }

            if remove_only_repeats[strand_idx]
                && !hit_coord_diff[s..e]
                    .iter()
                    .any(|hit| hit.repeats <= TRUST4_REPEAT_LIMIT)
            {
                s = e;
                continue;
            }

            let mut concordant_hit_coord = checked::try_vec_with_capacity(
                e - s,
                "overlap_coordinate_bytes",
                Cdr3poOperation::Annotation,
            )?;
            for hit in &hit_coord_diff[s..e] {
                checked::try_push(
                    &mut concordant_hit_coord,
                    Pair { a: hit.a, b: hit.b },
                    "overlap_coordinate_bytes",
                    Cdr3poOperation::Annotation,
                )?;
            }
            if adjust_radius > 0 {
                concordant_hit_coord
                    .sort_by(|left, right| left.b.cmp(&right.b).then_with(|| left.a.cmp(&right.a)));
            }

            let mut hit_coord_lis = longest_increasing_subsequence(&concordant_hit_coord)?;
            if checked::checked_mul(
                hit_coord_lis.len(),
                config.kmer_length,
                "overlap_hit_length",
                Cdr3poOperation::Annotation,
            )? < hit_len_required
            {
                s = e;
                continue;
            }

            if conservative_chain {
                remove_low_quality_hits_from_chain(&mut hit_coord_lis)?;
            }
            if hit_coord_lis.is_empty() {
                s = e;
                continue;
            }

            let (lis_start, lis_end) = longest_trust4_lis_window(
                &hit_coord_lis,
                hit_len_required,
                config.kmer_length,
                config.is_long_seq_set,
                filter,
            )?;
            let hit_coord_lis = &hit_coord_lis[lis_start..=lis_end];
            let mut final_hits = checked::try_vec_with_capacity(
                hit_coord_lis.len(),
                "overlap_hit_bytes",
                Cdr3poOperation::Annotation,
            )?;
            for hit in hit_coord_lis {
                checked::try_push(
                    &mut final_hits,
                    Hit {
                        index_hit: IndexHit {
                            idx: hits[i].index_hit.idx,
                            offset: hit.b,
                        },
                        read_offset: hit.a,
                        strand: hits[i].strand,
                        repeats: hits[i].repeats,
                    },
                    "overlap_hit_bytes",
                    Cdr3poOperation::Annotation,
                )?;
            }

            let hit_len = get_total_hit_length_on_read(&final_hits, config.kmer_length)?;
            if hit_len < hit_len_required
                || get_total_hit_length_on_seq(&final_hits, config.kmer_length)? < hit_len_required
            {
                s = e;
                continue;
            }

            let first = final_hits.first().expect("final hits are non-empty");
            let last = final_hits.last().expect("final hits are non-empty");
            let seq_start = first.index_hit.offset;
            let kmer_extension = config.kmer_length.checked_sub(1).ok_or_else(|| {
                Cdr3poError::resource_limit_for_operation(
                    "overlap_coordinate",
                    u64::MAX,
                    u64::MAX,
                    Cdr3poOperation::Annotation,
                )
            })?;
            let seq_end = checked::checked_add(
                last.index_hit.offset,
                kmer_extension,
                "overlap_coordinate",
                Cdr3poOperation::Annotation,
            )?;

            if !seq.is_ref
                && checked::checked_mul(
                    hit_len,
                    2,
                    "overlap_hit_length",
                    Cdr3poOperation::Annotation,
                )? < checked::checked_add(
                    seq_end - seq_start,
                    1,
                    "overlap_hit_length",
                    Cdr3poOperation::Annotation,
                )?
            {
                s = e;
                continue;
            }

            let mut hit_coords = checked::try_vec_with_capacity(
                final_hits.len(),
                "overlap_coordinate_bytes",
                Cdr3poOperation::Annotation,
            )?;
            for hit in &final_hits {
                checked::try_push(
                    &mut hit_coords,
                    Pair {
                        a: hit.read_offset,
                        b: hit.index_hit.offset,
                    },
                    "overlap_coordinate_bytes",
                    Cdr3poOperation::Annotation,
                )?;
            }
            checked::try_push(
                &mut overlaps,
                Overlap {
                    seq_idx: Some(hits[i].index_hit.idx),
                    read_start: first.read_offset,
                    read_end: checked::checked_add(
                        last.read_offset,
                        kmer_extension,
                        "overlap_coordinate",
                        Cdr3poOperation::Annotation,
                    )?,
                    strand: first.strand,
                    seq_start,
                    seq_end,
                    match_count: checked::usize_to_i32_scaled(
                        hit_len,
                        2,
                        "overlap_match_score",
                        Cdr3poOperation::Annotation,
                    )?,
                    similarity: 0.0,
                    hit_coords,
                    ..Overlap::default()
                },
                "annotation_overlap_bytes",
                Cdr3poOperation::Annotation,
            )?;

            s = e;
        }

        i = j;
    }

    Ok(overlaps)
}

/// TRUST4 `SeqSet::GetVJOverlapsFromHits`.
pub fn get_vj_overlaps_from_hits(
    hits: &[Hit],
    seqs: &[SeqWrapper],
    config: OverlapDiscoveryConfig,
) -> Result<Vec<Overlap>, Cdr3poError> {
    let mut vj_hits = checked::try_vec_with_capacity(
        hits.len(),
        "overlap_hit_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for hit in hits.iter().copied() {
        let retain = {
            let Some(seq) = seqs.get(hit.index_hit.idx) else {
                continue;
            };
            if !seq.is_ref {
                continue;
            }
            let Some(gene_type) = seq.gene_type() else {
                continue;
            };

            (gene_type == GeneType::V
                && hit.index_hit.offset >= seq.consensus.len().saturating_sub(31))
                || (gene_type == GeneType::J && hit.index_hit.offset < 31)
        };
        if retain {
            checked::try_push(
                &mut vj_hits,
                hit,
                "overlap_hit_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    }

    let overlaps = get_overlaps_from_hits(&vj_hits, 17, 0, false, seqs, config)?;
    let mut max_match_count = 0;
    let mut best_pair = None;

    // TRUST4 4032f90 SeqSet.hpp:1097-1128 parity: pair V/J overlaps without filtering by
    // `strand` before `retain_trust4_strand`.
    for i in 0..overlaps.len() {
        for j in i + 1..overlaps.len() {
            let Some(seq_idx_i) = overlaps[i].seq_idx else {
                continue;
            };
            let Some(seq_idx_j) = overlaps[j].seq_idx else {
                continue;
            };
            let Some(seq_i) = seqs.get(seq_idx_i) else {
                continue;
            };
            let Some(seq_j) = seqs.get(seq_idx_j) else {
                continue;
            };

            let Some(gene_type_i) = seq_i.gene_type() else {
                continue;
            };
            let Some(gene_type_j) = seq_j.gene_type() else {
                continue;
            };
            if !seqs_share_chain_or_explicit_non_imgt(seq_i, seq_j) || gene_type_i == gene_type_j {
                continue;
            }

            if gene_type_i == GeneType::V {
                if overlaps[i].read_start > overlaps[j].read_start {
                    continue;
                }
            } else if overlaps[i].read_start < overlaps[j].read_start {
                continue;
            }

            let match_count = overlaps[i].match_count + overlaps[j].match_count;
            if match_count > max_match_count {
                max_match_count = match_count;
                best_pair = Some((i, j));
            }
        }
    }

    if let Some((i, j)) = best_pair {
        let mut selected = checked::try_vec_with_capacity(
            2,
            "annotation_overlap_bytes",
            Cdr3poOperation::Annotation,
        )?;
        checked::try_push(
            &mut selected,
            clone_overlap(&overlaps[i], "annotation_overlap_bytes")?,
            "annotation_overlap_bytes",
            Cdr3poOperation::Annotation,
        )?;
        checked::try_push(
            &mut selected,
            clone_overlap(&overlaps[j], "annotation_overlap_bytes")?,
            "annotation_overlap_bytes",
            Cdr3poOperation::Annotation,
        )?;
        Ok(selected)
    } else {
        Ok(Vec::new())
    }
}

/// TRUST4 `SeqSet::ExtendOverlap`, using consensus alignment for Rust refs.
pub fn extend_overlap(
    read: &[u8],
    seq: &SeqWrapper,
    mismatch_threshold_factor: f64,
    overlap: &Overlap,
    config: OverlapDiscoveryConfig,
) -> Result<(bool, Overlap), Cdr3poError> {
    let left_overhang_size = overlap.read_start.min(overlap.seq_start);
    let left_alignment = global_alignment(
        &seq.consensus[overlap.seq_start - left_overhang_size..overlap.seq_start],
        &read[overlap.read_start - left_overhang_size..overlap.read_start],
    )?;
    let mut stats = get_align_stats(&left_alignment.edits);
    let mut ret = true;
    let mut effective_left_overhang_size = left_overhang_size;
    let mut good_left_overhang_size = 0usize;

    if stats.indel_count > 0 {
        effective_left_overhang_size = 0;
        ret = false;
    }

    let mut tmp_match_count = 0usize;
    for (offset, edit) in left_alignment.edits.iter().rev().enumerate() {
        match edit {
            super::align_algo::Edit::Match => {
                tmp_match_count += 1;
                if (tmp_match_count as f64) > 0.75 * (offset + 1) as f64 {
                    good_left_overhang_size = offset + 1;
                }
            }
            super::align_algo::Edit::Mismatch => {}
            super::align_algo::Edit::Insert | super::align_algo::Edit::Delete => break,
        }
    }

    let right_overhang_size =
        (read.len() - 1 - overlap.read_end).min(seq.consensus.len() - 1 - overlap.seq_end);
    let right_alignment = global_alignment(
        &seq.consensus[overlap.seq_end + 1..overlap.seq_end + 1 + right_overhang_size],
        &read[overlap.read_end + 1..overlap.read_end + 1 + right_overhang_size],
    )?;
    let old_indel_count = stats.indel_count;
    let right_stats = get_align_stats(&right_alignment.edits);
    stats.match_count += right_stats.match_count;
    stats.mismatch_count += right_stats.mismatch_count;
    stats.indel_count += right_stats.indel_count;

    let mut effective_right_overhang_size = right_overhang_size;
    if stats.indel_count > old_indel_count {
        effective_right_overhang_size = 0;
        ret = false;
    }

    let mut good_right_overhang_size = 0usize;
    tmp_match_count = 0;
    for (offset, edit) in right_alignment.edits.iter().enumerate() {
        match edit {
            super::align_algo::Edit::Match => {
                tmp_match_count += 1;
                if (tmp_match_count as f64) > 0.75 * (offset + 1) as f64 {
                    good_right_overhang_size = offset + 1;
                }
            }
            super::align_algo::Edit::Mismatch => {}
            super::align_algo::Edit::Insert | super::align_algo::Edit::Delete => break,
        }
    }

    let mut mismatch_threshold = 2.0;
    if effective_left_overhang_size >= 2 {
        mismatch_threshold += 1.0;
    }
    if effective_right_overhang_size >= 2 {
        mismatch_threshold += 1.0;
    }
    mismatch_threshold *= mismatch_threshold_factor;

    let overhang_total = effective_left_overhang_size + effective_right_overhang_size;
    let density_threshold = 1.5 / config.kmer_length as f64;
    if overhang_total > 0
        && (stats.mismatch_count as f64) > mismatch_threshold
        && (stats.mismatch_count as f64 / overhang_total as f64) > density_threshold
    {
        ret = false;
    }

    // TRUST4 4032f90 SeqSet.hpp:1249-1251 parity: accumulate overhang match_count into
    // `extended_overlap.match_count` and `similarity` verbatim even when an indel zeros an
    // overhang's coordinate expansion.
    let match_score = checked::usize_to_i32_scaled(
        stats.match_count,
        2,
        "overlap_match_score",
        Cdr3poOperation::Annotation,
    )?;
    let mut extended_overlap = Overlap {
        seq_idx: overlap.seq_idx,
        read_start: overlap.read_start - effective_left_overhang_size,
        read_end: overlap.read_end + effective_right_overhang_size,
        seq_start: overlap.seq_start - effective_left_overhang_size,
        seq_end: overlap.seq_end + effective_right_overhang_size,
        strand: overlap.strand,
        match_count: checked::checked_i32_add(
            match_score,
            overlap.match_count,
            "overlap_match_score",
            Cdr3poOperation::Annotation,
        )?,
        hit_coords: checked::try_vec_from_slice(
            &overlap.hit_coords,
            "overlap_coordinate_bytes",
            Cdr3poOperation::Annotation,
        )?,
        ..Overlap::default()
    };
    extended_overlap.similarity = extended_overlap.match_count as f64
        / (overlap_len(extended_overlap.read_start, extended_overlap.read_end)
            + overlap_len(extended_overlap.seq_start, extended_overlap.seq_end)) as f64;

    let similarity_threshold = if seq.is_ref {
        config.ref_seq_similarity
    } else {
        config.novel_seq_similarity
    };
    if extended_overlap.similarity < similarity_threshold {
        extended_overlap = clone_overlap(overlap, "annotation_overlap_bytes")?;
        ret = false;
    }

    if !ret {
        extended_overlap.read_start = overlap.read_start - good_left_overhang_size;
        extended_overlap.read_end = overlap.read_end + good_right_overhang_size;
        extended_overlap.seq_start = overlap.seq_start - good_left_overhang_size;
        extended_overlap.seq_end = overlap.seq_end + good_right_overhang_size;
    }

    Ok((ret, extended_overlap))
}

/// TRUST4 `SeqSet::IsBetterGeneMatch`.
pub fn is_better_gene_match(
    candidate: &Overlap,
    current: &Overlap,
    seqs: &[SeqWrapper],
    kmer_length: usize,
    threshold: f64,
) -> Result<bool, Cdr3poError> {
    let Some(candidate_seq_idx) = candidate.seq_idx else {
        return Ok(false);
    };
    let Some(current_seq_idx) = current.seq_idx else {
        return Ok(true);
    };

    let Some(candidate_seq) = seqs.get(candidate_seq_idx) else {
        return Ok(false);
    };
    let Some(current_seq) = seqs.get(current_seq_idx) else {
        return Ok(false);
    };
    let gene_type = candidate_seq.gene_type();
    let gap_allow = if threshold >= 1.0 { 3 } else { kmer_length + 1 };

    if gene_type == Some(GeneType::J) {
        if candidate.seq_end + gap_allow >= candidate_seq.consensus.len()
            && current.seq_end + gap_allow >= current_seq.consensus.len()
        {
            if candidate.similarity - 0.1 > current.similarity
                && candidate.match_count > current.match_count - 20
            {
                let mut directly_better = true;
                if candidate.seq_start <= candidate.seq_end
                    && current.seq_start <= current.seq_end
                    && candidate.seq_end < candidate_seq.consensus.len()
                    && current.seq_end < current_seq.consensus.len()
                    && candidate.seq_end - candidate.seq_start < current.seq_end - current.seq_start
                {
                    let mut mismatch_count = 0;
                    let mut left = candidate.seq_end;
                    let mut right = current.seq_end;
                    loop {
                        match (
                            candidate_seq.consensus.get(left),
                            current_seq.consensus.get(right),
                        ) {
                            (Some(left_base), Some(right_base)) => {
                                if left_base != right_base {
                                    mismatch_count += 1;
                                }
                            }
                            _ => break,
                        }
                        if left == candidate.seq_start || right == 0 {
                            break;
                        }
                        left -= 1;
                        right -= 1;
                    }
                    if mismatch_count <= 1 {
                        directly_better = false;
                    }
                }
                if directly_better {
                    return Ok(true);
                }
            } else if candidate.similarity + 0.1 < current.similarity
                && candidate.match_count <= current.match_count - 20
            {
                return Ok(false);
            }
        } else if candidate.seq_end + gap_allow >= candidate_seq.consensus.len()
            && candidate.read_end >= candidate_seq.consensus.len()
            && threshold < 1.0
        {
            return Ok(true);
        }
    } else if gene_type == Some(GeneType::V) {
        if threshold == 1.0 {
            if candidate_seq.info[2]
                .start
                .zip(current_seq.info[2].start)
                .is_some_and(|(candidate_anchor, current_anchor)| {
                    candidate.seq_end >= candidate_anchor
                        && current.seq_end >= current_anchor
                        && candidate.read_start.abs_diff(current.read_start) <= 5
                })
                && candidate.indel_count < current.indel_count
                && (current.similarity < 0.9 || candidate.indel_count == 0)
                && (candidate.similarity > current.similarity + 0.03
                    || (candidate.similarity > current.similarity
                        && candidate.read_start < current.read_start))
                && (candidate.match_count > current.match_count - 20
                    || candidate.seq_start <= current.seq_start)
            {
                return Ok(true);
            }
        } else if candidate.indel_count == 0
            && current.indel_count > 0
            && candidate.similarity > current.similarity
        {
            return Ok(true);
        }
    }

    if candidate.read_start == current.read_start && candidate.read_end == current.read_end {
        if candidate.similarity > current.similarity {
            return Ok(true);
        }
        if candidate.similarity < current.similarity {
            return Ok(false);
        }
        if gene_type != Some(GeneType::C) && is_trust4_paralog_like(&current_seq.name) {
            return Ok(true);
        }
    }

    if threshold == 1.0 && is_same_gene_allele(&candidate_seq.name, &current_seq.name) {
        let candidate_span = candidate
            .seq_end
            .checked_sub(candidate.seq_start)
            .map(|span| span + 1)
            .unwrap_or(0);
        let current_span = current
            .seq_end
            .checked_sub(current.seq_start)
            .map(|span| span + 1)
            .unwrap_or(0);
        if !candidate_seq.consensus.is_empty() && !current_seq.consensus.is_empty() {
            let candidate_coverage = candidate_span as f64 / candidate_seq.consensus.len() as f64;
            let current_coverage = current_span as f64 / current_seq.consensus.len() as f64;
            if candidate_coverage >= current_coverage && candidate.similarity > current.similarity {
                return Ok(true);
            }
        }
    }

    if candidate.match_count as f64 > current.match_count as f64 * threshold {
        Ok(true)
    } else if threshold < 1.0
        && (candidate.match_count + 10 >= current.match_count
            || (candidate.similarity > current.similarity + 0.01
                && checked::checked_i32_add_usize_scaled(
                    candidate.match_count,
                    kmer_length,
                    2,
                    "overlap_match_score",
                    Cdr3poOperation::Annotation,
                )? >= current.match_count))
    {
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Source-equivalent guard from TRUST4 CDR3 validation before `AnnotateReadDGene`.
pub fn cdr3_allows_d_gene_annotation(cdr3: &[u8]) -> bool {
    let mut n_count = 0;

    for base in cdr3 {
        match *base {
            b'N' => {
                n_count += 1;
                if n_count >= 2 {
                    return false;
                }
            }
            b'M' => return false,
            _ => {}
        }
    }

    true
}

/// TRUST4 `SeqSet::AnnotateReadDGene`.
pub fn annotate_read_d_gene(
    read: &[u8],
    seqs: &[SeqWrapper],
    gene_overlaps: &mut [Overlap; 4],
    cdr: &[Overlap; 3],
    kmer_length: usize,
) -> Result<Option<usize>, Cdr3poError> {
    let cdr3 = &cdr[2];
    if cdr3.seq_idx.is_none() || cdr3.similarity == 0.0 {
        return Ok(None);
    }
    if cdr3.read_start > cdr3.read_end || cdr3.read_end >= read.len() {
        return Ok(None);
    }

    let Some(anchor_seq_idx) = gene_overlaps[GeneType::V as usize]
        .seq_idx
        .or(gene_overlaps[GeneType::J as usize].seq_idx)
    else {
        return Ok(None);
    };
    let Some(anchor_seq) = seqs.get(anchor_seq_idx) else {
        return Ok(None);
    };
    let anchor_name = &anchor_seq.name;
    let anchor_name_bytes = anchor_name.as_bytes();

    let is_explicit_non_imgt = anchor_seq.is_explicit_non_imgt();
    if !is_explicit_non_imgt && !matches!(anchor_name_bytes.get(2), Some(b'H' | b'B' | b'D')) {
        return Ok(None);
    }

    let mut d_gene_seq_indices = checked::try_vec_with_capacity(
        seqs.len(),
        "annotation_d_gene_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for (seq_idx, seq) in seqs.iter().enumerate() {
        let seq_name_bytes = seq.name.as_bytes();
        let chain_matches = is_explicit_non_imgt
            || seq.is_explicit_non_imgt()
            || (seq_name_bytes.first() == anchor_name_bytes.first()
                && seq_name_bytes.get(1) == anchor_name_bytes.get(1)
                && seq_name_bytes.get(2) == anchor_name_bytes.get(2));
        if seq.is_ref && seq.gene_type() == Some(GeneType::D) && chain_matches {
            checked::try_push(
                &mut d_gene_seq_indices,
                seq_idx,
                "annotation_d_gene_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    }

    let cdr3_read = &read[cdr3.read_start..=cdr3.read_end];
    let mut d_overlaps = checked::try_vec_with_capacity(
        d_gene_seq_indices.len(),
        "annotation_d_gene_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for seq_idx in d_gene_seq_indices {
        let Some(alignment) = local_alignment(&seqs[seq_idx].consensus, cdr3_read)? else {
            continue;
        };

        if alignment.score < 5 * SCORE_MATCH_LOCAL {
            continue;
        }

        let read_start = checked::checked_add(
            alignment.pattern_start,
            cdr3.read_start,
            "d_gene_coordinate",
            Cdr3poOperation::Annotation,
        )?;
        let seq_start = alignment.target_start;
        let mut read_end =
            checked::usize_to_isize(read_start, "d_gene_coordinate", Cdr3poOperation::Annotation)?
                - 1;
        let mut seq_end =
            checked::usize_to_isize(seq_start, "d_gene_coordinate", Cdr3poOperation::Annotation)?
                - 1;

        for edit in &alignment.edits {
            if !matches!(edit, Edit::Insert) {
                seq_end += 1;
            }
            if !matches!(edit, Edit::Delete) {
                read_end += 1;
            }
        }

        let read_start_signed =
            checked::usize_to_isize(read_start, "d_gene_coordinate", Cdr3poOperation::Annotation)?;
        let seq_start_signed =
            checked::usize_to_isize(seq_start, "d_gene_coordinate", Cdr3poOperation::Annotation)?;
        if read_end < read_start_signed || seq_end < seq_start_signed {
            continue;
        }

        let read_end =
            checked::isize_to_usize(read_end, "d_gene_coordinate", Cdr3poOperation::Annotation)?;
        let seq_end =
            checked::isize_to_usize(seq_end, "d_gene_coordinate", Cdr3poOperation::Annotation)?;

        if gene_overlaps[GeneType::V as usize]
            .seq_idx
            .is_some_and(|_| gene_overlaps[GeneType::V as usize].read_end >= read_end)
            || gene_overlaps[GeneType::J as usize]
                .seq_idx
                .is_some_and(|_| gene_overlaps[GeneType::J as usize].read_start <= read_start)
        {
            continue;
        }

        let stats = get_align_stats(&alignment.edits);
        let match_count = checked::usize_to_i32_scaled(
            stats.match_count,
            2,
            "d_gene_match_score",
            Cdr3poOperation::Annotation,
        )?;
        let aligned_len = checked::checked_add(
            overlap_len(seq_start, seq_end),
            overlap_len(read_start, read_end),
            "d_gene_alignment_length",
            Cdr3poOperation::Annotation,
        )?;
        checked::try_push(
            &mut d_overlaps,
            Overlap {
                seq_idx: Some(seq_idx),
                seq_start,
                seq_end,
                read_start,
                read_end,
                match_count,
                similarity: match_count as f64 / aligned_len as f64,
                ..Overlap::default()
            },
            "annotation_d_gene_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    let mut best_tag = 0usize;
    for overlap_index in 1..d_overlaps.len() {
        if is_better_gene_match(
            &d_overlaps[overlap_index],
            &d_overlaps[best_tag],
            seqs,
            kmer_length,
            1.0,
        )? {
            best_tag = overlap_index;
        }
    }

    let Some(best_overlap) = d_overlaps.get(best_tag).cloned() else {
        return Ok(None);
    };
    let best_seq_idx = best_overlap.seq_idx;
    gene_overlaps[GeneType::D as usize] = best_overlap;
    Ok(best_seq_idx)
}

/// TRUST4 `SeqSet::GetCDR3Similarity`.
pub fn get_cdr3_similarity(
    seq: &[u8],
    seqs: &[SeqWrapper],
    genes: &[Overlap; 4],
    cdr: &[Overlap; 3],
) -> Result<f64, Cdr3poError> {
    let cdr3 = &cdr[2];
    if cdr3.similarity <= 0.0 {
        return Ok(0.0);
    }

    let Some(v_seq_idx) = genes[0].seq_idx else {
        return Ok(0.0);
    };
    if genes[2].seq_idx.is_none() {
        return Ok(0.0);
    }

    if genes[0].read_end < cdr3.read_start || genes[0].read_start > cdr3.read_start {
        return Ok(0.0);
    }
    if genes[2].read_start > cdr3.read_end || genes[2].read_end < cdr3.read_end {
        return Ok(0.0);
    }

    let v_name = &seqs[v_seq_idx].name;
    let has_d = matches!(v_name.as_bytes().get(2), Some(b'H' | b'B' | b'D'));
    if has_d && genes[1].seq_idx.is_none() {
        return Ok(0.0);
    }

    let mut match_count = 0usize;
    let mut aligned_reference_len = 0usize;

    for (gene_index, gene) in genes.iter().enumerate().take(3) {
        if !has_d && gene_index == 1 {
            continue;
        }
        let Some(seq_idx) = gene.seq_idx else {
            continue;
        };
        let seq_wrapper = &seqs[seq_idx];

        let (read_start, read_end, seq_start, seq_end) = match gene_index {
            0 => {
                let read_start = cdr3.read_start;
                let read_end = gene.read_end;
                let seq_start = seq_wrapper.info[2]
                    .start
                    .unwrap_or_else(|| gene.seq_end.saturating_sub(read_end - read_start));
                (read_start, read_end, seq_start, gene.seq_end)
            }
            1 => (gene.read_start, gene.read_end, gene.seq_start, gene.seq_end),
            2 => {
                let read_start = gene.read_start;
                let read_end = cdr3.read_end;
                let seq_end = seq_wrapper.info[2]
                    .start
                    .unwrap_or_else(|| gene.seq_start + (read_end - read_start));
                (read_start, read_end, gene.seq_start, seq_end)
            }
            _ => unreachable!(),
        };

        if read_end < read_start || seq_end < seq_start {
            return Ok(0.0);
        }
        if read_start < cdr3.read_start || read_end > cdr3.read_end {
            continue;
        }
        if seq_end >= seq_wrapper.consensus.len() {
            return Ok(0.0);
        }

        let query_start = read_start - cdr3.read_start;
        let query_end = query_start + (read_end - read_start + 1);
        if query_end > seq.len() {
            return Ok(0.0);
        }

        let alignment = global_alignment(
            &seq_wrapper.consensus[seq_start..=seq_end],
            &seq[query_start..query_end],
        )?;
        let stats = get_align_stats(&alignment.edits);
        match_count += stats.match_count;
        aligned_reference_len += seq_end - seq_start + 1;
    }

    if aligned_reference_len == 0 {
        Ok(0.0)
    } else {
        Ok(match_count as f64 / aligned_reference_len as f64)
    }
}

/// Initial TRUST4 `SeqSet::AnnotateRead` CDR3 `s/e/boundS/boundE` setup.
pub fn infer_annotate_read_cdr3_search_window(
    read: &[u8],
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
) -> Result<Cdr3SearchWindow, Cdr3poError> {
    let len = checked::usize_to_isize(read.len(), "cdr3_coordinate", Cdr3poOperation::Annotation)?;
    let mut candidate_start;
    let mut candidate_end;
    let mut bound_start = 0isize;
    let mut bound_end = len - 2;
    let mut range = 37isize;

    let v_overlap = &gene_overlaps[GeneType::V as usize];
    let j_overlap = &gene_overlaps[GeneType::J as usize];
    let c_overlap = &gene_overlaps[GeneType::C as usize];

    match (v_overlap.seq_idx, j_overlap.seq_idx) {
        (Some(v_seq_idx), Some(j_seq_idx)) => {
            if j_overlap.read_end > v_overlap.read_end {
                let start_frame = checked::usize_to_isize(
                    v_overlap.seq_start % 3,
                    "cdr3_coordinate",
                    Cdr3poOperation::Annotation,
                )?;
                let ns = checked::usize_to_isize(
                    v_overlap.read_end,
                    "cdr3_coordinate",
                    Cdr3poOperation::Annotation,
                )?;
                let v_read_start = checked::usize_to_isize(
                    v_overlap.read_start,
                    "cdr3_coordinate",
                    Cdr3poOperation::Annotation,
                )?;
                candidate_start = ns - (ns - v_read_start + start_frame).rem_euclid(3);
                if candidate_start + 6 < len {
                    candidate_start += 6;
                }

                candidate_end = checked::usize_to_isize(
                    j_overlap.read_start,
                    "cdr3_coordinate",
                    Cdr3poOperation::Annotation,
                )?;
                if candidate_end - 6 >= 0 {
                    candidate_end -= 6;
                }

                let located_end = find_trust4_wfg_gg_motif(
                    read,
                    candidate_end,
                    checked::usize_to_isize(
                        j_overlap.read_end,
                        "cdr3_coordinate",
                        Cdr3poOperation::Annotation,
                    )?,
                );
                if let Some(locate) = located_end {
                    candidate_end = checked::usize_to_isize(
                        locate,
                        "cdr3_coordinate",
                        Cdr3poOperation::Annotation,
                    )?;
                }

                if candidate_end < candidate_start + 12 {
                    range += 15;
                }
                if candidate_start - range > bound_start {
                    bound_start = candidate_start - range;
                }
                if candidate_end + range < bound_end {
                    bound_end = candidate_end + range;
                }

                if located_end.is_some() {
                    candidate_start += (candidate_end - candidate_start).rem_euclid(3);
                    if let Some(v_seq) = seqs.get(v_seq_idx) {
                        if candidate_start < candidate_end - 18
                            && v_overlap.seq_end + 31 < v_seq.consensus.len()
                        {
                            candidate_start = candidate_end - 18;
                        }
                    }
                }

                let far = read_range_contains(read, candidate_start, candidate_end, b'M');
                if far {
                    if seqs
                        .get(v_seq_idx)
                        .and_then(|seq| seq.info[2].start)
                        .is_some_and(|anchor| v_overlap.seq_end < anchor)
                    {
                        candidate_start = candidate_end - 18;
                    }
                    // TRUST4 4032f90 SeqSet.hpp:6867-6871 intentionally checks `j_seq` has an
                    // anchor while comparing `j_overlap.seq_start` against `v_seq`'s anchor;
                    // preserve exact upstream multi-contig CDR3 window behavior.
                    if seqs
                        .get(j_seq_idx)
                        .and_then(|seq| seq.info[2].start)
                        .is_some()
                        && seqs
                            .get(v_seq_idx)
                            .and_then(|seq| seq.info[2].start)
                            .is_some_and(|anchor| j_overlap.seq_start > anchor)
                    {
                        candidate_end = candidate_start + 18;
                    }
                }
            } else {
                candidate_start = 0;
                candidate_end = len;
                bound_start = 1;
            }
        }
        (None, Some(_j_seq_idx)) => {
            candidate_end = checked::usize_to_isize(
                j_overlap.read_start,
                "cdr3_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            if candidate_end - 6 >= 0 {
                candidate_end -= 6;
            }
            candidate_start = candidate_end - 12;
            if candidate_start - 31 > bound_start {
                bound_start = candidate_start - 31;
            }
            if let Some(locate) = find_trust4_wfg_gg_motif(read, candidate_end, bound_end) {
                candidate_end = checked::usize_to_isize(
                    locate,
                    "cdr3_coordinate",
                    Cdr3poOperation::Annotation,
                )?;
                candidate_start = candidate_end - 12;
                if candidate_start < 0 {
                    candidate_start = 0;
                }
            }
        }
        (Some(v_seq_idx), None) if v_overlap_reaches_cdr3_region(v_overlap, seqs, v_seq_idx) => {
            let start_frame = checked::usize_to_isize(
                v_overlap.seq_start % 3,
                "cdr3_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            let v_read_end = checked::usize_to_isize(
                v_overlap.read_end,
                "cdr3_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            let v_read_start = checked::usize_to_isize(
                v_overlap.read_start,
                "cdr3_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            candidate_start = v_read_end + (v_read_end - v_read_start - start_frame).rem_euclid(3);
            if candidate_start + 6 < len {
                candidate_start += 6;
            }
            if candidate_start >= len {
                candidate_start -= 3;
            }
            candidate_end = candidate_start + 12;
            if candidate_start - 31 > bound_start {
                bound_start = candidate_start - 31;
            }
            if c_overlap.seq_idx.is_some() {
                bound_end = checked::usize_to_isize(
                    c_overlap.read_start,
                    "cdr3_coordinate",
                    Cdr3poOperation::Annotation,
                )? - 2;
            }
            if let Some(locate) = find_trust4_wfg_gg_motif(read, candidate_end, bound_end) {
                candidate_end = checked::usize_to_isize(
                    locate,
                    "cdr3_coordinate",
                    Cdr3poOperation::Annotation,
                )?;
                candidate_start = candidate_end - 12;
                if candidate_start < 0 {
                    candidate_start = 0;
                }
            }
        }
        _ => {
            candidate_start = 0;
            candidate_end = len;
            bound_start = 1;
        }
    }

    let j_read_end = checked::usize_to_isize(
        j_overlap.read_end,
        "cdr3_coordinate",
        Cdr3poOperation::Annotation,
    )?;
    if j_overlap.seq_idx.is_some() && bound_end > j_read_end {
        bound_end = j_read_end;
    }

    if candidate_start >= bound_start {
        for position in (bound_start..=candidate_start).rev() {
            if base_at_isize(read, position) == Some(b'M') {
                bound_start = position + 1;
                break;
            }
        }
    }
    if candidate_end <= bound_end - 1 {
        let mut position = candidate_end;
        while position < bound_end {
            if base_at_isize(read, position) == Some(b'M') {
                bound_end = position;
                break;
            }
            position += 1;
        }
    }

    Ok(Cdr3SearchWindow {
        candidate_start,
        candidate_end,
        bound_start,
        bound_end,
    })
}

/// TRUST4 `SeqSet::AnnotateRead` CDR3 start-anchor location slice.
pub fn locate_annotate_read_cdr3_start(
    read: &[u8],
    window: Cdr3SearchWindow,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
) -> Result<Cdr3StartLocation, Cdr3poError> {
    let len = annotation_coordinate(read.len())?;
    let mut candidate_start = window.candidate_start;
    let bound_start = window.bound_start;
    let candidate_end = window.candidate_end;
    let mut locate_start = None;
    let mut strong = false;
    let mut extend_start = None;
    let v_overlap = &gene_overlaps[GeneType::V as usize];
    let j_overlap = &gene_overlaps[GeneType::J as usize];

    if let Some(v_seq_idx) = v_overlap.seq_idx {
        if let Some(anchor) = seqs.get(v_seq_idx).and_then(|seq| seq.info[2].start) {
            match map_v_cdr3_start_anchor(read, v_overlap, v_seq_idx, anchor, seqs)? {
                VAnchorMap::Located(position) => {
                    locate_start = Some(position);
                    strong = true;
                }
                VAnchorMap::Extend(position) => extend_start = Some(position),
                VAnchorMap::None => {}
            }
        }
    }

    if locate_start.is_none() && candidate_start + 8 >= len {
        let overrun = (candidate_start - len + 9).rem_euclid(3);
        candidate_start = if overrun != 0 {
            len - 12 + overrun
        } else {
            len - 9
        };
    }

    if locate_start.is_none() {
        locate_start = scan_cdr3_start_yyc(read, candidate_start, bound_start, 3);
    }
    if locate_start.is_none() {
        locate_start = scan_cdr3_start_yyc(read, candidate_start, bound_start, 1);
    }

    if locate_start.is_none() {
        if let Some(v_seq_idx) = v_overlap.seq_idx {
            if let Some(anchor) = seqs.get(v_seq_idx).and_then(|seq| seq.info[2].start) {
                locate_start = scan_cdr3_start_reference_prefix(
                    read,
                    candidate_start,
                    bound_start,
                    &seqs[v_seq_idx],
                    anchor,
                );
                if locate_start.is_some() {
                    strong = true;
                }
            }
        }
    }

    if locate_start.is_none() {
        locate_start = scan_cdr3_start_yxc(read, candidate_start, bound_start, 3)
            .or_else(|| scan_cdr3_start_yxc(read, candidate_start, bound_start, 1));

        if locate_start.is_none() && v_overlap.seq_idx.is_some() {
            locate_start = scan_cdr3_start_y_tg(read, candidate_start, bound_start, 0);
        }
    }

    if locate_start.is_none() {
        locate_start = scan_cdr3_start_xyc(read, candidate_start, bound_start, 3)
            .or_else(|| scan_cdr3_start_xyc(read, candidate_start, bound_start, 1));

        if locate_start.is_none() && v_overlap.seq_idx.is_some() {
            locate_start = scan_cdr3_start_y_tg(read, candidate_start, bound_start, 3);
        }
    }

    if locate_start.is_none() && (v_overlap.seq_idx.is_some() || candidate_start <= 18) {
        locate_start = scan_cdr3_start_codon(read, candidate_start, bound_start, 3);
    }

    if locate_start.is_none() && v_overlap.seq_idx.is_some() && j_overlap.seq_idx.is_some() {
        let mut expanded_start = candidate_end - 12;
        if let Some(extension) = extend_start {
            if extension >= 0 && extension < expanded_start {
                expanded_start = extension - (extension - candidate_start).rem_euclid(3);
            }
        }
        if expanded_start > candidate_start {
            locate_start = scan_expanded_cdr3_start_codon(read, expanded_start, candidate_start)
                .or_else(|| scan_expanded_cdr3_start_y_tg(read, expanded_start, candidate_start));
        }
    }

    if locate_start.is_none() && v_overlap.seq_idx.is_some() {
        locate_start = scan_cdr3_start_yyx(read, candidate_start, bound_start);
    }

    Ok(Cdr3StartLocation {
        position: locate_start,
        strong,
        extend_start,
    })
}

/// TRUST4 `SeqSet::AnnotateRead` CDR3 end-anchor location slice.
pub fn locate_annotate_read_cdr3_end(
    read: &[u8],
    window: Cdr3SearchWindow,
    start_location: Option<usize>,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    locate_partial_match_min_len: usize,
) -> Result<Cdr3EndLocation, Cdr3poError> {
    let len = annotation_coordinate(read.len())?;
    let mut adjust_end = window.candidate_end;
    let mut locate_end = None;
    let mut strong = false;
    let j_overlap = &gene_overlaps[GeneType::J as usize];

    if let Some(j_seq_idx) = j_overlap.seq_idx {
        if let Some(anchor) = seqs.get(j_seq_idx).and_then(|seq| seq.info[2].start) {
            if let Some(location) = map_j_cdr3_end_anchor(read, j_overlap, j_seq_idx, anchor, seqs)?
            {
                locate_end = Some(location.position);
                strong = location.strong;
            }
        }
    }

    let start_coordinate = start_location.map(annotation_coordinate).transpose()?;

    if let Some(start) = start_coordinate {
        adjust_end = window.candidate_end - (window.candidate_end - start).rem_euclid(3);
    }

    if locate_end.is_none() {
        locate_end = scan_cdr3_end_wfg_gg(read, adjust_end, window.bound_end, 3);
    }

    if locate_end.is_none() {
        adjust_end = window.candidate_end;
        locate_end = scan_cdr3_end_wfg_gg(read, adjust_end, window.bound_end, 1);
    }

    if locate_end.is_none() {
        if let Some(start) = start_coordinate {
            adjust_end = window.candidate_end - (window.candidate_end - start).rem_euclid(3);
            if adjust_end + 3 < start + 18 {
                adjust_end = start + 15;
            }
        }

        locate_end = scan_cdr3_end_t_g_g(read, adjust_end, window.bound_end, 3);

        if locate_end.is_none() {
            if let Some(j_seq_idx) = j_overlap.seq_idx {
                if let Some(anchor) = seqs.get(j_seq_idx).and_then(|seq| seq.info[2].start) {
                    locate_end = scan_cdr3_end_reference_suffix(
                        read,
                        window.candidate_end,
                        window.bound_end,
                        &seqs[j_seq_idx],
                        anchor,
                        locate_partial_match_min_len,
                    );
                    if locate_end.is_some() {
                        strong = true;
                    }
                }
            }
        }

        if locate_end.is_none() {
            locate_end = scan_cdr3_end_wfg_loose(read, adjust_end, window.bound_end, 3);
        }

        if locate_end.is_none() && window.candidate_end + 40 > len && window.bound_end == len - 2 {
            locate_end = scan_terminal_cdr3_end_wfg_g(read, window.bound_end);

            if locate_end.is_none() && j_overlap.seq_idx.is_none() {
                locate_end = scan_terminal_cdr3_end_wf_no_j(read, window.bound_end, start_location);
            }
        }

        if locate_end.is_none() {
            locate_end = scan_terminal_cdr3_end_aa(read, adjust_end, window.bound_end, 'W');
        }
        if locate_end.is_none() {
            locate_end = scan_terminal_cdr3_end_aa(read, adjust_end, window.bound_end, 'F');
        }
    }

    Ok(Cdr3EndLocation {
        position: locate_end,
        strong,
    })
}

/// TRUST4 `SeqSet::AnnotateRead` CDR3 endpoint validation and motif scoring slice.
#[allow(dead_code)]
pub fn score_annotate_read_cdr3(
    read: &[u8],
    mut start_location: Cdr3StartLocation,
    mut end_location: Cdr3EndLocation,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    force_partial: bool,
) -> Result<Option<Cdr3ScoredRegion>, Cdr3poError> {
    validate_and_reconcile_cdr3_endpoints(
        read,
        &mut start_location,
        &mut end_location,
        gene_overlaps,
        seqs,
    )?;
    score_annotate_read_cdr3_validated(
        read,
        start_location,
        end_location,
        gene_overlaps,
        seqs,
        contigs,
        force_partial,
    )
}

fn validate_and_reconcile_cdr3_endpoints(
    read: &[u8],
    start_location: &mut Cdr3StartLocation,
    end_location: &mut Cdr3EndLocation,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
) -> Result<(), Cdr3poError> {
    let mut locate_start = start_location
        .position
        .map(annotation_coordinate)
        .transpose()?;
    let mut locate_end = end_location
        .position
        .map(annotation_coordinate)
        .transpose()?;

    validate_cdr3_endpoint_span(&mut locate_start, &mut locate_end, gene_overlaps);
    reconcile_cdr3_middle_gap(
        read,
        &mut locate_start,
        &mut locate_end,
        start_location.strong,
        end_location.strong,
        gene_overlaps,
        seqs,
    )?;

    start_location.position = locate_start.and_then(|position| usize::try_from(position).ok());
    end_location.position = locate_end.and_then(|position| usize::try_from(position).ok());
    Ok(())
}

fn score_annotate_read_cdr3_validated(
    read: &[u8],
    start_location: Cdr3StartLocation,
    end_location: Cdr3EndLocation,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    force_partial: bool,
) -> Result<Option<Cdr3ScoredRegion>, Cdr3poError> {
    let len = annotation_coordinate(read.len())?;
    let locate_start = start_location
        .position
        .map(annotation_coordinate)
        .transpose()?;
    let locate_end = end_location
        .position
        .map(annotation_coordinate)
        .transpose()?;

    let Some(mut start) = locate_start else {
        return Ok(None);
    };
    let Some(locate_end) = locate_end else {
        return Ok(None);
    };
    let mut end = locate_end + 2;
    if end - start + 1 < 18 || end - start + 1 >= 7000 {
        return Ok(None);
    }

    let (mut score, left_anchor_count, right_anchor_count) =
        score_cdr3_anchor_motifs(read, start, locate_end, gene_overlaps, seqs)?;

    if start < 0 {
        start = end.rem_euclid(3);
        score = 0.0;
    }
    if end >= len {
        end = len - 1 - (len - start).rem_euclid(3);
        score = 0.0;
    }
    if start < 0 || end < start || end >= len {
        return Ok(None);
    }

    apply_cdr3_score_guards(
        read,
        start,
        end,
        locate_end,
        start_location.strong,
        end_location.strong,
        left_anchor_count,
        right_anchor_count,
        force_partial,
        gene_overlaps,
        seqs,
        contigs,
        &mut score,
    )?;

    if start_location.strong
        && end_location.strong
        && score < 50.0
        && start >= 0
        && locate_end + 2 < len
    {
        score = 50.0;
    }

    let Some((start, end, score)) = trim_cdr3_boundary_gaps_and_rescore(read, start, end, score)?
    else {
        return Ok(None);
    };

    let mut score = score;
    apply_cdr3_anchor_gap_guards(start, end, gene_overlaps, seqs, &mut score);
    apply_cdr3_cross_contig_score_guards(
        read,
        start,
        end,
        start_location.strong,
        end_location.strong,
        left_anchor_count,
        right_anchor_count,
        gene_overlaps,
        seqs,
        contigs,
        &mut score,
    )?;

    Ok(Some(Cdr3ScoredRegion {
        cdr3: Overlap {
            seq_idx: Some(0),
            read_start: start,
            read_end: end,
            similarity: score / 100.0,
            ..Overlap::default()
        },
        score,
        left_anchor_count,
        right_anchor_count,
    }))
}

/// TRUST4 `SeqSet::AnnotateRead` one-sided partial CDR3 endpoint inference before
/// the short-anchor gene rescue block.
pub fn infer_annotate_read_partial_cdr3_endpoints(
    read: &[u8],
    start_location: Cdr3StartLocation,
    end_location: Cdr3EndLocation,
    gene_overlaps: &[Overlap; 4],
    contigs: &[ContigInterval],
) -> Result<Cdr3EndpointReconciliation, Cdr3poError> {
    let mut locate_start = start_location
        .position
        .map(annotation_coordinate)
        .transpose()?;
    let mut locate_end = end_location
        .position
        .map(annotation_coordinate)
        .transpose()?;
    let mut remove_start = false;
    let mut remove_end = false;

    if let Some(end) = locate_end {
        let end_contig = contig_for_position(end, contigs);
        let end_contig_start = annotation_coordinate(end_contig.start)?;
        if locate_start.is_none()
            && gene_overlaps[GeneType::V as usize].seq_idx.is_none()
            && gene_overlaps[GeneType::J as usize].seq_idx.is_some()
            && end > 15 + end_contig_start
            && end <= 60 + end_contig_start
            && (end_location.strong || cdr3_end_has_wfg_gg(read, end))
        {
            // TRUST4 4032f90 SeqSet.hpp:7605 parity: J-only partial start intentionally uses
            // `locateE % 3` rather than offsetting by `contigs[eContigIdx].a`.
            let start = end.rem_euclid(3);
            let cdr_end = end + 2;
            if cdr_end - start + 1 >= 18 {
                let mut found_c = false;
                let mut position = start;
                while position <= start + 9 && cdr_end - position + 1 >= 18 {
                    if dna_to_aa_at_isize(read, position) == 'C' {
                        locate_start = Some(position);
                        found_c = true;
                        break;
                    }
                    position += 3;
                }
                if !found_c {
                    locate_start = Some(start);
                    remove_start = true;
                }
            } else {
                locate_start = None;
            }
        }
    } else if let Some(start) = locate_start {
        let start_contig = contig_for_position(start, contigs);
        let contig_end_exclusive = checked::checked_isize_add(
            annotation_coordinate(start_contig.end)?,
            1,
            "cdr3_coordinate",
            Cdr3poOperation::Annotation,
        )?;
        if gene_overlaps[GeneType::V as usize].seq_idx.is_some()
            && gene_overlaps[GeneType::J as usize].seq_idx.is_none()
            && start + 18 < contig_end_exclusive
            && start + 2 + 60 > contig_end_exclusive
            && (start_location.strong || cdr3_start_has_yyc(read, start))
        {
            let end = contig_end_exclusive - 3 - (contig_end_exclusive - 3 - start).rem_euclid(3);
            let cdr_end = end + 2;
            if cdr_end - start + 1 >= 18 {
                let mut found_wf = false;
                let mut position = cdr_end;
                while position >= cdr_end - 9 && position - start + 1 >= 18 {
                    if matches!(dna_to_aa_ending_at_isize(read, position), 'W' | 'F') {
                        locate_end = Some(position - 2);
                        found_wf = true;
                        break;
                    }
                    position -= 3;
                }
                if !found_wf {
                    locate_end = Some(end);
                    remove_end = true;
                }
            } else {
                locate_end = None;
            }
        }
    }

    Ok(Cdr3EndpointReconciliation {
        start_location: Cdr3StartLocation {
            position: locate_start.and_then(|position| usize::try_from(position).ok()),
            strong: start_location.strong,
            extend_start: start_location.extend_start,
        },
        end_location: Cdr3EndLocation {
            position: locate_end.and_then(|position| usize::try_from(position).ok()),
            strong: end_location.strong,
        },
        remove_start,
        remove_end,
        force_partial: false,
    })
}

/// TRUST4 `SeqSet::AnnotateRead` extremely short V/J anchor rescue around CDR3.
pub fn rescue_annotate_read_short_cdr3_anchors(
    read: &[u8],
    endpoints: Cdr3EndpointReconciliation,
    gene_overlaps: &mut [Overlap; 4],
    all_overlaps: &mut Vec<Overlap>,
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    locate_partial_match_min_len: usize,
) -> Result<Cdr3EndpointReconciliation, Cdr3poError> {
    let mut locate_start = endpoints
        .start_location
        .position
        .map(annotation_coordinate)
        .transpose()?;
    let mut locate_end = endpoints
        .end_location
        .position
        .map(annotation_coordinate)
        .transpose()?;
    let mut remove_start = endpoints.remove_start;
    let mut remove_end = endpoints.remove_end;
    let mut force_partial = endpoints.force_partial;

    if let Some(start) = locate_start {
        if start <= 18 && gene_overlaps[GeneType::V as usize].seq_idx.is_none() {
            if rescue_short_v_anchor(
                read,
                start,
                &mut locate_start,
                &mut remove_start,
                &mut force_partial,
                gene_overlaps,
                all_overlaps,
                seqs,
                locate_partial_match_min_len,
            )? {
                remove_start = false;
            }
        }
    }

    if let Some(end) = locate_end {
        let end_contig = contig_for_position(end, contigs);
        let dist_to_end = annotation_coordinate(end_contig.end)? - end;
        if dist_to_end <= 18 && gene_overlaps[GeneType::J as usize].seq_idx.is_none() {
            if rescue_short_j_anchor(
                read,
                end,
                &mut locate_end,
                &mut remove_end,
                &mut force_partial,
                gene_overlaps,
                all_overlaps,
                seqs,
                locate_partial_match_min_len,
            )? {
                remove_end = false;
            }
        }
    }

    if remove_start {
        locate_start = None;
    }
    if remove_end {
        locate_end = None;
    }

    Ok(Cdr3EndpointReconciliation {
        start_location: Cdr3StartLocation {
            position: locate_start.and_then(|position| usize::try_from(position).ok()),
            strong: endpoints.start_location.strong,
            extend_start: endpoints.start_location.extend_start,
        },
        end_location: Cdr3EndLocation {
            position: locate_end.and_then(|position| usize::try_from(position).ok()),
            strong: endpoints.end_location.strong,
        },
        remove_start,
        remove_end,
        force_partial,
    })
}

/// TRUST4 `SeqSet::AnnotateRead` final one-sided partial CDR3 creation.
pub fn infer_annotate_read_one_sided_partial_cdr3(
    read: &[u8],
    start_location: Cdr3StartLocation,
    end_location: Cdr3EndLocation,
    gene_overlaps: &[Overlap; 4],
    contigs: &[ContigInterval],
) -> Result<Option<Cdr3ScoredRegion>, Cdr3poError> {
    let len = annotation_coordinate(read.len())?;
    let locate_start = start_location
        .position
        .map(annotation_coordinate)
        .transpose()?;
    let locate_end = end_location
        .position
        .map(annotation_coordinate)
        .transpose()?;
    let v_overlap = &gene_overlaps[GeneType::V as usize];
    let j_overlap = &gene_overlaps[GeneType::J as usize];

    if let Some(mut end) = locate_end {
        let end_contig = contig_for_position(end, contigs);
        let end_contig_start = annotation_coordinate(end_contig.start)?;
        let v_j_different_contig = v_overlap.seq_idx.is_none()
            || get_contig_idx(v_overlap.read_start, contigs)
                != get_contig_idx(j_overlap.read_start, contigs);
        if locate_start.is_none()
            && j_overlap.seq_idx.is_some()
            && v_j_different_contig
            && end > 15 + end_contig_start
            && end <= 60 + end_contig_start
            && (end_location.strong || cdr3_end_has_wfg_gg(read, end))
        {
            while end + 2 >= len {
                end -= 3;
            }
            let mut start = end_contig_start + (end - end_contig_start).rem_euclid(3);
            let cdr_end = end + 2;
            if cdr_end - start + 1 >= 18 {
                let mut position = start;
                while position <= start + 9 && cdr_end - position + 1 >= 18 {
                    if dna_to_aa_at_isize(read, position) == 'C' {
                        start = position;
                        break;
                    }
                    position += 3;
                }
                if start + 2 < annotation_coordinate(j_overlap.read_start)? {
                    return Ok(Some(zero_score_cdr3_region(
                        checked::isize_to_usize(
                            start,
                            "cdr3_coordinate",
                            Cdr3poOperation::Annotation,
                        )?,
                        checked::isize_to_usize(
                            cdr_end,
                            "cdr3_coordinate",
                            Cdr3poOperation::Annotation,
                        )?,
                    )));
                }
            }
        }
    } else if let Some(mut start) = locate_start {
        let start_contig = contig_for_position(start, contigs);
        let start_contig_end = annotation_coordinate(start_contig.end)?;
        let v_j_different_contig = j_overlap.seq_idx.is_none()
            || get_contig_idx(v_overlap.read_start, contigs)
                != get_contig_idx(j_overlap.read_start, contigs);
        if v_overlap.seq_idx.is_some()
            && v_j_different_contig
            && start + 18 < start_contig_end + 1
            && start + 2 + 60 > start_contig_end + 1
            && (start_location.strong || cdr3_start_has_yyc(read, start))
        {
            while start < 0 {
                start += 3;
            }
            let locate_end = start_contig_end - 2 - (start_contig_end - 2 - start).rem_euclid(3);
            let mut cdr_end = locate_end + 2;
            if cdr_end - start + 1 >= 18 {
                let mut position = cdr_end;
                while position >= cdr_end - 9 && position - start + 1 >= 18 {
                    if matches!(dna_to_aa_ending_at_isize(read, position), 'W' | 'F') {
                        cdr_end = position;
                        break;
                    }
                    position -= 3;
                }
                if cdr_end - 2 > annotation_coordinate(v_overlap.read_end)? {
                    return Ok(Some(zero_score_cdr3_region(
                        checked::isize_to_usize(
                            start,
                            "cdr3_coordinate",
                            Cdr3poOperation::Annotation,
                        )?,
                        checked::isize_to_usize(
                            cdr_end,
                            "cdr3_coordinate",
                            Cdr3poOperation::Annotation,
                        )?,
                    )));
                }
            }
        }
    }

    Ok(None)
}

/// TRUST4 `SeqSet::AnnotateRead` CDR3 inference orchestration over ported slices.
pub fn infer_annotate_read_cdr3(
    read: &[u8],
    gene_overlaps: &mut [Overlap; 4],
    all_overlaps: &mut Vec<Overlap>,
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    locate_partial_match_min_len: usize,
) -> Result<Option<Cdr3ScoredRegion>, Cdr3poError> {
    let window = infer_annotate_read_cdr3_search_window(read, gene_overlaps, seqs)?;
    let mut start_location = locate_annotate_read_cdr3_start(read, window, gene_overlaps, seqs)?;
    let mut end_location = locate_annotate_read_cdr3_end(
        read,
        window,
        start_location.position,
        gene_overlaps,
        seqs,
        locate_partial_match_min_len,
    )?;
    // TRUST4 4032f90 SeqSet.hpp:7553-7588 validates endpoint span and reconciles middle gaps
    // before partial-endpoint inference, short-anchor rescue, scoring, and one-sided partial CDR3.
    validate_and_reconcile_cdr3_endpoints(
        read,
        &mut start_location,
        &mut end_location,
        gene_overlaps,
        seqs,
    )?;
    let endpoints = infer_annotate_read_partial_cdr3_endpoints(
        read,
        start_location,
        end_location,
        gene_overlaps,
        contigs,
    )?;
    let endpoints = rescue_annotate_read_short_cdr3_anchors(
        read,
        endpoints,
        gene_overlaps,
        all_overlaps,
        seqs,
        contigs,
        locate_partial_match_min_len,
    )?;

    let scored = score_annotate_read_cdr3_validated(
        read,
        endpoints.start_location,
        endpoints.end_location,
        gene_overlaps,
        seqs,
        contigs,
        endpoints.force_partial,
    )?;
    if scored.is_some() {
        return Ok(scored);
    }

    infer_annotate_read_one_sided_partial_cdr3(
        read,
        endpoints.start_location,
        endpoints.end_location,
        gene_overlaps,
        contigs,
    )
}

fn validate_cdr3_endpoint_span(
    locate_start: &mut Option<isize>,
    locate_end: &mut Option<isize>,
    gene_overlaps: &[Overlap; 4],
) {
    let (Some(start), Some(end)) = (*locate_start, *locate_end) else {
        return;
    };
    let length = end + 2 - start + 1;
    let has_v = gene_overlaps[GeneType::V as usize].seq_idx.is_some();
    let has_j = gene_overlaps[GeneType::J as usize].seq_idx.is_some();

    if length < 18 {
        if !has_v && has_j {
            *locate_start = None;
        } else if has_v && !has_j {
            *locate_end = None;
        }
    } else if length >= 180 && (!has_v || !has_j) {
        *locate_start = None;
        *locate_end = None;
    }
}

fn reconcile_cdr3_middle_gap(
    read: &[u8],
    locate_start: &mut Option<isize>,
    locate_end: &mut Option<isize>,
    strong_start: bool,
    strong_end: bool,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
) -> Result<(), Cdr3poError> {
    let (Some(start), Some(end)) = (*locate_start, *locate_end) else {
        return Ok(());
    };
    let v_overlap = &gene_overlaps[GeneType::V as usize];
    let j_overlap = &gene_overlaps[GeneType::J as usize];
    let (Some(v_seq_idx), Some(j_seq_idx)) = (v_overlap.seq_idx, j_overlap.seq_idx) else {
        return Ok(());
    };
    let (Some(v_anchor), Some(j_anchor)) = (
        seqs.get(v_seq_idx).and_then(|seq| seq.info[2].start),
        seqs.get(j_seq_idx).and_then(|seq| seq.info[2].start),
    ) else {
        return Ok(());
    };

    let end = checked::checked_isize_add(end, 2, "cdr3_coordinate", Cdr3poOperation::Annotation)?;
    for position in start..=end {
        let base = base_at_isize(read, position);
        if matches!(base, Some(b'M') | Some(0) | None) {
            if strong_end && v_overlap.seq_end < v_anchor {
                *locate_start = None;
            }
            if strong_start && j_overlap.seq_start > j_anchor {
                *locate_end = None;
            }
        }
        if matches!(base, Some(0) | None) {
            break;
        }
    }
    Ok(())
}

fn score_cdr3_anchor_motifs(
    read: &[u8],
    start: isize,
    locate_end: isize,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
) -> Result<(f64, usize, usize), Cdr3poError> {
    let mut score = 0.0;
    let mut left_anchor_count = 0usize;
    let mut right_anchor_count = 0usize;

    if let Some(v_seq_idx) = gene_overlaps[GeneType::V as usize].seq_idx {
        if let Some(v_anchor) = seqs.get(v_seq_idx).and_then(|seq| seq.info[2].start) {
            let v_seq = &seqs[v_seq_idx];
            if start - 6 > 0
                && v_anchor >= 6
                && dna_to_aa_at_isize(read, start - 6)
                    == dna_to_aa_at(&v_seq.consensus, v_anchor - 6)
            {
                score += 100.0 / 6.0;
                left_anchor_count += 1;
            }
            if start - 3 > 0
                && v_anchor >= 3
                && dna_to_aa_at_isize(read, start - 3)
                    == dna_to_aa_at(&v_seq.consensus, v_anchor - 3)
            {
                score += 100.0 / 6.0;
                left_anchor_count += 1;
            }
            if v_anchor + 2 < v_seq.consensus.len()
                && dna_to_aa_at_isize(read, start) == dna_to_aa_at(&v_seq.consensus, v_anchor)
            {
                score += 100.0 / 6.0;
                left_anchor_count += 1;
            }
        } else {
            score += score_cdr3_left_motif_without_v_anchor(read, start, &mut left_anchor_count);
        }
    } else {
        score += score_cdr3_left_motif_without_v_anchor(read, start, &mut left_anchor_count);
    }

    let len = annotation_coordinate(read.len())?;
    if locate_end + 2 < len && matches!(dna_to_aa_at_isize(read, locate_end), 'W' | 'F') {
        score += 100.0 / 6.0;
        right_anchor_count += 1;
    }
    if locate_end + 5 < len && dna_to_aa_at_isize(read, locate_end + 3) == 'G' {
        score += 100.0 / 6.0;
        right_anchor_count += 1;
    }
    if locate_end + 11 < len && dna_to_aa_at_isize(read, locate_end + 9) == 'G' {
        score += 100.0 / 6.0;
        right_anchor_count += 1;
    }

    Ok((score, left_anchor_count, right_anchor_count))
}

fn score_cdr3_left_motif_without_v_anchor(
    read: &[u8],
    start: isize,
    left_anchor_count: &mut usize,
) -> f64 {
    let mut score = 0.0;
    if start - 6 > 0 && dna_to_aa_at_isize(read, start - 6) == 'Y' {
        score += 100.0 / 6.0;
        *left_anchor_count += 1;
    }
    if start - 3 > 0 && dna_to_aa_at_isize(read, start - 3) == 'Y' {
        score += 100.0 / 6.0;
        *left_anchor_count += 1;
    }
    if dna_to_aa_at_isize(read, start) == 'C' {
        score += 100.0 / 6.0;
        *left_anchor_count += 1;
    }
    score
}

#[allow(clippy::too_many_arguments)]
fn apply_cdr3_score_guards(
    read: &[u8],
    start: isize,
    end: isize,
    locate_end: isize,
    strong_start: bool,
    strong_end: bool,
    left_anchor_count: usize,
    right_anchor_count: usize,
    force_partial: bool,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    score: &mut f64,
) -> Result<(), Cdr3poError> {
    let len = annotation_coordinate(read.len())?;
    let v_overlap = &gene_overlaps[GeneType::V as usize];
    let j_overlap = &gene_overlaps[GeneType::J as usize];
    let has_v = v_overlap.seq_idx.is_some();
    let has_j = j_overlap.seq_idx.is_some();
    let v_read_end = annotation_coordinate(v_overlap.read_end)?;
    let j_read_start = annotation_coordinate(j_overlap.read_start)?;

    if *score < 99.0 && ((left_anchor_count < 3 && !has_v) || (right_anchor_count < 3 && !has_j)) {
        *score = 0.0;
    } else if end + 6 >= len
        && locate_end + 2 < len
        && !matches!(dna_to_aa_at_isize(read, locate_end), 'W' | 'F')
    {
        *score = 0.0;
    } else if *score < 99.0
        && v_overlap.seq_idx.is_some()
        && v_overlap.seq_start > 100
        && v_overlap.read_start > 100
        && (!strong_start || left_anchor_count < 3)
    {
        *score = 0.0;
    } else if v_cdr3_anchor_too_far_left(
        start,
        strong_start,
        left_anchor_count,
        v_overlap,
        seqs,
        contigs,
        *score,
    )? {
        *score = 0.0;
    } else if j_cdr3_anchor_too_far_right(
        end,
        strong_end,
        right_anchor_count,
        j_overlap,
        seqs,
        contigs,
        *score,
    )? {
        *score = 0.0;
    } else if !has_v && has_j && start >= j_read_start {
        *score = 0.0;
    } else if has_v && !has_j && end <= v_read_end {
        *score = 0.0;
    } else if !has_v && has_j {
        let contig = contig_containing_or_after(start, contigs)?;
        let score_is_invalid = match contig {
            Some(contig) => start - 50 >= annotation_coordinate(contig.start)?,
            None => true,
        };
        if score_is_invalid {
            *score = 0.0;
        }
    } else if has_v && !has_j {
        let contig = contig_containing_or_before(end, contigs)?;
        let score_is_invalid = match contig {
            Some(contig) => {
                end + 50 <= annotation_coordinate(contig.end)? && right_anchor_count < 3
            }
            None => true,
        };
        if score_is_invalid {
            *score = 0.0;
        }
    } else if force_partial {
        *score = 0.0;
    }
    Ok(())
}

fn v_cdr3_anchor_too_far_left(
    start: isize,
    strong_start: bool,
    left_anchor_count: usize,
    v_overlap: &Overlap,
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    score: f64,
) -> Result<bool, Cdr3poError> {
    if score >= 99.0 || v_overlap.seq_idx.is_none() || strong_start && left_anchor_count >= 3 {
        return Ok(false);
    }
    let Some(seq_idx) = v_overlap.seq_idx else {
        return Ok(false);
    };
    let Some(seq) = seqs.get(seq_idx) else {
        return Ok(false);
    };
    let Some(anchor) = seq.info[2].start else {
        return Ok(false);
    };
    let start =
        checked::isize_to_usize(start.max(0), "cdr3_coordinate", Cdr3poOperation::Annotation)?;
    if get_contig_idx(v_overlap.read_end, contigs) != get_contig_idx(start, contigs) {
        return Ok(false);
    }

    let projected_seq_end = annotation_coordinate(v_overlap.seq_end)?
        + (annotation_coordinate(start)? - annotation_coordinate(v_overlap.read_end)?);
    Ok(projected_seq_end + 5 < annotation_coordinate(anchor)?
        || projected_seq_end + 51 < annotation_coordinate(seq.consensus.len())?)
}

fn j_cdr3_anchor_too_far_right(
    end: isize,
    strong_end: bool,
    right_anchor_count: usize,
    j_overlap: &Overlap,
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    score: f64,
) -> Result<bool, Cdr3poError> {
    if score >= 99.0 || j_overlap.seq_idx.is_none() || strong_end && right_anchor_count >= 3 {
        return Ok(false);
    }
    let Some(seq_idx) = j_overlap.seq_idx else {
        return Ok(false);
    };
    let Some(seq) = seqs.get(seq_idx) else {
        return Ok(false);
    };
    let Some(anchor) = seq.info[2].start else {
        return Ok(false);
    };
    let end = checked::isize_to_usize(end.max(0), "cdr3_coordinate", Cdr3poOperation::Annotation)?;
    if get_contig_idx(j_overlap.read_start, contigs) != get_contig_idx(end, contigs) {
        return Ok(false);
    }

    Ok(annotation_coordinate(j_overlap.seq_start)?
        + ((annotation_coordinate(end)? - 2) - annotation_coordinate(j_overlap.read_start)?)
        - 5
        > annotation_coordinate(anchor)?)
}

fn trim_cdr3_boundary_gaps_and_rescore(
    read: &[u8],
    mut start: isize,
    mut end: isize,
    mut score: f64,
) -> Result<Option<(usize, usize, f64)>, Cdr3poError> {
    if score > 0.0 {
        if base_at_isize(read, start) == Some(b'M') {
            while base_at_isize(read, start) == Some(b'M') && start <= end {
                start += 3;
            }
            score = 0.0;
            if start >= end {
                return Ok(None);
            }
        }
        if base_at_isize(read, end) == Some(b'M') {
            while base_at_isize(read, end) == Some(b'M') && end >= start {
                end -= 3;
            }
            score = 0.0;
            if end <= start {
                return Ok(None);
            }
        }

        let mut n_count = 0usize;
        for position in start..=end {
            match base_at_isize(read, position) {
                Some(b'N') => {
                    n_count += 1;
                    if n_count >= 2 {
                        score = 0.0;
                        break;
                    }
                }
                Some(b'M') => {
                    score = 0.0;
                    break;
                }
                _ => {}
            }
        }
    }

    Ok(Some((
        checked::isize_to_usize(start, "cdr3_coordinate", Cdr3poOperation::Annotation)?,
        checked::isize_to_usize(end, "cdr3_coordinate", Cdr3poOperation::Annotation)?,
        score,
    )))
}

fn apply_cdr3_anchor_gap_guards(
    start: usize,
    end: usize,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    score: &mut f64,
) {
    let v_overlap = &gene_overlaps[GeneType::V as usize];
    if let Some(v_seq_idx) = v_overlap.seq_idx {
        if let Some(anchor) = seqs.get(v_seq_idx).and_then(|seq| seq.info[2].start) {
            if v_overlap.seq_end >= anchor + 2 && start > v_overlap.read_end {
                *score = 0.0;
            }
        }
    }

    let j_overlap = &gene_overlaps[GeneType::J as usize];
    if let Some(j_seq_idx) = j_overlap.seq_idx {
        if let Some(anchor) = seqs.get(j_seq_idx).and_then(|seq| seq.info[2].start) {
            if j_overlap.seq_start <= anchor && end < j_overlap.read_start {
                *score = 0.0;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn apply_cdr3_cross_contig_score_guards(
    read: &[u8],
    start: usize,
    end: usize,
    strong_start: bool,
    strong_end: bool,
    left_anchor_count: usize,
    right_anchor_count: usize,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    score: &mut f64,
) -> Result<(), Cdr3poError> {
    if *score >= 100.0 {
        return Ok(());
    }

    let v_overlap = &gene_overlaps[GeneType::V as usize];
    if v_overlap.seq_idx.is_some() && left_anchor_count < 3 && !strong_start {
        for contig_idx in 1..contigs.len() {
            let contig = contigs[contig_idx];
            if start < contig.start || start > contig.end {
                continue;
            }
            if v_overlap.read_end <= contigs[contig_idx - 1].end
                && !cdr3_v_anchor_matches_across_gap(read, start, v_overlap, seqs)?
            {
                *score = 0.0;
            }
            break;
        }
    }

    // TRUST4 4032f90 SeqSet.hpp:8250 parity: `for (i = contigCnt - 2; i > 0; --i)` intentionally
    // requires `contigs.len() >= 3` and excludes `contig_idx == 0` on the J side.
    let j_overlap = &gene_overlaps[GeneType::J as usize];
    if j_overlap.seq_idx.is_some() && right_anchor_count < 3 && !strong_end && contigs.len() >= 3 {
        for contig_idx in (1..=contigs.len() - 2).rev() {
            let contig = contigs[contig_idx];
            if end < contig.start || end > contig.end {
                continue;
            }
            if j_overlap.read_start >= contigs[contig_idx + 1].start
                && !cdr3_j_anchor_matches_across_gap(read, end, j_overlap, seqs)?
            {
                *score = 0.0;
            }
            break;
        }
    }
    Ok(())
}

fn cdr3_v_anchor_matches_across_gap(
    read: &[u8],
    start: usize,
    v_overlap: &Overlap,
    seqs: &[SeqWrapper],
) -> Result<bool, Cdr3poError> {
    let Some(seq_idx) = v_overlap.seq_idx else {
        return Ok(true);
    };
    let Some(seq) = seqs.get(seq_idx) else {
        return Ok(true);
    };
    let Some(anchor) = seq.info[2].start else {
        return Ok(true);
    };

    let mut match_count = 0usize;
    let mut hit_len = 0usize;
    let mut right_match = 0usize;
    let mut read_pos = start;
    let mut seq_pos = anchor;
    while read_pos < read.len() && seq_pos < seq.consensus.len() {
        if read[read_pos] == seq.consensus[seq_pos] {
            right_match += 1;
            if (right_match as f64) / (read_pos - start + 1) as f64 >= 0.75 {
                match_count = right_match;
                hit_len = read_pos - start + 1;
            }
        }
        read_pos += 1;
        seq_pos += 1;
    }

    let mut read_pos = annotation_coordinate(start)? - 1;
    let mut seq_pos = annotation_coordinate(anchor)? - 1;
    while read_pos >= 0 && seq_pos >= 0 {
        let read_index =
            checked::isize_to_usize(read_pos, "cdr3_coordinate", Cdr3poOperation::Annotation)?;
        let seq_index =
            checked::isize_to_usize(seq_pos, "cdr3_coordinate", Cdr3poOperation::Annotation)?;
        if read.get(read_index) == Some(&b'M') {
            break;
        }
        if read_index < read.len()
            && seq_index < seq.consensus.len()
            && read[read_index] == seq.consensus[seq_index]
        {
            match_count += 1;
        }
        hit_len += 1;
        read_pos -= 1;
        seq_pos -= 1;
    }

    let similarity = if seq.name.starts_with('I') { 0.8 } else { 0.9 };
    Ok(hit_len > 9 && (match_count as f64) / (hit_len as f64) >= similarity)
}

fn cdr3_j_anchor_matches_across_gap(
    read: &[u8],
    end: usize,
    j_overlap: &Overlap,
    seqs: &[SeqWrapper],
) -> Result<bool, Cdr3poError> {
    let Some(seq_idx) = j_overlap.seq_idx else {
        return Ok(true);
    };
    let Some(seq) = seqs.get(seq_idx) else {
        return Ok(true);
    };
    let Some(anchor) = seq.info[2].start else {
        return Ok(true);
    };

    let mut match_count = 0usize;
    let mut hit_len = 0usize;
    let mut left_match = 0usize;
    let mut read_pos = annotation_coordinate(end)?;
    let mut seq_pos = annotation_coordinate(anchor)? + 2;
    while read_pos >= 0 && seq_pos >= 0 {
        let read_index =
            checked::isize_to_usize(read_pos, "cdr3_coordinate", Cdr3poOperation::Annotation)?;
        let seq_index =
            checked::isize_to_usize(seq_pos, "cdr3_coordinate", Cdr3poOperation::Annotation)?;
        if read_index < read.len()
            && seq_index < seq.consensus.len()
            && read[read_index] == seq.consensus[seq_index]
        {
            left_match += 1;
            if (left_match as f64) / (end - read_index + 1) as f64 >= 0.75 {
                match_count = left_match;
                hit_len = end - read_index + 1;
            }
        }
        read_pos -= 1;
        seq_pos -= 1;
    }

    let mut read_pos = end + 1;
    let mut seq_pos = anchor + 3;
    while read_pos < read.len() && seq_pos < seq.consensus.len() {
        if read[read_pos] == b'M' {
            break;
        }
        if read[read_pos] == seq.consensus[seq_pos] {
            match_count += 1;
        }
        hit_len += 1;
        read_pos += 1;
        seq_pos += 1;
    }

    let similarity = if seq.name.starts_with('I') { 0.8 } else { 0.9 };
    Ok(hit_len > 9 && (match_count as f64) / (hit_len as f64) >= similarity)
}

fn contig_for_position(position: isize, contigs: &[ContigInterval]) -> ContigInterval {
    let idx = usize::try_from(position)
        .ok()
        .map(|position| get_contig_idx(position, contigs))
        .unwrap_or(0);
    contigs.get(idx).copied().unwrap_or_default()
}

fn cdr3_end_has_wfg_gg(read: &[u8], end: isize) -> bool {
    end.checked_add(11)
        .and_then(|last| usize::try_from(last).ok())
        .is_some_and(|last| last < read.len())
        && matches!(dna_to_aa_at_isize(read, end), 'W' | 'F')
        && dna_to_aa_at_isize(read, end + 3) == 'G'
        && dna_to_aa_at_isize(read, end + 9) == 'G'
}

fn cdr3_start_has_yyc(read: &[u8], start: isize) -> bool {
    start - 6 >= 0
        && dna_to_aa_at_isize(read, start) == 'C'
        && dna_to_aa_at_isize(read, start - 3) == 'Y'
        && dna_to_aa_at_isize(read, start - 6) == 'Y'
}

fn dna_to_aa_ending_at_isize(read: &[u8], end: isize) -> char {
    dna_to_aa_at_isize(read, end - 2)
}

fn zero_score_cdr3_region(start: usize, end: usize) -> Cdr3ScoredRegion {
    Cdr3ScoredRegion {
        cdr3: Overlap {
            seq_idx: Some(0),
            read_start: start,
            read_end: end,
            similarity: 0.0,
            ..Overlap::default()
        },
        score: 0.0,
        left_anchor_count: 0,
        right_anchor_count: 0,
    }
}

#[allow(clippy::too_many_arguments)]
fn rescue_short_v_anchor(
    read: &[u8],
    locate_start: isize,
    adjusted_locate_start: &mut Option<isize>,
    remove_start: &mut bool,
    force_partial: &mut bool,
    gene_overlaps: &mut [Overlap; 4],
    all_overlaps: &mut Vec<Overlap>,
    seqs: &[SeqWrapper],
    locate_partial_match_min_len: usize,
) -> Result<bool, Cdr3poError> {
    let (anchor_seq_idx, anchor_type) =
        if let Some(seq_idx) = gene_overlaps[GeneType::J as usize].seq_idx {
            (Some(seq_idx), Some(GeneType::J))
        } else if let Some(seq_idx) = gene_overlaps[GeneType::C as usize].seq_idx {
            (Some(seq_idx), Some(GeneType::C))
        } else {
            (None, None)
        };

    let mut best_match_count = 0usize;
    let mut best_hit_len = 0usize;
    let mut best_read_start = 0usize;
    let mut best_tags = checked::try_vec_with_capacity(
        seqs.len(),
        "annotation_anchor_rescue_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for (seq_idx, seq) in seqs.iter().enumerate() {
        if seq.gene_type() != Some(GeneType::V) {
            continue;
        }
        let Some(anchor) = seq.info[2].start else {
            continue;
        };
        if anchor >= seq.consensus.len() {
            continue;
        }
        let mut gene_offset = anchor;
        let locate_start_usize = checked::isize_to_usize(
            locate_start,
            "annotation_anchor_rescue_coordinate",
            Cdr3poOperation::Annotation,
        )?;
        if locate_start_usize < read.len() {
            if let Some(partial) = locate_partial_suf_pref_exact_match(
                &seq.consensus[anchor..],
                &read[locate_start_usize..],
                locate_partial_match_min_len,
            ) {
                gene_offset = anchor + partial.offset;
            }
        }

        let mut match_count = 0usize;
        let mut hit_len = 0usize;
        let mut read_pos = locate_start - 1;
        let mut seq_pos = annotation_coordinate(gene_offset)? - 1;
        while read_pos >= 0 && seq_pos >= 0 {
            let read_index = checked::isize_to_usize(
                read_pos,
                "annotation_anchor_rescue_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            let seq_index = checked::isize_to_usize(
                seq_pos,
                "annotation_anchor_rescue_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            if read.get(read_index) == Some(&b'M') {
                break;
            }
            if read_index < read.len()
                && seq_index < seq.consensus.len()
                && read[read_index] == seq.consensus[seq_index]
            {
                match_count += 1;
            }
            hit_len += 1;
            read_pos -= 1;
            seq_pos -= 1;
        }
        let read_start = checked::isize_to_usize(
            read_pos + 1,
            "annotation_anchor_rescue_coordinate",
            Cdr3poOperation::Annotation,
        )?;

        let mut read_pos = locate_start_usize;
        let mut seq_pos = gene_offset;
        while read_pos < read.len() && seq_pos < seq.consensus.len() {
            if seq.consensus[seq_pos] != read[read_pos] {
                break;
            }
            match_count += 1;
            hit_len += 1;
            read_pos += 1;
            seq_pos += 1;
        }

        if match_count > best_match_count
            || (match_count == best_match_count && (best_hit_len == 0 || hit_len < best_hit_len))
        {
            best_match_count = match_count;
            best_hit_len = hit_len;
            best_read_start = read_start;
            best_tags.clear();
            checked::try_push(
                &mut best_tags,
                (seq_idx, gene_offset),
                "annotation_anchor_rescue_bytes",
                Cdr3poOperation::Annotation,
            )?;
        } else if match_count == best_match_count && hit_len == best_hit_len {
            checked::try_push(
                &mut best_tags,
                (seq_idx, gene_offset),
                "annotation_anchor_rescue_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    }

    if best_hit_len <= 9 || (best_match_count as f64) / (best_hit_len as f64) < 0.91 {
        return Ok(false);
    }

    let original_locate_start = locate_start;
    let locate_start_usize = checked::isize_to_usize(
        original_locate_start,
        "annotation_anchor_rescue_coordinate",
        Cdr3poOperation::Annotation,
    )?;
    let mut selected = false;
    // TRUST4 4032f90 SeqSet.hpp:7738-7764 keeps a single scalar `readStart` across tied
    // `bestTags`; preserve that behavior for exact parity on valid ties, filter incompatible
    // chains first, and skip any tie whose scalar-derived coordinate falls out of bounds.
    for (seq_idx, gene_offset) in best_tags {
        if let Some(anchor_seq_idx) = anchor_seq_idx {
            if !seqs_share_chain_or_explicit_non_imgt(&seqs[seq_idx], &seqs[anchor_seq_idx]) {
                continue;
            }
        }
        let Some(read_end) = best_read_start.checked_add(best_hit_len - 1) else {
            continue;
        };
        if read_end >= read.len() {
            continue;
        }
        let Some(read_prefix) = locate_start_usize.checked_sub(best_read_start) else {
            continue;
        };
        let Some(seq_start) = gene_offset.checked_sub(read_prefix) else {
            continue;
        };
        let Some(seq_end) = seq_start.checked_add(best_hit_len - 1) else {
            continue;
        };
        if seq_end >= seqs[seq_idx].consensus.len() {
            continue;
        }
        if let Some(anchor_type) = anchor_type {
            if read_end > gene_overlaps[anchor_type as usize].read_start {
                continue;
            }
        }
        let overlap = Overlap {
            seq_idx: Some(seq_idx),
            read_start: best_read_start,
            read_end,
            seq_start,
            seq_end,
            match_count: checked::usize_to_i32_scaled(
                best_match_count,
                2,
                "annotation_anchor_rescue_score",
                Cdr3poOperation::Annotation,
            )?,
            similarity: best_match_count as f64 / best_hit_len as f64,
            ..Overlap::default()
        };

        if !selected {
            gene_overlaps[GeneType::V as usize] =
                clone_overlap(&overlap, "annotation_overlap_bytes")?;
            if seqs[seq_idx].info[2].start != Some(gene_offset) {
                let diff = annotation_coordinate(gene_offset)?
                    - annotation_coordinate(seqs[seq_idx].info[2].start.unwrap_or(gene_offset))?;
                let adjusted = locate_start - diff;
                if adjusted >= annotation_coordinate(overlap.read_start)?
                    && adjusted <= annotation_coordinate(overlap.read_end)?
                {
                    *adjusted_locate_start = Some(adjusted);
                    *remove_start = false;
                }
            }
            if *remove_start && seqs[seq_idx].info[2].start != Some(gene_offset) {
                *force_partial = true;
            }
            selected = true;
        }
        checked::try_push(
            all_overlaps,
            overlap,
            "annotation_overlap_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    Ok(selected)
}

#[allow(clippy::too_many_arguments)]
fn rescue_short_j_anchor(
    read: &[u8],
    locate_end: isize,
    adjusted_locate_end: &mut Option<isize>,
    remove_end: &mut bool,
    force_partial: &mut bool,
    gene_overlaps: &mut [Overlap; 4],
    all_overlaps: &mut Vec<Overlap>,
    seqs: &[SeqWrapper],
    locate_partial_match_min_len: usize,
) -> Result<bool, Cdr3poError> {
    let read_len = annotation_coordinate(read.len())?;
    if locate_end < 0 || locate_end >= read_len {
        return Ok(false);
    }

    let (anchor_seq_idx, anchor_type) =
        if let Some(seq_idx) = gene_overlaps[GeneType::V as usize].seq_idx {
            (Some(seq_idx), Some(GeneType::V))
        } else if let Some(seq_idx) = gene_overlaps[GeneType::C as usize].seq_idx {
            (Some(seq_idx), Some(GeneType::C))
        } else {
            (None, None)
        };

    let mut best_match_count = 0usize;
    let mut best_hit_len = 0usize;
    let mut best_read_end = 0usize;
    let mut best_tags = checked::try_vec_with_capacity(
        seqs.len(),
        "annotation_anchor_rescue_bytes",
        Cdr3poOperation::Annotation,
    )?;

    for (seq_idx, seq) in seqs.iter().enumerate() {
        if seq.gene_type() != Some(GeneType::J) {
            continue;
        }
        let Some(anchor) = seq.info[2].start else {
            continue;
        };
        if anchor >= seq.consensus.len() {
            continue;
        }
        let mut gene_offset = anchor;
        if locate_end >= 0 && locate_end < read_len {
            let locate_end_usize = checked::isize_to_usize(
                locate_end,
                "annotation_anchor_rescue_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            if let Some(partial) = locate_partial_suf_suf_exact_match(
                &seq.consensus[..=anchor],
                &read[..=locate_end_usize],
                locate_partial_match_min_len,
            ) {
                gene_offset = partial.offset + partial.match_len - 1;
            }
        }

        let mut match_count = 0usize;
        let mut hit_len = 0usize;
        let mut read_pos = locate_end + 1;
        let mut seq_pos = annotation_coordinate(gene_offset)? + 1;
        let seq_len = annotation_coordinate(seq.consensus.len())?;
        while read_pos < read_len && seq_pos < seq_len {
            let read_index = checked::isize_to_usize(
                read_pos,
                "annotation_anchor_rescue_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            let seq_index = checked::isize_to_usize(
                seq_pos,
                "annotation_anchor_rescue_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            if read.get(read_index) == Some(&b'M') {
                break;
            }
            if read_index < read.len()
                && seq_index < seq.consensus.len()
                && read[read_index] == seq.consensus[seq_index]
            {
                match_count += 1;
            }
            hit_len += 1;
            read_pos += 1;
            seq_pos += 1;
        }
        let read_end = checked::isize_to_usize(
            (read_pos - 1).max(0),
            "annotation_anchor_rescue_coordinate",
            Cdr3poOperation::Annotation,
        )?;

        let mut read_pos = locate_end;
        let mut seq_pos = annotation_coordinate(gene_offset)?;
        while read_pos >= 0 && read_pos < read_len && seq_pos >= 0 {
            let read_index = checked::isize_to_usize(
                read_pos,
                "annotation_anchor_rescue_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            let seq_index = checked::isize_to_usize(
                seq_pos,
                "annotation_anchor_rescue_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            if read[read_index] != seq.consensus[seq_index] {
                break;
            }
            match_count += 1;
            hit_len += 1;
            read_pos -= 1;
            seq_pos -= 1;
        }

        if match_count > best_match_count
            || (match_count == best_match_count && (best_hit_len == 0 || hit_len < best_hit_len))
        {
            best_match_count = match_count;
            best_hit_len = hit_len;
            best_read_end = read_end;
            best_tags.clear();
            checked::try_push(
                &mut best_tags,
                (seq_idx, gene_offset),
                "annotation_anchor_rescue_bytes",
                Cdr3poOperation::Annotation,
            )?;
        } else if match_count == best_match_count && hit_len == best_hit_len {
            checked::try_push(
                &mut best_tags,
                (seq_idx, gene_offset),
                "annotation_anchor_rescue_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }
    }

    if best_hit_len <= 9 || (best_match_count as f64) / (best_hit_len as f64) < 0.9 {
        return Ok(false);
    }

    let original_locate_end = locate_end;
    let mut selected = false;
    // TRUST4 4032f90 SeqSet.hpp:7887-7914 keeps a single scalar `readEnd` across tied
    // `bestTags`; preserve that behavior for exact parity on valid ties, filter incompatible
    // chains first, and skip any tie whose scalar-derived coordinate falls out of bounds.
    for (seq_idx, gene_offset) in best_tags {
        if let Some(anchor_seq_idx) = anchor_seq_idx {
            if !seqs_share_chain_or_explicit_non_imgt(&seqs[seq_idx], &seqs[anchor_seq_idx]) {
                continue;
            }
        }
        if best_read_end >= read.len() {
            continue;
        }
        let Ok(best_read_end_isize) = isize::try_from(best_read_end) else {
            continue;
        };
        let Some(read_delta) = best_read_end_isize.checked_sub(original_locate_end) else {
            continue;
        };
        let Ok(read_delta_usize) = usize::try_from(read_delta) else {
            continue;
        };
        let Some(seq_end) = gene_offset.checked_add(read_delta_usize) else {
            continue;
        };
        if seq_end >= seqs[seq_idx].consensus.len() {
            continue;
        }
        let hit_span = best_hit_len - 1;
        let Some(read_start) = best_read_end.checked_sub(hit_span) else {
            continue;
        };
        let Some(seq_start) = seq_end.checked_sub(hit_span) else {
            continue;
        };
        if let Some(anchor_type) = anchor_type {
            if anchor_type == GeneType::V
                && read_start < gene_overlaps[anchor_type as usize].read_end
            {
                continue;
            }
        }
        let overlap = Overlap {
            seq_idx: Some(seq_idx),
            read_start,
            read_end: best_read_end,
            seq_start,
            seq_end,
            match_count: checked::usize_to_i32_scaled(
                best_match_count,
                2,
                "annotation_anchor_rescue_score",
                Cdr3poOperation::Annotation,
            )?,
            similarity: best_match_count as f64 / best_hit_len as f64,
            ..Overlap::default()
        };

        if !selected {
            gene_overlaps[GeneType::J as usize] =
                clone_overlap(&overlap, "annotation_overlap_bytes")?;
            if seqs[seq_idx].info[2].start != Some(gene_offset) {
                let diff = annotation_coordinate(gene_offset)?
                    - annotation_coordinate(seqs[seq_idx].info[2].start.unwrap_or(gene_offset))?;
                let adjusted = locate_end - diff;
                if adjusted >= annotation_coordinate(overlap.read_start)?
                    && adjusted <= annotation_coordinate(overlap.read_end)?
                {
                    *adjusted_locate_end = Some(adjusted);
                    *remove_end = false;
                }
            }
            if *remove_end && seqs[seq_idx].info[2].start != Some(gene_offset) {
                *force_partial = true;
            }
            selected = true;
        }
        checked::try_push(
            all_overlaps,
            overlap,
            "annotation_overlap_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }

    Ok(selected)
}

fn contig_containing_or_after(
    position: isize,
    contigs: &[ContigInterval],
) -> Result<Option<ContigInterval>, Cdr3poError> {
    for contig in contigs {
        if position <= annotation_coordinate(contig.end)? {
            return Ok(Some(*contig));
        }
    }
    Ok(None)
}

fn contig_containing_or_before(
    position: isize,
    contigs: &[ContigInterval],
) -> Result<Option<ContigInterval>, Cdr3poError> {
    for contig in contigs.iter().rev() {
        if position >= annotation_coordinate(contig.start)? {
            return Ok(Some(*contig));
        }
    }
    Ok(None)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct JAnchorMap {
    position: usize,
    strong: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum VAnchorMap {
    Located(usize),
    Extend(isize),
    None,
}

fn map_v_cdr3_start_anchor(
    read: &[u8],
    v_overlap: &Overlap,
    v_seq_idx: usize,
    anchor: usize,
    seqs: &[SeqWrapper],
) -> Result<VAnchorMap, Cdr3poError> {
    let Some(v_seq) = seqs.get(v_seq_idx) else {
        return Ok(VAnchorMap::None);
    };
    if v_overlap.read_end >= read.len()
        || v_overlap.seq_end >= v_seq.consensus.len()
        || v_overlap.read_start > v_overlap.read_end
        || v_overlap.seq_start > v_overlap.seq_end
    {
        return Ok(VAnchorMap::None);
    }

    let alignment = global_alignment(
        &v_seq.consensus[v_overlap.seq_start..=v_overlap.seq_end],
        &read[v_overlap.read_start..=v_overlap.read_end],
    )?;
    if alignment.edits.is_empty() {
        return Ok(VAnchorMap::None);
    }

    let mut read_cursor = annotation_coordinate(v_overlap.read_start)? - 1;
    let mut seq_cursor = annotation_coordinate(v_overlap.seq_start)? - 1;
    let anchor = annotation_coordinate(anchor)?;
    let mut edit_index = 0usize;
    let mut reached_anchor = false;

    while edit_index < alignment.edits.len() {
        let edit = alignment.edits[edit_index];
        if edit != Edit::Delete {
            read_cursor += 1;
        }
        if edit != Edit::Insert {
            seq_cursor += 1;
        }
        if seq_cursor >= anchor {
            reached_anchor = true;
            break;
        }
        edit_index += 1;
    }

    if !reached_anchor {
        edit_index = alignment.edits.len() - 1;
        let edit = alignment.edits[edit_index];
        if edit != Edit::Delete {
            read_cursor -= 1;
        }
        if edit != Edit::Insert {
            seq_cursor -= 1;
        }
    }

    if edit_index == 0 || recent_edits_have_indel(&alignment.edits, edit_index) {
        return Ok(VAnchorMap::None);
    }

    if seq_cursor == anchor {
        Ok(usize::try_from(read_cursor)
            .ok()
            .map(VAnchorMap::Located)
            .unwrap_or(VAnchorMap::None))
    } else if seq_cursor < anchor {
        Ok(VAnchorMap::Extend(read_cursor + anchor - seq_cursor + 5))
    } else {
        Ok(VAnchorMap::None)
    }
}

fn recent_edits_have_indel(edits: &[Edit], edit_index: usize) -> bool {
    let start = edit_index.saturating_sub(6);
    edits[start..=edit_index]
        .iter()
        .any(|edit| matches!(edit, Edit::Insert | Edit::Delete))
}

fn map_j_cdr3_end_anchor(
    read: &[u8],
    j_overlap: &Overlap,
    j_seq_idx: usize,
    anchor: usize,
    seqs: &[SeqWrapper],
) -> Result<Option<JAnchorMap>, Cdr3poError> {
    let Some(j_seq) = seqs.get(j_seq_idx) else {
        return Ok(None);
    };
    if j_overlap.read_end >= read.len()
        || j_overlap.seq_end >= j_seq.consensus.len()
        || j_overlap.read_start > j_overlap.read_end
        || j_overlap.seq_start > j_overlap.seq_end
    {
        return Ok(None);
    }

    let alignment = global_alignment(
        &j_seq.consensus[j_overlap.seq_start..=j_overlap.seq_end],
        &read[j_overlap.read_start..=j_overlap.read_end],
    )?;
    if alignment.edits.is_empty() {
        return Ok(None);
    }

    let mut read_cursor = annotation_coordinate(j_overlap.read_end)? + 1;
    let mut seq_cursor = annotation_coordinate(j_overlap.seq_end)? + 1;
    let edits_len = annotation_coordinate(alignment.edits.len())?;
    let mut edit_index = edits_len - 1;
    let anchor = annotation_coordinate(anchor)?;

    while edit_index >= 0 {
        let edit = edit_at(&alignment.edits, edit_index);
        if edit != Some(Edit::Delete) {
            read_cursor -= 1;
        }
        if edit != Some(Edit::Insert) {
            seq_cursor -= 1;
        }
        if seq_cursor <= anchor {
            break;
        }
        edit_index -= 1;
    }

    let mut scan_index = edit_index;
    if edit_index == -1 {
        scan_index += 1;
        if alignment.edits.first() != Some(&Edit::Delete) {
            read_cursor += 1;
        }
        if alignment.edits.first() != Some(&Edit::Insert) {
            seq_cursor += 1;
        }
    }

    let mut ambiguous = false;
    while scan_index >= 0 && scan_index < edits_len && scan_index <= edit_index + 2 {
        if matches!(
            edit_at(&alignment.edits, scan_index),
            Some(Edit::Insert | Edit::Delete)
        ) {
            ambiguous = true;
            break;
        }
        scan_index += 1;
    }

    if ambiguous {
        return Ok(None);
    }

    if seq_cursor == anchor {
        Ok(usize::try_from(read_cursor)
            .ok()
            .map(|position| JAnchorMap {
                position,
                strong: true,
            }))
    } else if seq_cursor == anchor + 1 {
        let offset = seq_cursor - anchor;
        let position = read_cursor - offset;
        if position >= 0 && base_at_isize(read, position) != Some(b'M') {
            Ok(Some(JAnchorMap {
                position: checked::isize_to_usize(
                    position,
                    "cdr3_coordinate",
                    Cdr3poOperation::Annotation,
                )?,
                strong: false,
            }))
        } else {
            Ok(None)
        }
    } else {
        Ok(None)
    }
}

fn edit_at(edits: &[Edit], index: isize) -> Option<Edit> {
    usize::try_from(index)
        .ok()
        .and_then(|index| edits.get(index).copied())
}

fn scan_cdr3_start_yyc(read: &[u8], start: isize, bound: isize, step: usize) -> Option<usize> {
    scan_down(read, start, bound, step, |read, position| {
        dna_to_aa_at_isize(read, position) == 'Y'
            && dna_to_aa_at_isize(read, position + 3) == 'Y'
            && dna_to_aa_at_isize(read, position + 6) == 'C'
    })
    .and_then(|position| usize::try_from(position + 6).ok())
}

fn scan_cdr3_start_yxc(read: &[u8], start: isize, bound: isize, step: usize) -> Option<usize> {
    scan_down(read, start, bound, step, |read, position| {
        dna_to_aa_at_isize(read, position) == 'Y' && dna_to_aa_at_isize(read, position + 6) == 'C'
    })
    .and_then(|position| usize::try_from(position + 6).ok())
}

fn scan_cdr3_start_xyc(read: &[u8], start: isize, bound: isize, step: usize) -> Option<usize> {
    scan_down(read, start, bound, step, |read, position| {
        dna_to_aa_at_isize(read, position + 3) == 'Y'
            && dna_to_aa_at_isize(read, position + 6) == 'C'
    })
    .and_then(|position| usize::try_from(position + 6).ok())
}

fn scan_cdr3_start_y_tg(read: &[u8], start: isize, bound: isize, y_offset: isize) -> Option<usize> {
    scan_down(read, start, bound, 1, |read, position| {
        dna_to_aa_at_isize(read, position + y_offset) == 'Y'
            && base_at_isize(read, position + 6) == Some(b'T')
            && base_at_isize(read, position + 7) == Some(b'G')
    })
    .and_then(|position| usize::try_from(position + 6).ok())
}

fn scan_cdr3_start_codon(read: &[u8], start: isize, bound: isize, step: usize) -> Option<usize> {
    scan_down(read, start, bound, step, |read, position| {
        dna_to_aa_at_isize(read, position) == 'C'
    })
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_cdr3_start_reference_prefix(
    read: &[u8],
    start: isize,
    bound: isize,
    seq: &SeqWrapper,
    anchor: usize,
) -> Option<usize> {
    if anchor >= seq.consensus.len() {
        return None;
    }
    scan_down(read, start, bound, 1, |read, position| {
        dna_to_aa_at_isize(read, position + 6) == 'C'
            && usize::try_from(position + 6)
                .ok()
                .is_some_and(|read_start| {
                    locate_partial_suf_pref_exact_match(
                        &seq.consensus[anchor..],
                        &read[read_start..],
                        8,
                    )
                    .is_some_and(|partial| partial.offset == 0)
                })
    })
    .and_then(|position| usize::try_from(position + 6).ok())
}

fn scan_expanded_cdr3_start_codon(
    read: &[u8],
    expanded_start: isize,
    original_start: isize,
) -> Option<usize> {
    let mut position = expanded_start;
    while position > original_start {
        if dna_to_aa_at_isize(read, position) == 'C' {
            return usize::try_from(position).ok();
        }
        position -= 3;
    }
    None
}

fn scan_expanded_cdr3_start_y_tg(
    read: &[u8],
    expanded_start: isize,
    original_start: isize,
) -> Option<usize> {
    let mut position = expanded_start;
    while position > original_start {
        if dna_to_aa_at_isize(read, position) == 'Y'
            && base_at_isize(read, position + 6) == Some(b'T')
            && base_at_isize(read, position + 7) == Some(b'G')
        {
            return usize::try_from(position + 6).ok();
        }
        position -= 3;
    }
    None
}

fn scan_cdr3_start_yyx(read: &[u8], start: isize, bound: isize) -> Option<usize> {
    scan_down(read, start, bound, 1, |read, position| {
        dna_to_aa_at_isize(read, position) == 'Y' && dna_to_aa_at_isize(read, position + 3) == 'Y'
    })
    .and_then(|position| usize::try_from(position + 6).ok())
}

fn scan_cdr3_end_wfg_gg(read: &[u8], start: isize, bound: isize, step: usize) -> Option<usize> {
    scan_up(read, start, bound, step, |read, position| {
        position
            .checked_add(11)
            .and_then(|last| usize::try_from(last).ok())
            .is_some_and(|last| last < read.len())
            && matches!(dna_to_aa_at_isize(read, position), 'W' | 'F')
            && dna_to_aa_at_isize(read, position + 3) == 'G'
            && dna_to_aa_at_isize(read, position + 9) == 'G'
    })
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_cdr3_end_t_g_g(read: &[u8], start: isize, bound: isize, step: usize) -> Option<usize> {
    scan_up(read, start, bound, step, |read, position| {
        position
            .checked_add(11)
            .and_then(|last| usize::try_from(last).ok())
            .is_some_and(|last| last < read.len())
            && base_at_isize(read, position) == Some(b'T')
            && dna_to_aa_at_isize(read, position + 3) == 'G'
            && dna_to_aa_at_isize(read, position + 9) == 'G'
    })
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_cdr3_end_reference_suffix(
    read: &[u8],
    start: isize,
    bound: isize,
    seq: &SeqWrapper,
    anchor: usize,
    min_len: usize,
) -> Option<usize> {
    if anchor >= seq.consensus.len() {
        return None;
    }

    scan_up(read, start, bound, 1, |read, position| {
        matches!(dna_to_aa_at_isize(read, position), 'W' | 'F')
            && usize::try_from(position + 1)
                .ok()
                .filter(|read_len| *read_len <= read.len())
                .is_some_and(|read_len| {
                    locate_partial_suf_suf_exact_match(
                        &seq.consensus[..=anchor],
                        &read[..read_len],
                        min_len,
                    )
                    .is_some_and(|partial| partial.offset + partial.match_len - 1 == anchor)
                })
    })
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_cdr3_end_wfg_loose(read: &[u8], start: isize, bound: isize, step: usize) -> Option<usize> {
    scan_up(read, start, bound, step, |read, position| {
        position
            .checked_add(11)
            .and_then(|last| usize::try_from(last).ok())
            .is_some_and(|last| last < read.len())
            && matches!(dna_to_aa_at_isize(read, position), 'W' | 'F')
            && (dna_to_aa_at_isize(read, position + 3) == 'G'
                || dna_to_aa_at_isize(read, position + 9) == 'G')
    })
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_terminal_cdr3_end_wfg_g(read: &[u8], bound: isize) -> Option<usize> {
    let len = isize::try_from(read.len()).ok()?;
    scan_up(read, len - 11, bound, 1, |read, position| {
        position
            .checked_add(5)
            .and_then(|last| usize::try_from(last).ok())
            .is_some_and(|last| last < read.len())
            && matches!(dna_to_aa_at_isize(read, position), 'W' | 'F')
            && dna_to_aa_at_isize(read, position + 3) == 'G'
    })
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_terminal_cdr3_end_wf_no_j(
    read: &[u8],
    bound: isize,
    start_location: Option<usize>,
) -> Option<usize> {
    let len = isize::try_from(read.len()).ok()?;
    let locate_start = match start_location {
        Some(position) => isize::try_from(position).ok()?,
        None => -1,
    };
    let start = len - 5 - (len - 5 - locate_start) % 3;

    scan_up(read, start, bound, 3, |read, position| {
        matches!(dna_to_aa_at_isize(read, position), 'W' | 'F')
    })
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_terminal_cdr3_end_aa(
    read: &[u8],
    start: isize,
    bound: isize,
    amino_acid: char,
) -> Option<usize> {
    scan_up(read, start, bound, 3, |read, position| {
        position + 5 >= bound && dna_to_aa_at_isize(read, position) == amino_acid
    })
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_down<F>(
    read: &[u8],
    start: isize,
    bound: isize,
    step: usize,
    mut predicate: F,
) -> Option<isize>
where
    F: FnMut(&[u8], isize) -> bool,
{
    if start < bound || step == 0 {
        return None;
    }

    let mut position = start;
    while position >= bound {
        if predicate(read, position) {
            return Some(position);
        }
        let step = isize::try_from(step).ok()?;
        let next = position.checked_sub(step)?;
        if next >= position {
            break;
        }
        position = next;
    }
    None
}

fn scan_up<F>(
    read: &[u8],
    start: isize,
    bound: isize,
    step: usize,
    mut predicate: F,
) -> Option<isize>
where
    F: FnMut(&[u8], isize) -> bool,
{
    if step == 0 {
        return None;
    }

    let mut position = start.max(0);
    while position < bound {
        if predicate(read, position) {
            return Some(position);
        }
        let step = isize::try_from(step).ok()?;
        let next = position.checked_add(step)?;
        if next <= position {
            break;
        }
        position = next;
    }
    None
}

fn v_overlap_reaches_cdr3_region(overlap: &Overlap, seqs: &[SeqWrapper], seq_idx: usize) -> bool {
    seqs.get(seq_idx)
        .is_some_and(|seq| overlap.seq_end + 50 >= seq.consensus.len())
}

fn find_trust4_wfg_gg_motif(read: &[u8], start: isize, end: isize) -> Option<usize> {
    let len = isize::try_from(read.len()).ok()?;
    let mut position = start.max(0);
    while position < end && position + 11 < len {
        let position_usize = usize::try_from(position).ok()?;
        if matches!(dna_to_aa_at(read, position_usize), 'W' | 'F')
            && dna_to_aa_at(read, position_usize + 3) == 'G'
            && dna_to_aa_at(read, position_usize + 9) == 'G'
        {
            return Some(position_usize);
        }
        position += 1;
    }

    None
}

fn read_range_contains(read: &[u8], start: isize, end: isize, target: u8) -> bool {
    if end < start {
        return false;
    }
    let Ok(start) = usize::try_from(start.max(0)) else {
        return false;
    };
    let Ok(end) = usize::try_from(end) else {
        return false;
    };
    let end = end.min(read.len().saturating_sub(1));
    read.get(start..=end)
        .is_some_and(|range| range.contains(&target))
}

fn base_at_isize(read: &[u8], position: isize) -> Option<u8> {
    usize::try_from(position)
        .ok()
        .and_then(|position| read.get(position).copied())
}

fn dna_to_aa_at_isize(read: &[u8], position: isize) -> char {
    usize::try_from(position)
        .ok()
        .map(|position| dna_to_aa_at(read, position))
        .unwrap_or('?')
}

fn dna_to_aa_at(read: &[u8], position: usize) -> char {
    let Some(end) = position.checked_add(3) else {
        return '?';
    };
    let Some(codon) = read.get(position..end) else {
        return '?';
    };
    dna_to_aa(codon[0], codon[1], codon[2])
}

fn extend_annotate_read_overlap_right(
    read: &[u8],
    seq: &SeqWrapper,
    gene_type: GeneType,
    overlap: &mut Overlap,
    radius: usize,
) -> Result<(), Cdr3poError> {
    let read_start = overlap.read_end + 1;
    let seq_start = overlap.seq_end + 1;
    if read_start >= read.len() || seq_start >= seq.consensus.len() {
        return Ok(());
    }

    let score_threshold_adjust = if gene_type == GeneType::J { 0.25 } else { 1.0 };
    let alignment = global_alignment_one_end(
        &seq.consensus[seq_start..],
        &read[read_start..],
        0,
        score_threshold_adjust,
    )?;

    for edit in alignment.edits {
        if overlap.read_end + 1 >= read.len() || read[overlap.read_end + 1] == b'M' {
            break;
        }

        match edit {
            Edit::Match | Edit::Mismatch => {
                if overlap.seq_end + 1 >= seq.consensus.len() {
                    break;
                }
                overlap.read_end += 1;
                overlap.seq_end += 1;
                if edit == Edit::Match {
                    overlap.match_count += 2;
                }
            }
            Edit::Insert if radius > 0 => {
                overlap.read_end += 1;
                overlap.indel_count += 1;
            }
            Edit::Delete if radius > 0 => {
                if overlap.seq_end + 1 >= seq.consensus.len() {
                    break;
                }
                overlap.seq_end += 1;
                overlap.indel_count += 1;
            }
            Edit::Insert | Edit::Delete => break,
        }
    }
    Ok(())
}

fn force_annotate_read_overlap_right(
    read: &[u8],
    seq: &SeqWrapper,
    gene_type: GeneType,
    overlap: &mut Overlap,
) {
    if gene_type != GeneType::J || overlap.seq_end + 1 >= seq.consensus.len() {
        return;
    }
    if seq.consensus.len() - overlap.seq_end - 1 >= 5 && read.len() - overlap.read_end - 1 >= 5 {
        return;
    }

    let original_read_end = overlap.read_end;
    let original_seq_end = overlap.seq_end;
    let extend_len = seq.consensus.len() - original_seq_end - 1;
    let mut extension = 0usize;
    for offset in 0..extend_len {
        let read_pos = original_read_end + offset + 1;
        let seq_pos = original_seq_end + offset + 1;
        if read_pos >= read.len() {
            break;
        }
        if read[read_pos] == seq.consensus[seq_pos] {
            overlap.match_count += 2;
        }
        extension += 1;
    }

    overlap.read_end += extension;
    overlap.seq_end += extension;
}

fn extend_annotate_read_overlap_left(
    read: &[u8],
    seq: &SeqWrapper,
    gene_type: GeneType,
    overlap: &mut Overlap,
    radius: usize,
) -> Result<(), Cdr3poError> {
    if overlap.read_start == 0 || overlap.seq_start == 0 {
        return Ok(());
    }

    let mut reversed_read = checked::try_vec_from_slice(
        &read[..overlap.read_start],
        "overlap_extension_bytes",
        Cdr3poOperation::Annotation,
    )?;
    reversed_read.reverse();
    let mut reversed_seq = checked::try_vec_from_slice(
        &seq.consensus[..overlap.seq_start],
        "overlap_extension_bytes",
        Cdr3poOperation::Annotation,
    )?;
    reversed_seq.reverse();
    let score_threshold_adjust = if matches!(gene_type, GeneType::V | GeneType::C) {
        0.25
    } else {
        1.0
    };
    let alignment =
        global_alignment_one_end(&reversed_seq, &reversed_read, 0, score_threshold_adjust)?;

    for edit in alignment.edits {
        if overlap.read_start >= 1 && read[overlap.read_start - 1] == b'M' {
            break;
        }

        match edit {
            Edit::Match | Edit::Mismatch => {
                if overlap.read_start == 0 || overlap.seq_start == 0 {
                    break;
                }
                overlap.read_start -= 1;
                overlap.seq_start -= 1;
                if edit == Edit::Match {
                    overlap.match_count += 2;
                }
            }
            Edit::Insert if radius > 0 => {
                if overlap.read_start == 0 {
                    break;
                }
                overlap.read_start -= 1;
                overlap.indel_count += 1;
            }
            Edit::Delete if radius > 0 => {
                if overlap.seq_start == 0 {
                    break;
                }
                overlap.seq_start -= 1;
                overlap.indel_count += 1;
            }
            Edit::Insert | Edit::Delete => break,
        }
    }
    Ok(())
}

fn force_annotate_read_overlap_left(
    read: &[u8],
    seq: &SeqWrapper,
    gene_type: GeneType,
    overlap: &mut Overlap,
) {
    if !matches!(gene_type, GeneType::V | GeneType::C)
        || (overlap.seq_start >= 5 && overlap.read_start >= 5)
    {
        return;
    }

    let original_read_start = overlap.read_start;
    let original_seq_start = overlap.seq_start;
    let mut extension = 0usize;
    for offset in 0..original_seq_start {
        if original_read_start <= offset {
            break;
        }
        let read_pos = original_read_start - offset - 1;
        let seq_pos = original_seq_start - offset - 1;
        if read[read_pos] == seq.consensus[seq_pos] {
            overlap.match_count += 2;
        }
        extension += 1;
    }

    overlap.read_start -= extension;
    overlap.seq_start -= extension;
}

fn improve_annotate_read_gap_boundary_overlaps(
    read: &[u8],
    contigs: &[ContigInterval],
    overlaps: &mut [Overlap],
    seqs: &[SeqWrapper],
    locate_partial_match_min_len: usize,
) -> Result<(), Cdr3poError> {
    for overlap in overlaps {
        let Some(seq_idx) = overlap.seq_idx else {
            continue;
        };
        let Some(seq) = seqs.get(seq_idx) else {
            continue;
        };
        let Some(gene_type) = seq.gene_type() else {
            continue;
        };

        if gene_type == GeneType::V
            && overlap.read_end + 1 < read.len()
            && read[overlap.read_end + 1] == b'M'
        {
            let contig_idx = get_contig_idx(overlap.read_end, contigs) + 1;
            let Some(contig) = contigs.get(contig_idx).copied() else {
                continue;
            };
            if overlap.seq_end + 1 >= seq.consensus.len() {
                continue;
            }
            if let Some(exact_match) = locate_partial_suf_pref_exact_match(
                &seq.consensus[overlap.seq_end + 1..],
                &read[contig.start..=contig.end],
                locate_partial_match_min_len,
            ) {
                let previous_len = overlap_read_seq_len(overlap);
                overlap.read_end = checked::checked_add(
                    contig.start,
                    exact_match.match_len - 1,
                    "overlap_coordinate",
                    Cdr3poOperation::Annotation,
                )?;
                overlap.seq_end = checked::checked_add(
                    checked::checked_add(
                        overlap.seq_end,
                        exact_match.offset,
                        "overlap_coordinate",
                        Cdr3poOperation::Annotation,
                    )?,
                    exact_match.match_len,
                    "overlap_coordinate",
                    Cdr3poOperation::Annotation,
                )?;
                overlap.match_count = checked::checked_i32_add_usize_scaled(
                    overlap.match_count,
                    exact_match.match_len,
                    2,
                    "overlap_match_score",
                    Cdr3poOperation::Annotation,
                )?;
                let denominator = checked::checked_add(
                    previous_len,
                    checked::checked_mul(
                        2,
                        exact_match.match_len,
                        "overlap_alignment_length",
                        Cdr3poOperation::Annotation,
                    )?,
                    "overlap_alignment_length",
                    Cdr3poOperation::Annotation,
                )?;
                overlap.similarity =
                    (overlap.match_count.max(0) as f64 / denominator as f64).min(1.0);
            }
        } else if gene_type == GeneType::J
            && overlap.read_start > 0
            && read[overlap.read_start - 1] == b'M'
        {
            let contig_idx = get_contig_idx(overlap.read_start, contigs);
            let Some(previous_contig_idx) = contig_idx.checked_sub(1) else {
                continue;
            };
            let Some(contig) = contigs.get(previous_contig_idx).copied() else {
                continue;
            };
            if let Some(exact_match) = locate_partial_suf_suf_exact_match(
                &seq.consensus[..overlap.seq_start],
                &read[contig.start..=contig.end],
                locate_partial_match_min_len,
            ) {
                let previous_len = overlap_read_seq_len(overlap);
                overlap.read_start = contig.end + 1 - exact_match.match_len;
                overlap.seq_start = exact_match.offset;
                overlap.match_count = checked::checked_i32_add_usize_scaled(
                    overlap.match_count,
                    exact_match.match_len,
                    2,
                    "overlap_match_score",
                    Cdr3poOperation::Annotation,
                )?;
                let denominator = checked::checked_add(
                    previous_len,
                    checked::checked_mul(
                        2,
                        exact_match.match_len,
                        "overlap_alignment_length",
                        Cdr3poOperation::Annotation,
                    )?,
                    "overlap_alignment_length",
                    Cdr3poOperation::Annotation,
                )?;
                overlap.similarity =
                    (overlap.match_count.max(0) as f64 / denominator as f64).min(1.0);
            }
        }
    }
    Ok(())
}

fn update_overlap_similarity_from_match_count(overlap: &mut Overlap) {
    let denominator = overlap_read_seq_len(overlap);
    if denominator > 0 {
        overlap.similarity = (overlap.match_count.max(0) as f64 / denominator as f64).min(1.0);
    }
}

fn correct_annotate_read_v_coordinate(
    all_overlaps: &[Overlap],
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    kmer_length: usize,
    gene_overlaps: &mut [Overlap; 4],
) -> Result<(), Cdr3poError> {
    if gene_overlaps[GeneType::V as usize].seq_idx.is_none()
        || gene_overlaps[GeneType::J as usize].seq_idx.is_none()
        || gene_overlaps[GeneType::C as usize].seq_idx.is_none()
    {
        return Ok(());
    }

    let v_overlap = clone_overlap(
        &gene_overlaps[GeneType::V as usize],
        "annotation_overlap_bytes",
    )?;
    let j_overlap = clone_overlap(
        &gene_overlaps[GeneType::J as usize],
        "annotation_overlap_bytes",
    )?;
    let c_overlap = clone_overlap(
        &gene_overlaps[GeneType::C as usize],
        "annotation_overlap_bytes",
    )?;
    let Some(v_seq_idx) = v_overlap.seq_idx else {
        return Ok(());
    };
    let Some(v_seq) = seqs.get(v_seq_idx) else {
        return Ok(());
    };

    let j_c_adjacent = j_overlap.read_end + 3 >= c_overlap.read_start
        && j_overlap.read_end <= c_overlap.read_start + 3;
    if !j_c_adjacent {
        return Ok(());
    }

    let j_read_start_plus_six = checked::checked_isize_add(
        annotation_coordinate(j_overlap.read_start)?,
        6,
        "annotation_coordinate",
        Cdr3poOperation::Annotation,
    )?;
    let v_reaches_too_far = v_overlap.read_end > j_overlap.read_start + 6
        || (v_read_end_plus_remaining_minus_100(&v_overlap, v_seq)? > j_read_start_plus_six
            && get_contig_idx(v_overlap.read_end, contigs)
                == get_contig_idx(j_overlap.read_start, contigs));

    if v_reaches_too_far {
        gene_overlaps[GeneType::V as usize] = Overlap::unassigned();
        for overlap in all_overlaps {
            if overlap_gene_type(overlap, seqs) != Some(GeneType::V) {
                continue;
            }
            let Some(seq_idx) = overlap.seq_idx else {
                continue;
            };
            let Some(seq) = seqs.get(seq_idx) else {
                continue;
            };
            if overlap.read_end <= j_overlap.read_start + 6
                && v_read_end_plus_remaining_minus_100(overlap, seq)? <= j_read_start_plus_six
                && (gene_overlaps[GeneType::V as usize].seq_idx.is_none()
                    || is_better_gene_match(
                        overlap,
                        &gene_overlaps[GeneType::V as usize],
                        seqs,
                        kmer_length,
                        1.0,
                    )?)
            {
                gene_overlaps[GeneType::V as usize] =
                    clone_overlap(overlap, "annotation_overlap_bytes")?;
            }
        }
    } else if v_overlap.seq_end + 100 < v_seq.consensus.len() && overlap_read_len(&v_overlap) <= 50
    {
        gene_overlaps[GeneType::V as usize] = Overlap::unassigned();
    }
    Ok(())
}

fn v_read_end_plus_remaining_minus_100(
    overlap: &Overlap,
    seq: &SeqWrapper,
) -> Result<isize, Cdr3poError> {
    let read_end = annotation_coordinate(overlap.read_end)?;
    let seq_len = annotation_coordinate(seq.consensus.len())?;
    let seq_end = annotation_coordinate(overlap.seq_end)?;
    Ok(read_end + seq_len - seq_end - 100)
}

fn project_v_reference_interval_to_read(
    vgene: &Overlap,
    v_seq_idx: usize,
    seq_range_start: usize,
    seq_range_end: usize,
    edits: &[Edit],
) -> Result<Option<Overlap>, Cdr3poError> {
    let mut read_cursor = annotation_coordinate(vgene.read_start)? - 1;
    let mut seq_cursor = annotation_coordinate(vgene.seq_start)? - 1;
    let seq_range_start_coordinate = annotation_coordinate(seq_range_start)?;
    let seq_range_end_coordinate = annotation_coordinate(seq_range_end)?;
    let mut read_range_start = None;
    let mut read_range_end = None;
    let mut match_count = 0i32;

    for edit in edits {
        if *edit != Edit::Delete {
            read_cursor += 1;
        }
        if *edit != Edit::Insert {
            seq_cursor += 1;
        }

        if seq_cursor == seq_range_start_coordinate {
            read_range_start = usize::try_from(read_cursor).ok();
        }
        if seq_cursor >= seq_range_start_coordinate && *edit == Edit::Match {
            match_count += 2;
        }
        if seq_cursor == seq_range_end_coordinate {
            read_range_end = usize::try_from(read_cursor).ok();
            break;
        }
    }

    let Some(read_start) = read_range_start else {
        return Ok(None);
    };
    let Some(read_end) = read_range_end else {
        return Ok(None);
    };
    if read_end < read_start {
        return Ok(None);
    }
    let denominator =
        overlap_len(read_start, read_end) + overlap_len(seq_range_start, seq_range_end);
    Ok(Some(Overlap {
        seq_idx: Some(v_seq_idx),
        read_start,
        read_end,
        seq_start: seq_range_start,
        seq_end: seq_range_end,
        match_count,
        similarity: match_count as f64 / denominator as f64,
        ..Overlap::default()
    }))
}

fn append_hits_for_strand(
    read: &[u8],
    hit_strand: i8,
    allow_total_skip: bool,
    seqs: &[SeqWrapper],
    index: &KmerIndex,
    config: OverlapDiscoveryConfig,
    use_filter: Option<&[bool]>,
    prev_kmer_code: &mut KmerCode,
    hits: &mut Vec<Hit>,
) -> Result<(), Cdr3poError> {
    let kmer_length = config.kmer_length;
    let mut kmer_code = KmerCode::new(kmer_length);
    let mut skip_limit = kmer_length / 2;
    if seqs.first().is_some_and(|seq| seq.is_ref) {
        skip_limit = 0;
    }

    let mut skip_count = 0usize;
    let down_sample = if read.len() > 200 && config.is_long_seq_set {
        1 + read.len() / 200
    } else {
        1
    };

    for base in read.iter().take(kmer_length - 1) {
        kmer_code.append(*base);
    }

    for (i, base) in read.iter().enumerate().skip(kmer_length - 1) {
        kmer_code.append(*base);

        if down_sample > 1 && (i + 1 - kmer_length) % down_sample != 0 {
            continue;
        }

        if i == kmer_length - 1 || !prev_kmer_code.is_equal(&kmer_code) {
            let index_hits = index.search(kmer_code);
            let hit_count = index_hits.len();

            if hit_count >= 100
                && use_filter.is_none()
                && i != kmer_length - 1
                && i != read.len() - 1
            {
                if skip_count < skip_limit {
                    skip_count += 1;
                    continue;
                }
            }

            if hit_count >= 100 && allow_total_skip {
                continue;
            }

            skip_count = 0;
            let mut repeats = hit_count;
            if let Some(use_filter) = use_filter {
                repeats = index_hits
                    .iter()
                    .filter(|index_hit| use_filter.get(index_hit.idx).copied().unwrap_or(false))
                    .count();
            }

            for index_hit in index_hits {
                if let Some(use_filter) = use_filter {
                    if !use_filter.get(index_hit.idx).copied().unwrap_or(false) {
                        continue;
                    }
                }

                checked::try_push(
                    hits,
                    Hit {
                        index_hit: *index_hit,
                        read_offset: i + 1 - kmer_length,
                        strand: hit_strand,
                        repeats,
                    },
                    "overlap_hit_bytes",
                    Cdr3poOperation::Annotation,
                )?;
            }
        }

        *prev_kmer_code = kmer_code;
    }
    Ok(())
}

fn retain_trust4_strand(overlaps: &mut Vec<Overlap>, read_type: ReadType) {
    if overlaps.is_empty() {
        return;
    }

    match read_type {
        ReadType::SequencingRead => {
            let best_strand = overlaps[0].strand;
            overlaps.retain(|overlap| overlap.strand == best_strand);
        }
        ReadType::SequenceSet => {
            overlaps.retain(|overlap| overlap.strand == 1);
        }
    }
}

fn compute_overlap_similarity(
    read: &[u8],
    overlaps: &mut [Overlap],
    seqs: &[SeqWrapper],
    config: OverlapDiscoveryConfig,
) -> Result<(), Cdr3poError> {
    let reverse_complemented_read = reverse_complement_bytes(read)?;
    let nomatch_gap_limit = compute_nomatch_gap_limit(config.kmer_length)?;

    for overlap_index in 0..overlaps.len() {
        let Some(seq_idx) = overlaps[overlap_index].seq_idx else {
            continue;
        };
        let Some(seq) = seqs.get(seq_idx) else {
            continue;
        };
        if overlaps[overlap_index].hit_coords.is_empty() {
            overlaps[overlap_index].similarity = 0.0;
            continue;
        }

        let overlap_read = if overlaps[overlap_index].strand == 1 {
            read
        } else {
            &reverse_complemented_read
        };

        overlaps[overlap_index].info_from_hits =
            checked::usize_to_i32(overlap_index, "overlap_index", Cdr3poOperation::Annotation)?;
        let hit_coords = checked::try_vec_from_slice(
            &overlaps[overlap_index].hit_coords,
            "overlap_coordinate_bytes",
            Cdr3poOperation::Annotation,
        )?;
        let mut match_count = checked::usize_to_i32_scaled(
            config.kmer_length,
            2,
            "overlap_match_score",
            Cdr3poOperation::Annotation,
        )?;
        let mut indel_count = 0usize;
        let mut similarity_valid = true;

        for hit_pair in hit_coords.windows(2) {
            let previous = hit_pair[0];
            let current = hit_pair[1];
            let previous_diagonal = checked::checked_isize_sub(
                checked::usize_to_isize(
                    previous.b,
                    "overlap_coordinate",
                    Cdr3poOperation::Annotation,
                )?,
                checked::usize_to_isize(
                    previous.a,
                    "overlap_coordinate",
                    Cdr3poOperation::Annotation,
                )?,
                "overlap_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            let current_diagonal = checked::checked_isize_sub(
                checked::usize_to_isize(
                    current.b,
                    "overlap_coordinate",
                    Cdr3poOperation::Annotation,
                )?,
                checked::usize_to_isize(
                    current.a,
                    "overlap_coordinate",
                    Cdr3poOperation::Annotation,
                )?,
                "overlap_coordinate",
                Cdr3poOperation::Annotation,
            )?;

            if previous_diagonal == current_diagonal {
                if previous.a + config.kmer_length - 1 >= current.a {
                    match_count = checked::checked_i32_add_usize_scaled(
                        match_count,
                        current.a - previous.a,
                        2,
                        "overlap_match_score",
                        Cdr3poOperation::Annotation,
                    )?;
                } else {
                    match_count = checked::checked_i32_add_usize_scaled(
                        match_count,
                        config.kmer_length,
                        2,
                        "overlap_match_score",
                        Cdr3poOperation::Annotation,
                    )?;
                    if current.b - (previous.b + config.kmer_length) > nomatch_gap_limit
                        || current.a - (previous.a + config.kmer_length) > nomatch_gap_limit
                    {
                        similarity_valid = false;
                        break;
                    }

                    let stats = align_gap_between_hits(
                        &seq.consensus,
                        overlap_read,
                        previous,
                        current,
                        config.kmer_length,
                    )?;
                    match_count = checked::checked_i32_add_usize_scaled(
                        match_count,
                        stats.match_count,
                        2,
                        "overlap_match_score",
                        Cdr3poOperation::Annotation,
                    )?;
                    indel_count = checked::checked_add(
                        indel_count,
                        stats.indel_count,
                        "overlap_indel_count",
                        Cdr3poOperation::Annotation,
                    )?;

                    if (config.radius == 0 || !seq.is_ref) && indel_count > 0 {
                        similarity_valid = false;
                        break;
                    }
                }
            } else {
                if config.radius == 0 || !seq.is_ref {
                    similarity_valid = false;
                    break;
                }

                if previous.a + config.kmer_length - 1 >= current.a
                    && previous.b + config.kmer_length - 1 < current.b
                {
                    match_count = checked::checked_i32_add_usize_scaled(
                        match_count,
                        current.a - previous.a,
                        2,
                        "overlap_match_score",
                        Cdr3poOperation::Annotation,
                    )?;
                    let gap_indels = checked::checked_add(
                        current.b - (previous.b + config.kmer_length),
                        previous.a + config.kmer_length - current.a,
                        "overlap_indel_count",
                        Cdr3poOperation::Annotation,
                    )?;
                    indel_count = checked::checked_add(
                        indel_count,
                        gap_indels,
                        "overlap_indel_count",
                        Cdr3poOperation::Annotation,
                    )?;
                } else if previous.a + config.kmer_length - 1 < current.a
                    && previous.b + config.kmer_length - 1 >= current.b
                {
                    match_count = checked::checked_i32_add_usize_scaled(
                        match_count,
                        current.b - previous.b,
                        2,
                        "overlap_match_score",
                        Cdr3poOperation::Annotation,
                    )?;
                    let gap_indels = checked::checked_add(
                        current.a - (previous.a + config.kmer_length),
                        previous.b + config.kmer_length - current.b,
                        "overlap_indel_count",
                        Cdr3poOperation::Annotation,
                    )?;
                    indel_count = checked::checked_add(
                        indel_count,
                        gap_indels,
                        "overlap_indel_count",
                        Cdr3poOperation::Annotation,
                    )?;
                } else if previous.a + config.kmer_length - 1 >= current.a
                    && previous.b + config.kmer_length - 1 >= current.b
                {
                    match_count = checked::checked_i32_add_usize_scaled(
                        match_count,
                        (current.a - previous.a).min(current.b - previous.b),
                        2,
                        "overlap_match_score",
                        Cdr3poOperation::Annotation,
                    )?;
                    indel_count = checked::checked_add(
                        indel_count,
                        current_diagonal.abs_diff(previous_diagonal),
                        "overlap_indel_count",
                        Cdr3poOperation::Annotation,
                    )?;
                } else {
                    match_count = checked::checked_i32_add_usize_scaled(
                        match_count,
                        config.kmer_length,
                        2,
                        "overlap_match_score",
                        Cdr3poOperation::Annotation,
                    )?;
                    if current.b - (previous.b + config.kmer_length) > nomatch_gap_limit
                        || current.a - (previous.a + config.kmer_length) > nomatch_gap_limit
                    {
                        similarity_valid = false;
                        break;
                    }

                    let stats = align_gap_between_hits(
                        &seq.consensus,
                        overlap_read,
                        previous,
                        current,
                        config.kmer_length,
                    )?;
                    match_count = checked::checked_i32_add_usize_scaled(
                        match_count,
                        stats.match_count,
                        2,
                        "overlap_match_score",
                        Cdr3poOperation::Annotation,
                    )?;
                    indel_count = checked::checked_add(
                        indel_count,
                        stats.indel_count,
                        "overlap_indel_count",
                        Cdr3poOperation::Annotation,
                    )?;
                    if !seq.is_ref && indel_count > 0 {
                        similarity_valid = false;
                        break;
                    }
                }
            }
        }

        overlaps[overlap_index].match_count = match_count;
        overlaps[overlap_index].indel_count = checked::usize_to_i32(
            indel_count,
            "overlap_indel_count",
            Cdr3poOperation::Annotation,
        )?;
        if similarity_valid {
            overlaps[overlap_index].similarity = match_count as f64
                / (overlap_len(
                    overlaps[overlap_index].seq_start,
                    overlaps[overlap_index].seq_end,
                ) + overlap_len(
                    overlaps[overlap_index].read_start,
                    overlaps[overlap_index].read_end,
                )) as f64;
        } else {
            overlaps[overlap_index].similarity = 0.0;
        }

        if is_overlap_low_complex(overlap_read, &overlaps[overlap_index]) {
            overlaps[overlap_index].similarity = 0.0;
        }
    }
    Ok(())
}

fn align_gap_between_hits(
    reference: &[u8],
    read: &[u8],
    previous: Pair,
    current: Pair,
    kmer_length: usize,
) -> Result<super::align_algo::AlignStats, Cdr3poError> {
    let reference_start = previous.b + kmer_length;
    let reference_end = current.b;
    let read_start = previous.a + kmer_length;
    let read_end = current.a;

    if reference_start >= reference_end || read_start >= read_end {
        return Ok(super::align_algo::AlignStats::default());
    }

    let alignment = global_alignment(
        &reference[reference_start..reference_end],
        &read[read_start..read_end],
    )?;
    Ok(get_align_stats(&alignment.edits))
}

fn is_overlap_low_complex(read: &[u8], overlap: &Overlap) -> bool {
    if overlap.read_end >= read.len() || overlap.read_start > overlap.read_end {
        return false;
    }

    let mut counts = [0usize; 4];
    for base in &read[overlap.read_start..=overlap.read_end] {
        if *base == b'N' {
            continue;
        }
        counts[nuc_to_count_index(*base)] += 1;
    }

    let mut low_count = 0usize;
    let mut low_total_count = 0usize;
    for count in counts {
        if count <= 2 {
            low_count += 1;
            low_total_count += count;
        }
    }

    if low_total_count * 7 >= overlap.read_end - overlap.read_start + 1 {
        return false;
    }

    low_count >= 2
}

fn compute_nomatch_gap_limit(kmer_length: usize) -> Result<usize, Cdr3poError> {
    let read_accuracy = 0.8_f64;
    let kmer_length_i32 = checked::usize_to_i32(
        kmer_length,
        "overlap_gap_limit",
        Cdr3poOperation::Annotation,
    )?;
    let kmer_hit_probability = read_accuracy.powi(kmer_length_i32);
    let gap_limit = kmer_length as f64 * (0.01_f64.ln() / (1.0 - kmer_hit_probability).ln());
    checked::checked_add(
        checked::f64_to_usize_trunc(gap_limit, "overlap_gap_limit", Cdr3poOperation::Annotation)?,
        1,
        "overlap_gap_limit",
        Cdr3poOperation::Annotation,
    )
}

fn reverse_complement_bytes(read: &[u8]) -> Result<Vec<u8>, Cdr3poError> {
    let mut reverse = checked::try_vec_with_capacity(
        read.len(),
        "reverse_complement_bytes",
        Cdr3poOperation::Annotation,
    )?;
    for base in read.iter().rev() {
        checked::try_push(
            &mut reverse,
            complement_base(*base),
            "reverse_complement_bytes",
            Cdr3poOperation::Annotation,
        )?;
    }
    Ok(reverse)
}

fn complement_base(base: u8) -> u8 {
    match base {
        b'A' => b'T',
        b'C' => b'G',
        b'G' => b'C',
        b'T' => b'A',
        b'N' => b'N',
        _ => 0,
    }
}

fn nuc_to_num(base: u8) -> i8 {
    match base {
        b'A' | b'N' => 0,
        b'C' => 1,
        b'G' => 2,
        b'T' => 3,
        _ => -1,
    }
}

fn nuc_to_kmer_code(base: u8) -> u8 {
    (nuc_to_num(base) as u8) & 3
}

fn nuc_to_count_index(base: u8) -> usize {
    let numeric = nuc_to_num(base);
    if numeric < 0 {
        0
    } else {
        numeric as usize
    }
}

fn next_hit_group(hits: &[Hit], start: usize) -> usize {
    let mut end = start + 1;
    while end < hits.len()
        && hits[end].strand == hits[start].strand
        && hits[end].index_hit.idx == hits[start].index_hit.idx
    {
        end += 1;
    }
    end
}

fn strand_index(strand: i8) -> usize {
    if strand == -1 {
        0
    } else {
        1
    }
}

fn overlap_read_len(overlap: &Overlap) -> usize {
    overlap_len(overlap.read_start, overlap.read_end)
}

fn overlap_read_seq_len(overlap: &Overlap) -> usize {
    overlap_len(overlap.read_start, overlap.read_end)
        + overlap_len(overlap.seq_start, overlap.seq_end)
}

fn overlap_gene_type(overlap: &Overlap, seqs: &[SeqWrapper]) -> Option<GeneType> {
    let seq_idx = overlap.seq_idx?;
    seqs.get(seq_idx)?.gene_type()
}

fn overlap_len(start: usize, end: usize) -> usize {
    end.saturating_sub(start) + 1
}

fn compare_f64_desc(left: f64, right: f64) -> Ordering {
    right.partial_cmp(&left).unwrap_or(Ordering::Equal)
}

fn annotation_coordinate(value: usize) -> Result<isize, Cdr3poError> {
    checked::usize_to_isize(value, "cdr3_coordinate", Cdr3poOperation::Annotation)
}

fn get_total_hit_length_on_read(hits: &[Hit], kmer_length: usize) -> Result<usize, Cdr3poError> {
    let mut ret = 0usize;
    let mut i = 0usize;

    while i < hits.len() {
        let mut j = i + 1;
        while j < hits.len() && hits[j].read_offset <= hits[j - 1].read_offset + kmer_length - 1 {
            j += 1;
        }
        let segment_length = checked::checked_add(
            hits[j - 1].read_offset - hits[i].read_offset,
            kmer_length,
            "overlap_hit_length",
            Cdr3poOperation::Annotation,
        )?;
        ret = checked::checked_add(
            ret,
            segment_length,
            "overlap_hit_length",
            Cdr3poOperation::Annotation,
        )?;
        i = j;
    }

    Ok(ret)
}

fn get_total_hit_length_on_seq(hits: &[Hit], kmer_length: usize) -> Result<usize, Cdr3poError> {
    let mut ret = 0usize;
    let mut i = 0usize;

    while i < hits.len() {
        let mut j = i + 1;
        while j < hits.len()
            && hits[j].index_hit.offset <= hits[j - 1].index_hit.offset + kmer_length - 1
        {
            j += 1;
        }
        let segment_length = checked::checked_add(
            hits[j - 1].index_hit.offset - hits[i].index_hit.offset,
            kmer_length,
            "overlap_hit_length",
            Cdr3poOperation::Annotation,
        )?;
        ret = checked::checked_add(
            ret,
            segment_length,
            "overlap_hit_length",
            Cdr3poOperation::Annotation,
        )?;
        i = j;
    }

    Ok(ret)
}

fn longest_trust4_lis_window(
    hit_coord_lis: &[Pair],
    hit_len_required: usize,
    kmer_length: usize,
    is_long_seq_set: bool,
    filter: i32,
) -> Result<(usize, usize), Cdr3poError> {
    if !is_long_seq_set || hit_coord_lis.is_empty() {
        return Ok((0, hit_coord_lis.len().saturating_sub(1)));
    }

    let mut max_gap = checked::checked_add(
        checked::checked_mul(
            2,
            hit_len_required,
            "overlap_lis_gap",
            Cdr3poOperation::Annotation,
        )?,
        checked::checked_mul(
            3,
            kmer_length,
            "overlap_lis_gap",
            Cdr3poOperation::Annotation,
        )?,
        "overlap_lis_gap",
        Cdr3poOperation::Annotation,
    )?;
    if filter == 0 {
        max_gap = checked::checked_mul(max_gap, 4, "overlap_lis_gap", Cdr3poOperation::Annotation)?;
    }
    if max_gap < 200 {
        max_gap = 200;
    }

    let mut best_start = 0usize;
    let mut best_end = 0usize;
    let mut best_len = 0usize;
    let mut k = 0usize;
    while k < hit_coord_lis.len() {
        let mut l = k + 1;
        while l < hit_coord_lis.len() && hit_coord_lis[l].a - hit_coord_lis[l - 1].a <= max_gap {
            l += 1;
        }
        if l - k > best_len {
            best_len = l - k;
            best_start = k;
            best_end = l - 1;
        }
        k = l;
    }

    Ok((best_start, best_end))
}

fn longest_increasing_subsequence(hits: &[Pair]) -> Result<Vec<Pair>, Cdr3poError> {
    let size = hits.len();
    if size == 0 {
        return Ok(Vec::new());
    }

    let mut record = checked::try_vec_filled(
        size,
        0usize,
        "overlap_lis_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut top = checked::try_vec_filled(
        size,
        0usize,
        "overlap_lis_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut link =
        checked::try_vec_filled(size, None, "overlap_lis_bytes", Cdr3poOperation::Annotation)?;
    let mut ret = 1usize;
    let mut record_count = 1usize;
    let mut avg_diff = 0.0;

    for i in 1..size {
        record[record_count] = i;
        record_count += 1;
        avg_diff += hits[i].a as f64 - hits[i].b as f64;
    }
    avg_diff /= size as f64;

    top[0] = 0;
    for i in 1..record_count {
        let record_idx = record[i];
        let tag = if hits[top[ret - 1]].a <= hits[record_idx].a {
            checked::usize_to_isize(ret, "overlap_lis_coordinate", Cdr3poOperation::Annotation)? - 1
        } else {
            binary_search_lis(&top, ret, hits[record_idx].a, hits)?
        };

        if tag == -1 {
            top[0] = record_idx;
            link[record_idx] = None;
        } else {
            let tag = checked::isize_to_usize(
                tag,
                "overlap_lis_coordinate",
                Cdr3poOperation::Annotation,
            )?;
            if hits[record_idx].a > hits[top[tag]].a {
                if tag == ret - 1 {
                    top[ret] = record_idx;
                    ret += 1;
                    link[record_idx] = Some(top[tag]);
                } else if hits[record_idx].a < hits[top[tag + 1]].a {
                    top[tag + 1] = record_idx;
                    link[record_idx] = Some(top[tag]);
                }
            } else if hits[record_idx].a == hits[top[tag]].a
                && abs_diff_from_avg(hits[record_idx], avg_diff)
                    < abs_diff_from_avg(hits[top[tag]], avg_diff)
            {
                top[tag] = record_idx;
                link[record_idx] = if tag > 0 { Some(top[tag - 1]) } else { None };
            }
        }
    }

    let mut lis =
        checked::try_vec_with_capacity(ret, "overlap_lis_bytes", Cdr3poOperation::Annotation)?;
    let mut k = top[ret - 1];
    for _ in 0..ret {
        checked::try_push(
            &mut lis,
            hits[k],
            "overlap_lis_bytes",
            Cdr3poOperation::Annotation,
        )?;
        if let Some(next) = link[k] {
            k = next;
        } else {
            break;
        }
    }
    lis.reverse();
    remove_duplicate_lis_reference_positions(&mut lis, avg_diff)?;
    replace_lis_hits_with_lower_divergence(&mut lis, hits, avg_diff);
    Ok(lis)
}

fn binary_search_lis(
    top: &[usize],
    size: usize,
    val_a: usize,
    hits: &[Pair],
) -> Result<isize, Cdr3poError> {
    let mut left = 0isize;
    let mut right =
        checked::usize_to_isize(size, "overlap_lis_coordinate", Cdr3poOperation::Annotation)? - 1;

    while left <= right {
        let middle_coordinate = (left + right) / 2;
        let middle = checked::isize_to_usize(
            middle_coordinate,
            "overlap_lis_coordinate",
            Cdr3poOperation::Annotation,
        )?;
        let top_a = hits[top[middle]].a;
        if val_a == top_a {
            return Ok(middle_coordinate);
        } else if val_a < top_a {
            right = middle_coordinate - 1;
        } else {
            left = middle_coordinate + 1;
        }
    }

    Ok(left - 1)
}

fn remove_duplicate_lis_reference_positions(
    lis: &mut Vec<Pair>,
    avg_diff: f64,
) -> Result<(), Cdr3poError> {
    if lis.is_empty() {
        return Ok(());
    }

    let original =
        checked::try_vec_from_slice(lis, "overlap_lis_bytes", Cdr3poOperation::Annotation)?;
    let mut deduped = checked::try_vec_with_capacity(
        original.len(),
        "overlap_lis_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut i = 0usize;
    while i < original.len() {
        let mut j = i + 1;
        while j < original.len() && original[i].b == original[j].b {
            j += 1;
        }

        if j == i + 1 {
            checked::try_push(
                &mut deduped,
                original[i],
                "overlap_lis_bytes",
                Cdr3poOperation::Annotation,
            )?;
        } else {
            let mut min_tag = i;
            let mut min_diff = abs_diff_from_avg(original[i], avg_diff);
            for tag in i + 1..j {
                let diff = abs_diff_from_avg(original[tag], avg_diff);
                if diff < min_diff {
                    min_diff = diff;
                    min_tag = tag;
                }
            }
            checked::try_push(
                &mut deduped,
                original[min_tag],
                "overlap_lis_bytes",
                Cdr3poOperation::Annotation,
            )?;
        }

        i = j;
    }

    *lis = deduped;
    Ok(())
}

fn replace_lis_hits_with_lower_divergence(lis: &mut [Pair], hits: &[Pair], avg_diff: f64) {
    if lis.is_empty() {
        return;
    }

    let mut i = 0usize;
    let mut j = 0usize;
    while i < lis.len() && j < hits.len() {
        if hits[j].b < lis[i].b {
            j += 1;
        } else if i + 1 < lis.len() && lis[i + 1].b <= hits[j].b {
            i += 1;
        } else if lis[i] == hits[j] {
            j += 1;
        } else {
            if lis[i].a <= hits[j].a
                && (i == lis.len() - 1 || hits[j].a < lis[i + 1].a)
                && abs_diff_from_avg(hits[j], avg_diff) < abs_diff_from_avg(lis[i], avg_diff)
            {
                lis[i] = hits[j];
            }
            j += 1;
        }
    }
}

fn remove_low_quality_hits_from_chain(chain: &mut Vec<Pair>) -> Result<usize, Cdr3poError> {
    if chain.is_empty() {
        return Ok(0);
    }

    let mut intervals = checked::try_vec_with_capacity(
        chain.len(),
        "overlap_lis_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut i = 0usize;
    while i < chain.len() {
        let mut j = i + 1;
        let diagonal = pair_diagonal(chain[i])?;
        while j < chain.len() && pair_diagonal(chain[j])? == diagonal {
            j += 1;
        }
        checked::try_push(
            &mut intervals,
            Triple {
                a: i,
                b: j - 1,
                c: diagonal,
                repeats: 0,
            },
            "overlap_lis_bytes",
            Cdr3poOperation::Annotation,
        )?;
        i = j;
    }

    let original =
        checked::try_vec_from_slice(chain, "overlap_lis_bytes", Cdr3poOperation::Annotation)?;
    let stretch = 3usize;
    let interval_count = intervals.len();
    let mut rewritten =
        checked::try_vec_from_slice(&original, "overlap_lis_bytes", Cdr3poOperation::Annotation)?;
    let mut k = intervals[0].b + 1;

    // TRUST4 4032f90 SeqSet.hpp:533 checks `intervals[1].b - intervals[0].a + 1 >= stretch`
    // (combined leading span) rather than `intervals[1]`'s own length; preserve for parity.
    if interval_count > 1
        && intervals[0].c != intervals[1].c
        && intervals[0].b - intervals[0].a + 1 < stretch
        && intervals[1].b - intervals[0].a + 1 >= stretch
    {
        k = 0;
    }

    for interval_index in 1..interval_count.saturating_sub(1) {
        if intervals[interval_index].c != intervals[interval_index - 1].c
            && intervals[interval_index - 1].c == intervals[interval_index + 1].c
            && intervals[interval_index].b - intervals[interval_index].a + 1 < stretch
            && intervals[interval_index - 1].b - intervals[interval_index - 1].a + 1 >= stretch
            && intervals[interval_index + 1].b - intervals[interval_index + 1].a + 1 >= stretch
        {
            continue;
        }

        if intervals[interval_index].c != intervals[interval_index - 1].c
            && intervals[interval_index - 1].c == intervals[interval_index + 1].c
            && intervals[interval_index].b - intervals[interval_index].a + 1 < 2 * stretch
            && intervals[interval_index - 1].b - intervals[interval_index - 1].a + 1 >= 10 * stretch
            && intervals[interval_index + 1].b - intervals[interval_index + 1].a + 1 >= 10 * stretch
        {
            continue;
        }

        for original_index in intervals[interval_index].a..=intervals[interval_index].b {
            rewritten[k] = original[original_index];
            k += 1;
        }
    }

    if interval_count > 1 {
        let last = interval_count - 1;
        if !(intervals[last - 1].c != intervals[last].c
            && intervals[last].b - intervals[last].a + 1 < stretch
            && intervals[last - 1].b - intervals[last - 1].a + 1 >= stretch)
        {
            for original_index in intervals[last].a..=intervals[last].b {
                rewritten[k] = original[original_index];
                k += 1;
            }
        }
    }

    rewritten.truncate(k);
    *chain = rewritten;
    Ok(k)
}

fn pair_diagonal(pair: Pair) -> Result<isize, Cdr3poError> {
    checked::checked_isize_sub(
        checked::usize_to_isize(
            pair.a,
            "overlap_lis_coordinate",
            Cdr3poOperation::Annotation,
        )?,
        checked::usize_to_isize(
            pair.b,
            "overlap_lis_coordinate",
            Cdr3poOperation::Annotation,
        )?,
        "overlap_lis_coordinate",
        Cdr3poOperation::Annotation,
    )
}

fn filter_annotate_read_random_constant_overlap(
    gene_overlaps: &mut [Overlap; 4],
    all_overlaps: &mut Vec<Overlap>,
    seqs: &[SeqWrapper],
    read_len: usize,
    detail_level: usize,
) -> Result<(), Cdr3poError> {
    let c_index = GeneType::C as usize;
    if gene_overlaps[c_index].seq_idx.is_none()
        || overlap_read_len(&gene_overlaps[c_index]) > read_len / 2
        || overlap_read_len(&gene_overlaps[c_index]) > 50
    {
        return Ok(());
    }

    let c_overlap = clone_overlap(&gene_overlaps[c_index], "annotation_overlap_bytes")?;
    let c_read_start = annotation_coordinate(c_overlap.read_start)?;
    let mut remove_constant = false;
    for gene_overlap in gene_overlaps.iter().take(3) {
        if gene_overlap.seq_idx.is_some()
            && (annotation_coordinate(gene_overlap.read_end)? - 17 > c_read_start
                || c_overlap.read_end < gene_overlap.read_end)
            && c_overlap.seq_start >= 100
        {
            remove_constant = true;
            break;
        }
    }

    if !remove_constant {
        return Ok(());
    }

    gene_overlaps[c_index] = Overlap::unassigned();
    if detail_level >= 1 {
        remove_all_overlaps_of_gene_type(all_overlaps, seqs, GeneType::C);
    }
    Ok(())
}

fn filter_annotate_read_inconsistent_gene_overlaps(
    gene_overlaps: &mut [Overlap; 4],
    all_overlaps: &mut Vec<Overlap>,
    seqs: &[SeqWrapper],
) {
    for gene_index in 0..=3 {
        if gene_index == GeneType::D as usize || gene_overlaps[gene_index].seq_idx.is_none() {
            continue;
        }

        for other_gene_index in 0..=3 {
            if other_gene_index == GeneType::D as usize
                || gene_index == other_gene_index
                || gene_overlaps[other_gene_index].seq_idx.is_none()
            {
                continue;
            }

            let inconsistent_order = (other_gene_index < gene_index
                && gene_overlaps[other_gene_index].read_end > gene_overlaps[gene_index].read_end)
                || (other_gene_index > gene_index
                    && gene_overlaps[gene_index].read_end
                        > gene_overlaps[other_gene_index].read_end);
            if !inconsistent_order {
                continue;
            }

            let remove_gene_index = if gene_overlaps[other_gene_index].similarity
                < gene_overlaps[gene_index].similarity
            {
                other_gene_index
            } else {
                gene_index
            };
            let Some(remove_gene_type) = gene_type_from_index(remove_gene_index) else {
                continue;
            };
            gene_overlaps[remove_gene_index] = Overlap::unassigned();
            remove_all_overlaps_of_gene_type(all_overlaps, seqs, remove_gene_type);
            break;
        }
    }

    all_overlaps.retain(|overlap| {
        let Some(gene_type) = overlap_gene_type(overlap, seqs) else {
            return false;
        };
        let primary = &gene_overlaps[gene_type as usize];
        primary.seq_idx.is_some()
            && overlap.read_end > primary.read_start
            && overlap.read_start < primary.read_end
    });
}

fn remove_all_overlaps_of_gene_type(
    all_overlaps: &mut Vec<Overlap>,
    seqs: &[SeqWrapper],
    gene_type: GeneType,
) {
    all_overlaps.retain(|overlap| overlap_gene_type(overlap, seqs) != Some(gene_type));
}

fn gene_type_from_index(index: usize) -> Option<GeneType> {
    match index {
        0 => Some(GeneType::V),
        1 => Some(GeneType::D),
        2 => Some(GeneType::J),
        3 => Some(GeneType::C),
        _ => None,
    }
}

fn abs_diff_from_avg(hit: Pair, avg_diff: f64) -> f64 {
    (hit.a as f64 - hit.b as f64 - avg_diff).abs()
}

fn is_trust4_paralog_like(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.windows(2).any(|window| {
        ((window[1] == b'-' || window[1] == b'*') && !window[0].is_ascii_digit()) || window == b"OR"
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seq(name: &str, consensus: &str, cdr3_start: Option<usize>) -> SeqWrapper {
        seq_with_cdrs(name, consensus, None, None, cdr3_start)
    }

    fn seq_with_cdrs(
        name: &str,
        consensus: &str,
        cdr1: Option<(usize, usize)>,
        cdr2: Option<(usize, usize)>,
        cdr3_start: Option<usize>,
    ) -> SeqWrapper {
        SeqWrapper {
            name: name.to_string(),
            consensus: consensus.as_bytes().to_vec(),
            is_ref: true,
            info: [
                CdrInfo {
                    start: cdr1.map(|(start, _)| start),
                    end: cdr1.map(|(_, end)| end),
                },
                CdrInfo {
                    start: cdr2.map(|(start, _)| start),
                    end: cdr2.map(|(_, end)| end),
                },
                CdrInfo {
                    start: cdr3_start,
                    end: cdr3_start.map(|start| start + 2),
                },
            ],
            explicit_gene_type: None,
        }
    }

    fn hit(
        seq_idx: usize,
        read_offset: usize,
        reference_offset: usize,
        kmer_repeats: usize,
    ) -> Hit {
        Hit {
            index_hit: IndexHit {
                idx: seq_idx,
                offset: reference_offset,
            },
            read_offset,
            strand: 1,
            repeats: kmer_repeats,
        }
    }

    fn cdr3_window_test_read() -> Vec<u8> {
        let mut read = vec![b'A'; 120];
        read[83..86].copy_from_slice(b"TGG");
        read[86..89].copy_from_slice(b"GGT");
        read[92..95].copy_from_slice(b"GGC");
        read
    }

    fn cdr3_window_test_refs() -> Vec<SeqWrapper> {
        let v_ref = "A".repeat(120);
        let j_ref = "C".repeat(60);
        vec![
            seq_with_cdrs("IGHV-test*01", &v_ref, None, None, Some(95)),
            seq_with_cdrs("IGHJ-test*01", &j_ref, None, None, Some(10)),
        ]
    }

    fn empty_annotate_read_result() -> AnnotateReadResult {
        AnnotateReadResult {
            success: false,
            contigs: Vec::new(),
            contig_overlaps: Vec::new(),
            filtered_overlaps: Vec::new(),
            all_overlaps: Vec::new(),
            gene_overlaps: std::array::from_fn(|_| Overlap::unassigned()),
            cdr: std::array::from_fn(|_| Overlap::unassigned()),
            secondary_gene_overlaps: Vec::new(),
        }
    }

    fn cdr3_window_test_gene_overlaps() -> [Overlap; 4] {
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 50,
            seq_start: 0,
            seq_end: 90,
            match_count: 100,
            similarity: 1.0,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(1),
            read_start: 80,
            read_end: 110,
            seq_start: 0,
            seq_end: 30,
            match_count: 80,
            similarity: 1.0,
            ..Overlap::default()
        };
        gene_overlaps
    }

    fn cdr3_scoring_test_read() -> Vec<u8> {
        let mut read = vec![b'A'; 60];
        read[12..15].copy_from_slice(b"TAC");
        read[15..18].copy_from_slice(b"TAT");
        read[18..21].copy_from_slice(b"TGT");
        read[33..36].copy_from_slice(b"TGG");
        read[36..39].copy_from_slice(b"GGT");
        read[42..45].copy_from_slice(b"GGC");
        read
    }

    fn cdr3_start_location(position: usize, strong: bool) -> Cdr3StartLocation {
        Cdr3StartLocation {
            position: Some(position),
            strong,
            extend_start: None,
        }
    }

    fn cdr3_end_location(position: usize, strong: bool) -> Cdr3EndLocation {
        Cdr3EndLocation {
            position: Some(position),
            strong,
        }
    }

    fn small_annotate_read_config() -> OverlapDiscoveryConfig {
        OverlapDiscoveryConfig {
            kmer_length: 5,
            hit_len_required: 10,
            ..OverlapDiscoveryConfig::default()
        }
    }

    fn d_gene_test_cdr(read_start: usize, read_end: usize) -> [Overlap; 3] {
        let mut cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::default());
        cdr[2] = Overlap {
            seq_idx: Some(0),
            read_start,
            read_end,
            similarity: 1.0,
            ..Overlap::default()
        };
        cdr
    }

    fn d_gene_test_gene_overlaps(
        v_seq_idx: usize,
        v_read_end: usize,
        j_seq_idx: usize,
        j_read_start: usize,
    ) -> [Overlap; 4] {
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::default());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(v_seq_idx),
            read_start: 0,
            read_end: v_read_end,
            similarity: 1.0,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(j_seq_idx),
            read_start: j_read_start,
            read_end: j_read_start + 5,
            similarity: 1.0,
            ..Overlap::default()
        };
        gene_overlaps
    }

    #[test]
    fn get_gene_type_matches_trust4_name_rules() {
        assert_eq!(get_gene_type("IGHV1-3*01"), Some(GeneType::V));
        assert_eq!(get_gene_type("IGHD1-26*01"), Some(GeneType::D));
        assert_eq!(get_gene_type("IGHJ6*03"), Some(GeneType::J));
        assert_eq!(get_gene_type("IGHD"), Some(GeneType::C));
        assert_eq!(get_gene_type("IGLL1"), None);
    }

    #[test]
    fn splits_contigs_on_trust4_gap_n_runs() {
        let contigs = get_contig_intervals(b"AAACCCNNNNNNNGGGTTT")
            .expect("contig splitting should not exhaust resources");

        assert_eq!(
            contigs,
            vec![
                ContigInterval { start: 0, end: 5 },
                ContigInterval { start: 13, end: 18 },
            ]
        );
        assert_eq!(get_contig_idx(14, &contigs), 1);
        assert_eq!(get_contig_idx(8, &contigs), 0);
    }

    #[test]
    fn ambiguity_symbols_do_not_split_contigs_like_literal_n() {
        let contigs = get_contig_intervals(b"AAARRRRRRRGGG")
            .expect("contig splitting should not exhaust resources");

        assert_eq!(contigs, vec![ContigInterval { start: 0, end: 12 }]);
    }

    #[test]
    fn overlap_copy_allocation_failure_is_typed_before_selection_commit() {
        let seqs = vec![seq("IGHV-test*01", "AAATGT", Some(3))];
        let overlaps = vec![Overlap {
            seq_idx: Some(0),
            read_end: 5,
            seq_end: 5,
            match_count: 12,
            similarity: 1.0,
            hit_coords: vec![Pair { a: 0, b: 0 }],
            ..Overlap::default()
        }];

        let error = {
            let _failure = checked::inject_allocation_failure("annotation_overlap_bytes", 2);
            select_annotate_read_initial_overlaps(&overlaps, &seqs, 6, 0, 5)
                .expect_err("overlap copy allocation failure must be returned")
        };

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
    }

    #[test]
    fn cdr3_gap_guard_blocks_d_annotation_like_trust4() {
        assert!(cdr3_allows_d_gene_annotation(b"TGTGCGAGATGG"));
        assert!(!cdr3_allows_d_gene_annotation(b"TGTNNGAGATGG"));
        assert!(!cdr3_allows_d_gene_annotation(b"TGTMGAGATGG"));
    }

    #[test]
    fn annotate_read_returns_unsuccessful_when_no_overlaps_survive() {
        let seqs = vec![seq("IGHV-test*01", "AAATGT", Some(3))];
        let config = small_annotate_read_config();
        let index = KmerIndex::from_seqs(&seqs, config.kmer_length).expect("index should build");

        let result = annotate_read(b"CCCCCCCC", 2, &seqs, &index, config)
            .expect("annotation should not exhaust resources");

        assert!(!result.success);
        assert!(result.filtered_overlaps.is_empty());
        assert_eq!(result.gene_overlaps[GeneType::V as usize].seq_idx, None);
    }

    #[test]
    fn annotate_read_orchestrates_simple_vdj_cdr3_and_d_call() {
        let v_ref = format!("{}{}", "ACGTTCAGGCTAACCGGTTAACCGGTTACC", "TGT");
        let j_ref = format!("{}{}", "TGG", "GGTACCGGCCAATTCGGCCAATTCGGCAAT");
        let d_ref = "CCCGGGTTTAAA";
        let read = format!("{}{}{}", v_ref, d_ref, j_ref);
        let seqs = vec![
            seq("IGHV-test*01", &v_ref, Some(30)),
            seq("IGHD1-test*01", d_ref, None),
            seq("IGHJ-test*01", &j_ref, Some(0)),
        ];
        let config = small_annotate_read_config();
        let index = KmerIndex::from_seqs(&seqs, config.kmer_length).expect("index should build");

        let result = annotate_read(read.as_bytes(), 2, &seqs, &index, config)
            .expect("annotation should not exhaust resources");

        assert!(result.success);
        assert_eq!(result.gene_overlaps[GeneType::V as usize].seq_idx, Some(0));
        assert_eq!(result.gene_overlaps[GeneType::D as usize].seq_idx, Some(1));
        assert_eq!(result.gene_overlaps[GeneType::J as usize].seq_idx, Some(2));
        assert_eq!(result.cdr[2].read_start, 30);
        assert_eq!(result.cdr[2].read_end, 47);
        assert!(result.cdr[2].similarity > 0.0);
    }

    #[test]
    fn annotate_read_initial_selection_filters_random_short_constant_overlap() {
        let seqs = vec![
            seq("IGHV-test*01", &"A".repeat(160), Some(120)),
            seq("IGHC-test*01", &"C".repeat(180), None),
        ];
        let overlaps = vec![
            Overlap {
                seq_idx: Some(0),
                read_start: 50,
                read_end: 130,
                seq_start: 0,
                seq_end: 80,
                match_count: 160,
                similarity: 1.0,
                ..Overlap::default()
            },
            Overlap {
                seq_idx: Some(1),
                read_start: 100,
                read_end: 120,
                seq_start: 100,
                seq_end: 120,
                match_count: 42,
                similarity: 1.0,
                ..Overlap::default()
            },
        ];

        let initial = select_annotate_read_initial_overlaps(&overlaps, &seqs, 200, 1, 7)
            .expect("initial overlap selection should not exhaust resources");

        assert_eq!(initial.gene_overlaps[GeneType::V as usize].seq_idx, Some(0));
        assert_eq!(initial.gene_overlaps[GeneType::C as usize].seq_idx, None);
        assert!(initial
            .all_overlaps
            .iter()
            .all(|overlap| overlap_gene_type(overlap, &seqs) != Some(GeneType::C)));
    }

    #[test]
    fn annotate_read_d_gene_rejects_missing_or_zero_similarity_cdr3() {
        let seqs = vec![
            seq("IGHV-test*01", "AAATGT", Some(3)),
            seq("IGHD1-test*01", "CCCGGGTTT", None),
            seq("IGHJ-test*01", "TGGAAA", Some(0)),
        ];
        let read = b"AAATGTCCCGGGTTTTGGAAA";
        let mut gene_overlaps = d_gene_test_gene_overlaps(0, 5, 2, 15);
        let mut cdr = d_gene_test_cdr(3, 17);

        cdr[2].seq_idx = None;
        assert_eq!(
            annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7)
                .expect("D annotation should not exhaust resources"),
            None
        );
        assert_eq!(gene_overlaps[GeneType::D as usize].seq_idx, None);

        cdr[2].seq_idx = Some(0);
        cdr[2].similarity = 0.0;
        assert_eq!(
            annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7)
                .expect("D annotation should not exhaust resources"),
            None
        );
        assert_eq!(gene_overlaps[GeneType::D as usize].seq_idx, None);
    }

    #[test]
    fn annotate_read_d_gene_rejects_unsupported_anchor_chain() {
        let seqs = vec![
            seq("IGKV-test*01", "AAATGT", Some(3)),
            seq("IGHD1-test*01", "CCCGGGTTT", None),
            seq("IGKJ-test*01", "TGGAAA", Some(0)),
        ];
        let read = b"AAATGTCCCGGGTTTTGGAAA";
        let mut gene_overlaps = d_gene_test_gene_overlaps(0, 5, 2, 15);
        let cdr = d_gene_test_cdr(3, 17);

        assert_eq!(
            annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7)
                .expect("D annotation should not exhaust resources"),
            None
        );
        assert_eq!(gene_overlaps[GeneType::D as usize].seq_idx, None);
    }

    #[test]
    fn annotate_read_d_gene_considers_only_same_chain_reference_d_genes() {
        let seqs = vec![
            seq("IGHV-test*01", "AAATGT", Some(3)),
            seq("TRBD1-exact*01", "CCCGGGTTT", None),
            seq("IGHD1-miss*01", "AAAAAAAAA", None),
            seq("IGHJ-test*01", "TGGAAA", Some(0)),
        ];
        let read = b"AAATGTCCCGGGTTTTGGAAA";
        let mut gene_overlaps = d_gene_test_gene_overlaps(0, 5, 3, 15);
        let cdr = d_gene_test_cdr(3, 17);

        assert_eq!(
            annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7)
                .expect("D annotation should not exhaust resources"),
            None
        );
        assert_eq!(gene_overlaps[GeneType::D as usize].seq_idx, None);
    }

    #[test]
    fn annotate_read_d_gene_selects_best_local_alignment() {
        let seqs = vec![
            seq("IGHV-test*01", "AAATGT", Some(3)),
            seq("IGHD1-short*01", "CCCGGAAAA", None),
            seq("IGHD2-exact*01", "CCCGGGTTT", None),
            seq("IGHJ-test*01", "TGGAAA", Some(0)),
        ];
        let read = b"AAATGTCCCGGGTTTTGGAAA";
        let mut gene_overlaps = d_gene_test_gene_overlaps(0, 5, 3, 15);
        let cdr = d_gene_test_cdr(3, 17);

        assert_eq!(
            annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7)
                .expect("D annotation should not exhaust resources"),
            Some(2)
        );
        assert_eq!(gene_overlaps[GeneType::D as usize].seq_idx, Some(2));
        assert_eq!(gene_overlaps[GeneType::D as usize].read_start, 6);
        assert_eq!(gene_overlaps[GeneType::D as usize].read_end, 14);
        assert_eq!(gene_overlaps[GeneType::D as usize].seq_start, 0);
        assert_eq!(gene_overlaps[GeneType::D as usize].seq_end, 8);
        assert_eq!(gene_overlaps[GeneType::D as usize].match_count, 18);
        assert_eq!(gene_overlaps[GeneType::D as usize].similarity, 1.0);
    }

    #[test]
    fn annotate_read_d_gene_filters_v_or_j_contained_hits() {
        let seqs = vec![
            seq("IGHV-test*01", "AAATGT", Some(3)),
            seq("IGHD1-test*01", "CCCGGGTTT", None),
            seq("IGHJ-test*01", "TGGAAA", Some(0)),
        ];
        let read = b"AAATGTCCCGGGTTTTGGAAA";
        let cdr = d_gene_test_cdr(3, 17);

        let mut v_contained_gene_overlaps = d_gene_test_gene_overlaps(0, 14, 2, 15);
        assert_eq!(
            annotate_read_d_gene(read, &seqs, &mut v_contained_gene_overlaps, &cdr, 7)
                .expect("D annotation should not exhaust resources"),
            None
        );
        assert_eq!(
            v_contained_gene_overlaps[GeneType::D as usize].seq_idx,
            None
        );

        let mut j_contained_gene_overlaps = d_gene_test_gene_overlaps(0, 5, 2, 6);
        assert_eq!(
            annotate_read_d_gene(read, &seqs, &mut j_contained_gene_overlaps, &cdr, 7)
                .expect("D annotation should not exhaust resources"),
            None
        );
        assert_eq!(
            j_contained_gene_overlaps[GeneType::D as usize].seq_idx,
            None
        );
    }

    #[test]
    fn is_better_gene_match_uses_same_coordinate_similarity_tie() {
        let seqs = vec![
            seq("IGHJ6*03", "ACTACTACT", None),
            seq("IGHJ6*04", "ACTACTACC", None),
        ];
        let current = Overlap {
            seq_idx: Some(0),
            read_start: 10,
            read_end: 18,
            seq_start: 0,
            seq_end: 8,
            match_count: 16,
            similarity: 0.90,
            ..Overlap::default()
        };
        let candidate = Overlap {
            seq_idx: Some(1),
            read_start: 10,
            read_end: 18,
            seq_start: 0,
            seq_end: 8,
            match_count: 16,
            similarity: 0.95,
            ..Overlap::default()
        };

        assert!(is_better_gene_match(&candidate, &current, &seqs, 7, 1.0)
            .expect("gene comparison should not overflow"));
    }

    #[test]
    fn kmer_index_builds_trust4_forward_reference_hits() {
        let seqs = vec![seq("IGHV-test*01", "ACGTTGCATGCA", None)];
        let index = KmerIndex::from_seqs(&seqs, 3).expect("index should build");
        let config = OverlapDiscoveryConfig {
            kmer_length: 3,
            hit_len_required: 6,
            ..OverlapDiscoveryConfig::default()
        };

        let hits = get_hits_from_read(b"ACGTTGCA", 1, false, &seqs, &index, config, None)
            .expect("hit collection should not exhaust resources");

        assert!(hits
            .iter()
            .any(|hit| hit.read_offset == 0 && hit.index_hit.offset == 0));
        assert!(hits
            .iter()
            .any(|hit| hit.read_offset == 5 && hit.index_hit.offset == 5));
        assert!(hits.iter().all(|hit| hit.strand == 1));
    }

    #[test]
    fn get_overlaps_from_read_scores_exact_reference_overlap_like_trust4() {
        let seqs = vec![seq("IGHV-test*01", "ACGTTGCATGCA", None)];
        let index = KmerIndex::from_seqs(&seqs, 3).expect("index should build");
        let config = OverlapDiscoveryConfig {
            kmer_length: 3,
            hit_len_required: 6,
            ..OverlapDiscoveryConfig::default()
        };

        let overlaps = get_overlaps_from_read(
            b"ACGTTGCATGCA",
            0,
            ReadType::SequencingRead,
            false,
            &seqs,
            &index,
            config,
            None,
        )
        .expect("overlap scoring should not exhaust resources");

        assert!(!overlaps.is_empty());
        assert_eq!(overlaps[0].seq_idx, Some(0));
        assert_eq!(overlaps[0].strand, 1);
        assert_eq!(overlaps[0].read_start, 0);
        assert_eq!(overlaps[0].read_end, 11);
        assert_eq!(overlaps[0].seq_start, 0);
        assert_eq!(overlaps[0].seq_end, 11);
        assert_eq!(overlaps[0].match_count, 24);
        assert_eq!(overlaps[0].similarity, 1.0);
    }

    #[test]
    fn get_overlaps_from_read_keeps_best_reverse_strand_like_trust4() {
        let seqs = vec![seq("IGHV-test*01", "ACGTTGCATGCA", None)];
        let index = KmerIndex::from_seqs(&seqs, 3).expect("index should build");
        let config = OverlapDiscoveryConfig {
            kmer_length: 3,
            hit_len_required: 6,
            ..OverlapDiscoveryConfig::default()
        };
        let read = reverse_complement_bytes(b"ACGTTGCATGCA")
            .expect("reverse complement should not exhaust resources");

        let overlaps = get_overlaps_from_read(
            &read,
            0,
            ReadType::SequencingRead,
            false,
            &seqs,
            &index,
            config,
            None,
        )
        .expect("overlap scoring should not exhaust resources");

        assert!(!overlaps.is_empty());
        assert_eq!(overlaps[0].seq_idx, Some(0));
        assert_eq!(overlaps[0].strand, -1);
        assert_eq!(overlaps[0].similarity, 1.0);
    }

    #[test]
    fn annotate_read_contig_overlaps_apply_original_read_offsets() {
        let seqs = vec![seq("IGHV-test*01", "ACGTACGTACGT", None)];
        let index = KmerIndex::from_seqs(&seqs, 3).expect("index should build");
        let config = OverlapDiscoveryConfig {
            kmer_length: 3,
            hit_len_required: 6,
            ..OverlapDiscoveryConfig::default()
        };

        let (contigs, contig_overlaps) =
            get_annotate_read_contig_overlaps(b"ACGTACNNNNNNNGTACGT", 1, &seqs, &index, config)
                .expect("contig overlap scoring should not exhaust resources");

        assert_eq!(contigs.len(), 2);
        assert_eq!(contig_overlaps.len(), 2);
        assert_eq!(contig_overlaps[0][0].read_start, 0);
        assert_eq!(contig_overlaps[0][0].read_end, 5);
        assert_eq!(contig_overlaps[1][0].read_start, 13);
        assert_eq!(contig_overlaps[1][0].read_end, 18);
    }

    #[test]
    fn annotate_read_cross_contig_extension_merges_same_reference_hits() {
        let contigs = get_contig_intervals(b"AAACCCNNNNNNNGGGTTT")
            .expect("contig splitting should not exhaust resources");
        let contig_overlaps = vec![
            vec![Overlap {
                seq_idx: Some(0),
                read_start: 0,
                read_end: 5,
                seq_start: 0,
                seq_end: 5,
                match_count: 12,
                similarity: 1.0,
                ..Overlap::default()
            }],
            vec![Overlap {
                seq_idx: Some(0),
                read_start: 13,
                read_end: 18,
                seq_start: 6,
                seq_end: 11,
                match_count: 12,
                similarity: 1.0,
                ..Overlap::default()
            }],
        ];

        let extended = extend_annotate_read_contig_overlaps(&contig_overlaps, &contigs, 1, 1)
            .expect("cross-contig extension should not exhaust resources");

        assert_eq!(extended[0][0].read_start, 0);
        assert_eq!(extended[0][0].read_end, 18);
        assert_eq!(extended[0][0].seq_start, 0);
        assert_eq!(extended[0][0].seq_end, 11);
        assert_eq!(extended[0][0].match_count, 24);
        assert_eq!(extended[0][0].similarity, 1.0);
        assert_eq!(extended[1][0].read_start, 0);
        assert_eq!(extended[1][0].seq_start, 0);
    }

    #[test]
    fn annotate_read_gene_filter_removes_d_overlaps_like_trust4() {
        let seqs = vec![
            seq("IGHV-test*01", "AAAAAA", None),
            seq("IGHD1-test*01", "CCCCCC", None),
            seq("IGHJ-test*01", "GGGGGG", None),
            seq("IGHC-test*01", "TTTTTT", None),
        ];
        let contig_overlaps = vec![vec![
            Overlap {
                seq_idx: Some(0),
                match_count: 12,
                similarity: 0.95,
                ..Overlap::default()
            },
            Overlap {
                seq_idx: Some(1),
                match_count: 12,
                similarity: 1.0,
                ..Overlap::default()
            },
            Overlap {
                seq_idx: Some(2),
                match_count: 12,
                similarity: 0.95,
                ..Overlap::default()
            },
            Overlap {
                seq_idx: Some(3),
                match_count: 12,
                similarity: 0.95,
                ..Overlap::default()
            },
        ]];

        let filtered = filter_annotate_read_gene_overlaps(&contig_overlaps, &seqs, 1, 17)
            .expect("gene filtering should not exhaust resources");
        let filtered_gene_types: Vec<GeneType> = filtered
            .iter()
            .map(|overlap| overlap_gene_type(overlap, &seqs).expect("filtered overlap has gene"))
            .collect();

        assert!(filtered_gene_types.contains(&GeneType::V));
        assert!(filtered_gene_types.contains(&GeneType::J));
        assert!(filtered_gene_types.contains(&GeneType::C));
        assert!(!filtered_gene_types.contains(&GeneType::D));
    }

    #[test]
    fn annotate_read_gene_filter_breaks_duplicate_j_ties_against_c_start() {
        let seqs = vec![
            seq("IGHJ-test*01", "GGGGGGGGGGGGGGG", None),
            seq("IGHC-test*01", "TTTTTTTT", None),
        ];
        let contig_overlaps = vec![vec![
            Overlap {
                seq_idx: Some(0),
                read_start: 0,
                read_end: 14,
                seq_start: 0,
                seq_end: 14,
                match_count: 20,
                similarity: 0.9,
                ..Overlap::default()
            },
            Overlap {
                seq_idx: Some(1),
                read_start: 10,
                read_end: 16,
                seq_start: 0,
                seq_end: 6,
                match_count: 20,
                similarity: 0.9,
                ..Overlap::default()
            },
            Overlap {
                seq_idx: Some(0),
                read_start: 5,
                read_end: 9,
                seq_start: 0,
                seq_end: 4,
                match_count: 20,
                similarity: 0.9,
                ..Overlap::default()
            },
        ]];

        let filtered = filter_annotate_read_gene_overlaps(&contig_overlaps, &seqs, 1, 17)
            .expect("gene filtering should not exhaust resources");
        let j_overlap = filtered
            .iter()
            .find(|overlap| overlap_gene_type(overlap, &seqs) == Some(GeneType::J))
            .expect("J overlap retained");

        assert_eq!(j_overlap.read_start, 5);
        assert_eq!(j_overlap.read_end, 9);
    }

    #[test]
    fn annotate_read_gap_marking_uses_m_like_trust4() {
        let contigs = get_contig_intervals(b"AAACCCNNNNNNNGGGTTT")
            .expect("contig splitting should not exhaust resources");

        let marked_read = mark_annotate_read_contig_gaps(b"AAACCCNNNNNNNGGGTTT", &contigs)
            .expect("gap marking should not exhaust resources");

        assert_eq!(&marked_read, b"AAACCCMMMMMMMGGGTTT");
    }

    #[test]
    fn annotate_read_one_end_extension_extends_matching_overhangs() {
        let seqs = vec![seq("IGHV-test*01", "TTAAACCCGG", None)];
        let contigs = vec![ContigInterval { start: 0, end: 9 }];
        let overlaps = vec![Overlap {
            seq_idx: Some(0),
            read_start: 2,
            read_end: 7,
            seq_start: 2,
            seq_end: 7,
            match_count: 12,
            similarity: 1.0,
            ..Overlap::default()
        }];

        let extended = extend_annotate_read_all_overlaps(
            b"TTAAACCCGG",
            &contigs,
            &overlaps,
            &seqs,
            1,
            OverlapDiscoveryConfig {
                kmer_length: 3,
                ..OverlapDiscoveryConfig::default()
            },
        )
        .expect("overlap extension should not exhaust resources");

        assert_eq!(extended[0].read_start, 0);
        assert_eq!(extended[0].read_end, 9);
        assert_eq!(extended[0].seq_start, 0);
        assert_eq!(extended[0].seq_end, 9);
        assert_eq!(extended[0].match_count, 20);
        assert_eq!(extended[0].similarity, 1.0);
    }

    #[test]
    fn annotate_read_one_end_extension_stops_at_marked_gap() {
        let seqs = vec![seq("IGHV-test*01", "AAACCCGGGTTT", None)];
        let contigs = get_contig_intervals(b"AAACCCNNNNNNNGGGTTT")
            .expect("contig splitting should not exhaust resources");
        let overlaps = vec![Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 5,
            seq_start: 0,
            seq_end: 5,
            match_count: 12,
            similarity: 1.0,
            ..Overlap::default()
        }];

        let extended = extend_annotate_read_all_overlaps(
            b"AAACCCNNNNNNNGGGTTT",
            &contigs,
            &overlaps,
            &seqs,
            1,
            OverlapDiscoveryConfig::default(),
        )
        .expect("overlap extension should not exhaust resources");

        assert_eq!(extended[0].read_end, 5);
        assert_eq!(extended[0].seq_end, 5);
    }

    #[test]
    fn annotate_read_detail_two_repairs_v_overlap_across_marked_gap() {
        let seqs = vec![seq("IGHV-test*01", "AAACCCGGGTTTAA", None)];
        let contigs = get_contig_intervals(b"AAACCCNNNNNNNGGGTTTAA")
            .expect("contig splitting should not exhaust resources");
        let overlaps = vec![Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 5,
            seq_start: 0,
            seq_end: 5,
            match_count: 12,
            similarity: 1.0,
            ..Overlap::default()
        }];

        let extended = extend_annotate_read_all_overlaps(
            b"AAACCCNNNNNNNGGGTTTAA",
            &contigs,
            &overlaps,
            &seqs,
            2,
            OverlapDiscoveryConfig::default(),
        )
        .expect("overlap extension should not exhaust resources");

        assert_eq!(extended[0].read_end, 20);
        assert_eq!(extended[0].seq_end, 13);
        assert_eq!(extended[0].match_count, 28);
        assert_eq!(extended[0].similarity, 1.0);
    }

    #[test]
    fn annotate_read_detail_two_repairs_j_overlap_across_marked_gap() {
        let seqs = vec![seq("IGHJ-test*01", "AAACCCGGGTTTAA", None)];
        let contigs = get_contig_intervals(b"AAACCCGGGNNNNNNNTTTAA")
            .expect("contig splitting should not exhaust resources");
        let overlaps = vec![Overlap {
            seq_idx: Some(0),
            read_start: 16,
            read_end: 20,
            seq_start: 9,
            seq_end: 13,
            match_count: 10,
            similarity: 1.0,
            ..Overlap::default()
        }];

        let extended = extend_annotate_read_all_overlaps(
            b"AAACCCGGGNNNNNNNTTTAA",
            &contigs,
            &overlaps,
            &seqs,
            2,
            OverlapDiscoveryConfig::default(),
        )
        .expect("overlap extension should not exhaust resources");

        assert_eq!(extended[0].read_start, 0);
        assert_eq!(extended[0].seq_start, 0);
        assert_eq!(extended[0].match_count, 28);
        assert_eq!(extended[0].similarity, 1.0);
    }

    #[test]
    fn annotate_read_final_selection_corrects_v_when_j_c_show_overrun() {
        let long_v = "A".repeat(200);
        let short_v = "A".repeat(60);
        let seqs = vec![
            seq("IGHV-bad*01", &long_v, None),
            seq("IGHV-good*01", &short_v, None),
            seq("IGHJ-test*01", "T".repeat(40).as_str(), None),
            seq("IGHC-test*01", "C".repeat(80).as_str(), None),
        ];
        let contigs = vec![ContigInterval { start: 0, end: 120 }];
        let all_overlaps = vec![
            Overlap {
                seq_idx: Some(0),
                read_start: 0,
                read_end: 70,
                seq_start: 0,
                seq_end: 70,
                match_count: 200,
                similarity: 0.99,
                ..Overlap::default()
            },
            Overlap {
                seq_idx: Some(1),
                read_start: 0,
                read_end: 50,
                seq_start: 0,
                seq_end: 55,
                match_count: 100,
                similarity: 0.95,
                ..Overlap::default()
            },
            Overlap {
                seq_idx: Some(2),
                read_start: 50,
                read_end: 77,
                seq_start: 0,
                seq_end: 27,
                match_count: 120,
                similarity: 0.98,
                ..Overlap::default()
            },
            Overlap {
                seq_idx: Some(3),
                read_start: 78,
                read_end: 110,
                seq_start: 0,
                seq_end: 32,
                match_count: 110,
                similarity: 0.97,
                ..Overlap::default()
            },
        ];

        let genes = select_annotate_read_gene_overlaps(&all_overlaps, &seqs, &contigs, 7)
            .expect("gene selection should not exhaust resources");

        assert_eq!(genes[GeneType::V as usize].seq_idx, Some(1));
        assert_eq!(genes[GeneType::J as usize].seq_idx, Some(2));
        assert_eq!(genes[GeneType::C as usize].seq_idx, Some(3));
    }

    #[test]
    fn annotate_read_cdr1_cdr2_projection_tracks_v_alignment_indels() {
        let seqs = vec![seq_with_cdrs(
            "IGHV-test*01",
            "AAACCCGGGTTT",
            Some((3, 5)),
            Some((8, 10)),
            None,
        )];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 12,
            seq_start: 0,
            seq_end: 11,
            match_count: 24,
            similarity: 1.0,
            ..Overlap::default()
        };

        let cdrs = infer_annotate_read_cdr1_cdr2(b"AAATCCCGGGTTT", &gene_overlaps, &seqs, 2)
            .expect("CDR projection should not exhaust resources");

        assert_eq!(cdrs[0].seq_idx, Some(0));
        assert_eq!(cdrs[0].read_start, 4);
        assert_eq!(cdrs[0].read_end, 6);
        assert_eq!(cdrs[0].seq_start, 3);
        assert_eq!(cdrs[0].seq_end, 5);
        assert_eq!(cdrs[0].match_count, 6);
        assert_eq!(cdrs[0].similarity, 1.0);
        assert_eq!(cdrs[1].read_start, 9);
        assert_eq!(cdrs[1].read_end, 11);
        assert_eq!(cdrs[1].seq_start, 8);
        assert_eq!(cdrs[1].seq_end, 10);
    }

    #[test]
    fn annotate_read_secondary_overlaps_report_distinct_non_d_genes() {
        let seqs = vec![
            seq("IGHV1-1*01", "AAAAAAAAAA", None),
            seq("IGHV1-1*02", "AAAAAAAAAA", None),
            seq("IGHV1-2*01", "AAAAAAAAAA", None),
            seq("IGHV1-2*02", "AAAAAAAAAA", None),
            seq("IGHV1-3*01", "AAAAAAAAAA", None),
            seq("IGHD1-1*01", "CCCCCCCCCC", None),
            seq("IGHJ1*01", "GGGGGGGGGG", None),
            seq("IGHJ2*01", "GGGGGGGGGG", None),
        ];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 9,
            seq_start: 0,
            seq_end: 9,
            match_count: 100,
            similarity: 0.95,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(6),
            read_start: 20,
            read_end: 29,
            seq_start: 0,
            seq_end: 9,
            match_count: 100,
            similarity: 0.95,
            ..Overlap::default()
        };
        let all_overlaps = vec![
            gene_overlaps[GeneType::V as usize].clone(),
            Overlap {
                seq_idx: Some(1),
                match_count: 120,
                similarity: 1.0,
                ..gene_overlaps[GeneType::V as usize].clone()
            },
            Overlap {
                seq_idx: Some(2),
                match_count: 96,
                similarity: 0.96,
                ..gene_overlaps[GeneType::V as usize].clone()
            },
            Overlap {
                seq_idx: Some(3),
                match_count: 97,
                similarity: 0.97,
                ..gene_overlaps[GeneType::V as usize].clone()
            },
            Overlap {
                seq_idx: Some(4),
                match_count: 96,
                similarity: 0.96,
                ..gene_overlaps[GeneType::V as usize].clone()
            },
            Overlap {
                seq_idx: Some(5),
                read_start: 10,
                read_end: 19,
                seq_start: 0,
                seq_end: 9,
                match_count: 120,
                similarity: 1.0,
                ..Overlap::default()
            },
            gene_overlaps[GeneType::J as usize].clone(),
            Overlap {
                seq_idx: Some(7),
                match_count: 96,
                similarity: 0.96,
                ..gene_overlaps[GeneType::J as usize].clone()
            },
        ];

        let secondary =
            collect_annotate_read_secondary_gene_overlaps(&all_overlaps, &gene_overlaps, &seqs, 7)
                .expect("secondary overlap collection should not exhaust resources");
        let secondary_names: Vec<&str> = secondary
            .iter()
            .map(|overlap| {
                seqs[overlap.seq_idx.expect("secondary overlap has seq")]
                    .name
                    .as_str()
            })
            .collect();

        assert_eq!(
            secondary_names,
            vec!["IGHV1-2*01", "IGHV1-3*01", "IGHJ2*01"]
        );
    }

    #[test]
    fn annotation_tie_break_promotes_more_abundant_equal_secondary_gene() {
        let seqs = vec![
            seq("IGHV3-30*02", "AAAAAAAAAA", None),
            seq("IGHV3-NL1*01", "AAAAAAAAAA", None),
            seq("IGHJ5*02", "CCCCCCCCCC", None),
        ];
        let primary_v = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 21,
            seq_start: 274,
            seq_end: 295,
            match_count: 44,
            similarity: 1.0,
            ..Overlap::default()
        };
        let secondary_v = Overlap {
            seq_idx: Some(1),
            read_start: 0,
            read_end: 21,
            seq_start: 274,
            seq_end: 295,
            match_count: 44,
            similarity: 1.0,
            ..Overlap::default()
        };
        let mut first_annotation = AnnotateReadResult {
            success: true,
            gene_overlaps: std::array::from_fn(|_| Overlap::unassigned()),
            secondary_gene_overlaps: vec![secondary_v.clone()],
            ..empty_annotate_read_result()
        };
        first_annotation.gene_overlaps[GeneType::V as usize] = primary_v;
        let mut second_annotation = AnnotateReadResult {
            success: true,
            gene_overlaps: std::array::from_fn(|_| Overlap::unassigned()),
            ..empty_annotate_read_result()
        };
        second_annotation.gene_overlaps[GeneType::V as usize] = secondary_v;
        second_annotation.gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(2),
            read_start: 30,
            read_end: 39,
            seq_start: 0,
            seq_end: 9,
            match_count: 20,
            similarity: 1.0,
            ..Overlap::default()
        };
        let mut annotations = vec![first_annotation, second_annotation];

        annotation_tie_break(&mut annotations, &[0.34, 0.39], &seqs)
            .expect("tie breaking should not exhaust resources");

        assert_eq!(
            annotations[0].gene_overlaps[GeneType::V as usize].seq_idx,
            Some(1)
        );
        assert_eq!(annotations[0].secondary_gene_overlaps[0].seq_idx, Some(0));
    }

    #[test]
    fn annotate_read_cdr3_search_window_uses_vj_anchor_window() {
        let read = cdr3_window_test_read();
        let seqs = cdr3_window_test_refs();
        let gene_overlaps = cdr3_window_test_gene_overlaps();

        let window = infer_annotate_read_cdr3_search_window(&read, &gene_overlaps, &seqs)
            .expect("CDR3 window coordinates should fit");

        assert_eq!(
            window,
            Cdr3SearchWindow {
                candidate_start: 56,
                candidate_end: 83,
                bound_start: 17,
                bound_end: 110,
            }
        );
    }

    #[test]
    fn annotate_read_cdr3_search_window_stops_bounds_at_marked_gaps() {
        let mut read = cdr3_window_test_read();
        read[30] = b'M';
        read[95] = b'M';
        let seqs = cdr3_window_test_refs();
        let gene_overlaps = cdr3_window_test_gene_overlaps();

        let window = infer_annotate_read_cdr3_search_window(&read, &gene_overlaps, &seqs)
            .expect("CDR3 window coordinates should fit");

        assert_eq!(window.candidate_start, 56);
        assert_eq!(window.candidate_end, 83);
        assert_eq!(window.bound_start, 31);
        assert_eq!(window.bound_end, 95);
    }

    #[test]
    fn annotate_read_cdr3_start_uses_v_imgt_alignment_anchor() {
        let mut v_ref = "A".repeat(30);
        v_ref.push_str("TGT");
        v_ref.push_str(&"A".repeat(20));
        let seqs = vec![seq_with_cdrs("IGHV-test*01", &v_ref, None, None, Some(30))];
        let read = v_ref.into_bytes();
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: read.len() - 1,
            seq_start: 0,
            seq_end: read.len() - 1,
            match_count: (read.len() * 2) as i32,
            similarity: 1.0,
            ..Overlap::default()
        };
        let window = Cdr3SearchWindow {
            candidate_start: 42,
            candidate_end: 60,
            bound_start: 0,
            bound_end: 70,
        };

        let location = locate_annotate_read_cdr3_start(&read, window, &gene_overlaps, &seqs)
            .expect("CDR3 start mapping should not exhaust resources");

        assert_eq!(
            location,
            Cdr3StartLocation {
                position: Some(30),
                strong: true,
                extend_start: None,
            }
        );
    }

    #[test]
    fn annotate_read_cdr3_start_falls_back_to_yyc_motif() {
        let mut read = vec![b'A'; 42];
        read[12..15].copy_from_slice(b"TAC");
        read[15..18].copy_from_slice(b"TAT");
        read[18..21].copy_from_slice(b"TGT");
        let seqs = Vec::new();
        let gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        let window = Cdr3SearchWindow {
            candidate_start: 18,
            candidate_end: 30,
            bound_start: 0,
            bound_end: 40,
        };

        let location = locate_annotate_read_cdr3_start(&read, window, &gene_overlaps, &seqs)
            .expect("CDR3 start mapping should not exhaust resources");

        assert_eq!(
            location,
            Cdr3StartLocation {
                position: Some(18),
                strong: false,
                extend_start: None,
            }
        );
    }

    #[test]
    fn annotate_read_cdr3_end_uses_j_imgt_alignment_anchor() {
        let mut j_ref = "A".repeat(15);
        j_ref.push_str("TGG");
        j_ref.push_str(&"C".repeat(27));
        let seqs = vec![seq_with_cdrs("IGHJ-test*01", &j_ref, None, None, Some(15))];
        let mut read = vec![b'A'; 80];
        read[20..65].copy_from_slice(j_ref.as_bytes());
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 20,
            read_end: 64,
            seq_start: 0,
            seq_end: 44,
            match_count: 90,
            similarity: 1.0,
            ..Overlap::default()
        };
        let window = Cdr3SearchWindow {
            candidate_start: 12,
            candidate_end: 30,
            bound_start: 0,
            bound_end: 70,
        };

        let location =
            locate_annotate_read_cdr3_end(&read, window, Some(12), &gene_overlaps, &seqs, 8)
                .expect("CDR3 end mapping should not exhaust resources");

        assert_eq!(
            location,
            Cdr3EndLocation {
                position: Some(35),
                strong: true,
            }
        );
    }

    #[test]
    fn annotate_read_cdr3_end_falls_back_to_frame_wfg_gg_motif() {
        let mut read = vec![b'A'; 80];
        read[30..33].copy_from_slice(b"TGG");
        read[33..36].copy_from_slice(b"GGT");
        read[39..42].copy_from_slice(b"GGC");
        let seqs = Vec::new();
        let gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        let window = Cdr3SearchWindow {
            candidate_start: 12,
            candidate_end: 30,
            bound_start: 0,
            bound_end: 70,
        };

        let location =
            locate_annotate_read_cdr3_end(&read, window, Some(12), &gene_overlaps, &seqs, 8)
                .expect("CDR3 end mapping should not exhaust resources");

        assert_eq!(
            location,
            Cdr3EndLocation {
                position: Some(30),
                strong: false,
            }
        );
    }

    #[test]
    fn annotate_read_cdr3_end_uses_j_reference_suffix_match() {
        let j_ref = "ACGTACGCTGGAAAA";
        let seqs = vec![seq_with_cdrs("IGHJ-test*01", j_ref, None, None, Some(8))];
        let mut read = vec![b'A'; 70];
        read[20..29].copy_from_slice(b"ACGTACGCT");
        read[28..31].copy_from_slice(b"TGG");
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 40,
            read_end: 43,
            seq_start: 11,
            seq_end: 14,
            match_count: 8,
            similarity: 1.0,
            ..Overlap::default()
        };
        let window = Cdr3SearchWindow {
            candidate_start: 6,
            candidate_end: 24,
            bound_start: 0,
            bound_end: 60,
        };

        let location =
            locate_annotate_read_cdr3_end(&read, window, Some(6), &gene_overlaps, &seqs, 8)
                .expect("CDR3 end mapping should not exhaust resources");

        assert_eq!(
            location,
            Cdr3EndLocation {
                position: Some(28),
                strong: true,
            }
        );
    }

    #[test]
    fn score_annotate_read_cdr3_scores_yyc_wgg_motifs() {
        let read = cdr3_scoring_test_read();
        let gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        let contigs = vec![ContigInterval {
            start: 0,
            end: read.len() - 1,
        }];

        let scored = score_annotate_read_cdr3(
            &read,
            cdr3_start_location(18, false),
            cdr3_end_location(33, false),
            &gene_overlaps,
            &[],
            &contigs,
            false,
        )
        .expect("CDR3 scoring should not exhaust resources")
        .expect("YYC/WGG CDR3 anchors should score");

        assert_eq!(scored.cdr3.read_start, 18);
        assert_eq!(scored.cdr3.read_end, 35);
        assert!((scored.score - 100.0).abs() < 1e-9);
        assert!((scored.cdr3.similarity - 1.0).abs() < 1e-9);
        assert_eq!(scored.left_anchor_count, 3);
        assert_eq!(scored.right_anchor_count, 3);
    }

    #[test]
    fn score_annotate_read_cdr3_rejects_invalid_endpoint_spans() {
        let read = vec![b'A'; 220];
        let contigs = vec![ContigInterval { start: 0, end: 219 }];
        let mut v_only_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        v_only_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            ..Overlap::default()
        };

        assert!(score_annotate_read_cdr3(
            &read,
            cdr3_start_location(10, false),
            cdr3_end_location(20, false),
            &v_only_overlaps,
            &[],
            &contigs,
            false,
        )
        .expect("CDR3 scoring should not exhaust resources")
        .is_none());

        let gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        assert!(score_annotate_read_cdr3(
            &read,
            cdr3_start_location(0, false),
            cdr3_end_location(180, false),
            &gene_overlaps,
            &[],
            &contigs,
            false,
        )
        .expect("CDR3 scoring should not exhaust resources")
        .is_none());
    }

    #[test]
    fn score_annotate_read_cdr3_drops_start_across_middle_gap_like_trust4() {
        let mut read = cdr3_scoring_test_read();
        read[24] = b'M';
        let seqs = vec![
            seq("IGHV-test*01", &"A".repeat(50), Some(30)),
            seq("IGHJ-test*01", &"A".repeat(50), Some(5)),
        ];
        let contigs = vec![ContigInterval {
            start: 0,
            end: read.len() - 1,
        }];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            seq_end: 20,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(1),
            seq_start: 0,
            ..Overlap::default()
        };

        assert!(score_annotate_read_cdr3(
            &read,
            cdr3_start_location(18, false),
            cdr3_end_location(33, true),
            &gene_overlaps,
            &seqs,
            &contigs,
            false,
        )
        .expect("CDR3 scoring should not exhaust resources")
        .is_none());
    }

    #[test]
    fn score_annotate_read_cdr3_zeroes_score_for_internal_n_or_m() {
        let contigs = vec![ContigInterval { start: 0, end: 59 }];
        let gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());

        let mut read_with_ns = cdr3_scoring_test_read();
        read_with_ns[24] = b'N';
        read_with_ns[25] = b'N';
        let scored_with_ns = score_annotate_read_cdr3(
            &read_with_ns,
            cdr3_start_location(18, false),
            cdr3_end_location(33, false),
            &gene_overlaps,
            &[],
            &contigs,
            false,
        )
        .expect("CDR3 scoring should not exhaust resources")
        .expect("internal Ns should zero the score without dropping the CDR3");
        assert_eq!(scored_with_ns.score, 0.0);
        assert_eq!(scored_with_ns.cdr3.similarity, 0.0);

        let mut read_with_m = cdr3_scoring_test_read();
        read_with_m[24] = b'M';
        let scored_with_m = score_annotate_read_cdr3(
            &read_with_m,
            cdr3_start_location(18, false),
            cdr3_end_location(33, false),
            &gene_overlaps,
            &[],
            &contigs,
            false,
        )
        .expect("CDR3 scoring should not exhaust resources")
        .expect("internal M should zero the score without dropping the CDR3");
        assert_eq!(scored_with_m.score, 0.0);
        assert_eq!(scored_with_m.cdr3.similarity, 0.0);
    }

    #[test]
    fn infer_partial_cdr3_endpoints_frames_missing_v_side_from_contig_start() {
        let read = cdr3_scoring_test_read();
        let contigs = vec![ContigInterval { start: 0, end: 59 }];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(0),
            ..Overlap::default()
        };

        let endpoints = infer_annotate_read_partial_cdr3_endpoints(
            &read,
            Cdr3StartLocation {
                position: None,
                strong: false,
                extend_start: None,
            },
            cdr3_end_location(33, false),
            &gene_overlaps,
            &contigs,
        )
        .expect("partial CDR3 inference should not exhaust resources");

        assert_eq!(endpoints.start_location.position, Some(0));
        assert_eq!(endpoints.end_location.position, Some(33));
        assert!(endpoints.remove_start);
    }

    #[test]
    fn infer_partial_cdr3_endpoints_marks_missing_motif_as_partial() {
        let mut read = cdr3_scoring_test_read();
        read[18..21].copy_from_slice(b"GCT");
        let contigs = vec![ContigInterval { start: 0, end: 59 }];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(0),
            ..Overlap::default()
        };

        let endpoints = infer_annotate_read_partial_cdr3_endpoints(
            &read,
            Cdr3StartLocation {
                position: None,
                strong: false,
                extend_start: None,
            },
            cdr3_end_location(33, true),
            &gene_overlaps,
            &contigs,
        )
        .expect("partial CDR3 inference should not exhaust resources");

        assert_eq!(endpoints.start_location.position, Some(0));
        assert!(endpoints.remove_start);
    }

    #[test]
    fn rescue_short_cdr3_anchor_adds_v_overlap_and_adjusts_start() {
        let mut read = vec![b'A'; 50];
        read[0..15].copy_from_slice(b"GGGCCCAAATTTTGT");
        let seqs = vec![
            seq("IGHV-test*01", "GGGCCCAAATTTTGT", Some(12)),
            seq("IGHJ-test*01", "TGGGGAGGG", Some(0)),
        ];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(1),
            read_start: 30,
            read_end: 38,
            ..Overlap::default()
        };
        let endpoints = Cdr3EndpointReconciliation {
            start_location: cdr3_start_location(12, false),
            end_location: cdr3_end_location(30, false),
            remove_start: true,
            remove_end: false,
            force_partial: false,
        };
        let mut all_overlaps = Vec::new();

        let rescued = rescue_annotate_read_short_cdr3_anchors(
            &read,
            endpoints,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            &[ContigInterval { start: 0, end: 49 }],
            8,
        )
        .expect("anchor rescue should not exhaust resources");

        assert_eq!(gene_overlaps[GeneType::V as usize].seq_idx, Some(0));
        assert_eq!(rescued.start_location.position, Some(12));
        assert!(!rescued.remove_start);
        assert!(!all_overlaps.is_empty());
    }

    #[test]
    fn score_annotate_read_cdr3_zeroes_weak_cross_contig_v_anchor() {
        let mut read = cdr3_scoring_test_read();
        read[13..17].copy_from_slice(b"NNNN");
        let seqs = vec![seq("IGHV-test*01", &"A".repeat(60), Some(18))];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_end: 10,
            seq_end: 10,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 33,
            ..Overlap::default()
        };
        let contigs = vec![
            ContigInterval { start: 0, end: 10 },
            ContigInterval { start: 18, end: 35 },
        ];

        let scored = score_annotate_read_cdr3(
            &read,
            cdr3_start_location(18, false),
            cdr3_end_location(33, true),
            &gene_overlaps,
            &seqs,
            &contigs,
            false,
        )
        .expect("CDR3 scoring should not exhaust resources")
        .expect("weak cross-contig anchor still yields a CDR3 region");

        assert_eq!(scored.score, 0.0);
        assert_eq!(scored.cdr3.similarity, 0.0);
    }

    #[test]
    fn infer_one_sided_partial_cdr3_creates_zero_score_region() {
        let read = cdr3_scoring_test_read();
        let contigs = vec![ContigInterval { start: 0, end: 59 }];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 40,
            ..Overlap::default()
        };

        let partial = infer_annotate_read_one_sided_partial_cdr3(
            &read,
            Cdr3StartLocation {
                position: None,
                strong: false,
                extend_start: None,
            },
            cdr3_end_location(33, false),
            &gene_overlaps,
            &contigs,
        )
        .expect("partial CDR3 inference should not exhaust resources")
        .expect("J-side partial CDR3 should be emitted");

        assert_eq!(partial.cdr3.read_start, 0);
        assert_eq!(partial.cdr3.read_end, 35);
        assert_eq!(partial.score, 0.0);
        assert_eq!(partial.cdr3.similarity, 0.0);
    }

    #[test]
    fn get_overlaps_from_hits_extracts_lis_overlap_like_trust4() {
        let seqs = vec![seq("IGHV-test*01", "AAACCCGGGTTT", None)];
        let config = OverlapDiscoveryConfig {
            kmer_length: 3,
            ..OverlapDiscoveryConfig::default()
        };
        let overlaps = get_overlaps_from_hits(
            &[hit(0, 0, 0, 1), hit(0, 3, 3, 1), hit(0, 6, 6, 1)],
            6,
            0,
            false,
            &seqs,
            config,
        )
        .expect("overlap extraction should not exhaust resources");

        assert_eq!(overlaps.len(), 1);
        assert_eq!(overlaps[0].seq_idx, Some(0));
        assert_eq!(overlaps[0].read_start, 0);
        assert_eq!(overlaps[0].read_end, 8);
        assert_eq!(overlaps[0].seq_start, 0);
        assert_eq!(overlaps[0].seq_end, 8);
        assert_eq!(overlaps[0].match_count, 18);
        assert_eq!(overlaps[0].hit_coords.len(), 3);
    }

    #[test]
    fn get_vj_overlaps_from_hits_keeps_best_trust4_pair() {
        let seqs = vec![
            seq(
                "IGHV-test*01",
                "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
                None,
            ),
            seq(
                "IGHJ-test*01",
                "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
                None,
            ),
            seq(
                "IGHC-test*01",
                "GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG",
                None,
            ),
        ];
        let overlaps = get_vj_overlaps_from_hits(
            &[
                hit(0, 0, 21, 1),
                hit(0, 7, 28, 1),
                hit(0, 14, 35, 1),
                hit(1, 30, 0, 1),
                hit(1, 37, 7, 1),
                hit(1, 44, 14, 1),
                hit(2, 60, 35, 1),
                hit(2, 67, 42, 1),
                hit(2, 74, 49, 1),
            ],
            &seqs,
            OverlapDiscoveryConfig::default(),
        )
        .expect("V/J overlap extraction should not exhaust resources");

        assert_eq!(overlaps.len(), 2);
        assert_eq!(overlaps[0].seq_idx, Some(0));
        assert_eq!(overlaps[1].seq_idx, Some(1));
    }

    #[test]
    fn extend_overlap_includes_matching_overhangs_like_trust4() {
        let seq = seq("IGHV-test*01", "TTAAACCCGG", None);
        let overlap = Overlap {
            seq_idx: Some(0),
            read_start: 2,
            read_end: 7,
            seq_start: 2,
            seq_end: 7,
            match_count: 12,
            similarity: 1.0,
            ..Overlap::default()
        };
        let config = OverlapDiscoveryConfig {
            kmer_length: 3,
            ..OverlapDiscoveryConfig::default()
        };

        let (valid, extended) = extend_overlap(b"TTAAACCCGG", &seq, 1.0, &overlap, config)
            .expect("overlap extension should not exhaust resources");

        assert!(valid);
        assert_eq!(extended.read_start, 0);
        assert_eq!(extended.read_end, 9);
        assert_eq!(extended.seq_start, 0);
        assert_eq!(extended.seq_end, 9);
        assert_eq!(extended.match_count, 20);
        assert_eq!(extended.similarity, 1.0);
    }

    #[test]
    fn get_cdr3_similarity_requires_d_for_igh_like_trust4() {
        let seqs = vec![
            seq("IGHV-test*01", "AAATGT", Some(3)),
            seq("IGHD1-test*01", "GGG", None),
            seq("IGHJ-test*01", "TGGAAA", Some(0)),
        ];
        let cdr3 = b"TGTGGGTGG";
        let mut genes: [Overlap; 4] = std::array::from_fn(|_| Overlap::default());
        genes[0] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 2,
            seq_start: 3,
            seq_end: 5,
            ..Overlap::default()
        };
        genes[2] = Overlap {
            seq_idx: Some(2),
            read_start: 6,
            read_end: 8,
            seq_start: 0,
            seq_end: 2,
            ..Overlap::default()
        };
        let cdr: [Overlap; 3] = std::array::from_fn(|idx| {
            if idx == 2 {
                Overlap {
                    seq_idx: Some(0),
                    read_start: 0,
                    read_end: 8,
                    similarity: 1.0,
                    ..Overlap::default()
                }
            } else {
                Overlap::default()
            }
        });

        assert_eq!(
            get_cdr3_similarity(cdr3, &seqs, &genes, &cdr)
                .expect("CDR3 similarity should not exhaust resources"),
            0.0
        );

        genes[1] = Overlap {
            seq_idx: Some(1),
            read_start: 3,
            read_end: 5,
            seq_start: 0,
            seq_end: 2,
            ..Overlap::default()
        };
        assert_eq!(
            get_cdr3_similarity(cdr3, &seqs, &genes, &cdr)
                .expect("CDR3 similarity should not exhaust resources"),
            1.0
        );
    }

    #[test]
    fn dna_to_aa_matches_trust4_ambiguous_codon_rules() {
        assert_eq!(dna_to_aa(b'A', b'A', b'G'), 'K');
        assert_eq!(dna_to_aa(b'T', b'G', b'G'), 'W');
        assert_eq!(dna_to_aa(b'T', b'A', b'A'), '_');
        assert_eq!(dna_to_aa(b'N', b'A', b'G'), '?');
        assert_eq!(dna_to_aa(b'M', b'A', b'G'), '?');
        for ambiguity in b"RYSWKBDHV" {
            assert_eq!(dna_to_aa(*ambiguity, b'A', b'G'), '_');
            assert_eq!(dna_to_aa(b'A', *ambiguity, b'G'), 'M');
        }
    }

    #[test]
    fn ambiguity_numeric_and_reverse_complement_helpers_match_pinned_trust4() {
        assert_eq!(nuc_to_num(b'A'), 0);
        assert_eq!(nuc_to_num(b'N'), 0);
        assert_eq!(nuc_to_num(b'C'), 1);
        assert_eq!(nuc_to_num(b'G'), 2);
        assert_eq!(nuc_to_num(b'T'), 3);
        for ambiguity in b"RYSWKMBDHV" {
            assert_eq!(nuc_to_num(*ambiguity), -1, "symbol {}", *ambiguity as char);
        }

        let reverse = reverse_complement_bytes(b"ANRYSWKMBDHV")
            .expect("reverse complement should stay memory safe");
        assert_eq!(
            reverse,
            vec![0; 10]
                .into_iter()
                .chain([b'N', b'T'])
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn ambiguity_kmers_use_the_pinned_masked_minus_one_code_while_n_invalidates() {
        for ambiguity in b"RYSWKMBDHV" {
            let mut code = KmerCode::new(1);
            code.append(*ambiguity);
            assert!(code.is_valid(), "symbol {}", *ambiguity as char);
            assert_eq!(code.code(), 3, "symbol {}", *ambiguity as char);
        }

        let mut code = KmerCode::new(1);
        code.append(b'N');
        assert!(!code.is_valid());
        assert_eq!(code.code(), 0);
    }

    #[test]
    fn ambiguity_low_complexity_counting_uses_the_safe_pinned_zero_bucket() {
        let overlap = Overlap {
            read_start: 0,
            read_end: 7,
            ..Overlap::default()
        };

        assert!(is_overlap_low_complex(b"RRRRRRRR", &overlap));
        assert!(is_overlap_low_complex(b"NNNNNNNN", &overlap));
    }

    #[test]
    fn d_gene_guard_special_cases_only_literal_n_and_gap_marker_m() {
        for ambiguity in b"RYSWKBDHV" {
            let cdr3 = [b'A', *ambiguity, b'A', *ambiguity];
            assert!(
                cdr3_allows_d_gene_annotation(&cdr3),
                "symbol {}",
                *ambiguity as char
            );
        }
        assert!(cdr3_allows_d_gene_annotation(b"ANAA"));
        assert!(!cdr3_allows_d_gene_annotation(b"ANAN"));
        assert!(!cdr3_allows_d_gene_annotation(b"AMAA"));
    }

    #[test]
    fn overlap_extension_and_anchor_checks_require_exact_ambiguity_bytes() {
        let reference = seq("IGHV-test*01", "RRRAAACCCRRR", Some(3));
        let overlap = Overlap {
            seq_idx: Some(0),
            read_start: 3,
            read_end: 8,
            seq_start: 3,
            seq_end: 8,
            match_count: 12,
            similarity: 1.0,
            ..Overlap::default()
        };
        let config = OverlapDiscoveryConfig {
            kmer_length: 3,
            ..OverlapDiscoveryConfig::default()
        };

        let (valid, extended) = extend_overlap(b"RRRAAACCCRRR", &reference, 1.0, &overlap, config)
            .expect("exact ambiguity overhangs should extend");
        assert!(valid);
        assert_eq!((extended.read_start, extended.read_end), (0, 11));

        let (valid, extended) = extend_overlap(b"YYYAAACCCYYY", &reference, 1.0, &overlap, config)
            .expect("different ambiguity overhangs should be safe mismatches");
        assert!(!valid);
        assert_eq!((extended.read_start, extended.read_end), (3, 8));

        assert!(cdr3_v_anchor_matches_across_gap(
            b"RRRRRRRRRRR",
            5,
            &Overlap {
                seq_idx: Some(0),
                ..Overlap::default()
            },
            &[seq("IGHV-test*01", "RRRRRRRRRRR", Some(5))]
        )
        .expect("exact anchor comparison should be safe"));
        assert!(!cdr3_v_anchor_matches_across_gap(
            b"YYYYYYYYYYY",
            5,
            &Overlap {
                seq_idx: Some(0),
                ..Overlap::default()
            },
            &[seq("IGHV-test*01", "RRRRRRRRRRR", Some(5))]
        )
        .expect("different ambiguity anchor comparison should be safe"));
    }

    #[test]
    fn get_gene_alignment_airr_cigar_tracks_clips_and_match_runs() {
        let seqs = vec![seq("IGHV-test*01", "TTACGTT", None)];
        let read = b"TTACGTT";
        let overlap = Overlap {
            seq_idx: Some(0),
            read_start: 2,
            read_end: 4,
            seq_start: 1,
            seq_end: 3,
            match_count: 6,
            similarity: 1.0,
            ..Overlap::default()
        };

        let alignment = get_gene_overlap_alignment(read, &overlap, &seqs)
            .expect("alignment resource checks")
            .expect("expected a simple exact overlap alignment");
        let cigar =
            get_gene_alignment_airr_cigar(read, &overlap, &alignment, seqs[0].consensus.len())
                .expect("CIGAR construction should succeed");

        assert_eq!(cigar, "2S1N3M2S3N");
    }

    #[test]
    fn cigar_numeric_rendering_allocation_failure_is_typed() {
        let seqs = vec![seq("IGHV-test*01", "TTACGTT", None)];
        let read = b"TTACGTT";
        let overlap = Overlap {
            seq_idx: Some(0),
            read_start: 2,
            read_end: 4,
            seq_start: 1,
            seq_end: 3,
            match_count: 6,
            similarity: 1.0,
            ..Overlap::default()
        };
        let alignment = get_gene_overlap_alignment(read, &overlap, &seqs)
            .expect("alignment resource checks")
            .expect("expected a simple exact overlap alignment");

        let error = {
            let _failure = checked::inject_allocation_failure("annotation_airr_numeric_bytes", 1);
            get_gene_alignment_airr_cigar(read, &overlap, &alignment, seqs[0].consensus.len())
                .expect_err("injected CIGAR numeric rendering allocation must fail")
        };

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
    }

    #[test]
    fn annotation_to_airr_align_includes_cdr3_coordinates() {
        let seqs = vec![seq("IGHV-test*01", "ACGTA", None)];
        let read = b"ACGTA";
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::default());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 4,
            seq_start: 0,
            seq_end: 4,
            match_count: 10,
            similarity: 1.0,
            ..Overlap::default()
        };
        let mut cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::default());
        cdr[2] = Overlap {
            seq_idx: Some(0),
            read_start: 2,
            read_end: 4,
            similarity: 1.0,
            ..Overlap::default()
        };

        let airr_align = annotation_to_airr_align(read, &gene_overlaps, &cdr, true, &seqs)
            .expect("AIRR alignment should render");
        let fields: Vec<&str> = airr_align.split('\t').collect();

        assert_eq!(fields.len(), 8);
        assert_eq!(fields[0], "5M");
        assert_eq!(fields[4], "ACGTA");
        assert_eq!(fields[5], "ACGTA");
        assert_eq!(fields[6], "2");
        assert_eq!(fields[7], "4");
    }

    #[test]
    fn annotation_to_airr_string_renders_expected_columns() {
        let seqs = vec![seq("IGHV-test*01", "ACGTA", None)];
        let read = b"ACGTA";
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::default());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 4,
            seq_start: 0,
            seq_end: 4,
            match_count: 10,
            similarity: 1.0,
            ..Overlap::default()
        };
        let mut cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::default());
        cdr[2] = Overlap {
            seq_idx: Some(0),
            read_start: 2,
            read_end: 4,
            similarity: 1.0,
            ..Overlap::default()
        };

        let airr_string = annotation_to_airr_string(read, &gene_overlaps, &cdr, &seqs)
            .expect("AIRR string should render");
        let fields: Vec<&str> = airr_string.split('\t').collect();

        assert_eq!(fields.len(), 19);
        assert_eq!(fields[0], "ACGTA");
        assert_eq!(fields[1], "F");
        assert_eq!(fields[2], "IGHV-test*01");
        assert_eq!(fields[6], "5M");
        assert_eq!(fields[10], "ACGTA");
        assert_eq!(fields[11], "ACGTA");
        assert_eq!(fields[14], "GTA");
        assert_eq!(fields[15], "V");
        assert_eq!(fields[16], "T");
        assert_eq!(fields[17], "100.00");
        assert_eq!(fields[18], "");
    }

    #[test]
    fn airr_identity_rendering_allocation_failure_is_typed() {
        let seqs = vec![seq("IGHV-test*01", "ACGTA", None)];
        let read = b"ACGTA";
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::default());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 4,
            seq_start: 0,
            seq_end: 4,
            match_count: 10,
            similarity: 1.0,
            ..Overlap::default()
        };
        let cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::default());

        let error = {
            let _failure = checked::inject_allocation_failure("annotation_airr_numeric_bytes", 1);
            annotation_to_airr_string(read, &gene_overlaps, &cdr, &seqs)
                .expect_err("injected AIRR identity rendering allocation must fail")
        };

        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
    }

    #[test]
    fn rescue_short_j_anchor_tied_smaller_offset_skips_out_of_bounds_tie_without_aborting() {
        let read = b"AAACCCGGGTTTACGTAACGTACGT";
        let seqs = vec![
            seq("IGHJ1*01", "AAACCCGGGTTTACGTA", Some(5)),
            seq("IGHJ2*01", "CGGGTTTACGTAACGTA", Some(0)),
        ];
        let mut adjusted_locate_end = None;
        let mut remove_end = false;
        let mut force_partial = false;
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::default());
        let mut all_overlaps = Vec::new();

        let rescued = rescue_short_j_anchor(
            read,
            5,
            &mut adjusted_locate_end,
            &mut remove_end,
            &mut force_partial,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            4,
        )
        .expect("out-of-bounds secondary J tie must be skipped rather than aborting annotation");

        assert!(rescued);
        assert_eq!(gene_overlaps[GeneType::J as usize].seq_idx, Some(0));
        assert_eq!(all_overlaps.len(), 1);
        assert_eq!(all_overlaps[0].seq_idx, Some(0));
    }

    #[test]
    fn extend_annotate_read_contig_overlaps_prevents_backward_and_forward_seq_inversion() {
        let contigs = vec![
            ContigInterval { start: 0, end: 16 },
            ContigInterval { start: 24, end: 40 },
            ContigInterval { start: 48, end: 64 },
        ];
        let contig_overlaps = vec![
            vec![Overlap {
                seq_idx: Some(0),
                read_start: 0,
                read_end: 16,
                seq_start: 30,
                seq_end: 46,
                match_count: 34,
                similarity: 1.0,
                ..Overlap::default()
            }],
            vec![Overlap {
                seq_idx: Some(0),
                read_start: 24,
                read_end: 40,
                seq_start: 18,
                seq_end: 34,
                match_count: 34,
                similarity: 1.0,
                ..Overlap::default()
            }],
            vec![Overlap {
                seq_idx: Some(0),
                read_start: 48,
                read_end: 64,
                seq_start: 6,
                seq_end: 22,
                match_count: 34,
                similarity: 1.0,
                ..Overlap::default()
            }],
        ];

        let extended = extend_annotate_read_contig_overlaps(&contig_overlaps, &contigs, 1, 2)
            .expect("contig extension should succeed");
        for group in &extended {
            for overlap in group {
                assert!(
                    overlap.seq_start <= overlap.seq_end,
                    "seq coordinates must not invert: {:?}",
                    overlap
                );
                assert!(
                    overlap.read_start <= overlap.read_end,
                    "read coordinates must not invert: {:?}",
                    overlap
                );
                assert!(overlap.similarity <= 1.0);
            }
        }
    }

    #[test]
    fn is_better_gene_match_handles_inverted_or_out_of_bounds_coordinates_without_panicking() {
        let seqs = vec![
            seq("IGHJ1*01", "ACGTACGTACGTACGTACGTAC", Some(10)),
            seq("IGHJ1*02", "ACGTACGTACGTACGTACGTAC", Some(10)),
        ];
        let inverted = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 20,
            seq_start: 20,
            seq_end: 10,
            match_count: 60,
            similarity: 1.0,
            ..Overlap::default()
        };
        let out_of_bounds = Overlap {
            seq_idx: Some(1),
            read_start: 0,
            read_end: 25,
            seq_start: 5,
            seq_end: 30,
            match_count: 50,
            similarity: 0.8,
            ..Overlap::default()
        };

        let _ = is_better_gene_match(&inverted, &out_of_bounds, &seqs, 7, 1.0)
            .expect("inverted/OOB coordinates must not panic");
        let _ = is_better_gene_match(&out_of_bounds, &inverted, &seqs, 7, 1.0)
            .expect("OOB/inverted coordinates must not panic");
    }

    #[test]
    fn dna_to_aa_at_and_cdr3_motif_scoring_match_trust4_iupac_codons() {
        assert_eq!(dna_to_aa_at(b"TGY", 0), 'C');
        assert_eq!(dna_to_aa_at(b"TAY", 0), 'Y');
        assert_eq!(dna_to_aa_at(b"TTY", 0), 'F');
        assert_eq!(dna_to_aa_at(b"GGR", 0), 'G');

        let mut read = cdr3_scoring_test_read();
        read[12..15].copy_from_slice(b"TAY");
        read[15..18].copy_from_slice(b"TAY");
        read[18..21].copy_from_slice(b"TGY");
        read[33..36].copy_from_slice(b"TTY");
        read[36..39].copy_from_slice(b"GGR");
        read[42..45].copy_from_slice(b"GGR");

        let mut v_consensus = vec![b'A'; 60];
        v_consensus[12..21].copy_from_slice(b"TACTATTGT");
        let seqs = vec![
            seq(
                "IGHV-test*01",
                std::str::from_utf8(&v_consensus).expect("ascii"),
                Some(18),
            ),
            seq("IGHJ-test*01", &"A".repeat(60), Some(33)),
        ];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 20,
            seq_start: 0,
            seq_end: 20,
            similarity: 1.0,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(1),
            read_start: 33,
            read_end: 50,
            seq_start: 33,
            seq_end: 50,
            similarity: 1.0,
            ..Overlap::default()
        };
        let contigs = vec![ContigInterval { start: 0, end: 59 }];

        let scored = score_annotate_read_cdr3(
            &read,
            cdr3_start_location(18, true),
            cdr3_end_location(33, true),
            &gene_overlaps,
            &seqs,
            &contigs,
            false,
        )
        .expect("IUPAC CDR3 motif scoring should succeed")
        .expect("IUPAC CDR3 region should be scored");

        assert_eq!(scored.left_anchor_count, 3);
        assert_eq!(scored.right_anchor_count, 3);
        assert!(scored.score > 0.0);
        assert!(scored.cdr3.similarity > 0.0);
    }

    #[test]
    fn rescue_short_j_anchor_skips_out_of_bounds_seq_end_on_tied_candidates() {
        // Out-of-chain IGKJ1*01 matches 15 bases right of locate_end=5 (hit_len=16, read_end=20).
        // In-chain IGHJ2*01 ties with 5 bases left + 10 bases right + locate_end (hit_len=16),
        // but its consensus ends at index 15, so applying best_read_end=20 yields seq_end=20 >= 16.
        let read = b"AAAAAACCCCCCCCCCCCCCCC";
        let seqs = vec![
            seq("IGHV1*01", "GGGGGGGGGG", Some(0)),
            seq("IGKJ1*01", "TTTTTACCCCCCCCCCCCCCC", Some(5)),
            seq("IGHJ2*01", "AAAAAACCCCCCCCCC", Some(5)),
        ];
        let mut adjusted_locate_end = None;
        let mut remove_end = false;
        let mut force_partial = false;
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 2,
            ..Overlap::default()
        };
        let mut all_overlaps = Vec::new();

        let rescued = rescue_short_j_anchor(
            read,
            5,
            &mut adjusted_locate_end,
            &mut remove_end,
            &mut force_partial,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            8,
        )
        .expect("out-of-bounds tied J anchor seq_end must be skipped without aborting");

        assert!(!rescued);
        assert!(gene_overlaps[GeneType::J as usize].seq_idx.is_none());
        assert!(all_overlaps.is_empty());
    }

    #[test]
    fn rescue_short_v_anchor_skips_out_of_bounds_seq_end_on_tied_candidates() {
        // First V gene (anchor=5, len=15) matches 5 left + 10 right from locate_start=10
        // (best_read_start=5, hit_len=15). Second V gene (anchor=10, len=15) ties with
        // 10 left + 5 right, so applying best_read_start=5 shifts seq_end=19 >= 15.
        let read = b"GGGGGGGGGGAACCCCCCCCCCCC";
        let seqs = vec![
            seq("IGKV1*01", "GGGGGAACCCCCCCC", Some(5)),
            seq("IGHV2*01", "GGGGGGGGGGAACCC", Some(10)),
            seq("IGHJ1*01", "TTTTTTTTTT", Some(0)),
        ];
        let mut adjusted_locate_start = None;
        let mut remove_start = false;
        let mut force_partial = false;
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(2),
            read_start: 22,
            read_end: 23,
            ..Overlap::default()
        };
        let mut all_overlaps = Vec::new();

        let rescued = rescue_short_v_anchor(
            read,
            10,
            &mut adjusted_locate_start,
            &mut remove_start,
            &mut force_partial,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            8,
        )
        .expect("out-of-bounds tied V anchor seq_end must be skipped without aborting");

        assert!(!rescued);
        assert!(gene_overlaps[GeneType::V as usize].seq_idx.is_none());
        assert!(all_overlaps.is_empty());
    }

    #[test]
    fn rescue_short_j_anchor_does_not_adjust_locate_end_past_overlap_read_end() {
        // J consensus has anchor=12; partial suffix-suffix match lands at gene_offset=5
        // (diff = 5 - 12 = -7), so locate_end - diff = 7 - (-7) = 14 > overlap.read_end (10).
        let read = b"TTACGTACGTAAA";
        let seqs = vec![seq("IGHJ1*01", "ACGTACGTAAATTTGG", Some(12))];
        let mut adjusted_locate_end = None;
        let mut remove_end = true;
        let mut force_partial = false;
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        let mut all_overlaps = Vec::new();

        let rescued = rescue_short_j_anchor(
            read,
            7,
            &mut adjusted_locate_end,
            &mut remove_end,
            &mut force_partial,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            4,
        )
        .expect("short J anchor rescue should succeed");

        assert!(rescued);
        assert_eq!(
            adjusted_locate_end, None,
            "adjusted_locate_end must not exceed overlap.read_end"
        );
        assert!(remove_end);
        assert!(force_partial);
    }

    #[test]
    fn rescue_short_v_anchor_adjusts_locate_start_when_within_overlap_bounds() {
        // V consensus has anchor=5; partial match shifts gene_offset to 8 (diff = +3).
        // With locate_start=8 and overlap.read_start=0..=10, adjusted = 8 - 3 = 5 is within
        // [0, 10] even though locate_start + diff = 11 > 10.
        let read = b"AAACCCGGGTTT";
        let seqs = vec![seq("IGHV1*01", "AAACCCGGGTTT", Some(5))];
        let mut adjusted_locate_start = None;
        let mut remove_start = true;
        let mut force_partial = false;
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        let mut all_overlaps = Vec::new();

        let rescued = rescue_short_v_anchor(
            read,
            8,
            &mut adjusted_locate_start,
            &mut remove_start,
            &mut force_partial,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            4,
        )
        .expect("short V anchor rescue should succeed");

        assert!(rescued);
        assert_eq!(adjusted_locate_start, Some(5));
        assert!(!remove_start);
        assert!(!force_partial);
    }

    #[test]
    fn explicit_non_imgt_sequences_bypass_chain_prefix_filtering_in_vj_hits_and_rescue() {
        let mut v_seq = seq("v1", "GGGCCCAAATTTTGT", Some(12));
        v_seq.explicit_gene_type = Some(GeneType::V);
        let mut j_seq = seq("j1", "TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG", Some(0));
        j_seq.explicit_gene_type = Some(GeneType::J);
        assert!(v_seq.is_explicit_non_imgt());
        assert!(j_seq.is_explicit_non_imgt());
        assert!(!seq("IGHV1*01", "ACGT", None).is_explicit_non_imgt());

        let seqs = vec![v_seq, j_seq];
        let mut read = vec![b'A'; 50];
        read[0..15].copy_from_slice(b"GGGCCCAAATTTTGT");
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(1),
            read_start: 30,
            read_end: 45,
            ..Overlap::default()
        };
        let mut adjusted_locate_start = None;
        let mut remove_start = true;
        let mut force_partial = false;
        let mut all_overlaps = Vec::new();

        let rescued = rescue_short_v_anchor(
            &read,
            12,
            &mut adjusted_locate_start,
            &mut remove_start,
            &mut force_partial,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            8,
        )
        .expect("explicit non-IMGT V anchor rescue should succeed");
        assert!(rescued);
        assert_eq!(gene_overlaps[GeneType::V as usize].seq_idx, Some(0));
    }

    #[test]
    fn cdr3_j_anchor_matches_across_gap_guards_anchor_near_reference_end() {
        let read = b"ACGTACGTACGT";
        let seqs = vec![seq("IGHJ1*01", "ACGTACGTACGT", Some(11))];
        let j_overlap = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 11,
            seq_start: 0,
            seq_end: 11,
            ..Overlap::default()
        };

        let _ = cdr3_j_anchor_matches_across_gap(read, 11, &j_overlap, &seqs)
            .expect("anchor within 2 bases of reference end must not panic");
    }

    #[test]
    fn annotation_to_airr_align_handles_zero_jend_open_without_underflow() {
        let read = b"ACGTACGTACGT";
        let seqs = vec![
            seq("IGHD1-1*01", "ACGT", None),
            seq("IGHJ1*01", "ACGT", None),
        ];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::D as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 3,
            seq_start: 0,
            seq_end: 3,
            match_count: 8,
            similarity: 1.0,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(1),
            read_start: 0,
            read_end: 3,
            seq_start: 0,
            seq_end: 3,
            match_count: 8,
            similarity: 1.0,
            ..Overlap::default()
        };
        let cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::unassigned());

        let fields = annotation_to_airr_align(read, &gene_overlaps, &cdr, true, &seqs)
            .expect("jend_open == 0 must not underflow");
        assert_eq!(fields.len(), 27);
    }

    #[test]
    fn infer_annotate_read_cdr3_propagates_middle_gap_clearing_into_one_sided_partial_cdr3() {
        // Contig 0 [0..=14] has V ending before its anchor and a spurious TGT at 3.
        // Contig 1 [22..=59] has J with a strong TGG anchor at 42 (20 bp into contig 1).
        let mut read = vec![b'A'; 60];
        read[3..6].copy_from_slice(b"TGT");
        read[15..22].fill(b'M');
        read[42..54].copy_from_slice(b"TGGGGCAAAGGC");

        let seqs = vec![
            seq("IGHV1-1*01", &"A".repeat(40), Some(30)),
            seq("IGHJ1*01", "TGGGGCAAAGGCAAAAAA", Some(0)),
        ];
        let contigs = vec![
            ContigInterval { start: 0, end: 14 },
            ContigInterval { start: 22, end: 59 },
        ];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 14,
            seq_start: 0,
            seq_end: 14, // < v_anchor (30)
            match_count: 30,
            similarity: 1.0,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(1),
            read_start: 42,
            read_end: 59,
            seq_start: 0,
            seq_end: 17,
            match_count: 36,
            similarity: 1.0,
            ..Overlap::default()
        };
        let mut all_overlaps = Vec::new();

        let scored = infer_annotate_read_cdr3(
            &read,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            &contigs,
            8,
        )
        .expect("CDR3 inference should succeed")
        .expect("cleared start across middle gap must fall through to J-side partial CDR3");

        assert_eq!(scored.score, 0.0);
        assert_eq!(scored.cdr3.read_start, 24);
        assert_eq!(scored.cdr3.read_end, 44);
    }

    #[test]
    fn infer_annotate_read_cdr3_propagates_short_span_clearing_into_one_sided_partial_cdr3() {
        // V-only read with strong YYC at 12..=14 and a spurious TGG at 21..=23
        // (span = 23 - 12 + 1 = 12 < 18). validate_cdr3_endpoint_span must clear
        // locate_end so partial CDR3 inference produces the V-side partial CDR3.
        let mut read = vec![b'A'; 40];
        read[6..15].copy_from_slice(b"TATTACTGT");
        read[21..24].copy_from_slice(b"TGG");
        let seqs = vec![seq("IGHV1-1*01", "AAAAAATATTACTGT", Some(12))];
        let contigs = vec![ContigInterval { start: 0, end: 39 }];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 14,
            seq_start: 0,
            seq_end: 14,
            match_count: 30,
            similarity: 1.0,
            ..Overlap::default()
        };
        let mut all_overlaps = Vec::new();

        let scored = infer_annotate_read_cdr3(
            &read,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            &contigs,
            8,
        )
        .expect("CDR3 inference should succeed")
        .expect("cleared short spurious end must fall through to V-side partial CDR3");

        assert_eq!(scored.score, 0.0);
        assert_eq!(scored.cdr3.read_start, 12);
        assert_eq!(scored.cdr3.read_end, 38);
    }

    #[test]
    fn rescue_short_v_anchor_filters_incompatible_chain_before_bounds_and_keeps_valid_ties() {
        let mut read = vec![b'A'; 50];
        read[0..15].copy_from_slice(b"GGGCCCAAATTTTGT");
        let seqs = vec![
            // Incompatible chain with shorter prefix that would underflow against best_read_start
            seq("TRBV1*01", "AAATTTTGTTTTTTTT", Some(8)),
            // Two compatible IGHV ties with identical valid coordinates
            seq("IGHV1*01", "GGGCCCAAATTTTGT", Some(12)),
            seq("IGHV2*01", "GGGCCCAAATTTTGT", Some(12)),
            seq("IGHJ1*01", "TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG", Some(0)),
        ];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(3),
            read_start: 30,
            read_end: 45,
            ..Overlap::default()
        };
        let mut adjusted_locate_start = None;
        let mut remove_start = true;
        let mut force_partial = false;
        let mut all_overlaps = Vec::new();

        let rescued = rescue_short_v_anchor(
            &read,
            12,
            &mut adjusted_locate_start,
            &mut remove_start,
            &mut force_partial,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            8,
        )
        .expect("incompatible-chain tie must be skipped before bounds checks");

        assert!(rescued);
        assert_eq!(gene_overlaps[GeneType::V as usize].seq_idx, Some(1));
        assert_eq!(all_overlaps.len(), 2);
        assert_eq!(all_overlaps[0].seq_idx, Some(1));
        assert_eq!(all_overlaps[1].seq_idx, Some(2));
    }

    #[test]
    fn rescue_short_j_anchor_filters_incompatible_chain_before_bounds_and_keeps_valid_ties() {
        let read = b"TTTTTAAACCCGGGTTTACGTAACGTACGT";
        let seqs = vec![
            seq("IGHV1*01", "TTTTT", Some(0)),
            // Two compatible IGHJ ties at locate_end = 10
            seq("IGHJ1*01", "AAACCCGGGTTTACGTA", Some(5)),
            seq("IGHJ2*01", "AAACCCGGGTTTACGTA", Some(5)),
            // Incompatible chain tie whose scalar-derived seq_end exceeds consensus.len()
            seq("TRBJ1*01", "AAACCCGGGTTTACGTA", Some(10)),
        ];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 4,
            ..Overlap::default()
        };
        let mut adjusted_locate_end = None;
        let mut remove_end = true;
        let mut force_partial = false;
        let mut all_overlaps = Vec::new();

        let rescued = rescue_short_j_anchor(
            read,
            10,
            &mut adjusted_locate_end,
            &mut remove_end,
            &mut force_partial,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            4,
        )
        .expect("incompatible-chain J tie must be skipped before bounds checks");

        assert!(rescued);
        assert_eq!(gene_overlaps[GeneType::J as usize].seq_idx, Some(1));
        assert_eq!(all_overlaps.len(), 2);
        assert_eq!(all_overlaps[0].seq_idx, Some(1));
        assert_eq!(all_overlaps[1].seq_idx, Some(2));
    }

    #[test]
    fn annotation_to_airr_string_gene_assigned_without_cdr3_has_exact_19_columns() {
        let read = b"ACGTACGTACGT";
        let seqs = vec![seq("IGHV-test*01", "ACGTACGTACGT", None)];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 0,
            read_end: 11,
            seq_start: 0,
            seq_end: 11,
            strand: 1,
            match_count: 24,
            similarity: 1.0,
            ..Overlap::default()
        };
        let cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::unassigned());

        let airr_string = annotation_to_airr_string(read, &gene_overlaps, &cdr, &seqs)
            .expect("AIRR string rendering should succeed");
        let columns: Vec<&str> = airr_string.split('\t').collect();
        assert_eq!(columns.len(), 19);
        assert_eq!(columns[0], "ACGTACGTACGT");
        assert_eq!(columns[2], "IGHV-test*01");
        assert_eq!(&columns[14..17], &["", "", ""]);
        assert_eq!(columns[17], "100.00");
        assert_eq!(columns[18], "");
    }

    #[test]
    fn explicit_non_imgt_three_byte_prefix_allows_i1h_and_i1k_split_fasta_names() {
        let mut v_seq = seq("I1H_v1", "AAACCCGGGTTTACGTTTGGCCATATTACTGT", Some(29));
        v_seq.explicit_gene_type = Some(GeneType::V);
        let mut v_k_seq = seq("I1K_v1", "AAACCCGGGTTTACGTTTGGCCATATTACTGT", Some(29));
        v_k_seq.explicit_gene_type = Some(GeneType::V);
        let mut d_seq = seq("d1", "GCGAGCTAC", None);
        d_seq.explicit_gene_type = Some(GeneType::D);
        let mut j_seq = seq("I1K_j1", "TGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG", Some(0));
        j_seq.explicit_gene_type = Some(GeneType::J);
        let mut imgt_v = seq("IGHV1*01", "ACGT", None);
        imgt_v.explicit_gene_type = Some(GeneType::V);

        assert!(v_seq.is_explicit_non_imgt());
        assert!(v_k_seq.is_explicit_non_imgt());
        assert!(d_seq.is_explicit_non_imgt());
        assert!(j_seq.is_explicit_non_imgt());
        assert!(!imgt_v.is_explicit_non_imgt());
        assert!(!has_imgt_chain_prefix("I1H_v1"));
        assert!(!has_imgt_chain_prefix("IXHV1*01"));
        assert!(has_imgt_chain_prefix("IGHV1*01"));

        let seqs = vec![v_seq, v_k_seq, d_seq, j_seq];
        let overlaps = vec![
            Overlap {
                seq_idx: Some(0),
                read_start: 0,
                read_end: 31,
                seq_start: 0,
                seq_end: 31,
                match_count: 64,
                similarity: 1.0,
                ..Overlap::default()
            },
            Overlap {
                seq_idx: Some(3),
                read_start: 41,
                read_end: 74,
                seq_start: 0,
                seq_end: 33,
                match_count: 68,
                similarity: 1.0,
                ..Overlap::default()
            },
        ];
        let initial = select_annotate_read_initial_overlaps(&overlaps, &seqs, 75, 0, 7)
            .expect("initial overlap selection should succeed");
        assert_eq!(initial.gene_overlaps[GeneType::V as usize].seq_idx, Some(0));
        assert_eq!(initial.gene_overlaps[GeneType::J as usize].seq_idx, Some(3));

        // I1K_v1 must not be treated as a light chain when annotating D genes.
        let read = b"AAACCCGGGTTTACGTTTGGCCATATTACTGTGCGAGCTACTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG";
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(1),
            read_start: 0,
            read_end: 31,
            seq_start: 0,
            seq_end: 31,
            match_count: 64,
            similarity: 1.0,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(3),
            read_start: 41,
            read_end: 74,
            seq_start: 0,
            seq_end: 33,
            match_count: 68,
            similarity: 1.0,
            ..Overlap::default()
        };
        let mut cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::unassigned());
        cdr[2] = Overlap {
            seq_idx: Some(0),
            read_start: 29,
            read_end: 43,
            similarity: 1.0,
            ..Overlap::default()
        };
        let d_seq_idx = annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7)
            .expect("D-gene annotation should succeed for explicit non-IMGT I1K_v1")
            .expect("explicit non-IMGT I1K_v1 must not be filtered as a light chain");
        assert_eq!(d_seq_idx, 2);
        assert_eq!(gene_overlaps[GeneType::D as usize].seq_idx, Some(2));
    }

    #[test]
    fn get_cdr3_similarity_supports_nonzero_cdr3_read_start_past_slice_length() {
        // CDR3 occupies full-read positions 40..=57 (length 18), so full-read
        // read_end coordinates (45 and 57) are >= seq.len() (18).
        let cdr3_slice = b"TGTGCGAGAGGCTACTGG";
        let seqs = vec![
            seq("IGKV1*01", "AAAAATGTGCG", Some(5)),
            seq("IGKJ1*01", "TACTGGAAAAA", Some(3)),
        ];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
        gene_overlaps[GeneType::V as usize] = Overlap {
            seq_idx: Some(0),
            read_start: 35,
            read_end: 45,
            seq_start: 0,
            seq_end: 10,
            ..Overlap::default()
        };
        gene_overlaps[GeneType::J as usize] = Overlap {
            seq_idx: Some(1),
            read_start: 52,
            read_end: 62,
            seq_start: 0,
            seq_end: 10,
            ..Overlap::default()
        };
        let mut cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::unassigned());
        cdr[2] = Overlap {
            seq_idx: Some(0),
            read_start: 40,
            read_end: 57,
            similarity: 1.0,
            ..Overlap::default()
        };

        let similarity = get_cdr3_similarity(cdr3_slice, &seqs, &gene_overlaps, &cdr)
            .expect("get_cdr3_similarity should succeed");
        assert!((similarity - 1.0).abs() < 1e-9);
    }

    #[test]
    fn kmer_index_from_seqs_caps_hashmap_reservation_at_four_to_the_k() {
        let long_seq = seq("IGHV1*01", &"ACGT".repeat(2500), None);
        let index = KmerIndex::from_seqs(&[long_seq], 3)
            .expect("KmerIndex::from_seqs should build with capped reservation");
        assert!(index.entries.len() <= 64);
        assert!(
            index.entries.capacity() <= 256,
            "expected HashMap capacity capped near 4^3=64, got {}",
            index.entries.capacity()
        );
    }

    #[test]
    fn is_same_gene_allele_preserves_trust4_prefix_termination_verbatim() {
        assert!(is_same_gene_allele("IGHV1-2*01", "IGHV1-2*02"));
        assert!(!is_same_gene_allele("IGHV1-2*01", "IGHV1-3*01"));
        // TRUST4 4032f90 SeqSet.hpp::IsSameGeneAllele terminates at either operand's
        // '*' or NUL byte, so shorter matching prefixes return true in both orders.
        assert!(is_same_gene_allele("IGHV1-2*01", "IGHV1-20*01"));
        assert!(is_same_gene_allele("IGHV1-20*01", "IGHV1-2*01"));
        assert!(is_same_gene_allele("IGHV1-2", "IGHV1-20*01"));
        assert!(is_same_gene_allele("IGHV1-20*01", "IGHV1-2"));
        assert!(!is_same_gene_allele("IGHV1-2", "IGHV1-3*01"));
        assert!(is_same_gene_allele("", "IGHV1-2*01"));
    }

    #[test]
    fn rescue_annotate_read_short_cdr3_anchors_ignores_out_of_bounds_end_position() {
        let read = b"AAACCCGGGTTTACGTAACGTACGT";
        let seqs = vec![seq("IGHJ1*01", "AAACCCGGGTTTACGTAACGTACGT", Some(12))];
        let contigs = vec![ContigInterval {
            start: 0,
            end: read.len() - 1,
        }];
        let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::default());
        let mut all_overlaps = Vec::new();
        let endpoints = Cdr3EndpointReconciliation {
            start_location: Cdr3StartLocation {
                position: None,
                strong: false,
                extend_start: None,
            },
            end_location: Cdr3EndLocation {
                position: Some(read.len()),
                strong: false,
            },
            remove_start: false,
            remove_end: false,
            force_partial: false,
        };

        let rescued = rescue_annotate_read_short_cdr3_anchors(
            read,
            endpoints,
            &mut gene_overlaps,
            &mut all_overlaps,
            &seqs,
            &contigs,
            4,
        )
        .expect("out-of-bounds end_location.position must not panic");

        assert_eq!(rescued.end_location.position, Some(read.len()));
        assert_eq!(gene_overlaps[GeneType::J as usize].seq_idx, None);
        assert!(all_overlaps.is_empty());
    }
}
