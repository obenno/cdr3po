//! Checked arithmetic, conversions, and reservations for runtime-owned work.

use std::collections::HashMap;
use std::hash::Hash;

use super::{Cdr3poError, Cdr3poOperation};

const RESOURCE_MAX: u64 = u64::MAX;

pub fn usize_as_u64(value: usize) -> u64 {
    value_as_u64(value)
}

pub fn matrix_len(
    left_len: usize,
    right_len: usize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<usize, Cdr3poError> {
    let rows = checked_add(left_len, 1, resource, operation)?;
    let columns = checked_add(right_len, 1, resource, operation)?;
    checked_mul(rows, columns, resource, operation)
}

pub fn checked_add(
    left: usize,
    right: usize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<usize, Cdr3poError> {
    left.checked_add(right)
        .ok_or_else(|| resource_error(resource, RESOURCE_MAX, operation))
}

pub fn checked_mul(
    left: usize,
    right: usize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<usize, Cdr3poError> {
    left.checked_mul(right)
        .ok_or_else(|| resource_error(resource, RESOURCE_MAX, operation))
}

pub fn checked_i32_add(
    left: i32,
    right: i32,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<i32, Cdr3poError> {
    left.checked_add(right)
        .ok_or_else(|| resource_error(resource, RESOURCE_MAX, operation))
}

pub fn checked_i32_mul(
    left: i32,
    right: i32,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<i32, Cdr3poError> {
    left.checked_mul(right)
        .ok_or_else(|| resource_error(resource, RESOURCE_MAX, operation))
}

pub fn checked_isize_add(
    left: isize,
    right: isize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<isize, Cdr3poError> {
    left.checked_add(right)
        .ok_or_else(|| resource_error(resource, RESOURCE_MAX, operation))
}

pub fn usize_to_i32(
    value: usize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<i32, Cdr3poError> {
    i32::try_from(value).map_err(|_| resource_error(resource, value_as_u64(value), operation))
}

pub fn usize_to_isize(
    value: usize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<isize, Cdr3poError> {
    isize::try_from(value).map_err(|_| resource_error(resource, value_as_u64(value), operation))
}

pub fn isize_to_usize(
    value: isize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<usize, Cdr3poError> {
    usize::try_from(value).map_err(|_| resource_error(resource, isize_as_u64(value), operation))
}

pub fn usize_to_i32_scaled(
    value: usize,
    scale: i32,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<i32, Cdr3poError> {
    usize_to_i32(value, resource, operation)?
        .checked_mul(scale)
        .ok_or_else(|| resource_error(resource, value_as_u64(value), operation))
}

pub fn f64_to_i32_trunc(
    value: f64,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<i32, Cdr3poError> {
    if !value.is_finite() || value < f64::from(i32::MIN) || value > f64::from(i32::MAX) {
        return Err(resource_error(resource, RESOURCE_MAX, operation));
    }

    #[allow(clippy::cast_possible_truncation)]
    Ok(value as i32)
}

pub fn f64_to_usize_trunc(
    value: f64,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<usize, Cdr3poError> {
    if !value.is_finite() || value < 0.0 || value >= usize::MAX as f64 {
        return Err(resource_error(resource, RESOURCE_MAX, operation));
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    Ok(value as usize)
}

pub fn checked_i32_add_usize_scaled(
    left: i32,
    value: usize,
    scale: i32,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<i32, Cdr3poError> {
    checked_i32_add(
        left,
        usize_to_i32_scaled(value, scale, resource, operation)?,
        resource,
        operation,
    )
}

pub fn checked_isize_sub(
    left: isize,
    right: isize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<isize, Cdr3poError> {
    left.checked_sub(right)
        .ok_or_else(|| resource_error(resource, RESOURCE_MAX, operation))
}

pub fn try_vec_filled<T: Clone>(
    length: usize,
    value: T,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<Vec<T>, Cdr3poError> {
    let mut values = Vec::new();
    values
        .try_reserve_exact(length)
        .map_err(|_| allocation_error::<T>(length, resource, operation))?;
    values.resize(length, value);
    Ok(values)
}

pub fn try_vec_with_capacity<T>(
    capacity: usize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<Vec<T>, Cdr3poError> {
    let mut values = Vec::new();
    values
        .try_reserve_exact(capacity)
        .map_err(|_| allocation_error::<T>(capacity, resource, operation))?;
    Ok(values)
}

pub fn try_vec_from_slice<T: Clone>(
    values: &[T],
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<Vec<T>, Cdr3poError> {
    let mut copy = try_vec_with_capacity(values.len(), resource, operation)?;
    copy.extend_from_slice(values);
    Ok(copy)
}

pub fn try_extend_from_slice<T: Clone>(
    values: &mut Vec<T>,
    extension: &[T],
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<(), Cdr3poError> {
    try_reserve(values, extension.len(), resource, operation)?;
    values.extend_from_slice(extension);
    Ok(())
}

pub fn try_string_from_str(
    value: &str,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<String, Cdr3poError> {
    let mut copy = String::new();
    copy.try_reserve_exact(value.len())
        .map_err(|_| allocation_error::<u8>(value.len(), resource, operation))?;
    copy.push_str(value);
    Ok(copy)
}

pub fn try_string_with_capacity(
    capacity: usize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<String, Cdr3poError> {
    let mut value = String::new();
    value
        .try_reserve_exact(capacity)
        .map_err(|_| allocation_error::<u8>(capacity, resource, operation))?;
    Ok(value)
}

pub fn try_string_push(
    value: &mut String,
    character: char,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<(), Cdr3poError> {
    value
        .try_reserve(character.len_utf8())
        .map_err(|_| allocation_error::<u8>(character.len_utf8(), resource, operation))?;
    value.push(character);
    Ok(())
}

pub fn try_string_push_str(
    value: &mut String,
    extension: &str,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<(), Cdr3poError> {
    value
        .try_reserve(extension.len())
        .map_err(|_| allocation_error::<u8>(extension.len(), resource, operation))?;
    value.push_str(extension);
    Ok(())
}

pub fn try_reserve<T>(
    values: &mut Vec<T>,
    additional: usize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<(), Cdr3poError> {
    values
        .try_reserve(additional)
        .map_err(|_| allocation_error::<T>(additional, resource, operation))
}

pub fn try_push<T>(
    values: &mut Vec<T>,
    value: T,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<(), Cdr3poError> {
    try_reserve(values, 1, resource, operation)?;
    values.push(value);
    Ok(())
}

pub fn try_hash_map_reserve<K: Eq + Hash, V>(
    values: &mut HashMap<K, V>,
    additional: usize,
    resource: &str,
    operation: Cdr3poOperation,
) -> Result<(), Cdr3poError> {
    values
        .try_reserve(additional)
        .map_err(|_| allocation_error::<(K, V)>(additional, resource, operation))
}

fn allocation_error<T>(count: usize, resource: &str, operation: Cdr3poOperation) -> Cdr3poError {
    let actual = count
        .checked_mul(std::mem::size_of::<T>().max(1))
        .map(value_as_u64)
        .unwrap_or(RESOURCE_MAX);
    resource_error(resource, actual, operation)
}

fn resource_error(resource: &str, actual: u64, operation: Cdr3poOperation) -> Cdr3poError {
    Cdr3poError::resource_limit_for_operation(resource, actual, RESOURCE_MAX, operation)
}

fn value_as_u64(value: usize) -> u64 {
    u64::try_from(value).unwrap_or(RESOURCE_MAX)
}

fn isize_as_u64(value: isize) -> u64 {
    u64::try_from(value).unwrap_or(RESOURCE_MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Cdr3poErrorCode;

    #[test]
    fn checked_resource_models_report_overflow_and_allocation_failure() {
        let matrix_error = matrix_len(
            usize::MAX,
            1,
            "alignment_matrix_cells",
            Cdr3poOperation::Annotation,
        )
        .expect_err("matrix dimensions must be checked before allocation");
        assert_eq!(matrix_error.code(), Cdr3poErrorCode::ResourceLimitExceeded);
        assert_eq!(
            serde_json::to_value(matrix_error).expect("typed error should serialize"),
            serde_json::json!({
                "schema": "cdr3po.error/1",
                "code": "RESOURCE_LIMIT_EXCEEDED",
                "operation": "annotation.annotate",
                "message": "runtime resource limit exceeded",
                "details": {
                    "policy": "runtime-limits/1",
                    "resource": "alignment_matrix_cells",
                    "actual": u64::MAX,
                    "limit": u64::MAX,
                },
            })
        );

        let conversion_error = usize_to_i32(
            i32::MAX as usize + 1,
            "alignment_score_coordinate",
            Cdr3poOperation::Annotation,
        )
        .expect_err("public-size conversion must be checked");
        assert_eq!(
            conversion_error.code(),
            Cdr3poErrorCode::ResourceLimitExceeded
        );

        let signed_conversion_error = usize_to_isize(
            isize::MAX as usize + 1,
            "alignment_coordinate",
            Cdr3poOperation::Annotation,
        )
        .expect_err("public-size signed conversion must be checked");
        assert_eq!(
            signed_conversion_error.code(),
            Cdr3poErrorCode::ResourceLimitExceeded
        );

        let negative_conversion_error =
            isize_to_usize(-1, "alignment_coordinate", Cdr3poOperation::Annotation)
                .expect_err("negative signed coordinates must not wrap to usize");
        assert_eq!(
            negative_conversion_error.code(),
            Cdr3poErrorCode::ResourceLimitExceeded
        );

        let signed_add_error = checked_isize_add(
            isize::MAX,
            1,
            "alignment_coordinate",
            Cdr3poOperation::Annotation,
        )
        .expect_err("signed public-size arithmetic must be checked");
        assert_eq!(
            signed_add_error.code(),
            Cdr3poErrorCode::ResourceLimitExceeded
        );

        let score_multiply_error =
            checked_i32_mul(i32::MAX, 2, "alignment_score", Cdr3poOperation::Annotation)
                .expect_err("score arithmetic must be checked");
        assert_eq!(
            score_multiply_error.code(),
            Cdr3poErrorCode::ResourceLimitExceeded
        );

        let product_error = checked_mul(
            usize::MAX,
            2,
            "overlap_hit_length",
            Cdr3poOperation::Annotation,
        )
        .expect_err("public-size products must be checked");
        assert_eq!(product_error.code(), Cdr3poErrorCode::ResourceLimitExceeded);

        let scaled_conversion_error = usize_to_i32_scaled(
            i32::MAX as usize,
            2,
            "alignment_match_score",
            Cdr3poOperation::Annotation,
        )
        .expect_err("scaled public-size conversion must be checked");
        assert_eq!(
            scaled_conversion_error.code(),
            Cdr3poErrorCode::ResourceLimitExceeded
        );

        let float_conversion_error = f64_to_i32_trunc(
            f64::INFINITY,
            "alignment_score",
            Cdr3poOperation::Annotation,
        )
        .expect_err("non-finite score conversion must be checked");
        assert_eq!(
            float_conversion_error.code(),
            Cdr3poErrorCode::ResourceLimitExceeded
        );

        let unsigned_float_conversion_error =
            f64_to_usize_trunc(-1.0, "overlap_gap_limit", Cdr3poOperation::Annotation)
                .expect_err("negative size conversion must be checked");
        assert_eq!(
            unsigned_float_conversion_error.code(),
            Cdr3poErrorCode::ResourceLimitExceeded
        );

        let allocation_error = try_vec_filled::<u8>(
            usize::MAX,
            0,
            "alignment_matrix_bytes",
            Cdr3poOperation::Annotation,
        )
        .expect_err("fallible reservation must return a typed resource error");
        assert_eq!(
            allocation_error.code(),
            Cdr3poErrorCode::ResourceLimitExceeded
        );
    }
}
