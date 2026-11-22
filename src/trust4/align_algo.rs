//! Rust port of TRUST4 `AlignAlgo.hpp` functions used by annotation.

pub const SCORE_MATCH: i32 = 2;
pub const SCORE_MISMATCH: i32 = -2;
pub const SCORE_GAPOPEN: i32 = -4;
pub const SCORE_GAPEXTEND: i32 = -1;
pub const SCORE_INDEL: i32 = -4;
pub const SCORE_MATCH_LOCAL: i32 = 1;
pub const SCORE_MISMATCH_LOCAL: i32 = -2;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Edit {
    Match,
    Mismatch,
    Insert,
    Delete,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Alignment {
    pub score: i32,
    pub edits: Vec<Edit>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalAlignment {
    pub score: i32,
    pub target_start: usize,
    pub pattern_start: usize,
    pub edits: Vec<Edit>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct AlignStats {
    pub match_count: usize,
    pub mismatch_count: usize,
    pub indel_count: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PartialExactMatch {
    pub offset: usize,
    pub match_len: usize,
}

/// TRUST4 `AlignAlgo::GlobalAlignment`.
pub fn global_alignment(target: &[u8], pattern: &[u8]) -> Alignment {
    let lent = target.len();
    let lenp = pattern.len();

    if lent == 0 || lenp == 0 {
        return Alignment {
            score: 0,
            edits: Vec::new(),
        };
    }

    if lent == 1 && lenp == 1 {
        if global_bases_equal(target[0], pattern[0]) {
            return Alignment {
                score: SCORE_MATCH,
                edits: vec![Edit::Match],
            };
        }

        return Alignment {
            score: SCORE_MISMATCH,
            edits: vec![Edit::Mismatch],
        };
    }

    let mut left_band = 5usize;
    let mut right_band = 5usize;
    if lent > lenp {
        right_band += lent - lenp;
    } else if lent < lenp {
        left_band += lenp - lent;
    }

    let neg_inf = (lent as i32 + 1) * (lenp as i32 + 1) * SCORE_GAPOPEN;
    let bmax = lent + 1;
    let matrix_len = (lenp + 1) * (lent + 1);
    let mut m = vec![neg_inf; matrix_len];
    let mut e = vec![neg_inf; matrix_len];
    let mut f = vec![neg_inf; matrix_len];

    m[0] = 0;
    e[0] = 0;
    f[0] = 0;

    for i in 1..=lenp {
        e[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPEXTEND;
        f[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPOPEN;
        m[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPOPEN;
    }

    // The upstream C++ uses the loop variable left by the previous loop for
    // e[0 + j]. Preserve that value even though this cell is effectively a
    // boundary sentinel for the affine matrix.
    let source_i_after_lenp_loop = lenp as i32 + 1;
    for j in 1..=lent {
        f[idx(0, j, bmax)] = SCORE_GAPOPEN + j as i32 * SCORE_GAPEXTEND;
        e[idx(0, j, bmax)] = SCORE_GAPOPEN + source_i_after_lenp_loop * SCORE_GAPOPEN;
        m[idx(0, j, bmax)] = SCORE_GAPOPEN + j as i32 * SCORE_GAPOPEN;
    }

    for i in 1..=lenp {
        let start = if i <= left_band { 1 } else { i - left_band };
        let end = (i + right_band).min(lent);

        if start > 1 {
            let j = start - 1;
            e[idx(i, j, bmax)] = neg_inf;
            f[idx(i, j, bmax)] = neg_inf;
            m[idx(i, j, bmax)] = neg_inf;
        }
        if end < lent {
            let j = end + 1;
            e[idx(i, j, bmax)] = neg_inf;
            f[idx(i, j, bmax)] = neg_inf;
            m[idx(i, j, bmax)] = neg_inf;
        }

        for j in start..=end {
            e[idx(i, j, bmax)] = (e[idx(i - 1, j, bmax)] + SCORE_GAPEXTEND)
                .max(m[idx(i - 1, j, bmax)] + SCORE_GAPOPEN + SCORE_GAPEXTEND);
            f[idx(i, j, bmax)] = (f[idx(i, j - 1, bmax)] + SCORE_GAPEXTEND)
                .max(m[idx(i, j - 1, bmax)] + SCORE_GAPOPEN + SCORE_GAPEXTEND);

            let diagonal = m[idx(i - 1, j - 1, bmax)]
                + if global_bases_equal(target[j - 1], pattern[i - 1]) {
                    SCORE_MATCH
                } else {
                    SCORE_MISMATCH
                };
            m[idx(i, j, bmax)] = diagonal.max(e[idx(i, j, bmax)]).max(f[idx(i, j, bmax)]);
        }
    }

    let score = m[idx(lenp, lent, bmax)];
    let edits = trace_affine_alignment(target, pattern, &m, &e, &f, lenp, lent, bmax);

    Alignment { score, edits }
}

/// TRUST4 `AlignAlgo::GlobalAlignment_OneEnd`.
pub fn global_alignment_one_end(
    target: &[u8],
    pattern: &[u8],
    threshold: i32,
    score_threshold_factor: f64,
) -> Alignment {
    let lent = target.len();
    let lenp = pattern.len();

    if lent == 0 || lenp == 0 {
        return Alignment {
            score: 0,
            edits: Vec::new(),
        };
    }

    let bmax = lent + 1;
    let matrix_len = (lenp + 1) * (lent + 1);
    let mut m = vec![0; matrix_len];
    let mut e = vec![0; matrix_len];
    let mut f = vec![0; matrix_len];

    for i in 1..=lenp {
        e[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPEXTEND;
        f[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPOPEN;
        m[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPOPEN;
    }

    let source_i_after_lenp_loop = lenp as i32 + 1;
    for j in 1..=lent {
        f[idx(0, j, bmax)] = SCORE_GAPOPEN + j as i32 * SCORE_GAPEXTEND;
        e[idx(0, j, bmax)] = SCORE_GAPOPEN + source_i_after_lenp_loop * SCORE_GAPOPEN;
        m[idx(0, j, bmax)] = SCORE_GAPOPEN + j as i32 * SCORE_GAPOPEN;
    }

    for i in 1..=lenp {
        for j in 1..=lent {
            e[idx(i, j, bmax)] = (e[idx(i - 1, j, bmax)] + SCORE_GAPEXTEND)
                .max(m[idx(i - 1, j, bmax)] + SCORE_GAPOPEN + SCORE_GAPEXTEND);
            f[idx(i, j, bmax)] = (f[idx(i, j - 1, bmax)] + SCORE_GAPEXTEND)
                .max(m[idx(i, j - 1, bmax)] + SCORE_GAPOPEN + SCORE_GAPEXTEND);

            let diagonal = m[idx(i - 1, j - 1, bmax)]
                + if global_bases_equal(target[j - 1], pattern[i - 1]) {
                    SCORE_MATCH
                } else {
                    SCORE_MISMATCH
                };
            m[idx(i, j, bmax)] = diagonal.max(e[idx(i, j, bmax)]).max(f[idx(i, j, bmax)]);
        }
    }

    let mut max_score = threshold;
    let mut tagi = 0usize;
    let mut tagj = 0usize;

    for i in 0..=lenp {
        for j in 0..=lent {
            let score_threshold = ((i + j) as f64
                * 0.5
                * (0.8 * SCORE_MATCH as f64 + 0.2 * SCORE_MISMATCH as f64)
                * score_threshold_factor) as i32;
            if m[idx(i, j, bmax)] < score_threshold {
                continue;
            }
            if m[idx(i, j, bmax)] > max_score {
                max_score = m[idx(i, j, bmax)];
                tagi = i;
                tagj = j;
            }
        }
    }

    let score = m[idx(tagi, tagj, bmax)];
    let edits = trace_affine_alignment(target, pattern, &m, &e, &f, tagi, tagj, bmax);

    Alignment { score, edits }
}

/// TRUST4 `AlignAlgo::LocalAlignment`.
pub fn local_alignment(target: &[u8], pattern: &[u8]) -> Option<LocalAlignment> {
    let lent = target.len();
    let lenp = pattern.len();
    let bmax = lent + 1;
    let mut m = vec![0; (lenp + 1) * (lent + 1)];

    for i in 1..=lenp {
        for j in 1..=lent {
            let diagonal = m[idx(i - 1, j - 1, bmax)]
                + if target[j - 1] == pattern[i - 1] {
                    SCORE_MATCH_LOCAL
                } else {
                    SCORE_MISMATCH_LOCAL
                };
            let deletion = m[idx(i, j - 1, bmax)] + SCORE_INDEL;
            let insertion = m[idx(i - 1, j, bmax)] + SCORE_INDEL;
            m[idx(i, j, bmax)] = 0.max(diagonal).max(deletion).max(insertion);
        }
    }

    let mut tagi = lenp;
    let mut tagj = lent;
    let mut max_score = 0;
    for i in 0..=lenp {
        for j in 0..=lent {
            if m[idx(i, j, bmax)] >= max_score {
                max_score = m[idx(i, j, bmax)];
                tagi = i;
                tagj = j;
            }
        }
    }

    if max_score == 0 {
        return None;
    }

    let mut edits = Vec::new();
    let mut target_start = 0;
    let mut pattern_start = 0;

    while tagi > 0 || tagj > 0 {
        let max = m[idx(tagi, tagj, bmax)];
        if max == 0 {
            target_start = tagj;
            pattern_start = tagi;
            break;
        }

        let mut edit = Edit::Match;
        if tagj > 0 && m[idx(tagi, tagj - 1, bmax)] + SCORE_INDEL == max {
            edit = Edit::Delete;
        }
        if tagi > 0 && m[idx(tagi - 1, tagj, bmax)] + SCORE_INDEL == max {
            edit = Edit::Insert;
        }
        if tagj > 0 && tagi > 0 {
            let diff = if target[tagj - 1] == pattern[tagi - 1] {
                SCORE_MATCH_LOCAL
            } else {
                SCORE_MISMATCH_LOCAL
            };
            if m[idx(tagi - 1, tagj - 1, bmax)] + diff == max {
                edit = if diff == SCORE_MATCH_LOCAL {
                    Edit::Match
                } else {
                    Edit::Mismatch
                };
            }
        }

        edits.push(edit);
        match edit {
            Edit::Delete => tagj -= 1,
            Edit::Insert => tagi -= 1,
            Edit::Match | Edit::Mismatch => {
                tagi -= 1;
                tagj -= 1;
            }
        }
    }

    edits.reverse();

    Some(LocalAlignment {
        score: max_score,
        target_start,
        pattern_start,
        edits,
    })
}

/// TRUST4 `SeqSet::GetAlignStats` over an edit trace.
pub fn get_align_stats(edits: &[Edit]) -> AlignStats {
    let mut stats = AlignStats::default();
    update_align_stats(edits, &mut stats);
    stats
}

/// TRUST4 `SeqSet::GetAlignStats(..., update=true)` behavior.
pub fn update_align_stats(edits: &[Edit], stats: &mut AlignStats) {
    for edit in edits {
        match edit {
            Edit::Match => stats.match_count += 1,
            Edit::Mismatch => stats.mismatch_count += 1,
            Edit::Insert | Edit::Delete => stats.indel_count += 1,
        }
    }
}

/// TRUST4 `AlignAlgo::LocatePartialSufPrefExactMatch`.
pub fn locate_partial_suf_pref_exact_match(
    a: &[u8],
    b: &[u8],
    min_len: usize,
) -> Option<PartialExactMatch> {
    let mut max = 0usize;
    let mut max_tag = 0usize;
    let mut second_max = 0usize;

    if min_len == 0 || a.len() < min_len {
        return None;
    }

    for k in 0..=a.len() - min_len {
        let mut i = k;
        let mut j = 0usize;
        while i < a.len() && j < b.len() && a[i] == b[j] {
            i += 1;
            j += 1;
        }

        if j > max {
            second_max = max;
            max = j;
            max_tag = k;
        } else if j >= second_max {
            second_max = j;
        }
    }

    if max >= min_len && max > second_max + 1 {
        Some(PartialExactMatch {
            offset: max_tag,
            match_len: max,
        })
    } else {
        None
    }
}

/// TRUST4 `AlignAlgo::LocatePartialSufSufExactMatch`.
pub fn locate_partial_suf_suf_exact_match(
    a: &[u8],
    b: &[u8],
    min_len: usize,
) -> Option<PartialExactMatch> {
    let mut max = 0usize;
    let mut max_tag = 0usize;
    let mut second_max = 0usize;

    if min_len == 0 || a.len() <= min_len {
        return None;
    }

    for k in (min_len..a.len()).rev() {
        let mut i = k as isize;
        let mut j = b.len() as isize - 1;
        while i >= 0 && j >= 0 && a[i as usize] == b[j as usize] {
            i -= 1;
            j -= 1;
        }
        let match_len = (k as isize - i) as usize;

        if match_len > max {
            second_max = max;
            max = match_len;
            max_tag = (i + 1) as usize;
        } else if match_len >= second_max {
            second_max = match_len;
        }
    }

    if max >= min_len && max > second_max + 1 {
        Some(PartialExactMatch {
            offset: max_tag,
            match_len: max,
        })
    } else {
        None
    }
}

fn trace_affine_alignment(
    target: &[u8],
    pattern: &[u8],
    m: &[i32],
    e: &[i32],
    f: &[i32],
    mut tagi: usize,
    mut tagj: usize,
    bmax: usize,
) -> Vec<Edit> {
    let mut matrix = 0u8;
    let mut edits = Vec::new();

    while tagi > 0 || tagj > 0 {
        if matrix == 0 {
            let max = e[idx(tagi, tagj, bmax)];
            let mut edit = Edit::Insert;

            if f[idx(tagi, tagj, bmax)] >= max {
                edit = Edit::Delete;
            }
            if tagi > 0 && tagj > 0 {
                let diff = if global_bases_equal(target[tagj - 1], pattern[tagi - 1]) {
                    SCORE_MATCH
                } else {
                    SCORE_MISMATCH
                };
                if m[idx(tagi - 1, tagj - 1, bmax)] + diff == m[idx(tagi, tagj, bmax)] {
                    edit = if diff == SCORE_MATCH {
                        Edit::Match
                    } else {
                        Edit::Mismatch
                    };
                }
            }

            match edit {
                Edit::Match | Edit::Mismatch => {
                    edits.push(edit);
                    tagi -= 1;
                    tagj -= 1;
                }
                Edit::Insert => matrix = 1,
                Edit::Delete => matrix = 2,
            }
        } else if matrix == 1 {
            edits.push(Edit::Insert);
            if tagi > 0 {
                if m[idx(tagi - 1, tagj, bmax)] + SCORE_GAPOPEN + SCORE_GAPEXTEND
                    == e[idx(tagi, tagj, bmax)]
                {
                    tagi -= 1;
                    matrix = 0;
                } else {
                    tagi -= 1;
                    matrix = 1;
                }
            } else {
                matrix = 2;
            }
        } else {
            edits.push(Edit::Delete);
            if tagj > 0 {
                if m[idx(tagi, tagj - 1, bmax)] + SCORE_GAPOPEN + SCORE_GAPEXTEND
                    == f[idx(tagi, tagj, bmax)]
                {
                    tagj -= 1;
                    matrix = 0;
                } else {
                    tagj -= 1;
                    matrix = 2;
                }
            } else {
                matrix = 1;
            }
        }
    }

    edits.reverse();
    edits
}

fn idx(pattern_index: usize, target_index: usize, bmax: usize) -> usize {
    pattern_index * bmax + target_index
}

fn global_bases_equal(target: u8, pattern: u8) -> bool {
    target == pattern || target == b'N' || pattern == b'N'
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn global_alignment_matches_identical_sequences() {
        let alignment = global_alignment(b"ACGT", b"ACGT");

        assert_eq!(alignment.score, 8);
        assert_eq!(alignment.edits, vec![Edit::Match; 4]);
        assert_eq!(get_align_stats(&alignment.edits).match_count, 4);
    }

    #[test]
    fn global_alignment_treats_n_as_match_like_trust4() {
        let alignment = global_alignment(b"ACGT", b"ACNT");

        assert_eq!(alignment.score, 8);
        assert_eq!(alignment.edits, vec![Edit::Match; 4]);
    }

    #[test]
    fn local_alignment_uses_trust4_local_scores() {
        let alignment = local_alignment(b"TTGGGACGTT", b"CCGGGACGAA").expect("local alignment");
        let stats = get_align_stats(&alignment.edits);

        assert_eq!(alignment.target_start, 2);
        assert_eq!(alignment.pattern_start, 2);
        assert!(alignment.score > 0);
        assert!(stats.match_count >= 6);
    }

    #[test]
    fn partial_suffix_prefix_requires_unique_best_match() {
        let result = locate_partial_suf_pref_exact_match(b"AAACCC", b"CCCGG", 3)
            .expect("unique suffix-prefix match");

        assert_eq!(result.offset, 3);
        assert_eq!(result.match_len, 3);
        assert!(locate_partial_suf_pref_exact_match(b"AAACCC", b"AAAGG", 3).is_none());
    }

    #[test]
    fn partial_suffix_suffix_requires_unique_best_match() {
        let result = locate_partial_suf_suf_exact_match(b"AAACCCGG", b"TTCCCGG", 4)
            .expect("unique suffix-suffix match");

        assert_eq!(result.offset, 3);
        assert_eq!(result.match_len, 5);
    }
}
