//! Rust port of TRUST4 `AlignAlgo.hpp` functions used by annotation.

use crate::runtime::checked;
use crate::{Cdr3poError, Cdr3poOperation};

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
pub fn global_alignment(target: &[u8], pattern: &[u8]) -> Result<Alignment, Cdr3poError> {
    let lent = target.len();
    let lenp = pattern.len();

    if lent == 0 || lenp == 0 {
        return Ok(Alignment {
            score: 0,
            edits: Vec::new(),
        });
    }

    if lent == 1 && lenp == 1 {
        if global_bases_equal(target[0], pattern[0]) {
            return Ok(Alignment {
                score: SCORE_MATCH,
                edits: checked::try_vec_filled(
                    1,
                    Edit::Match,
                    "alignment_trace_bytes",
                    Cdr3poOperation::Annotation,
                )?,
            });
        }

        return Ok(Alignment {
            score: SCORE_MISMATCH,
            edits: checked::try_vec_filled(
                1,
                Edit::Mismatch,
                "alignment_trace_bytes",
                Cdr3poOperation::Annotation,
            )?,
        });
    }

    let mut left_band = 5usize;
    let mut right_band = 5usize;
    if lent > lenp {
        right_band = checked::checked_add(
            right_band,
            lent - lenp,
            "alignment_band_width",
            Cdr3poOperation::Annotation,
        )?;
    } else if lent < lenp {
        left_band = checked::checked_add(
            left_band,
            lenp - lent,
            "alignment_band_width",
            Cdr3poOperation::Annotation,
        )?;
    }

    let lenp_score = checked::usize_to_i32(
        lenp,
        "alignment_score_coordinate",
        Cdr3poOperation::Annotation,
    )?;
    let neg_inf = checked_global_alignment_neg_inf(lent, lenp)?;
    let bmax = checked::checked_add(
        lent,
        1,
        "alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let matrix_len = checked::matrix_len(
        lenp,
        lent,
        "alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let trace_len = matrix_len.div_ceil(2);
    let mut trace = checked::try_vec_filled(
        trace_len,
        0x11u8,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut m_prev = checked::try_vec_filled(
        bmax,
        neg_inf,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut e_prev = checked::try_vec_filled(
        bmax,
        neg_inf,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut m_curr = checked::try_vec_filled(
        bmax,
        neg_inf,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut e_curr = checked::try_vec_filled(
        bmax,
        neg_inf,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut f_curr = checked::try_vec_filled(
        bmax,
        neg_inf,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;

    m_prev[0] = 0;
    e_prev[0] = 0;
    f_curr[0] = 0;

    // The upstream C++ uses the loop variable left by the previous loop for
    // e[0 + j]. Preserve that value even though this cell is effectively a
    // boundary sentinel for the affine matrix.
    let source_i_after_lenp_loop = checked::checked_i32_add(
        lenp_score,
        1,
        "alignment_score",
        Cdr3poOperation::Annotation,
    )?;
    for j in 1..=lent {
        let j_score =
            checked::usize_to_i32(j, "alignment_score_coordinate", Cdr3poOperation::Annotation)?;
        let f_val = checked_score_mul_add(SCORE_GAPOPEN, j_score, SCORE_GAPEXTEND)?;
        let e_val = checked_score_mul_add(SCORE_GAPOPEN, source_i_after_lenp_loop, SCORE_GAPOPEN)?;
        let m_val = checked_score_mul_add(SCORE_GAPOPEN, j_score, SCORE_GAPOPEN)?;
        f_curr[j] = f_val;
        e_prev[j] = e_val;
        m_prev[j] = m_val;
        let mut bits = if f_val >= e_val {
            TRACE_DELETE
        } else {
            TRACE_INSERT
        };
        if m_prev[j - 1] + SCORE_GAPOPEN + SCORE_GAPEXTEND == f_val {
            bits |= TRACE_F_TO_M;
        }
        set_trace_nibble(&mut trace, idx(0, j, bmax), bits);
    }

    for i in 1..=lenp {
        let i_score =
            checked::usize_to_i32(i, "alignment_score_coordinate", Cdr3poOperation::Annotation)?;
        let e0 = checked_score_mul_add(SCORE_GAPOPEN, i_score, SCORE_GAPEXTEND)?;
        let f0 = checked_score_mul_add(SCORE_GAPOPEN, i_score, SCORE_GAPOPEN)?;
        let m0 = checked_score_mul_add(SCORE_GAPOPEN, i_score, SCORE_GAPOPEN)?;
        e_curr[0] = e0;
        f_curr[0] = f0;
        m_curr[0] = m0;
        let mut col0_bits = if f0 >= e0 { TRACE_DELETE } else { TRACE_INSERT };
        if m_prev[0] + SCORE_GAPOPEN + SCORE_GAPEXTEND == e0 {
            col0_bits |= TRACE_E_TO_M;
        }
        set_trace_nibble(&mut trace, idx(i, 0, bmax), col0_bits);

        let start = if i <= left_band { 1 } else { i - left_band };
        let end = i.saturating_add(right_band).min(lent);

        if start > 1 {
            let j = start - 1;
            e_curr[j] = neg_inf;
            f_curr[j] = neg_inf;
            m_curr[j] = neg_inf;
        }
        if end < lent {
            let j = end + 1;
            e_curr[j] = neg_inf;
            f_curr[j] = neg_inf;
            m_curr[j] = neg_inf;
        }

        for j in start..=end {
            let e_val =
                (e_prev[j] + SCORE_GAPEXTEND).max(m_prev[j] + SCORE_GAPOPEN + SCORE_GAPEXTEND);
            let f_val = (f_curr[j - 1] + SCORE_GAPEXTEND)
                .max(m_curr[j - 1] + SCORE_GAPOPEN + SCORE_GAPEXTEND);
            let bases_equal = global_bases_equal(target[j - 1], pattern[i - 1]);
            let diff = if bases_equal {
                SCORE_MATCH
            } else {
                SCORE_MISMATCH
            };
            let diagonal = m_prev[j - 1] + diff;
            let m_val = diagonal.max(e_val).max(f_val);
            e_curr[j] = e_val;
            f_curr[j] = f_val;
            m_curr[j] = m_val;

            let mut bits = if diagonal == m_val {
                if bases_equal {
                    TRACE_MATCH
                } else {
                    TRACE_MISMATCH
                }
            } else if f_val >= e_val {
                TRACE_DELETE
            } else {
                TRACE_INSERT
            };
            if m_prev[j] + SCORE_GAPOPEN + SCORE_GAPEXTEND == e_val {
                bits |= TRACE_E_TO_M;
            }
            if m_curr[j - 1] + SCORE_GAPOPEN + SCORE_GAPEXTEND == f_val {
                bits |= TRACE_F_TO_M;
            }
            set_trace_nibble(&mut trace, idx(i, j, bmax), bits);
        }

        std::mem::swap(&mut m_prev, &mut m_curr);
        std::mem::swap(&mut e_prev, &mut e_curr);
    }

    let score = m_prev[lent];
    let edits = trace_compact_affine_alignment(&trace, lenp, lent, bmax)?;

    Ok(Alignment { score, edits })
}

fn checked_global_alignment_neg_inf(lent: usize, lenp: usize) -> Result<i32, Cdr3poError> {
    let lent_score = checked::usize_to_i32(
        lent,
        "alignment_score_coordinate",
        Cdr3poOperation::Annotation,
    )?;
    let lenp_score = checked::usize_to_i32(
        lenp,
        "alignment_score_coordinate",
        Cdr3poOperation::Annotation,
    )?;
    let neg_inf = lent_score
        .checked_add(1)
        .and_then(|left| {
            lenp_score
                .checked_add(1)
                .and_then(|right| left.checked_mul(right))
        })
        .and_then(|cells| cells.checked_mul(SCORE_GAPOPEN))
        .ok_or_else(|| {
            Cdr3poError::resource_limit_for_operation(
                "alignment_score",
                u64::MAX,
                u64::MAX,
                Cdr3poOperation::Annotation,
            )
        })?;
    neg_inf
        .checked_add(SCORE_GAPOPEN + SCORE_GAPEXTEND)
        .ok_or_else(|| {
            Cdr3poError::resource_limit_for_operation(
                "alignment_score",
                u64::MAX,
                u64::MAX,
                Cdr3poOperation::Annotation,
            )
        })?;
    Ok(neg_inf)
}

/// TRUST4 `AlignAlgo::GlobalAlignment_OneEnd`.
pub fn global_alignment_one_end(
    target: &[u8],
    pattern: &[u8],
    threshold: i32,
    score_threshold_factor: f64,
) -> Result<Alignment, Cdr3poError> {
    let lent = target.len();
    let lenp = pattern.len();

    if lent == 0 || lenp == 0 {
        return Ok(Alignment {
            score: 0,
            edits: Vec::new(),
        });
    }

    let bmax = checked::checked_add(
        lent,
        1,
        "alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let matrix_len = checked::matrix_len(
        lenp,
        lent,
        "alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let trace_len = matrix_len.div_ceil(2);
    let mut trace = checked::try_vec_filled(
        trace_len,
        0u8,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut m_prev = checked::try_vec_filled(
        bmax,
        0i32,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut e_prev = checked::try_vec_filled(
        bmax,
        0i32,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut m_curr = checked::try_vec_filled(
        bmax,
        0i32,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut e_curr = checked::try_vec_filled(
        bmax,
        0i32,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut f_curr = checked::try_vec_filled(
        bmax,
        0i32,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;

    let source_i_after_lenp_loop = checked::usize_to_i32(
        lenp,
        "alignment_score_coordinate",
        Cdr3poOperation::Annotation,
    )?
    .checked_add(1)
    .ok_or_else(|| {
        Cdr3poError::resource_limit_for_operation(
            "alignment_score_coordinate",
            u64::MAX,
            u64::MAX,
            Cdr3poOperation::Annotation,
        )
    })?;

    let mut max_score = threshold;
    let mut best_score = 0i32;
    let mut tagi = 0usize;
    let mut tagj = 0usize;

    let mut consider_cell = |i: usize, j: usize, m_val: i32| -> Result<(), Cdr3poError> {
        let score_coordinate = checked::checked_add(
            i,
            j,
            "alignment_score_coordinate",
            Cdr3poOperation::Annotation,
        )?;
        let score_threshold = checked::f64_to_i32_trunc(
            score_coordinate as f64
                * 0.5
                * (0.8 * SCORE_MATCH as f64 + 0.2 * SCORE_MISMATCH as f64)
                * score_threshold_factor,
            "alignment_score",
            Cdr3poOperation::Annotation,
        )?;
        if m_val >= score_threshold && m_val > max_score {
            max_score = m_val;
            best_score = m_val;
            tagi = i;
            tagj = j;
        }
        Ok(())
    };

    consider_cell(0, 0, 0)?;

    for j in 1..=lent {
        let j_score =
            checked::usize_to_i32(j, "alignment_score_coordinate", Cdr3poOperation::Annotation)?;
        let f_val = checked_score_mul_add(SCORE_GAPOPEN, j_score, SCORE_GAPEXTEND)?;
        let e_val = checked_score_mul_add(SCORE_GAPOPEN, source_i_after_lenp_loop, SCORE_GAPOPEN)?;
        let m_val = checked_score_mul_add(SCORE_GAPOPEN, j_score, SCORE_GAPOPEN)?;
        f_curr[j] = f_val;
        e_prev[j] = e_val;
        m_prev[j] = m_val;

        let mut bits = if f_val >= e_val {
            TRACE_DELETE
        } else {
            TRACE_INSERT
        };
        if m_prev[j - 1] + SCORE_GAPOPEN + SCORE_GAPEXTEND == f_val {
            bits |= TRACE_F_TO_M;
        }
        set_trace_nibble(&mut trace, idx(0, j, bmax), bits);
        consider_cell(0, j, m_val)?;
    }

    for i in 1..=lenp {
        let i_score =
            checked::usize_to_i32(i, "alignment_score_coordinate", Cdr3poOperation::Annotation)?;
        let e0 = checked_score_mul_add(SCORE_GAPOPEN, i_score, SCORE_GAPEXTEND)?;
        let f0 = checked_score_mul_add(SCORE_GAPOPEN, i_score, SCORE_GAPOPEN)?;
        let m0 = checked_score_mul_add(SCORE_GAPOPEN, i_score, SCORE_GAPOPEN)?;
        e_curr[0] = e0;
        f_curr[0] = f0;
        m_curr[0] = m0;

        let mut col0_bits = if f0 >= e0 { TRACE_DELETE } else { TRACE_INSERT };
        if m_prev[0] + SCORE_GAPOPEN + SCORE_GAPEXTEND == e0 {
            col0_bits |= TRACE_E_TO_M;
        }
        set_trace_nibble(&mut trace, idx(i, 0, bmax), col0_bits);
        consider_cell(i, 0, m0)?;

        for j in 1..=lent {
            let e_val =
                (e_prev[j] + SCORE_GAPEXTEND).max(m_prev[j] + SCORE_GAPOPEN + SCORE_GAPEXTEND);
            let f_val = (f_curr[j - 1] + SCORE_GAPEXTEND)
                .max(m_curr[j - 1] + SCORE_GAPOPEN + SCORE_GAPEXTEND);
            let bases_equal = global_bases_equal(target[j - 1], pattern[i - 1]);
            let diff = if bases_equal {
                SCORE_MATCH
            } else {
                SCORE_MISMATCH
            };
            let diagonal = m_prev[j - 1] + diff;
            let m_val = diagonal.max(e_val).max(f_val);
            e_curr[j] = e_val;
            f_curr[j] = f_val;
            m_curr[j] = m_val;

            let mut bits = if diagonal == m_val {
                if bases_equal {
                    TRACE_MATCH
                } else {
                    TRACE_MISMATCH
                }
            } else if f_val >= e_val {
                TRACE_DELETE
            } else {
                TRACE_INSERT
            };
            if m_prev[j] + SCORE_GAPOPEN + SCORE_GAPEXTEND == e_val {
                bits |= TRACE_E_TO_M;
            }
            if m_curr[j - 1] + SCORE_GAPOPEN + SCORE_GAPEXTEND == f_val {
                bits |= TRACE_F_TO_M;
            }
            set_trace_nibble(&mut trace, idx(i, j, bmax), bits);
            consider_cell(i, j, m_val)?;
        }

        std::mem::swap(&mut m_prev, &mut m_curr);
        std::mem::swap(&mut e_prev, &mut e_curr);
    }

    let edits = trace_compact_affine_alignment(&trace, tagi, tagj, bmax)?;

    Ok(Alignment {
        score: best_score,
        edits,
    })
}

/// TRUST4 `AlignAlgo::LocalAlignment`.
pub fn local_alignment(
    target: &[u8],
    pattern: &[u8],
) -> Result<Option<LocalAlignment>, Cdr3poError> {
    let lent = target.len();
    let lenp = pattern.len();
    let bmax = checked::checked_add(
        lent,
        1,
        "alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let matrix_len = checked::matrix_len(
        lenp,
        lent,
        "alignment_matrix_cells",
        Cdr3poOperation::Annotation,
    )?;
    let mut m = checked::try_vec_filled(
        matrix_len,
        0,
        "alignment_matrix_bytes",
        Cdr3poOperation::Annotation,
    )?;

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
        return Ok(None);
    }

    let mut edits = checked::try_vec_with_capacity(
        lenp.min(lent),
        "alignment_trace_bytes",
        Cdr3poOperation::Annotation,
    )?;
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

        checked::try_push(
            &mut edits,
            edit,
            "alignment_trace_bytes",
            Cdr3poOperation::Annotation,
        )?;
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

    Ok(Some(LocalAlignment {
        score: max_score,
        target_start,
        pattern_start,
        edits,
    }))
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
        let mut a_cursor = Some(k);
        let mut b_cursor = b.len().checked_sub(1);
        while let (Some(i), Some(j)) = (a_cursor, b_cursor) {
            if a[i] != b[j] {
                break;
            }
            a_cursor = i.checked_sub(1);
            b_cursor = j.checked_sub(1);
        }
        let match_len = a_cursor.map_or(k + 1, |i| k - i);

        if match_len > max {
            second_max = max;
            max = match_len;
            max_tag = a_cursor.map_or(0, |i| i + 1);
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

const TRACE_INSERT: u8 = 0b00;
const TRACE_DELETE: u8 = 0b01;
const TRACE_MATCH: u8 = 0b10;
const TRACE_MISMATCH: u8 = 0b11;
const TRACE_M_MASK: u8 = 0b11;
const TRACE_E_TO_M: u8 = 0b0100;
const TRACE_F_TO_M: u8 = 0b1000;

#[inline]
fn set_trace_nibble(trace: &mut [u8], cell: usize, bits: u8) {
    let byte_idx = cell >> 1;
    if (cell & 1) == 0 {
        trace[byte_idx] = (trace[byte_idx] & 0xf0) | (bits & 0x0f);
    } else {
        trace[byte_idx] = (trace[byte_idx] & 0x0f) | ((bits & 0x0f) << 4);
    }
}

#[inline]
fn get_trace_nibble(trace: &[u8], cell: usize) -> u8 {
    let byte = trace[cell >> 1];
    if (cell & 1) == 0 {
        byte & 0x0f
    } else {
        byte >> 4
    }
}

fn trace_compact_affine_alignment(
    trace: &[u8],
    mut tagi: usize,
    mut tagj: usize,
    bmax: usize,
) -> Result<Vec<Edit>, Cdr3poError> {
    let mut matrix = 0u8;
    let trace_capacity = checked::checked_add(
        tagi,
        tagj,
        "alignment_trace_bytes",
        Cdr3poOperation::Annotation,
    )?;
    let mut edits = checked::try_vec_with_capacity(
        trace_capacity,
        "alignment_trace_bytes",
        Cdr3poOperation::Annotation,
    )?;

    while tagi > 0 || tagj > 0 {
        let bits = get_trace_nibble(trace, idx(tagi, tagj, bmax));
        if matrix == 0 {
            match bits & TRACE_M_MASK {
                TRACE_MATCH => {
                    checked::try_push(
                        &mut edits,
                        Edit::Match,
                        "alignment_trace_bytes",
                        Cdr3poOperation::Annotation,
                    )?;
                    tagi -= 1;
                    tagj -= 1;
                }
                TRACE_MISMATCH => {
                    checked::try_push(
                        &mut edits,
                        Edit::Mismatch,
                        "alignment_trace_bytes",
                        Cdr3poOperation::Annotation,
                    )?;
                    tagi -= 1;
                    tagj -= 1;
                }
                TRACE_INSERT => matrix = 1,
                _ => matrix = 2,
            }
        } else if matrix == 1 {
            if tagi > 0 {
                checked::try_push(
                    &mut edits,
                    Edit::Insert,
                    "alignment_trace_bytes",
                    Cdr3poOperation::Annotation,
                )?;
                matrix = if (bits & TRACE_E_TO_M) != 0 { 0 } else { 1 };
                tagi -= 1;
            } else {
                matrix = 2;
            }
        } else if tagj > 0 {
            checked::try_push(
                &mut edits,
                Edit::Delete,
                "alignment_trace_bytes",
                Cdr3poOperation::Annotation,
            )?;
            matrix = if (bits & TRACE_F_TO_M) != 0 { 0 } else { 2 };
            tagj -= 1;
        } else {
            matrix = 1;
        }
    }

    edits.reverse();
    Ok(edits)
}

fn idx(pattern_index: usize, target_index: usize, bmax: usize) -> usize {
    pattern_index * bmax + target_index
}

fn checked_score_mul_add(base: i32, value: i32, scale: i32) -> Result<i32, Cdr3poError> {
    checked::checked_i32_add(
        base,
        checked::checked_i32_mul(value, scale, "alignment_score", Cdr3poOperation::Annotation)?,
        "alignment_score",
        Cdr3poOperation::Annotation,
    )
}

fn global_bases_equal(target: u8, pattern: u8) -> bool {
    target == pattern || target == b'N' || pattern == b'N'
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn global_alignment_matches_identical_sequences() {
        let alignment = global_alignment(b"ACGT", b"ACGT").expect("alignment");

        assert_eq!(alignment.score, 8);
        assert_eq!(alignment.edits, vec![Edit::Match; 4]);
        assert_eq!(get_align_stats(&alignment.edits).match_count, 4);
    }

    #[test]
    fn global_alignment_treats_n_as_match_like_trust4() {
        let alignment = global_alignment(b"ACGT", b"ACNT").expect("alignment");

        assert_eq!(alignment.score, 8);
        assert_eq!(alignment.edits, vec![Edit::Match; 4]);
    }

    #[test]
    fn global_alignment_does_not_treat_other_iupac_symbols_as_wildcards() {
        for ambiguity in b"RYSWKMBDHV" {
            let alignment = global_alignment(b"A", &[*ambiguity]).expect("alignment");

            assert_eq!(
                alignment.score, SCORE_MISMATCH,
                "symbol {}",
                *ambiguity as char
            );
            assert_eq!(alignment.edits, vec![Edit::Mismatch]);
        }
    }

    #[test]
    fn local_alignment_uses_trust4_local_scores() {
        let alignment = local_alignment(b"TTGGGACGTT", b"CCGGGACGAA")
            .expect("alignment resource checks")
            .expect("local alignment");
        let stats = get_align_stats(&alignment.edits);

        assert_eq!(alignment.target_start, 2);
        assert_eq!(alignment.pattern_start, 2);
        assert!(alignment.score > 0);
        assert!(stats.match_count >= 6);
    }

    #[test]
    fn local_alignment_requires_exact_ambiguity_bytes() {
        for ambiguity in b"RYSWKMBDHV" {
            let exact = local_alignment(&[*ambiguity], &[*ambiguity])
                .expect("alignment resource checks")
                .expect("exact ambiguity should align");
            assert_eq!(
                exact.score, SCORE_MATCH_LOCAL,
                "symbol {}",
                *ambiguity as char
            );
            assert_eq!(exact.edits, vec![Edit::Match]);

            assert!(
                local_alignment(b"A", &[*ambiguity])
                    .expect("alignment resource checks")
                    .is_none(),
                "symbol {}",
                *ambiguity as char
            );
        }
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

    #[test]
    fn global_alignment_does_not_emit_phantom_insert_when_target_far_exceeds_pattern() {
        let target = b"CCCCCCCCC";
        let pattern = b"A";
        let alignment = global_alignment(target, pattern).expect("alignment");

        let pattern_consumed = alignment
            .edits
            .iter()
            .filter(|edit| !matches!(edit, Edit::Delete))
            .count();
        let target_consumed = alignment
            .edits
            .iter()
            .filter(|edit| !matches!(edit, Edit::Insert))
            .count();
        assert_eq!(pattern_consumed, pattern.len());
        assert_eq!(target_consumed, target.len());
    }

    #[test]
    fn global_alignment_rejects_neg_inf_without_gap_penalty_headroom() {
        // (32767 + 1) * (16383 + 1) = 536_870_912, so neg_inf == i32::MIN and
        // adding SCORE_GAPOPEN + SCORE_GAPEXTEND (-5) would underflow i32.
        let target = vec![b'A'; 32_767];
        let pattern = vec![b'A'; 16_383];
        let error = global_alignment(&target, &pattern)
            .expect_err("neg_inf == i32::MIN must fail with alignment_score resource error");
        assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(error.operation(), Cdr3poOperation::Annotation);
        assert_eq!(
            serde_json::to_value(error).expect("typed error should serialize")["details"]
                ["resource"],
            "alignment_score"
        );

        assert!(checked_global_alignment_neg_inf(536_870_910, 0).is_err());
        assert_eq!(
            checked_global_alignment_neg_inf(536_870_909, 0)
                .expect("one step below boundary has headroom"),
            -2_147_483_640
        );
    }

    #[test]
    fn global_alignment_1x1_fast_path_reports_typed_allocation_failure() {
        for (target, pattern) in [(b"A".as_slice(), b"A".as_slice()), (b"A", b"C")] {
            let error = {
                let _failure = checked::inject_allocation_failure("alignment_trace_bytes", 1);
                global_alignment(target, pattern)
                    .expect_err("1x1 global_alignment trace allocation failure must be typed")
            };
            assert_eq!(error.code(), crate::Cdr3poErrorCode::ResourceLimitExceeded);
            assert_eq!(error.operation(), Cdr3poOperation::Annotation);
            assert_eq!(
                serde_json::to_value(error).expect("typed error should serialize")["details"]
                    ["resource"],
                "alignment_trace_bytes"
            );
        }
    }

    fn reference_trace_affine(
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
                if tagi > 0 {
                    edits.push(Edit::Insert);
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
            } else if tagj > 0 {
                edits.push(Edit::Delete);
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
        edits.reverse();
        edits
    }

    fn reference_global_alignment(target: &[u8], pattern: &[u8]) -> Alignment {
        let lent = target.len();
        let lenp = pattern.len();
        if lent == 0 || lenp == 0 {
            return Alignment {
                score: 0,
                edits: Vec::new(),
            };
        }
        if lent == 1 && lenp == 1 {
            return if global_bases_equal(target[0], pattern[0]) {
                Alignment {
                    score: SCORE_MATCH,
                    edits: vec![Edit::Match],
                }
            } else {
                Alignment {
                    score: SCORE_MISMATCH,
                    edits: vec![Edit::Mismatch],
                }
            };
        }
        let mut left_band = 5usize;
        let mut right_band = 5usize;
        if lent > lenp {
            right_band += lent - lenp;
        } else if lent < lenp {
            left_band += lenp - lent;
        }
        let neg_inf = ((lent + 1) * (lenp + 1)) as i32 * SCORE_GAPOPEN;
        let bmax = lent + 1;
        let mut m = vec![neg_inf; (lenp + 1) * bmax];
        let mut e = vec![neg_inf; (lenp + 1) * bmax];
        let mut f = vec![neg_inf; (lenp + 1) * bmax];
        m[0] = 0;
        e[0] = 0;
        f[0] = 0;
        for i in 1..=lenp {
            e[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPEXTEND;
            f[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPOPEN;
            m[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPOPEN;
        }
        let source_i = lenp as i32 + 1;
        for j in 1..=lent {
            f[idx(0, j, bmax)] = SCORE_GAPOPEN + j as i32 * SCORE_GAPEXTEND;
            e[idx(0, j, bmax)] = SCORE_GAPOPEN + source_i * SCORE_GAPOPEN;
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
                let diag = m[idx(i - 1, j - 1, bmax)]
                    + if global_bases_equal(target[j - 1], pattern[i - 1]) {
                        SCORE_MATCH
                    } else {
                        SCORE_MISMATCH
                    };
                m[idx(i, j, bmax)] = diag.max(e[idx(i, j, bmax)]).max(f[idx(i, j, bmax)]);
            }
        }
        Alignment {
            score: m[idx(lenp, lent, bmax)],
            edits: reference_trace_affine(target, pattern, &m, &e, &f, lenp, lent, bmax),
        }
    }

    fn reference_global_alignment_one_end(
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
        let mut m = vec![0i32; (lenp + 1) * bmax];
        let mut e = vec![0i32; (lenp + 1) * bmax];
        let mut f = vec![0i32; (lenp + 1) * bmax];
        for i in 1..=lenp {
            e[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPEXTEND;
            f[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPOPEN;
            m[idx(i, 0, bmax)] = SCORE_GAPOPEN + i as i32 * SCORE_GAPOPEN;
        }
        let source_i = lenp as i32 + 1;
        for j in 1..=lent {
            f[idx(0, j, bmax)] = SCORE_GAPOPEN + j as i32 * SCORE_GAPEXTEND;
            e[idx(0, j, bmax)] = SCORE_GAPOPEN + source_i * SCORE_GAPOPEN;
            m[idx(0, j, bmax)] = SCORE_GAPOPEN + j as i32 * SCORE_GAPOPEN;
        }
        for i in 1..=lenp {
            for j in 1..=lent {
                e[idx(i, j, bmax)] = (e[idx(i - 1, j, bmax)] + SCORE_GAPEXTEND)
                    .max(m[idx(i - 1, j, bmax)] + SCORE_GAPOPEN + SCORE_GAPEXTEND);
                f[idx(i, j, bmax)] = (f[idx(i, j - 1, bmax)] + SCORE_GAPEXTEND)
                    .max(m[idx(i, j - 1, bmax)] + SCORE_GAPOPEN + SCORE_GAPEXTEND);
                let diag = m[idx(i - 1, j - 1, bmax)]
                    + if global_bases_equal(target[j - 1], pattern[i - 1]) {
                        SCORE_MATCH
                    } else {
                        SCORE_MISMATCH
                    };
                m[idx(i, j, bmax)] = diag.max(e[idx(i, j, bmax)]).max(f[idx(i, j, bmax)]);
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
        Alignment {
            score: m[idx(tagi, tagj, bmax)],
            edits: reference_trace_affine(target, pattern, &m, &e, &f, tagi, tagj, bmax),
        }
    }

    #[test]
    fn compact_global_alignments_match_three_matrix_reference_exactly() {
        let alphabet = b"ACGTNR";
        let mut state: u64 = 0x5eed_1234_9abc_def0;
        let mut next_u64 = || {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            state
        };

        let edge_cases: &[(&[u8], &[u8])] = &[
            (b"", b""),
            (b"A", b""),
            (b"", b"A"),
            (b"A", b"A"),
            (b"A", b"C"),
            (b"A", b"N"),
            (b"AAAAAAAA", b"AAA"),
            (b"AAA", b"AAAAAAAA"),
            (b"CCCCCCCCCC", b"A"),
            (b"A", b"CCCCCCCCCC"),
            (b"ACGTACGTACGT", b"TTTTTTTTTTTT"),
            (b"ACGTNNNNACGT", b"ACGTTTTTACGT"),
        ];
        for &(target, pattern) in edge_cases {
            assert_eq!(
                global_alignment(target, pattern).expect("global"),
                reference_global_alignment(target, pattern),
            );
            for (threshold, factor) in [(0, 1.0), (0, 0.25), (-10, 1.0), (5, 0.25)] {
                assert_eq!(
                    global_alignment_one_end(target, pattern, threshold, factor).expect("one_end"),
                    reference_global_alignment_one_end(target, pattern, threshold, factor),
                );
            }
        }

        for case in 0..300 {
            let lent = (next_u64() % 45) as usize;
            let lenp = (next_u64() % 45) as usize;
            let mut target = Vec::with_capacity(lent);
            let mut pattern = Vec::with_capacity(lenp);
            for _ in 0..lent {
                target.push(alphabet[(next_u64() as usize) % alphabet.len()]);
            }
            for _ in 0..lenp {
                pattern.push(alphabet[(next_u64() as usize) % alphabet.len()]);
            }
            assert_eq!(
                global_alignment(&target, &pattern).expect("global"),
                reference_global_alignment(&target, &pattern),
                "global mismatch on case {case}"
            );
            for (threshold, factor) in [(0, 1.0), (0, 0.25), (-5, 0.25)] {
                assert_eq!(
                    global_alignment_one_end(&target, &pattern, threshold, factor)
                        .expect("one_end"),
                    reference_global_alignment_one_end(&target, &pattern, threshold, factor),
                    "one_end mismatch on case {case} threshold={threshold} factor={factor}"
                );
            }
        }
    }
}
