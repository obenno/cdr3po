//! Rust port of selected TRUST4 `SeqSet.hpp` helpers used by annotation.

use super::align_algo::{
    get_align_stats, global_alignment, global_alignment_one_end, local_alignment,
    locate_partial_suf_pref_exact_match, locate_partial_suf_suf_exact_match, Edit,
    SCORE_MATCH_LOCAL,
};
use std::cmp::Ordering;
use std::collections::HashMap;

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
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KmerIndex {
    kmer_length: usize,
    entries: HashMap<u64, Vec<IndexHit>>,
}

impl KmerIndex {
    pub fn from_seqs(seqs: &[SeqWrapper], kmer_length: usize) -> Self {
        let mut index = Self {
            kmer_length,
            entries: HashMap::new(),
        };

        for (seq_idx, seq) in seqs.iter().enumerate() {
            index.build_index_from_read(&seq.consensus, seq_idx, 0);
        }

        index
    }

    /// TRUST4 `KmerIndex::BuildIndexFromRead` for annotation reference indexing.
    pub fn build_index_from_read(&mut self, read: &[u8], seq_idx: usize, shift: usize) {
        if read.len() < self.kmer_length || self.kmer_length == 0 {
            return;
        }

        let mut kmer_code = KmerCode::new(self.kmer_length);
        let mut prev_kmer_code = KmerCode::new(self.kmer_length);

        for base in read.iter().take(self.kmer_length - 1) {
            kmer_code.append(*base);
        }

        for (i, base) in read.iter().enumerate().skip(self.kmer_length - 1) {
            kmer_code.append(*base);
            if kmer_code.is_valid()
                && (i == self.kmer_length || !kmer_code.is_equal(&prev_kmer_code))
            {
                self.entries
                    .entry(kmer_code.code())
                    .or_default()
                    .push(IndexHit {
                        idx: seq_idx,
                        offset: i + 1 - self.kmer_length + shift,
                    });
            }
            prev_kmer_code = kmer_code;
        }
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

        self.code = ((self.code << 2) & self.mask) | u64::from(nuc_to_num(base) & 3);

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

/// TRUST4 `SeqSet::IsSameGeneAllele`.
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

/// TRUST4 `SeqSet::GetContigIntervals`.
pub fn get_contig_intervals(read: &[u8]) -> Vec<ContigInterval> {
    let mut contigs = Vec::new();
    let mut i = 0usize;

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
            if n_count >= GAP_N as isize {
                break;
            }
            j += 1;
        }

        contigs.push(ContigInterval {
            start: i,
            end: if j < read.len() { j - GAP_N } else { j - 1 },
        });

        if j >= read.len() {
            break;
        }
        i = j + 1;
    }

    contigs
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
) -> Vec<Hit> {
    let mut hits = Vec::new();
    if read.len() < config.kmer_length || config.kmer_length == 0 {
        return hits;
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
        );
    }

    let reverse_complemented_read = reverse_complement_bytes(read);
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
        );
    }

    hits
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
) -> Vec<Overlap> {
    if read.len() < config.kmer_length || config.kmer_length == 0 {
        return Vec::new();
    }

    let mut hits = Vec::new();
    let mut overlaps = Vec::new();

    if skip_repeats && use_filter.is_none() {
        hits = get_hits_from_read(read, strand, true, seqs, index, config, use_filter);
        sort_hits(&mut hits);
        overlaps = get_overlaps_from_hits(&hits, config.hit_len_required, 0, false, seqs, config);

        if overlaps.is_empty() {
            hits.clear();
        }
    }

    if overlaps.is_empty() {
        hits = get_hits_from_read(read, strand, false, seqs, index, config, use_filter);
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
        );
    }

    if overlaps.is_empty() {
        overlaps = get_vj_overlaps_from_hits(&hits, seqs, config);
        if overlaps.is_empty() {
            return overlaps;
        }
    }

    overlaps.sort_by(compare_overlaps);
    retain_trust4_strand(&mut overlaps, read_type);
    compute_overlap_similarity(read, &mut overlaps, seqs, config);
    overlaps
        .into_iter()
        .filter(|overlap| {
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
        })
        .collect()
}

/// TRUST4 `SeqSet::AnnotateRead` per-contig overlap collection.
pub fn get_annotate_read_contig_overlaps(
    read: &[u8],
    detail_level: usize,
    seqs: &[SeqWrapper],
    index: &KmerIndex,
    config: OverlapDiscoveryConfig,
) -> (Vec<ContigInterval>, Vec<Vec<Overlap>>) {
    let contigs = get_contig_intervals(read);
    let read_type = if detail_level == 0 {
        ReadType::SequencingRead
    } else {
        ReadType::SequenceSet
    };

    let contig_overlaps = contigs
        .iter()
        .map(|contig| {
            let mut overlaps = get_overlaps_from_read(
                &read[contig.start..=contig.end],
                0,
                read_type,
                false,
                seqs,
                index,
                config,
                None,
            );
            for overlap in &mut overlaps {
                overlap.read_start += contig.start;
                overlap.read_end += contig.start;
            }
            overlaps.sort_by(compare_overlaps);
            overlaps
        })
        .collect();

    (contigs, contig_overlaps)
}

/// TRUST4 `SeqSet::AnnotateRead` cross-contig same-reference overlap extension.
pub fn extend_annotate_read_contig_overlaps(
    contig_overlaps: &[Vec<Overlap>],
    contigs: &[ContigInterval],
    seq_count: usize,
    detail_level: usize,
) -> Vec<Vec<Overlap>> {
    let mut extended_overlaps = contig_overlaps.to_vec();
    if detail_level < 1 {
        return extended_overlaps;
    }

    for k in 0..contigs.len() {
        let mut seq_used = vec![None; seq_count];
        let overlap_count = contig_overlaps.get(k).map(Vec::len).unwrap_or(0);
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
                        && candidate.seq_end < extended_overlaps[k][i].seq_start + 31
                        && (extended_overlaps[k][i].read_start as isize)
                            <= contigs[j + 1].start as isize + 10
                        && (candidate.read_end as isize) >= contigs[j].end as isize - 10
                        && candidate.similarity >= 0.95
                    {
                        extended_overlaps[k][i].read_start = candidate.read_start;
                        extended_overlaps[k][i].seq_start = candidate.seq_start;
                        extended_overlaps[k][i].match_count += candidate.match_count;
                        effective_len += overlap_read_seq_len(candidate);
                        extended = true;
                        extended_times += 1;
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
                        && (candidate.seq_start as isize)
                            > extended_overlaps[k][i].seq_end as isize - 31
                        && (extended_overlaps[k][i].read_end as isize)
                            >= contigs[j - 1].end as isize - 10
                        && (candidate.read_start as isize) <= contigs[j].start as isize + 10
                        && candidate.similarity >= 0.95
                    {
                        extended_overlaps[k][i].read_end = candidate.read_end;
                        extended_overlaps[k][i].seq_end = candidate.seq_end;
                        extended_overlaps[k][i].match_count += candidate.match_count;
                        effective_len += overlap_read_seq_len(candidate);
                        extended = true;
                        extended_times += 1;
                        break;
                    }
                }

                if !extended {
                    break;
                }
            }

            if effective_len > 0 {
                extended_overlaps[k][i].similarity =
                    extended_overlaps[k][i].match_count as f64 / effective_len as f64;
            }
            if extended_times > 0 {
                seq_used[seq_idx] = Some(i);
            }
        }
    }

    extended_overlaps
}

/// TRUST4 `SeqSet::AnnotateRead` preliminary non-D gene overlap filtering.
pub fn filter_annotate_read_gene_overlaps(
    contig_overlaps: &[Vec<Overlap>],
    seqs: &[SeqWrapper],
    detail_level: usize,
    hit_len_required: usize,
) -> Vec<Overlap> {
    let mut overlaps: Vec<Overlap> = contig_overlaps.iter().flatten().cloned().collect();
    overlaps.sort_by(compare_overlaps);

    let mut seq_used = vec![None; seqs.len()];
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
                if overlaps[used_index].similarity < gene_similarity[gene_index]
                    && overlap.match_count
                        <= overlaps[used_index].match_count - 4 * hit_len_required as i32
                {
                    gene_similarity[gene_index] = overlaps[used_index].similarity;
                }
                gene_compared[gene_index] = true;
            }
        }
    }

    let mut filtered = Vec::new();
    for overlap in overlaps {
        let Some(seq_idx) = overlap.seq_idx else {
            continue;
        };
        if seq_idx >= seqs.len() {
            continue;
        }
        let Some(gene_type) = get_gene_type(&seqs[seq_idx].name) else {
            continue;
        };
        if gene_type == GeneType::D {
            continue;
        }

        let gene_index = gene_type as usize;
        if seq_used[seq_idx].is_none() && overlap.similarity >= gene_similarity[gene_index] {
            seq_used[seq_idx] = Some(filtered.len());
            filtered.push(overlap);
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

    filtered
}

/// TRUST4 `SeqSet::AnnotateRead` initial `geneOverlap` and `allOverlaps` selection.
pub fn select_annotate_read_initial_overlaps(
    overlaps: &[Overlap],
    seqs: &[SeqWrapper],
    read_len: usize,
    detail_level: usize,
    kmer_length: usize,
) -> AnnotateReadInitialOverlaps {
    let mut gene_overlaps: [Overlap; 4] = std::array::from_fn(|_| Overlap::unassigned());
    let mut all_overlaps = Vec::new();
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

        let Some(gene_type) = get_gene_type(&seq.name) else {
            continue;
        };
        let gene_index = gene_type as usize;

        if gene_overlaps[gene_index].seq_idx.is_none() {
            gene_overlaps[gene_index] = overlap.clone();
        }

        if is_better_gene_match(overlap, &gene_overlaps[gene_index], seqs, kmer_length, 0.95)
            || (gene_overlaps[gene_index].seq_idx.is_some()
                && overlap.similarity - 0.1 > gene_overlaps[gene_index].similarity)
        {
            all_overlaps.push(overlap.clone());
        } else if gene_overlaps[gene_index].seq_idx.is_some()
            && (overlap.read_end < gene_overlaps[gene_index].read_start
                || overlap.read_start > gene_overlaps[gene_index].read_end)
            && is_better_gene_match(overlap, &gene_overlaps[gene_index], seqs, kmer_length, 0.9)
        {
            all_overlaps.push(overlap.clone());
        } else if gene_overlaps[gene_index].seq_idx.is_some()
            && overlap.info_from_hits < gene_overlaps[gene_index].info_from_hits
        {
            all_overlaps.push(overlap.clone());
        }
    }

    filter_annotate_read_random_constant_overlap(
        &mut gene_overlaps,
        &mut all_overlaps,
        seqs,
        read_len,
        detail_level,
    );

    if detail_level >= 1 {
        filter_annotate_read_inconsistent_gene_overlaps(
            &mut gene_overlaps,
            &mut all_overlaps,
            seqs,
        );
    }

    AnnotateReadInitialOverlaps {
        gene_overlaps,
        all_overlaps,
    }
}

/// TRUST4 `SeqSet::AnnotateRead` gap marking before one-end overlap extension.
pub fn mark_annotate_read_contig_gaps(read: &[u8], contigs: &[ContigInterval]) -> Vec<u8> {
    let mut marked_read = read.to_vec();
    for contig_pair in contigs.windows(2) {
        let left = contig_pair[0];
        let right = contig_pair[1];
        for base in marked_read.iter_mut().take(right.start).skip(left.end + 1) {
            *base = b'M';
        }
    }
    marked_read
}

/// TRUST4 `SeqSet::AnnotateRead` one-end extension and gap-boundary exact-match repair.
pub fn extend_annotate_read_all_overlaps(
    read: &[u8],
    contigs: &[ContigInterval],
    all_overlaps: &[Overlap],
    seqs: &[SeqWrapper],
    detail_level: usize,
    config: OverlapDiscoveryConfig,
) -> Vec<Overlap> {
    if detail_level < 1 {
        return all_overlaps.to_vec();
    }

    let marked_read = mark_annotate_read_contig_gaps(read, contigs);
    let mut extended_overlaps = all_overlaps.to_vec();

    for overlap in &mut extended_overlaps {
        let Some(seq_idx) = overlap.seq_idx else {
            continue;
        };
        let Some(seq) = seqs.get(seq_idx) else {
            continue;
        };
        let Some(gene_type) = get_gene_type(&seq.name) else {
            continue;
        };

        extend_annotate_read_overlap_right(&marked_read, seq, gene_type, overlap, config.radius);
        force_annotate_read_overlap_right(&marked_read, seq, gene_type, overlap);
        extend_annotate_read_overlap_left(&marked_read, seq, gene_type, overlap, config.radius);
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
        );
    }

    extended_overlaps.sort_by(compare_overlaps);
    extended_overlaps
}

/// TRUST4 `SeqSet::AnnotateRead` final non-D gene selection after overlap extension.
pub fn select_annotate_read_gene_overlaps(
    all_overlaps: &[Overlap],
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    kmer_length: usize,
) -> [Overlap; 4] {
    let mut sorted_overlaps = all_overlaps.to_vec();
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
        ) {
            gene_overlaps[gene_type as usize] = overlap.clone();
        }
    }

    correct_annotate_read_v_coordinate(
        &sorted_overlaps,
        seqs,
        contigs,
        kmer_length,
        &mut gene_overlaps,
    );
    gene_overlaps
}

/// TRUST4 `SeqSet::AnnotateRead` CDR1/CDR2 interval projection through the V alignment.
pub fn infer_annotate_read_cdr1_cdr2(
    read: &[u8],
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    detail_level: usize,
) -> [Overlap; 2] {
    let mut cdrs: [Overlap; 2] = std::array::from_fn(|_| Overlap::unassigned());
    if detail_level < 2 {
        return cdrs;
    }

    let vgene = &gene_overlaps[GeneType::V as usize];
    let Some(v_seq_idx) = vgene.seq_idx else {
        return cdrs;
    };
    if gene_overlaps[GeneType::J as usize]
        .seq_idx
        .is_some_and(|_| vgene.read_start >= gene_overlaps[GeneType::J as usize].read_start)
    {
        return cdrs;
    }

    let Some(v_seq) = seqs.get(v_seq_idx) else {
        return cdrs;
    };
    if vgene.read_end >= read.len()
        || vgene.read_start > vgene.read_end
        || vgene.seq_end >= v_seq.consensus.len()
        || vgene.seq_start > vgene.seq_end
    {
        return cdrs;
    }

    let alignment = global_alignment(
        &v_seq.consensus[vgene.seq_start..=vgene.seq_end],
        &read[vgene.read_start..=vgene.read_end],
    );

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
        ) {
            cdrs[cdr_idx] = cdr;
        }
    }

    cdrs
}

/// TRUST4 `SeqSet::AnnotateRead` secondary non-D gene overlap reporting.
pub fn collect_annotate_read_secondary_gene_overlaps(
    all_overlaps: &[Overlap],
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    kmer_length: usize,
) -> Vec<Overlap> {
    let mut secondary_gene_overlaps = Vec::new();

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

        let mut used_seq_indices: Vec<usize> = Vec::new();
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
                || !is_better_gene_match(overlap, primary, seqs, kmer_length, 0.95)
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

            secondary_gene_overlaps.push(overlap.clone());
            used_seq_indices.push(seq_idx);
            report_count += 1;
            if report_count >= 2 {
                break;
            }
        }
    }

    secondary_gene_overlaps
}

/// TRUST4 `Annotator.cpp::AnnotationTieBreak` batch-level abundance tie-break.
pub fn annotation_tie_break(
    annotations: &mut [AnnotateReadResult],
    sequence_weights: &[f64],
    seqs: &[SeqWrapper],
) {
    let mut abundance = vec![0.0; seqs.len()];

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
}

/// TRUST4 `SeqSet::AnnotateRead` orchestration used by the active `trust4-port` path.
pub fn annotate_read(
    read: &[u8],
    detail_level: usize,
    seqs: &[SeqWrapper],
    index: &KmerIndex,
    config: OverlapDiscoveryConfig,
) -> AnnotateReadResult {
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
        get_annotate_read_contig_overlaps(read, detail_level, seqs, index, config);
    let contig_overlaps =
        extend_annotate_read_contig_overlaps(&contig_overlaps, &contigs, seqs.len(), detail_level);
    let filtered_overlaps = filter_annotate_read_gene_overlaps(
        &contig_overlaps,
        seqs,
        detail_level,
        config.hit_len_required,
    );

    result.contigs = contigs;
    result.contig_overlaps = contig_overlaps;
    result.filtered_overlaps = filtered_overlaps.clone();

    if filtered_overlaps.is_empty() {
        return result;
    }

    let initial = select_annotate_read_initial_overlaps(
        &filtered_overlaps,
        seqs,
        read.len(),
        detail_level,
        config.kmer_length,
    );
    let mut all_overlaps = extend_annotate_read_all_overlaps(
        read,
        &result.contigs,
        &initial.all_overlaps,
        seqs,
        detail_level,
        config,
    );
    let mut gene_overlaps = if detail_level >= 1 {
        select_annotate_read_gene_overlaps(&all_overlaps, seqs, &result.contigs, config.kmer_length)
    } else {
        initial.gene_overlaps
    };

    let marked_read = if detail_level >= 1 {
        mark_annotate_read_contig_gaps(read, &result.contigs)
    } else {
        read.to_vec()
    };

    let mut cdr: [Overlap; 3] = std::array::from_fn(|_| Overlap::unassigned());
    if detail_level >= 2 {
        let cdr1_cdr2 =
            infer_annotate_read_cdr1_cdr2(&marked_read, &gene_overlaps, seqs, detail_level);
        cdr[0] = cdr1_cdr2[0].clone();
        cdr[1] = cdr1_cdr2[1].clone();

        if let Some(cdr3_region) = infer_annotate_read_cdr3(
            &marked_read,
            &mut gene_overlaps,
            &mut all_overlaps,
            seqs,
            &result.contigs,
            8,
        ) {
            cdr[2] = cdr3_region.cdr3;
        }

        if cdr[2].similarity > 0.0 {
            annotate_read_d_gene(
                &marked_read,
                seqs,
                &mut gene_overlaps,
                &cdr,
                config.kmer_length,
            );
        }
    }

    let secondary_gene_overlaps = collect_annotate_read_secondary_gene_overlaps(
        &all_overlaps,
        &gene_overlaps,
        seqs,
        config.kmer_length,
    );

    result.success = true;
    result.all_overlaps = all_overlaps;
    result.gene_overlaps = gene_overlaps;
    result.cdr = cdr;
    result.secondary_gene_overlaps = secondary_gene_overlaps;
    result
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
) -> Option<Vec<Edit>> {
    let seq_idx = gene.seq_idx?;
    let seq = seqs.get(seq_idx)?;
    if gene.read_end < gene.read_start || gene.seq_end < gene.seq_start {
        return None;
    }
    if gene.read_end >= read.len() || gene.seq_end >= seq.consensus.len() {
        return None;
    }

    Some(
        global_alignment(
            &seq.consensus[gene.seq_start..=gene.seq_end],
            &read[gene.read_start..=gene.read_end],
        )
        .edits,
    )
}

/// TRUST4 `SeqSet::GetGeneAlignmentAirrCigar`.
pub fn get_gene_alignment_airr_cigar(
    read: &[u8],
    gene: &Overlap,
    align: &[Edit],
    reference_len: usize,
) -> String {
    if gene.seq_idx.is_none() || align.is_empty() {
        return String::new();
    }

    let mut cigar = String::new();
    if gene.read_start > 0 {
        cigar.push_str(&format!("{}S", gene.read_start));
    }
    if gene.seq_start > 0 {
        cigar.push_str(&format!("{}N", gene.seq_start));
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
        cigar.push_str(&format!("{}{}", j - i, op));
        i = j;
    }

    if gene.read_end < read.len().saturating_sub(1) {
        cigar.push_str(&format!("{}S", read.len() - 1 - gene.read_end));
    }
    if gene.seq_end < reference_len.saturating_sub(1) {
        cigar.push_str(&format!("{}N", reference_len - 1 - gene.seq_end));
    }

    cigar
}

/// TRUST4 `SeqSet::AnnotationToAirrAlign`.
pub fn annotation_to_airr_align(
    read: &[u8],
    gene_overlaps: &[Overlap; 4],
    cdr: &[Overlap; 3],
    include_cdr3_coordinate: bool,
    seqs: &[SeqWrapper],
) -> String {
    let mut fields = Vec::with_capacity(8);
    let alignments: Vec<Option<Vec<Edit>>> = gene_overlaps
        .iter()
        .map(|gene| get_gene_overlap_alignment(read, gene, seqs))
        .collect();

    for (gene, alignment) in gene_overlaps.iter().zip(alignments.iter()) {
        let cigar = alignment
            .as_ref()
            .map(|align| {
                let reference_len = gene
                    .seq_idx
                    .and_then(|seq_idx| seqs.get(seq_idx))
                    .map(|seq| seq.consensus.len())
                    .unwrap_or(0);
                get_gene_alignment_airr_cigar(read, gene, align, reference_len)
            })
            .unwrap_or_default();
        fields.push(cigar);
    }

    let mut sequence_alignment = String::new();
    let mut germline_alignment = String::new();
    let mut cdr3_adjusted_start = -1isize;
    let mut cdr3_adjusted_end = -1isize;
    let mut prev_read_end: isize = -1;

    for k in 0..3 {
        let gene = &gene_overlaps[k];
        if gene.seq_idx.is_none() {
            continue;
        }

        if prev_read_end != -1 {
            for read_index in (prev_read_end as usize + 1)..gene.read_start {
                sequence_alignment.push(char::from(read[read_index]));
                germline_alignment.push(char::from(read[read_index]));
                if cdr[2].seq_idx.is_some() && cdr[2].read_start == read_index {
                    cdr3_adjusted_start = (sequence_alignment.len() - 1) as isize;
                }
                if cdr[2].seq_idx.is_some() && cdr[2].read_end == read_index {
                    cdr3_adjusted_end = (sequence_alignment.len() - 1) as isize;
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
        let mut jend_open = gene.read_end + 1;

        if prev_read_end >= gene.read_end as isize {
            continue;
        }
        if prev_read_end >= jstart as isize {
            jstart = (prev_read_end + 1) as usize;
        }
        if k == 1 {
            for next_k in (k + 1)..3 {
                let next_gene = &gene_overlaps[next_k];
                if next_gene.seq_idx.is_some() && next_gene.read_start < jend_open {
                    jend_open = next_gene.read_start;
                }
            }
        }

        if (jend_open as isize - 1) > prev_read_end {
            prev_read_end = (jend_open - 1) as isize;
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

            match edit {
                Edit::Delete => {
                    if j < jstart {
                        continue;
                    }
                    sequence_alignment.push('-');
                    germline_alignment.push(char::from(seq.consensus[m]));
                    m += 1;
                }
                Edit::Insert | Edit::Match | Edit::Mismatch => {
                    if j < jstart {
                        j += 1;
                        continue;
                    }

                    sequence_alignment.push(char::from(read[j]));
                    if cdr[2].seq_idx.is_some() && cdr[2].read_start == j {
                        cdr3_adjusted_start = (sequence_alignment.len() - 1) as isize;
                    }
                    if cdr[2].seq_idx.is_some() && cdr[2].read_end == j {
                        cdr3_adjusted_end = (sequence_alignment.len() - 1) as isize;
                    }

                    if *edit == Edit::Insert {
                        germline_alignment.push('-');
                    } else {
                        germline_alignment.push(char::from(seq.consensus[m]));
                        m += 1;
                    }
                    j += 1;
                }
            }
        }
    }

    fields.push(sequence_alignment);
    fields.push(germline_alignment);
    if include_cdr3_coordinate {
        fields.push(cdr3_adjusted_start.to_string());
        fields.push(cdr3_adjusted_end.to_string());
    }

    fields.join("\t")
}

/// TRUST4 `SeqSet::AnnotationToAirrString`.
pub fn annotation_to_airr_string(
    read: &[u8],
    gene_overlaps: &[Overlap; 4],
    cdr: &[Overlap; 3],
    seqs: &[SeqWrapper],
) -> String {
    let mut buffer = String::from(String::from_utf8_lossy(read));

    let first_gene_index = gene_overlaps
        .iter()
        .position(|overlap| overlap.seq_idx.is_some());

    if first_gene_index.is_none() && cdr[2].seq_idx.is_none() {
        for _ in 1..19 {
            buffer.push('\t');
        }
        return buffer;
    }

    let rev_comp = first_gene_index
        .and_then(|index| gene_overlaps.get(index))
        .map(|gene| if gene.strand == -1 { 'T' } else { 'F' })
        .unwrap_or('F');
    buffer.push('\t');
    buffer.push(rev_comp);

    for gene in gene_overlaps {
        buffer.push('\t');
        if let Some(seq_idx) = gene
            .seq_idx
            .and_then(|seq_idx| seqs.get(seq_idx).map(|_| seq_idx))
        {
            buffer.push_str(&seqs[seq_idx].name);
        }
    }

    buffer.push('\t');
    buffer.push_str(&annotation_to_airr_align(
        read,
        gene_overlaps,
        cdr,
        false,
        seqs,
    ));

    let mut cdr_buffer = String::new();
    for cdr_index in 0..=1 {
        buffer.push('\t');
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

        cdr_buffer.clear();
        cdr_buffer.push_str(&String::from_utf8_lossy(
            &read[cdr_overlap.read_start..=cdr_overlap.read_end],
        ));
        buffer.push_str(&cdr_buffer);
    }

    buffer.push('\t');
    if let Some(cdr3) = cdr.get(2).filter(|cdr3| cdr3.seq_idx.is_some()) {
        if cdr3.read_end >= cdr3.read_start && cdr3.read_end < read.len() {
            let sequence = &read[cdr3.read_start..=cdr3.read_end];
            buffer.push_str(&String::from_utf8_lossy(sequence));

            if sequence.len() % 3 != 0 {
                buffer.push_str("\tout_of_frame\tF");
            } else {
                let mut amino_acids = String::new();
                let mut productive = 'T';
                for codon in sequence.chunks_exact(3) {
                    let aa = dna_to_aa(codon[0], codon[1], codon[2]);
                    if !aa.is_ascii_uppercase() {
                        productive = 'F';
                    }
                    amino_acids.push(aa);
                }
                buffer.push('\t');
                buffer.push_str(&amino_acids);
                buffer.push('\t');
                buffer.push(productive);
            }
        } else {
            buffer.push_str("\t\t");
        }
    } else {
        buffer.push_str("\t\t\t");
    }

    for index in [0usize, 2usize] {
        buffer.push('\t');
        if let Some(gene) = gene_overlaps
            .get(index)
            .filter(|gene| gene.seq_idx.is_some())
        {
            buffer.push_str(&format!("{:.2}", gene.similarity * 100.0));
        }
    }

    buffer
}

/// TRUST4 `SeqSet::GetOverlapsFromHits`.
pub fn get_overlaps_from_hits(
    hits: &[Hit],
    hit_len_required: usize,
    filter: i32,
    conservative_chain: bool,
    seqs: &[SeqWrapper],
    config: OverlapDiscoveryConfig,
) -> Vec<Overlap> {
    if hits.is_empty() || config.kmer_length == 0 {
        return Vec::new();
    }

    let mut hits = hits.to_vec();
    sort_hits(&mut hits);

    let mut overlaps = Vec::new();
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

        let mut hit_coord_diff: Vec<Triple> = hits[i..j]
            .iter()
            .map(|hit| Triple {
                a: hit.read_offset,
                b: hit.index_hit.offset,
                c: hit.read_offset as isize - hit.index_hit.offset as isize,
                repeats: hit.repeats,
            })
            .collect();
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

            if e - s < min_hit_required || (e - s) * config.kmer_length < hit_len_required {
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

            let mut concordant_hit_coord: Vec<Pair> = hit_coord_diff[s..e]
                .iter()
                .map(|hit| Pair { a: hit.a, b: hit.b })
                .collect();
            if adjust_radius > 0 {
                concordant_hit_coord
                    .sort_by(|left, right| left.b.cmp(&right.b).then_with(|| left.a.cmp(&right.a)));
            }

            let mut hit_coord_lis = longest_increasing_subsequence(&concordant_hit_coord);
            if hit_coord_lis.len() * config.kmer_length < hit_len_required {
                s = e;
                continue;
            }

            if conservative_chain {
                remove_low_quality_hits_from_chain(&mut hit_coord_lis);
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
            );
            let hit_coord_lis = &hit_coord_lis[lis_start..=lis_end];
            let final_hits: Vec<Hit> = hit_coord_lis
                .iter()
                .map(|hit| Hit {
                    index_hit: IndexHit {
                        idx: hits[i].index_hit.idx,
                        offset: hit.b,
                    },
                    read_offset: hit.a,
                    strand: hits[i].strand,
                    repeats: hits[i].repeats,
                })
                .collect();

            let hit_len = get_total_hit_length_on_read(&final_hits, config.kmer_length);
            if hit_len < hit_len_required
                || get_total_hit_length_on_seq(&final_hits, config.kmer_length) < hit_len_required
            {
                s = e;
                continue;
            }

            let first = final_hits.first().expect("final hits are non-empty");
            let last = final_hits.last().expect("final hits are non-empty");
            let seq_start = first.index_hit.offset;
            let seq_end = last.index_hit.offset + config.kmer_length - 1;

            if !seq.is_ref && hit_len * 2 < seq_end - seq_start + 1 {
                s = e;
                continue;
            }

            overlaps.push(Overlap {
                seq_idx: Some(hits[i].index_hit.idx),
                read_start: first.read_offset,
                read_end: last.read_offset + config.kmer_length - 1,
                strand: first.strand,
                seq_start,
                seq_end,
                match_count: (2 * hit_len) as i32,
                similarity: 0.0,
                hit_coords: final_hits
                    .iter()
                    .map(|hit| Pair {
                        a: hit.read_offset,
                        b: hit.index_hit.offset,
                    })
                    .collect(),
                ..Overlap::default()
            });

            s = e;
        }

        i = j;
    }

    overlaps
}

/// TRUST4 `SeqSet::GetVJOverlapsFromHits`.
pub fn get_vj_overlaps_from_hits(
    hits: &[Hit],
    seqs: &[SeqWrapper],
    config: OverlapDiscoveryConfig,
) -> Vec<Overlap> {
    let vj_hits: Vec<Hit> = hits
        .iter()
        .copied()
        .filter(|hit| {
            let Some(seq) = seqs.get(hit.index_hit.idx) else {
                return false;
            };
            if !seq.is_ref {
                return false;
            }
            let Some(gene_marker) = seq.name.as_bytes().get(3) else {
                return false;
            };

            (*gene_marker == b'V' && hit.index_hit.offset >= seq.consensus.len().saturating_sub(31))
                || (*gene_marker == b'J' && hit.index_hit.offset < 31)
        })
        .collect();

    let overlaps = get_overlaps_from_hits(&vj_hits, 17, 0, false, seqs, config);
    let mut max_match_count = 0;
    let mut best_pair = None;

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

            let seq_i_name = seq_i.name.as_bytes();
            let seq_j_name = seq_j.name.as_bytes();
            if seq_i_name.get(0..3) != seq_j_name.get(0..3)
                || seq_i_name.get(3) == seq_j_name.get(3)
            {
                continue;
            }

            if seq_i_name.get(3) == Some(&b'V') {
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
        vec![overlaps[i].clone(), overlaps[j].clone()]
    } else {
        Vec::new()
    }
}

/// TRUST4 `SeqSet::ExtendOverlap`, using consensus alignment for Rust refs.
pub fn extend_overlap(
    read: &[u8],
    seq: &SeqWrapper,
    mismatch_threshold_factor: f64,
    overlap: &Overlap,
    config: OverlapDiscoveryConfig,
) -> (bool, Overlap) {
    let left_overhang_size = overlap.read_start.min(overlap.seq_start);
    let left_alignment = global_alignment(
        &seq.consensus[overlap.seq_start - left_overhang_size..overlap.seq_start],
        &read[overlap.read_start - left_overhang_size..overlap.read_start],
    );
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
    );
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

    let mut extended_overlap = Overlap {
        seq_idx: overlap.seq_idx,
        read_start: overlap.read_start - effective_left_overhang_size,
        read_end: overlap.read_end + effective_right_overhang_size,
        seq_start: overlap.seq_start - effective_left_overhang_size,
        seq_end: overlap.seq_end + effective_right_overhang_size,
        strand: overlap.strand,
        match_count: (2 * stats.match_count) as i32 + overlap.match_count,
        hit_coords: overlap.hit_coords.clone(),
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
        extended_overlap = overlap.clone();
        ret = false;
    }

    if !ret {
        extended_overlap.read_start = overlap.read_start - good_left_overhang_size;
        extended_overlap.read_end = overlap.read_end + good_right_overhang_size;
        extended_overlap.seq_start = overlap.seq_start - good_left_overhang_size;
        extended_overlap.seq_end = overlap.seq_end + good_right_overhang_size;
    }

    (ret, extended_overlap)
}

/// TRUST4 `SeqSet::IsBetterGeneMatch`.
pub fn is_better_gene_match(
    candidate: &Overlap,
    current: &Overlap,
    seqs: &[SeqWrapper],
    kmer_length: usize,
    threshold: f64,
) -> bool {
    let Some(candidate_seq_idx) = candidate.seq_idx else {
        return false;
    };
    let Some(current_seq_idx) = current.seq_idx else {
        return true;
    };

    let candidate_seq = &seqs[candidate_seq_idx];
    let current_seq = &seqs[current_seq_idx];
    let gene_type = get_gene_type(&candidate_seq.name);
    let gap_allow = if threshold >= 1.0 { 3 } else { kmer_length + 1 };

    if gene_type == Some(GeneType::J) {
        if candidate.seq_end + gap_allow >= candidate_seq.consensus.len()
            && current.seq_end + gap_allow >= current_seq.consensus.len()
        {
            if candidate.similarity - 0.1 > current.similarity
                && candidate.match_count > current.match_count - 20
            {
                let mut directly_better = true;
                if candidate.seq_end.saturating_sub(candidate.seq_start)
                    < current.seq_end.saturating_sub(current.seq_start)
                {
                    let mut mismatch_count = 0;
                    let mut left = candidate.seq_end;
                    let mut right = current.seq_end;
                    loop {
                        if candidate_seq.consensus[left] != current_seq.consensus[right] {
                            mismatch_count += 1;
                        }
                        if left == candidate.seq_start {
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
                    return true;
                }
            } else if candidate.similarity + 0.1 < current.similarity
                && candidate.match_count <= current.match_count - 20
            {
                return false;
            }
        } else if candidate.seq_end + gap_allow >= candidate_seq.consensus.len()
            && candidate.read_end >= candidate_seq.consensus.len()
            && threshold < 1.0
        {
            return true;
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
                return true;
            }
        } else if candidate.indel_count == 0
            && current.indel_count > 0
            && candidate.similarity > current.similarity
        {
            return true;
        }
    }

    if candidate.read_start == current.read_start && candidate.read_end == current.read_end {
        if candidate.similarity > current.similarity {
            return true;
        }
        if candidate.similarity < current.similarity {
            return false;
        }
        if gene_type != Some(GeneType::C) && is_trust4_paralog_like(&current_seq.name) {
            return true;
        }
    }

    if threshold == 1.0 && is_same_gene_allele(&candidate_seq.name, &current_seq.name) {
        let candidate_coverage = (candidate.seq_end - candidate.seq_start + 1) as f64
            / candidate_seq.consensus.len() as f64;
        let current_coverage =
            (current.seq_end - current.seq_start + 1) as f64 / current_seq.consensus.len() as f64;
        if candidate_coverage >= current_coverage && candidate.similarity > current.similarity {
            return true;
        }
    }

    if candidate.match_count as f64 > current.match_count as f64 * threshold {
        true
    } else if threshold < 1.0
        && (candidate.match_count + 10 >= current.match_count
            || (candidate.similarity > current.similarity + 0.01
                && candidate.match_count + 2 * kmer_length as i32 >= current.match_count))
    {
        true
    } else {
        false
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
) -> Option<usize> {
    let cdr3 = &cdr[2];
    if cdr3.seq_idx.is_none() || cdr3.similarity == 0.0 {
        return None;
    }
    if cdr3.read_start > cdr3.read_end || cdr3.read_end >= read.len() {
        return None;
    }

    let anchor_seq_idx = gene_overlaps[GeneType::V as usize]
        .seq_idx
        .or(gene_overlaps[GeneType::J as usize].seq_idx)?;
    let anchor_name = &seqs.get(anchor_seq_idx)?.name;
    let anchor_name_bytes = anchor_name.as_bytes();

    if !matches!(anchor_name_bytes.get(2), Some(b'H' | b'B' | b'D')) {
        return None;
    }

    let d_gene_seq_indices: Vec<usize> = seqs
        .iter()
        .enumerate()
        .filter_map(|(seq_idx, seq)| {
            let seq_name_bytes = seq.name.as_bytes();
            if seq.is_ref
                && get_gene_type(&seq.name) == Some(GeneType::D)
                && seq_name_bytes.first() == anchor_name_bytes.first()
                && seq_name_bytes.get(1) == anchor_name_bytes.get(1)
                && seq_name_bytes.get(2) == anchor_name_bytes.get(2)
            {
                Some(seq_idx)
            } else {
                None
            }
        })
        .collect();

    let cdr3_read = &read[cdr3.read_start..=cdr3.read_end];
    let mut d_overlaps = Vec::new();

    for seq_idx in d_gene_seq_indices {
        let Some(alignment) = local_alignment(&seqs[seq_idx].consensus, cdr3_read) else {
            continue;
        };

        if alignment.score < 5 * SCORE_MATCH_LOCAL {
            continue;
        }

        let read_start = alignment.pattern_start + cdr3.read_start;
        let seq_start = alignment.target_start;
        let mut read_end = read_start as isize - 1;
        let mut seq_end = seq_start as isize - 1;

        for edit in &alignment.edits {
            if !matches!(edit, Edit::Insert) {
                seq_end += 1;
            }
            if !matches!(edit, Edit::Delete) {
                read_end += 1;
            }
        }

        if read_end < read_start as isize || seq_end < seq_start as isize {
            continue;
        }

        let read_end = read_end as usize;
        let seq_end = seq_end as usize;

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
        let match_count = 2 * stats.match_count as i32;
        let aligned_len = (seq_end - seq_start + 1) + (read_end - read_start + 1);
        d_overlaps.push(Overlap {
            seq_idx: Some(seq_idx),
            seq_start,
            seq_end,
            read_start,
            read_end,
            match_count,
            similarity: match_count as f64 / aligned_len as f64,
            ..Overlap::default()
        });
    }

    let mut best_tag = 0usize;
    for overlap_index in 1..d_overlaps.len() {
        if is_better_gene_match(
            &d_overlaps[overlap_index],
            &d_overlaps[best_tag],
            seqs,
            kmer_length,
            1.0,
        ) {
            best_tag = overlap_index;
        }
    }

    let best_overlap = d_overlaps.get(best_tag)?.clone();
    let best_seq_idx = best_overlap.seq_idx;
    gene_overlaps[GeneType::D as usize] = best_overlap;
    best_seq_idx
}

/// TRUST4 `SeqSet::GetCDR3Similarity`.
pub fn get_cdr3_similarity(
    seq: &[u8],
    seqs: &[SeqWrapper],
    genes: &[Overlap; 4],
    cdr: &[Overlap; 3],
) -> f64 {
    let cdr3 = &cdr[2];
    if cdr3.similarity <= 0.0 {
        return 0.0;
    }

    let Some(v_seq_idx) = genes[0].seq_idx else {
        return 0.0;
    };
    if genes[2].seq_idx.is_none() {
        return 0.0;
    }

    if genes[0].read_end < cdr3.read_start || genes[0].read_start > cdr3.read_start {
        return 0.0;
    }
    if genes[2].read_start > cdr3.read_end || genes[2].read_end < cdr3.read_end {
        return 0.0;
    }

    let v_name = &seqs[v_seq_idx].name;
    let has_d = matches!(v_name.as_bytes().get(2), Some(b'H' | b'B' | b'D'));
    if has_d && genes[1].seq_idx.is_none() {
        return 0.0;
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
            return 0.0;
        }
        if read_start < cdr3.read_start || read_end > cdr3.read_end {
            continue;
        }
        if seq_end >= seq_wrapper.consensus.len() || read_end >= seq.len() {
            return 0.0;
        }

        let query_start = read_start - cdr3.read_start;
        let query_end = query_start + (read_end - read_start + 1);
        if query_end > seq.len() {
            return 0.0;
        }

        let alignment = global_alignment(
            &seq_wrapper.consensus[seq_start..=seq_end],
            &seq[query_start..query_end],
        );
        let stats = get_align_stats(&alignment.edits);
        match_count += stats.match_count;
        aligned_reference_len += seq_end - seq_start + 1;
    }

    if aligned_reference_len == 0 {
        0.0
    } else {
        match_count as f64 / aligned_reference_len as f64
    }
}

/// Initial TRUST4 `SeqSet::AnnotateRead` CDR3 `s/e/boundS/boundE` setup.
pub fn infer_annotate_read_cdr3_search_window(
    read: &[u8],
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
) -> Cdr3SearchWindow {
    let len = read.len() as isize;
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
                let start_frame = (v_overlap.seq_start % 3) as isize;
                let ns = v_overlap.read_end as isize;
                candidate_start =
                    ns - (ns - v_overlap.read_start as isize + start_frame).rem_euclid(3);
                if candidate_start + 6 < len {
                    candidate_start += 6;
                }

                candidate_end = j_overlap.read_start as isize;
                if candidate_end - 6 >= 0 {
                    candidate_end -= 6;
                }

                let located_end =
                    find_trust4_wfg_gg_motif(read, candidate_end, j_overlap.read_end as isize);
                if let Some(locate) = located_end {
                    candidate_end = locate as isize;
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
            candidate_end = j_overlap.read_start as isize;
            if candidate_end - 6 >= 0 {
                candidate_end -= 6;
            }
            candidate_start = candidate_end - 12;
            if candidate_start - 31 > bound_start {
                bound_start = candidate_start - 31;
            }
            if let Some(locate) = find_trust4_wfg_gg_motif(read, candidate_end, bound_end) {
                candidate_end = locate as isize;
                candidate_start = candidate_end - 12;
                if candidate_start < 0 {
                    candidate_start = 0;
                }
            }
        }
        (Some(v_seq_idx), None) if v_overlap_reaches_cdr3_region(v_overlap, seqs, v_seq_idx) => {
            let start_frame = (v_overlap.seq_start % 3) as isize;
            candidate_start = v_overlap.read_end as isize
                + (v_overlap.read_end as isize - v_overlap.read_start as isize - start_frame)
                    .rem_euclid(3);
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
                bound_end = c_overlap.read_start as isize - 2;
            }
            if let Some(locate) = find_trust4_wfg_gg_motif(read, candidate_end, bound_end) {
                candidate_end = locate as isize;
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

    if j_overlap.seq_idx.is_some() && bound_end > j_overlap.read_end as isize {
        bound_end = j_overlap.read_end as isize;
    }

    if candidate_start >= bound_start {
        for position in (bound_start..=candidate_start).rev() {
            if position >= 0 && read.get(position as usize) == Some(&b'M') {
                bound_start = position + 1;
                break;
            }
        }
    }
    if candidate_end <= bound_end - 1 {
        let mut position = candidate_end;
        while position < bound_end {
            if position >= 0 && read.get(position as usize) == Some(&b'M') {
                bound_end = position;
                break;
            }
            position += 1;
        }
    }

    Cdr3SearchWindow {
        candidate_start,
        candidate_end,
        bound_start,
        bound_end,
    }
}

/// TRUST4 `SeqSet::AnnotateRead` CDR3 start-anchor location slice.
pub fn locate_annotate_read_cdr3_start(
    read: &[u8],
    window: Cdr3SearchWindow,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
) -> Cdr3StartLocation {
    let len = read.len() as isize;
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
            match map_v_cdr3_start_anchor(read, v_overlap, v_seq_idx, anchor, seqs) {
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

    Cdr3StartLocation {
        position: locate_start,
        strong,
        extend_start,
    }
}

/// TRUST4 `SeqSet::AnnotateRead` CDR3 end-anchor location slice.
pub fn locate_annotate_read_cdr3_end(
    read: &[u8],
    window: Cdr3SearchWindow,
    start_location: Option<usize>,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    locate_partial_match_min_len: usize,
) -> Cdr3EndLocation {
    let len = read.len() as isize;
    let mut adjust_end = window.candidate_end;
    let mut locate_end = None;
    let mut strong = false;
    let j_overlap = &gene_overlaps[GeneType::J as usize];

    if let Some(j_seq_idx) = j_overlap.seq_idx {
        if let Some(anchor) = seqs.get(j_seq_idx).and_then(|seq| seq.info[2].start) {
            if let Some(location) = map_j_cdr3_end_anchor(read, j_overlap, j_seq_idx, anchor, seqs)
            {
                locate_end = Some(location.position);
                strong = location.strong;
            }
        }
    }

    if let Some(start) = start_location {
        adjust_end = window.candidate_end - (window.candidate_end - start as isize).rem_euclid(3);
    }

    if locate_end.is_none() {
        locate_end = scan_cdr3_end_wfg_gg(read, adjust_end, window.bound_end, 3);
    }

    if locate_end.is_none() {
        adjust_end = window.candidate_end;
        locate_end = scan_cdr3_end_wfg_gg(read, adjust_end, window.bound_end, 1);
    }

    if locate_end.is_none() {
        if let Some(start) = start_location {
            adjust_end =
                window.candidate_end - (window.candidate_end - start as isize).rem_euclid(3);
            if adjust_end + 3 < start as isize + 18 {
                adjust_end = start as isize + 15;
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

    Cdr3EndLocation {
        position: locate_end,
        strong,
    }
}

/// TRUST4 `SeqSet::AnnotateRead` CDR3 endpoint validation and motif scoring slice.
pub fn score_annotate_read_cdr3(
    read: &[u8],
    start_location: Cdr3StartLocation,
    end_location: Cdr3EndLocation,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    force_partial: bool,
) -> Option<Cdr3ScoredRegion> {
    let len = read.len() as isize;
    let mut locate_start = start_location.position.map(|position| position as isize);
    let mut locate_end = end_location.position.map(|position| position as isize);

    validate_cdr3_endpoint_span(&mut locate_start, &mut locate_end, gene_overlaps);
    reconcile_cdr3_middle_gap(
        read,
        &mut locate_start,
        &mut locate_end,
        start_location.strong,
        end_location.strong,
        gene_overlaps,
        seqs,
    );

    let mut start = locate_start?;
    let mut end = locate_end? + 2;
    if end - start + 1 < 18 || end - start + 1 >= 7000 {
        return None;
    }

    let (mut score, left_anchor_count, right_anchor_count) = score_cdr3_anchor_motifs(
        read,
        start,
        locate_end.expect("locate_end was checked above"),
        gene_overlaps,
        seqs,
    );

    if start < 0 {
        start = end.rem_euclid(3);
        score = 0.0;
    }
    if end >= len {
        end = len - 1 - (len - start).rem_euclid(3);
        score = 0.0;
    }
    if start < 0 || end < start || end >= len {
        return None;
    }

    apply_cdr3_score_guards(
        read,
        start,
        end,
        locate_end.expect("locate_end was checked above"),
        start_location.strong,
        end_location.strong,
        left_anchor_count,
        right_anchor_count,
        force_partial,
        gene_overlaps,
        seqs,
        contigs,
        &mut score,
    );

    if start_location.strong
        && end_location.strong
        && score < 50.0
        && start >= 0
        && locate_end.expect("locate_end was checked above") + 2 < len
    {
        score = 50.0;
    }

    let Some((start, end, score)) = trim_cdr3_boundary_gaps_and_rescore(read, start, end, score)
    else {
        return None;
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
    );

    Some(Cdr3ScoredRegion {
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
    })
}

/// TRUST4 `SeqSet::AnnotateRead` one-sided partial CDR3 endpoint inference before
/// the short-anchor gene rescue block.
pub fn infer_annotate_read_partial_cdr3_endpoints(
    read: &[u8],
    start_location: Cdr3StartLocation,
    end_location: Cdr3EndLocation,
    gene_overlaps: &[Overlap; 4],
    contigs: &[ContigInterval],
) -> Cdr3EndpointReconciliation {
    let mut locate_start = start_location.position.map(|position| position as isize);
    let mut locate_end = end_location.position.map(|position| position as isize);
    let mut remove_start = false;
    let mut remove_end = false;

    if let Some(end) = locate_end {
        let end_contig = contig_for_position(end, contigs);
        if locate_start.is_none()
            && gene_overlaps[GeneType::V as usize].seq_idx.is_none()
            && gene_overlaps[GeneType::J as usize].seq_idx.is_some()
            && end > 15 + end_contig.start as isize
            && end <= 60 + end_contig.start as isize
            && (end_location.strong || cdr3_end_has_wfg_gg(read, end))
        {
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
        let contig_end_exclusive = start_contig.end as isize + 1;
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

    Cdr3EndpointReconciliation {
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
    }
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
) -> Cdr3EndpointReconciliation {
    let mut locate_start = endpoints
        .start_location
        .position
        .map(|position| position as isize);
    let mut locate_end = endpoints
        .end_location
        .position
        .map(|position| position as isize);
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
            ) {
                remove_start = false;
            }
        }
    }

    if let Some(end) = locate_end {
        let end_contig = contig_for_position(end, contigs);
        let dist_to_end = end_contig.end as isize - end;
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
            ) {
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

    Cdr3EndpointReconciliation {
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
    }
}

/// TRUST4 `SeqSet::AnnotateRead` final one-sided partial CDR3 creation.
pub fn infer_annotate_read_one_sided_partial_cdr3(
    read: &[u8],
    start_location: Cdr3StartLocation,
    end_location: Cdr3EndLocation,
    gene_overlaps: &[Overlap; 4],
    contigs: &[ContigInterval],
) -> Option<Cdr3ScoredRegion> {
    let len = read.len() as isize;
    let locate_start = start_location.position.map(|position| position as isize);
    let locate_end = end_location.position.map(|position| position as isize);
    let v_overlap = &gene_overlaps[GeneType::V as usize];
    let j_overlap = &gene_overlaps[GeneType::J as usize];

    if let Some(mut end) = locate_end {
        let end_contig = contig_for_position(end, contigs);
        let v_j_different_contig = v_overlap.seq_idx.is_none()
            || get_contig_idx(v_overlap.read_start, contigs)
                != get_contig_idx(j_overlap.read_start, contigs);
        if locate_start.is_none()
            && j_overlap.seq_idx.is_some()
            && v_j_different_contig
            && end > 15 + end_contig.start as isize
            && end <= 60 + end_contig.start as isize
            && (end_location.strong || cdr3_end_has_wfg_gg(read, end))
        {
            while end + 2 >= len {
                end -= 3;
            }
            let mut start =
                end_contig.start as isize + (end - end_contig.start as isize).rem_euclid(3);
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
                if start + 2 < j_overlap.read_start as isize {
                    return Some(zero_score_cdr3_region(start as usize, cdr_end as usize));
                }
            }
        }
    } else if let Some(mut start) = locate_start {
        let start_contig = contig_for_position(start, contigs);
        let v_j_different_contig = j_overlap.seq_idx.is_none()
            || get_contig_idx(v_overlap.read_start, contigs)
                != get_contig_idx(j_overlap.read_start, contigs);
        if v_overlap.seq_idx.is_some()
            && v_j_different_contig
            && start + 18 < start_contig.end as isize + 1
            && start + 2 + 60 > start_contig.end as isize + 1
            && (start_location.strong || cdr3_start_has_yyc(read, start))
        {
            while start < 0 {
                start += 3;
            }
            let locate_end = start_contig.end as isize
                - 2
                - (start_contig.end as isize - 2 - start).rem_euclid(3);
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
                if cdr_end - 2 > v_overlap.read_end as isize {
                    return Some(zero_score_cdr3_region(start as usize, cdr_end as usize));
                }
            }
        }
    }

    None
}

/// TRUST4 `SeqSet::AnnotateRead` CDR3 inference orchestration over ported slices.
pub fn infer_annotate_read_cdr3(
    read: &[u8],
    gene_overlaps: &mut [Overlap; 4],
    all_overlaps: &mut Vec<Overlap>,
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    locate_partial_match_min_len: usize,
) -> Option<Cdr3ScoredRegion> {
    let window = infer_annotate_read_cdr3_search_window(read, gene_overlaps, seqs);
    let start_location = locate_annotate_read_cdr3_start(read, window, gene_overlaps, seqs);
    let end_location = locate_annotate_read_cdr3_end(
        read,
        window,
        start_location.position,
        gene_overlaps,
        seqs,
        locate_partial_match_min_len,
    );
    let endpoints = infer_annotate_read_partial_cdr3_endpoints(
        read,
        start_location,
        end_location,
        gene_overlaps,
        contigs,
    );
    let endpoints = rescue_annotate_read_short_cdr3_anchors(
        read,
        endpoints,
        gene_overlaps,
        all_overlaps,
        seqs,
        contigs,
        locate_partial_match_min_len,
    );

    score_annotate_read_cdr3(
        read,
        endpoints.start_location,
        endpoints.end_location,
        gene_overlaps,
        seqs,
        contigs,
        endpoints.force_partial,
    )
    .or_else(|| {
        infer_annotate_read_one_sided_partial_cdr3(
            read,
            endpoints.start_location,
            endpoints.end_location,
            gene_overlaps,
            contigs,
        )
    })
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
) {
    let (Some(start), Some(end)) = (*locate_start, *locate_end) else {
        return;
    };
    let v_overlap = &gene_overlaps[GeneType::V as usize];
    let j_overlap = &gene_overlaps[GeneType::J as usize];
    let (Some(v_seq_idx), Some(j_seq_idx)) = (v_overlap.seq_idx, j_overlap.seq_idx) else {
        return;
    };
    let (Some(v_anchor), Some(j_anchor)) = (
        seqs.get(v_seq_idx).and_then(|seq| seq.info[2].start),
        seqs.get(j_seq_idx).and_then(|seq| seq.info[2].start),
    ) else {
        return;
    };

    for position in start..=end + 2 {
        let base = if position < 0 {
            None
        } else {
            read.get(position as usize).copied()
        };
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
}

fn score_cdr3_anchor_motifs(
    read: &[u8],
    start: isize,
    locate_end: isize,
    gene_overlaps: &[Overlap; 4],
    seqs: &[SeqWrapper],
) -> (f64, usize, usize) {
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

    let len = read.len() as isize;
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

    (score, left_anchor_count, right_anchor_count)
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
) {
    let len = read.len() as isize;
    let v_overlap = &gene_overlaps[GeneType::V as usize];
    let j_overlap = &gene_overlaps[GeneType::J as usize];
    let has_v = v_overlap.seq_idx.is_some();
    let has_j = j_overlap.seq_idx.is_some();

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
    ) {
        *score = 0.0;
    } else if j_cdr3_anchor_too_far_right(
        end,
        strong_end,
        right_anchor_count,
        j_overlap,
        seqs,
        contigs,
        *score,
    ) {
        *score = 0.0;
    } else if !has_v && has_j && start >= j_overlap.read_start as isize {
        *score = 0.0;
    } else if has_v && !has_j && end <= v_overlap.read_end as isize {
        *score = 0.0;
    } else if !has_v && has_j {
        let contig = contig_containing_or_after(start, contigs);
        if contig.is_none_or(|contig| start - 50 >= contig.start as isize) {
            *score = 0.0;
        }
    } else if has_v && !has_j {
        let contig = contig_containing_or_before(end, contigs);
        if contig.is_none_or(|contig| end + 50 <= contig.end as isize && right_anchor_count < 3) {
            *score = 0.0;
        }
    } else if force_partial {
        *score = 0.0;
    }
}

fn v_cdr3_anchor_too_far_left(
    start: isize,
    strong_start: bool,
    left_anchor_count: usize,
    v_overlap: &Overlap,
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    score: f64,
) -> bool {
    if score >= 99.0 || v_overlap.seq_idx.is_none() || strong_start && left_anchor_count >= 3 {
        return false;
    }
    let Some(seq_idx) = v_overlap.seq_idx else {
        return false;
    };
    let Some(seq) = seqs.get(seq_idx) else {
        return false;
    };
    let Some(anchor) = seq.info[2].start else {
        return false;
    };
    if get_contig_idx(v_overlap.read_end, contigs) != get_contig_idx(start.max(0) as usize, contigs)
    {
        return false;
    }

    let projected_seq_end = v_overlap.seq_end as isize + (start - v_overlap.read_end as isize);
    projected_seq_end + 5 < anchor as isize || projected_seq_end + 51 < seq.consensus.len() as isize
}

fn j_cdr3_anchor_too_far_right(
    end: isize,
    strong_end: bool,
    right_anchor_count: usize,
    j_overlap: &Overlap,
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    score: f64,
) -> bool {
    if score >= 99.0 || j_overlap.seq_idx.is_none() || strong_end && right_anchor_count >= 3 {
        return false;
    }
    let Some(seq_idx) = j_overlap.seq_idx else {
        return false;
    };
    let Some(seq) = seqs.get(seq_idx) else {
        return false;
    };
    let Some(anchor) = seq.info[2].start else {
        return false;
    };
    if get_contig_idx(j_overlap.read_start, contigs) != get_contig_idx(end.max(0) as usize, contigs)
    {
        return false;
    }

    j_overlap.seq_start as isize + ((end - 2) - j_overlap.read_start as isize) - 5 > anchor as isize
}

fn trim_cdr3_boundary_gaps_and_rescore(
    read: &[u8],
    mut start: isize,
    mut end: isize,
    mut score: f64,
) -> Option<(usize, usize, f64)> {
    if score > 0.0 {
        if base_at_isize(read, start) == Some(b'M') {
            while base_at_isize(read, start) == Some(b'M') && start <= end {
                start += 3;
            }
            score = 0.0;
            if start >= end {
                return None;
            }
        }
        if base_at_isize(read, end) == Some(b'M') {
            while base_at_isize(read, end) == Some(b'M') && end >= start {
                end -= 3;
            }
            score = 0.0;
            if end <= start {
                return None;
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

    Some((start as usize, end as usize, score))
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
) {
    if *score >= 100.0 {
        return;
    }

    let v_overlap = &gene_overlaps[GeneType::V as usize];
    if v_overlap.seq_idx.is_some() && left_anchor_count < 3 && !strong_start {
        for contig_idx in 1..contigs.len() {
            let contig = contigs[contig_idx];
            if start < contig.start || start > contig.end {
                continue;
            }
            if v_overlap.read_end <= contigs[contig_idx - 1].end
                && !cdr3_v_anchor_matches_across_gap(read, start, v_overlap, seqs)
            {
                *score = 0.0;
            }
            break;
        }
    }

    let j_overlap = &gene_overlaps[GeneType::J as usize];
    if j_overlap.seq_idx.is_some() && right_anchor_count < 3 && !strong_end && contigs.len() >= 3 {
        for contig_idx in (1..=contigs.len() - 2).rev() {
            let contig = contigs[contig_idx];
            if end < contig.start || end > contig.end {
                continue;
            }
            if j_overlap.read_start >= contigs[contig_idx + 1].start
                && !cdr3_j_anchor_matches_across_gap(read, end, j_overlap, seqs)
            {
                *score = 0.0;
            }
            break;
        }
    }
}

fn cdr3_v_anchor_matches_across_gap(
    read: &[u8],
    start: usize,
    v_overlap: &Overlap,
    seqs: &[SeqWrapper],
) -> bool {
    let Some(seq_idx) = v_overlap.seq_idx else {
        return true;
    };
    let Some(seq) = seqs.get(seq_idx) else {
        return true;
    };
    let Some(anchor) = seq.info[2].start else {
        return true;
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

    let mut read_pos = start as isize - 1;
    let mut seq_pos = anchor as isize - 1;
    while read_pos >= 0 && seq_pos >= 0 {
        if read.get(read_pos as usize) == Some(&b'M') {
            break;
        }
        if read[read_pos as usize] == seq.consensus[seq_pos as usize] {
            match_count += 1;
        }
        hit_len += 1;
        read_pos -= 1;
        seq_pos -= 1;
    }

    let similarity = if seq.name.starts_with('I') { 0.8 } else { 0.9 };
    hit_len > 9 && (match_count as f64) / (hit_len as f64) >= similarity
}

fn cdr3_j_anchor_matches_across_gap(
    read: &[u8],
    end: usize,
    j_overlap: &Overlap,
    seqs: &[SeqWrapper],
) -> bool {
    let Some(seq_idx) = j_overlap.seq_idx else {
        return true;
    };
    let Some(seq) = seqs.get(seq_idx) else {
        return true;
    };
    let Some(anchor) = seq.info[2].start else {
        return true;
    };

    let mut match_count = 0usize;
    let mut hit_len = 0usize;
    let mut left_match = 0usize;
    let mut read_pos = end as isize;
    let mut seq_pos = anchor as isize + 2;
    while read_pos >= 0 && seq_pos >= 0 {
        if read[read_pos as usize] == seq.consensus[seq_pos as usize] {
            left_match += 1;
            if (left_match as f64) / (end - read_pos as usize + 1) as f64 >= 0.75 {
                match_count = left_match;
                hit_len = end - read_pos as usize + 1;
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
    hit_len > 9 && (match_count as f64) / (hit_len as f64) >= similarity
}

fn contig_for_position(position: isize, contigs: &[ContigInterval]) -> ContigInterval {
    let idx = usize::try_from(position)
        .ok()
        .map(|position| get_contig_idx(position, contigs))
        .unwrap_or(0);
    contigs.get(idx).copied().unwrap_or_default()
}

fn cdr3_end_has_wfg_gg(read: &[u8], end: isize) -> bool {
    end + 11 < read.len() as isize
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
) -> bool {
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
    let mut best_tags = Vec::new();

    for (seq_idx, seq) in seqs.iter().enumerate() {
        if get_gene_type(&seq.name) != Some(GeneType::V) {
            continue;
        }
        let Some(anchor) = seq.info[2].start else {
            continue;
        };
        let mut gene_offset = anchor;
        if let Some(partial) = locate_partial_suf_pref_exact_match(
            &seq.consensus[anchor..],
            &read[locate_start as usize..],
            locate_partial_match_min_len,
        ) {
            gene_offset = anchor + partial.offset;
        }

        let mut match_count = 0usize;
        let mut hit_len = 0usize;
        let mut read_pos = locate_start - 1;
        let mut seq_pos = gene_offset as isize - 1;
        while read_pos >= 0 && seq_pos >= 0 {
            if read[read_pos as usize] == b'M' {
                break;
            }
            if read[read_pos as usize] == seq.consensus[seq_pos as usize] {
                match_count += 1;
            }
            hit_len += 1;
            read_pos -= 1;
            seq_pos -= 1;
        }
        let read_start = (read_pos + 1) as usize;

        let mut read_pos = locate_start as usize;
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
            best_tags.push((seq_idx, gene_offset));
        } else if match_count == best_match_count && hit_len == best_hit_len {
            best_tags.push((seq_idx, gene_offset));
        }
    }

    if best_hit_len <= 9 || (best_match_count as f64) / (best_hit_len as f64) < 0.91 {
        return false;
    }

    let original_locate_start = locate_start;
    let mut selected = false;
    for (seq_idx, gene_offset) in best_tags {
        let read_end = best_read_start + best_hit_len - 1;
        let seq_start = gene_offset - (original_locate_start as usize - best_read_start);
        let overlap = Overlap {
            seq_idx: Some(seq_idx),
            read_start: best_read_start,
            read_end,
            seq_start,
            seq_end: seq_start + best_hit_len - 1,
            match_count: (2 * best_match_count) as i32,
            similarity: best_match_count as f64 / best_hit_len as f64,
            ..Overlap::default()
        };

        if let (Some(anchor_seq_idx), Some(anchor_type)) = (anchor_seq_idx, anchor_type) {
            if overlap.read_end > gene_overlaps[anchor_type as usize].read_start
                || !is_same_chain_type(&seqs[seq_idx].name, &seqs[anchor_seq_idx].name)
            {
                continue;
            }
        }

        if !selected {
            gene_overlaps[GeneType::V as usize] = overlap.clone();
            if seqs[seq_idx].info[2].start != Some(gene_offset) {
                let diff = gene_offset as isize
                    - seqs[seq_idx].info[2].start.unwrap_or(gene_offset) as isize;
                if locate_start - diff >= overlap.read_start as isize
                    && locate_start + diff <= overlap.read_end as isize
                {
                    *adjusted_locate_start = Some(locate_start - diff);
                    *remove_start = false;
                }
            }
            if *remove_start && seqs[seq_idx].info[2].start != Some(gene_offset) {
                *force_partial = true;
            }
            selected = true;
        }
        all_overlaps.push(overlap);
    }

    selected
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
) -> bool {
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
    let mut best_tags = Vec::new();

    for (seq_idx, seq) in seqs.iter().enumerate() {
        if get_gene_type(&seq.name) != Some(GeneType::J) {
            continue;
        }
        let Some(anchor) = seq.info[2].start else {
            continue;
        };
        let mut gene_offset = anchor;
        if locate_end >= 0 && locate_end < read.len() as isize {
            if let Some(partial) = locate_partial_suf_suf_exact_match(
                &seq.consensus[..=anchor],
                &read[..=locate_end as usize],
                locate_partial_match_min_len,
            ) {
                gene_offset = partial.offset + partial.match_len - 1;
            }
        }

        let mut match_count = 0usize;
        let mut hit_len = 0usize;
        let mut read_pos = locate_end + 1;
        let mut seq_pos = gene_offset as isize + 1;
        while read_pos < read.len() as isize && seq_pos < seq.consensus.len() as isize {
            if read[read_pos as usize] == b'M' {
                break;
            }
            if read[read_pos as usize] == seq.consensus[seq_pos as usize] {
                match_count += 1;
            }
            hit_len += 1;
            read_pos += 1;
            seq_pos += 1;
        }
        let read_end = (read_pos - 1).max(0) as usize;

        let mut read_pos = locate_end;
        let mut seq_pos = gene_offset as isize;
        while read_pos >= 0 && seq_pos >= 0 {
            if read[read_pos as usize] != seq.consensus[seq_pos as usize] {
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
            best_tags.push((seq_idx, gene_offset));
        } else if match_count == best_match_count && hit_len == best_hit_len {
            best_tags.push((seq_idx, gene_offset));
        }
    }

    if best_hit_len <= 9 || (best_match_count as f64) / (best_hit_len as f64) < 0.9 {
        return false;
    }

    let original_locate_end = locate_end;
    let mut selected = false;
    for (seq_idx, gene_offset) in best_tags {
        let seq_end = gene_offset + (best_read_end as isize - original_locate_end) as usize;
        let overlap = Overlap {
            seq_idx: Some(seq_idx),
            read_start: best_read_end - best_hit_len + 1,
            read_end: best_read_end,
            seq_start: seq_end - best_hit_len + 1,
            seq_end,
            match_count: (2 * best_match_count) as i32,
            similarity: best_match_count as f64 / best_hit_len as f64,
            ..Overlap::default()
        };

        if let (Some(anchor_seq_idx), Some(anchor_type)) = (anchor_seq_idx, anchor_type) {
            if (anchor_type == GeneType::V
                && overlap.read_start < gene_overlaps[anchor_type as usize].read_end)
                || !is_same_chain_type(&seqs[seq_idx].name, &seqs[anchor_seq_idx].name)
            {
                continue;
            }
        }

        if !selected {
            gene_overlaps[GeneType::J as usize] = overlap.clone();
            if seqs[seq_idx].info[2].start != Some(gene_offset) {
                let diff = gene_offset as isize
                    - seqs[seq_idx].info[2].start.unwrap_or(gene_offset) as isize;
                if locate_end - diff >= overlap.read_start as isize
                    && locate_end + diff <= overlap.read_end as isize
                {
                    *adjusted_locate_end = Some(locate_end - diff);
                    *remove_end = false;
                }
            }
            if *remove_end && seqs[seq_idx].info[2].start != Some(gene_offset) {
                *force_partial = true;
            }
            selected = true;
        }
        all_overlaps.push(overlap);
    }

    selected
}

fn contig_containing_or_after(
    position: isize,
    contigs: &[ContigInterval],
) -> Option<ContigInterval> {
    contigs
        .iter()
        .copied()
        .find(|contig| position <= contig.end as isize)
}

fn contig_containing_or_before(
    position: isize,
    contigs: &[ContigInterval],
) -> Option<ContigInterval> {
    contigs
        .iter()
        .rev()
        .copied()
        .find(|contig| position >= contig.start as isize)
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
) -> VAnchorMap {
    let Some(v_seq) = seqs.get(v_seq_idx) else {
        return VAnchorMap::None;
    };
    if v_overlap.read_end >= read.len()
        || v_overlap.seq_end >= v_seq.consensus.len()
        || v_overlap.read_start > v_overlap.read_end
        || v_overlap.seq_start > v_overlap.seq_end
    {
        return VAnchorMap::None;
    }

    let alignment = global_alignment(
        &v_seq.consensus[v_overlap.seq_start..=v_overlap.seq_end],
        &read[v_overlap.read_start..=v_overlap.read_end],
    );
    if alignment.edits.is_empty() {
        return VAnchorMap::None;
    }

    let mut read_cursor = v_overlap.read_start as isize - 1;
    let mut seq_cursor = v_overlap.seq_start as isize - 1;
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
        if seq_cursor >= anchor as isize {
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
        return VAnchorMap::None;
    }

    if seq_cursor == anchor as isize {
        usize::try_from(read_cursor)
            .ok()
            .map(VAnchorMap::Located)
            .unwrap_or(VAnchorMap::None)
    } else if seq_cursor < anchor as isize {
        VAnchorMap::Extend(read_cursor + anchor as isize - seq_cursor + 5)
    } else {
        VAnchorMap::None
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
) -> Option<JAnchorMap> {
    let j_seq = seqs.get(j_seq_idx)?;
    if j_overlap.read_end >= read.len()
        || j_overlap.seq_end >= j_seq.consensus.len()
        || j_overlap.read_start > j_overlap.read_end
        || j_overlap.seq_start > j_overlap.seq_end
    {
        return None;
    }

    let alignment = global_alignment(
        &j_seq.consensus[j_overlap.seq_start..=j_overlap.seq_end],
        &read[j_overlap.read_start..=j_overlap.read_end],
    );
    if alignment.edits.is_empty() {
        return None;
    }

    let mut read_cursor = j_overlap.read_end as isize + 1;
    let mut seq_cursor = j_overlap.seq_end as isize + 1;
    let mut edit_index = alignment.edits.len() as isize - 1;
    let anchor = anchor as isize;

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
    while scan_index >= 0
        && scan_index < alignment.edits.len() as isize
        && scan_index <= edit_index + 2
    {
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
        return None;
    }

    if seq_cursor == anchor {
        usize::try_from(read_cursor)
            .ok()
            .map(|position| JAnchorMap {
                position,
                strong: true,
            })
    } else if seq_cursor == anchor + 1 {
        let offset = seq_cursor - anchor;
        let position = read_cursor - offset;
        if position >= 0 && read.get(position as usize) != Some(&b'M') {
            Some(JAnchorMap {
                position: position as usize,
                strong: false,
            })
        } else {
            None
        }
    } else {
        None
    }
}

fn edit_at(edits: &[Edit], index: isize) -> Option<Edit> {
    if index < 0 {
        return None;
    }
    edits.get(index as usize).copied()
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
        position + 11 < read.len() as isize
            && matches!(dna_to_aa_at_isize(read, position), 'W' | 'F')
            && dna_to_aa_at_isize(read, position + 3) == 'G'
            && dna_to_aa_at_isize(read, position + 9) == 'G'
    })
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_cdr3_end_t_g_g(read: &[u8], start: isize, bound: isize, step: usize) -> Option<usize> {
    scan_up(read, start, bound, step, |read, position| {
        position + 11 < read.len() as isize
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
        position + 11 < read.len() as isize
            && matches!(dna_to_aa_at_isize(read, position), 'W' | 'F')
            && (dna_to_aa_at_isize(read, position + 3) == 'G'
                || dna_to_aa_at_isize(read, position + 9) == 'G')
    })
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_terminal_cdr3_end_wfg_g(read: &[u8], bound: isize) -> Option<usize> {
    scan_up(
        read,
        read.len() as isize - 11,
        bound,
        1,
        |read, position| {
            position + 5 < read.len() as isize
                && matches!(dna_to_aa_at_isize(read, position), 'W' | 'F')
                && dna_to_aa_at_isize(read, position + 3) == 'G'
        },
    )
    .and_then(|position| usize::try_from(position).ok())
}

fn scan_terminal_cdr3_end_wf_no_j(
    read: &[u8],
    bound: isize,
    start_location: Option<usize>,
) -> Option<usize> {
    let len = read.len() as isize;
    let locate_start = start_location
        .map(|position| position as isize)
        .unwrap_or(-1);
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
        let next = position - step as isize;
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
        let next = position + step as isize;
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
    let len = read.len() as isize;
    let mut position = start.max(0);
    while position < end && position + 11 < len {
        let position_usize = position as usize;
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
    let start = start.max(0) as usize;
    let end = (end as usize).min(read.len().saturating_sub(1));
    read.get(start..=end)
        .is_some_and(|range| range.contains(&target))
}

fn base_at_isize(read: &[u8], position: isize) -> Option<u8> {
    if position < 0 {
        return None;
    }
    read.get(position as usize).copied()
}

fn dna_to_aa_at_isize(read: &[u8], position: isize) -> char {
    if position < 0 {
        return '?';
    }
    dna_to_aa_at(read, position as usize)
}

fn dna_to_aa_at(read: &[u8], position: usize) -> char {
    let Some(codon) = read.get(position..position + 3) else {
        return '?';
    };
    dna_codon_to_aa(codon)
}

fn dna_codon_to_aa(codon: &[u8]) -> char {
    match codon {
        b"AAA" | b"AAG" => 'K',
        b"AAC" | b"AAT" => 'N',
        b"ACA" | b"ACC" | b"ACG" | b"ACT" => 'T',
        b"AGA" | b"AGG" => 'R',
        b"AGC" | b"AGT" => 'S',
        b"ATA" | b"ATC" | b"ATT" => 'I',
        b"ATG" => 'M',
        b"CAA" | b"CAG" => 'Q',
        b"CAC" | b"CAT" => 'H',
        b"CCA" | b"CCC" | b"CCG" | b"CCT" => 'P',
        b"CGA" | b"CGC" | b"CGG" | b"CGT" => 'R',
        b"CTA" | b"CTC" | b"CTG" | b"CTT" => 'L',
        b"GAA" | b"GAG" => 'E',
        b"GAC" | b"GAT" => 'D',
        b"GCA" | b"GCC" | b"GCG" | b"GCT" => 'A',
        b"GGA" | b"GGC" | b"GGG" | b"GGT" => 'G',
        b"GTA" | b"GTC" | b"GTG" | b"GTT" => 'V',
        b"TAA" | b"TAG" | b"TGA" => '_',
        b"TAC" | b"TAT" => 'Y',
        b"TCA" | b"TCC" | b"TCG" | b"TCT" => 'S',
        b"TGC" | b"TGT" => 'C',
        b"TGG" => 'W',
        b"TTA" | b"TTG" => 'L',
        b"TTC" | b"TTT" => 'F',
        _ => '?',
    }
}

fn extend_annotate_read_overlap_right(
    read: &[u8],
    seq: &SeqWrapper,
    gene_type: GeneType,
    overlap: &mut Overlap,
    radius: usize,
) {
    let read_start = overlap.read_end + 1;
    let seq_start = overlap.seq_end + 1;
    if read_start >= read.len() || seq_start >= seq.consensus.len() {
        return;
    }

    let score_threshold_adjust = if gene_type == GeneType::J { 0.25 } else { 1.0 };
    let alignment = global_alignment_one_end(
        &seq.consensus[seq_start..],
        &read[read_start..],
        0,
        score_threshold_adjust,
    );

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
) {
    if overlap.read_start == 0 || overlap.seq_start == 0 {
        return;
    }

    let reversed_read: Vec<u8> = read[..overlap.read_start].iter().rev().copied().collect();
    let reversed_seq: Vec<u8> = seq.consensus[..overlap.seq_start]
        .iter()
        .rev()
        .copied()
        .collect();
    let score_threshold_adjust = if matches!(gene_type, GeneType::V | GeneType::C) {
        0.25
    } else {
        1.0
    };
    let alignment =
        global_alignment_one_end(&reversed_seq, &reversed_read, 0, score_threshold_adjust);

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
) {
    for overlap in overlaps {
        let Some(seq_idx) = overlap.seq_idx else {
            continue;
        };
        let Some(seq) = seqs.get(seq_idx) else {
            continue;
        };
        let Some(gene_type) = get_gene_type(&seq.name) else {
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
                overlap.read_end = contig.start + exact_match.match_len - 1;
                overlap.seq_end = overlap.seq_end + exact_match.offset + exact_match.match_len;
                overlap.match_count += 2 * exact_match.match_len as i32;
                overlap.similarity =
                    overlap.match_count as f64 / (previous_len + 2 * exact_match.match_len) as f64;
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
                overlap.match_count += 2 * exact_match.match_len as i32;
                overlap.similarity =
                    overlap.match_count as f64 / (previous_len + 2 * exact_match.match_len) as f64;
            }
        }
    }
}

fn update_overlap_similarity_from_match_count(overlap: &mut Overlap) {
    let denominator = overlap_read_seq_len(overlap);
    if denominator > 0 {
        overlap.similarity = overlap.match_count as f64 / denominator as f64;
    }
}

fn correct_annotate_read_v_coordinate(
    all_overlaps: &[Overlap],
    seqs: &[SeqWrapper],
    contigs: &[ContigInterval],
    kmer_length: usize,
    gene_overlaps: &mut [Overlap; 4],
) {
    if gene_overlaps[GeneType::V as usize].seq_idx.is_none()
        || gene_overlaps[GeneType::J as usize].seq_idx.is_none()
        || gene_overlaps[GeneType::C as usize].seq_idx.is_none()
    {
        return;
    }

    let v_overlap = gene_overlaps[GeneType::V as usize].clone();
    let j_overlap = gene_overlaps[GeneType::J as usize].clone();
    let c_overlap = gene_overlaps[GeneType::C as usize].clone();
    let Some(v_seq_idx) = v_overlap.seq_idx else {
        return;
    };
    let Some(v_seq) = seqs.get(v_seq_idx) else {
        return;
    };

    let j_c_adjacent = j_overlap.read_end + 3 >= c_overlap.read_start
        && j_overlap.read_end <= c_overlap.read_start + 3;
    if !j_c_adjacent {
        return;
    }

    let v_reaches_too_far = v_overlap.read_end > j_overlap.read_start + 6
        || (v_read_end_plus_remaining_minus_100(&v_overlap, v_seq)
            > j_overlap.read_start as isize + 6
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
                && v_read_end_plus_remaining_minus_100(overlap, seq)
                    <= j_overlap.read_start as isize + 6
                && (gene_overlaps[GeneType::V as usize].seq_idx.is_none()
                    || is_better_gene_match(
                        overlap,
                        &gene_overlaps[GeneType::V as usize],
                        seqs,
                        kmer_length,
                        1.0,
                    ))
            {
                gene_overlaps[GeneType::V as usize] = overlap.clone();
            }
        }
    } else if v_overlap.seq_end + 100 < v_seq.consensus.len() && overlap_read_len(&v_overlap) <= 50
    {
        gene_overlaps[GeneType::V as usize] = Overlap::unassigned();
    }
}

fn v_read_end_plus_remaining_minus_100(overlap: &Overlap, seq: &SeqWrapper) -> isize {
    overlap.read_end as isize + seq.consensus.len() as isize - overlap.seq_end as isize - 100
}

fn project_v_reference_interval_to_read(
    vgene: &Overlap,
    v_seq_idx: usize,
    seq_range_start: usize,
    seq_range_end: usize,
    edits: &[Edit],
) -> Option<Overlap> {
    let mut read_cursor = vgene.read_start as isize - 1;
    let mut seq_cursor = vgene.seq_start as isize - 1;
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

        if seq_cursor == seq_range_start as isize {
            read_range_start = usize::try_from(read_cursor).ok();
        }
        if seq_cursor >= seq_range_start as isize && *edit == Edit::Match {
            match_count += 2;
        }
        if seq_cursor == seq_range_end as isize {
            read_range_end = usize::try_from(read_cursor).ok();
            break;
        }
    }

    let read_start = read_range_start?;
    let read_end = read_range_end?;
    if read_end < read_start {
        return None;
    }
    let denominator =
        overlap_len(read_start, read_end) + overlap_len(seq_range_start, seq_range_end);
    Some(Overlap {
        seq_idx: Some(v_seq_idx),
        read_start,
        read_end,
        seq_start: seq_range_start,
        seq_end: seq_range_end,
        match_count,
        similarity: match_count as f64 / denominator as f64,
        ..Overlap::default()
    })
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
) {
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

                hits.push(Hit {
                    index_hit: *index_hit,
                    read_offset: i + 1 - kmer_length,
                    strand: hit_strand,
                    repeats,
                });
            }
        }

        *prev_kmer_code = kmer_code;
    }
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
) {
    let reverse_complemented_read = reverse_complement_bytes(read);
    let nomatch_gap_limit = compute_nomatch_gap_limit(config.kmer_length);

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

        overlaps[overlap_index].info_from_hits = overlap_index as i32;
        let hit_coords = overlaps[overlap_index].hit_coords.clone();
        let mut match_count = (2 * config.kmer_length) as i32;
        let mut indel_count = 0usize;
        let mut similarity_valid = true;

        for hit_pair in hit_coords.windows(2) {
            let previous = hit_pair[0];
            let current = hit_pair[1];
            let previous_diagonal = previous.b as isize - previous.a as isize;
            let current_diagonal = current.b as isize - current.a as isize;

            if previous_diagonal == current_diagonal {
                if previous.a + config.kmer_length - 1 >= current.a {
                    match_count += 2 * (current.a - previous.a) as i32;
                } else {
                    match_count += 2 * config.kmer_length as i32;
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
                    );
                    match_count += 2 * stats.match_count as i32;
                    indel_count += stats.indel_count;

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
                    match_count += 2 * (current.a - previous.a) as i32;
                    indel_count += current.b - (previous.b + config.kmer_length)
                        + (previous.a + config.kmer_length - current.a);
                } else if previous.a + config.kmer_length - 1 < current.a
                    && previous.b + config.kmer_length - 1 >= current.b
                {
                    match_count += 2 * (current.b - previous.b) as i32;
                    indel_count += current.a - (previous.a + config.kmer_length)
                        + (previous.b + config.kmer_length - current.b);
                } else if previous.a + config.kmer_length - 1 >= current.a
                    && previous.b + config.kmer_length - 1 >= current.b
                {
                    match_count += 2 * (current.a - previous.a).min(current.b - previous.b) as i32;
                    indel_count += (current.a as isize - current.b as isize)
                        .abs_diff(previous.a as isize - previous.b as isize);
                } else {
                    match_count += 2 * config.kmer_length as i32;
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
                    );
                    match_count += 2 * stats.match_count as i32;
                    indel_count += stats.indel_count;
                    if !seq.is_ref && indel_count > 0 {
                        similarity_valid = false;
                        break;
                    }
                }
            }
        }

        overlaps[overlap_index].match_count = match_count;
        overlaps[overlap_index].indel_count = indel_count as i32;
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
}

fn align_gap_between_hits(
    reference: &[u8],
    read: &[u8],
    previous: Pair,
    current: Pair,
    kmer_length: usize,
) -> super::align_algo::AlignStats {
    let reference_start = previous.b + kmer_length;
    let reference_end = current.b;
    let read_start = previous.a + kmer_length;
    let read_end = current.a;

    if reference_start >= reference_end || read_start >= read_end {
        return super::align_algo::AlignStats::default();
    }

    let alignment = global_alignment(
        &reference[reference_start..reference_end],
        &read[read_start..read_end],
    );
    get_align_stats(&alignment.edits)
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
        counts[nuc_to_num(*base) as usize] += 1;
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

fn compute_nomatch_gap_limit(kmer_length: usize) -> usize {
    let read_accuracy = 0.8_f64;
    let kmer_hit_probability = read_accuracy.powi(kmer_length as i32);
    (kmer_length as f64 * (0.01_f64.ln() / (1.0 - kmer_hit_probability).ln())) as usize + 1
}

fn reverse_complement_bytes(read: &[u8]) -> Vec<u8> {
    read.iter()
        .rev()
        .map(|base| complement_base(*base))
        .collect()
}

fn complement_base(base: u8) -> u8 {
    match base {
        b'A' => b'T',
        b'C' => b'G',
        b'G' => b'C',
        b'T' => b'A',
        _ => b'N',
    }
}

fn nuc_to_num(base: u8) -> u8 {
    match base {
        b'A' => 0,
        b'C' => 1,
        b'G' => 2,
        b'T' => 3,
        _ => 0,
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
    get_gene_type(&seqs.get(seq_idx)?.name)
}

fn overlap_len(start: usize, end: usize) -> usize {
    end.saturating_sub(start) + 1
}

fn compare_f64_desc(left: f64, right: f64) -> Ordering {
    right.partial_cmp(&left).unwrap_or(Ordering::Equal)
}

fn get_total_hit_length_on_read(hits: &[Hit], kmer_length: usize) -> usize {
    let mut ret = 0usize;
    let mut i = 0usize;

    while i < hits.len() {
        let mut j = i + 1;
        while j < hits.len() && hits[j].read_offset <= hits[j - 1].read_offset + kmer_length - 1 {
            j += 1;
        }
        ret += hits[j - 1].read_offset - hits[i].read_offset + kmer_length;
        i = j;
    }

    ret
}

fn get_total_hit_length_on_seq(hits: &[Hit], kmer_length: usize) -> usize {
    let mut ret = 0usize;
    let mut i = 0usize;

    while i < hits.len() {
        let mut j = i + 1;
        while j < hits.len()
            && hits[j].index_hit.offset <= hits[j - 1].index_hit.offset + kmer_length - 1
        {
            j += 1;
        }
        ret += hits[j - 1].index_hit.offset - hits[i].index_hit.offset + kmer_length;
        i = j;
    }

    ret
}

fn longest_trust4_lis_window(
    hit_coord_lis: &[Pair],
    hit_len_required: usize,
    kmer_length: usize,
    is_long_seq_set: bool,
    filter: i32,
) -> (usize, usize) {
    if !is_long_seq_set || hit_coord_lis.is_empty() {
        return (0, hit_coord_lis.len().saturating_sub(1));
    }

    let mut max_gap = 2 * hit_len_required + 3 * kmer_length;
    if filter == 0 {
        max_gap *= 4;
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

    (best_start, best_end)
}

fn longest_increasing_subsequence(hits: &[Pair]) -> Vec<Pair> {
    let size = hits.len();
    if size == 0 {
        return Vec::new();
    }

    let mut record = vec![0usize; size];
    let mut top = vec![0usize; size];
    let mut link = vec![None; size];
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
            ret as isize - 1
        } else {
            binary_search_lis(&top, ret, hits[record_idx].a, hits)
        };

        if tag == -1 {
            top[0] = record_idx;
            link[record_idx] = None;
        } else {
            let tag = tag as usize;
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

    let mut lis = Vec::with_capacity(ret);
    let mut k = top[ret - 1];
    for _ in 0..ret {
        lis.push(hits[k]);
        if let Some(next) = link[k] {
            k = next;
        } else {
            break;
        }
    }
    lis.reverse();
    remove_duplicate_lis_reference_positions(&mut lis, avg_diff);
    replace_lis_hits_with_lower_divergence(&mut lis, hits, avg_diff);
    lis
}

fn binary_search_lis(top: &[usize], size: usize, val_a: usize, hits: &[Pair]) -> isize {
    let mut left = 0isize;
    let mut right = size as isize - 1;

    while left <= right {
        let middle = (left + right) / 2;
        let top_a = hits[top[middle as usize]].a;
        if val_a == top_a {
            return middle;
        } else if val_a < top_a {
            right = middle - 1;
        } else {
            left = middle + 1;
        }
    }

    left - 1
}

fn remove_duplicate_lis_reference_positions(lis: &mut Vec<Pair>, avg_diff: f64) {
    if lis.is_empty() {
        return;
    }

    let original = lis.clone();
    let mut deduped = Vec::with_capacity(original.len());
    let mut i = 0usize;
    while i < original.len() {
        let mut j = i + 1;
        while j < original.len() && original[i].b == original[j].b {
            j += 1;
        }

        if j == i + 1 {
            deduped.push(original[i]);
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
            deduped.push(original[min_tag]);
        }

        i = j;
    }

    *lis = deduped;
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

fn remove_low_quality_hits_from_chain(chain: &mut Vec<Pair>) -> usize {
    if chain.is_empty() {
        return 0;
    }

    let mut intervals = Vec::new();
    let mut i = 0usize;
    while i < chain.len() {
        let mut j = i + 1;
        while j < chain.len()
            && chain[j].a as isize - chain[j].b as isize
                == chain[i].a as isize - chain[i].b as isize
        {
            j += 1;
        }
        intervals.push(Triple {
            a: i,
            b: j - 1,
            c: chain[i].a as isize - chain[i].b as isize,
            repeats: 0,
        });
        i = j;
    }

    let original = chain.clone();
    let stretch = 3usize;
    let interval_count = intervals.len();
    let mut rewritten = original.clone();
    let mut k = intervals[0].b + 1;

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
    k
}

fn filter_annotate_read_random_constant_overlap(
    gene_overlaps: &mut [Overlap; 4],
    all_overlaps: &mut Vec<Overlap>,
    seqs: &[SeqWrapper],
    read_len: usize,
    detail_level: usize,
) {
    let c_index = GeneType::C as usize;
    if gene_overlaps[c_index].seq_idx.is_none()
        || overlap_read_len(&gene_overlaps[c_index]) > read_len / 2
        || overlap_read_len(&gene_overlaps[c_index]) > 50
    {
        return;
    }

    let c_overlap = gene_overlaps[c_index].clone();
    let remove_constant = gene_overlaps.iter().take(3).any(|gene_overlap| {
        gene_overlap.seq_idx.is_some()
            && ((gene_overlap.read_end as isize - 17) > c_overlap.read_start as isize
                || c_overlap.read_end < gene_overlap.read_end)
            && c_overlap.seq_start >= 100
    });

    if !remove_constant {
        return;
    }

    gene_overlaps[c_index] = Overlap::unassigned();
    if detail_level >= 1 {
        remove_all_overlaps_of_gene_type(all_overlaps, seqs, GeneType::C);
    }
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
        let contigs = get_contig_intervals(b"AAACCCNNNNNNNGGGTTT");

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
    fn cdr3_gap_guard_blocks_d_annotation_like_trust4() {
        assert!(cdr3_allows_d_gene_annotation(b"TGTGCGAGATGG"));
        assert!(!cdr3_allows_d_gene_annotation(b"TGTNNGAGATGG"));
        assert!(!cdr3_allows_d_gene_annotation(b"TGTMGAGATGG"));
    }

    #[test]
    fn annotate_read_returns_unsuccessful_when_no_overlaps_survive() {
        let seqs = vec![seq("IGHV-test*01", "AAATGT", Some(3))];
        let config = small_annotate_read_config();
        let index = KmerIndex::from_seqs(&seqs, config.kmer_length);

        let result = annotate_read(b"CCCCCCCC", 2, &seqs, &index, config);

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
        let index = KmerIndex::from_seqs(&seqs, config.kmer_length);

        let result = annotate_read(read.as_bytes(), 2, &seqs, &index, config);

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

        let initial = select_annotate_read_initial_overlaps(&overlaps, &seqs, 200, 1, 7);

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
            annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7),
            None
        );
        assert_eq!(gene_overlaps[GeneType::D as usize].seq_idx, None);

        cdr[2].seq_idx = Some(0);
        cdr[2].similarity = 0.0;
        assert_eq!(
            annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7),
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
            annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7),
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
            annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7),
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
            annotate_read_d_gene(read, &seqs, &mut gene_overlaps, &cdr, 7),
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
            annotate_read_d_gene(read, &seqs, &mut v_contained_gene_overlaps, &cdr, 7),
            None
        );
        assert_eq!(
            v_contained_gene_overlaps[GeneType::D as usize].seq_idx,
            None
        );

        let mut j_contained_gene_overlaps = d_gene_test_gene_overlaps(0, 5, 2, 6);
        assert_eq!(
            annotate_read_d_gene(read, &seqs, &mut j_contained_gene_overlaps, &cdr, 7),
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

        assert!(is_better_gene_match(&candidate, &current, &seqs, 7, 1.0));
    }

    #[test]
    fn kmer_index_builds_trust4_forward_reference_hits() {
        let seqs = vec![seq("IGHV-test*01", "ACGTTGCATGCA", None)];
        let index = KmerIndex::from_seqs(&seqs, 3);
        let config = OverlapDiscoveryConfig {
            kmer_length: 3,
            hit_len_required: 6,
            ..OverlapDiscoveryConfig::default()
        };

        let hits = get_hits_from_read(b"ACGTTGCA", 1, false, &seqs, &index, config, None);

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
        let index = KmerIndex::from_seqs(&seqs, 3);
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
        );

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
        let index = KmerIndex::from_seqs(&seqs, 3);
        let config = OverlapDiscoveryConfig {
            kmer_length: 3,
            hit_len_required: 6,
            ..OverlapDiscoveryConfig::default()
        };
        let read = reverse_complement_bytes(b"ACGTTGCATGCA");

        let overlaps = get_overlaps_from_read(
            &read,
            0,
            ReadType::SequencingRead,
            false,
            &seqs,
            &index,
            config,
            None,
        );

        assert!(!overlaps.is_empty());
        assert_eq!(overlaps[0].seq_idx, Some(0));
        assert_eq!(overlaps[0].strand, -1);
        assert_eq!(overlaps[0].similarity, 1.0);
    }

    #[test]
    fn annotate_read_contig_overlaps_apply_original_read_offsets() {
        let seqs = vec![seq("IGHV-test*01", "ACGTACGTACGT", None)];
        let index = KmerIndex::from_seqs(&seqs, 3);
        let config = OverlapDiscoveryConfig {
            kmer_length: 3,
            hit_len_required: 6,
            ..OverlapDiscoveryConfig::default()
        };

        let (contigs, contig_overlaps) =
            get_annotate_read_contig_overlaps(b"ACGTACNNNNNNNGTACGT", 1, &seqs, &index, config);

        assert_eq!(contigs.len(), 2);
        assert_eq!(contig_overlaps.len(), 2);
        assert_eq!(contig_overlaps[0][0].read_start, 0);
        assert_eq!(contig_overlaps[0][0].read_end, 5);
        assert_eq!(contig_overlaps[1][0].read_start, 13);
        assert_eq!(contig_overlaps[1][0].read_end, 18);
    }

    #[test]
    fn annotate_read_cross_contig_extension_merges_same_reference_hits() {
        let contigs = get_contig_intervals(b"AAACCCNNNNNNNGGGTTT");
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

        let extended = extend_annotate_read_contig_overlaps(&contig_overlaps, &contigs, 1, 1);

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

        let filtered = filter_annotate_read_gene_overlaps(&contig_overlaps, &seqs, 1, 17);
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

        let filtered = filter_annotate_read_gene_overlaps(&contig_overlaps, &seqs, 1, 17);
        let j_overlap = filtered
            .iter()
            .find(|overlap| overlap_gene_type(overlap, &seqs) == Some(GeneType::J))
            .expect("J overlap retained");

        assert_eq!(j_overlap.read_start, 5);
        assert_eq!(j_overlap.read_end, 9);
    }

    #[test]
    fn annotate_read_gap_marking_uses_m_like_trust4() {
        let contigs = get_contig_intervals(b"AAACCCNNNNNNNGGGTTT");

        let marked_read = mark_annotate_read_contig_gaps(b"AAACCCNNNNNNNGGGTTT", &contigs);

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
        );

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
        let contigs = get_contig_intervals(b"AAACCCNNNNNNNGGGTTT");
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
        );

        assert_eq!(extended[0].read_end, 5);
        assert_eq!(extended[0].seq_end, 5);
    }

    #[test]
    fn annotate_read_detail_two_repairs_v_overlap_across_marked_gap() {
        let seqs = vec![seq("IGHV-test*01", "AAACCCGGGTTTAA", None)];
        let contigs = get_contig_intervals(b"AAACCCNNNNNNNGGGTTTAA");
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
        );

        assert_eq!(extended[0].read_end, 20);
        assert_eq!(extended[0].seq_end, 13);
        assert_eq!(extended[0].match_count, 28);
        assert_eq!(extended[0].similarity, 1.0);
    }

    #[test]
    fn annotate_read_detail_two_repairs_j_overlap_across_marked_gap() {
        let seqs = vec![seq("IGHJ-test*01", "AAACCCGGGTTTAA", None)];
        let contigs = get_contig_intervals(b"AAACCCGGGNNNNNNNTTTAA");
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
        );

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

        let genes = select_annotate_read_gene_overlaps(&all_overlaps, &seqs, &contigs, 7);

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

        let cdrs = infer_annotate_read_cdr1_cdr2(b"AAATCCCGGGTTT", &gene_overlaps, &seqs, 2);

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
            collect_annotate_read_secondary_gene_overlaps(&all_overlaps, &gene_overlaps, &seqs, 7);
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

        annotation_tie_break(&mut annotations, &[0.34, 0.39], &seqs);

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

        let window = infer_annotate_read_cdr3_search_window(&read, &gene_overlaps, &seqs);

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

        let window = infer_annotate_read_cdr3_search_window(&read, &gene_overlaps, &seqs);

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

        let location = locate_annotate_read_cdr3_start(&read, window, &gene_overlaps, &seqs);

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

        let location = locate_annotate_read_cdr3_start(&read, window, &gene_overlaps, &seqs);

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
            locate_annotate_read_cdr3_end(&read, window, Some(12), &gene_overlaps, &seqs, 8);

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
            locate_annotate_read_cdr3_end(&read, window, Some(12), &gene_overlaps, &seqs, 8);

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
            locate_annotate_read_cdr3_end(&read, window, Some(6), &gene_overlaps, &seqs, 8);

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
        );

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
        );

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
        );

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
        );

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
        );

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

        let (valid, extended) = extend_overlap(b"TTAAACCCGG", &seq, 1.0, &overlap, config);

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

        assert_eq!(get_cdr3_similarity(cdr3, &seqs, &genes, &cdr), 0.0);

        genes[1] = Overlap {
            seq_idx: Some(1),
            read_start: 3,
            read_end: 5,
            seq_start: 0,
            seq_end: 2,
            ..Overlap::default()
        };
        assert_eq!(get_cdr3_similarity(cdr3, &seqs, &genes, &cdr), 1.0);
    }

    #[test]
    fn dna_to_aa_matches_trust4_ambiguous_codon_rules() {
        assert_eq!(dna_to_aa(b'A', b'A', b'G'), 'K');
        assert_eq!(dna_to_aa(b'T', b'G', b'G'), 'W');
        assert_eq!(dna_to_aa(b'T', b'A', b'A'), '_');
        assert_eq!(dna_to_aa(b'N', b'A', b'G'), '?');
        assert_eq!(dna_to_aa(b'M', b'A', b'G'), '?');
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
            .expect("expected a simple exact overlap alignment");
        let cigar =
            get_gene_alignment_airr_cigar(read, &overlap, &alignment, seqs[0].consensus.len());

        assert_eq!(cigar, "2S1N3M2S3N");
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

        let airr_align = annotation_to_airr_align(read, &gene_overlaps, &cdr, true, &seqs);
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

        let airr_string = annotation_to_airr_string(read, &gene_overlaps, &cdr, &seqs);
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
}
