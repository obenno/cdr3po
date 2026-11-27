export const queryPreparationSuccessCases = Object.freeze([
  Object.freeze({ id: 'canonical-uppercase', raw: 'ACGT', prepared: 'ACGT' }),
  Object.freeze({ id: 'canonical-lowercase', raw: 'acgt', prepared: 'ACGT' }),
  Object.freeze({ id: 'ambiguity-uppercase', raw: 'RYSWKMBDHVN', prepared: 'RYSWKMBDHVN' }),
  Object.freeze({ id: 'ambiguity-lowercase', raw: 'ryswkmbdhvn', prepared: 'RYSWKMBDHVN' }),
  Object.freeze({
    id: 'all-supported-mixed',
    raw: 'aCgTrYsWkMbDhVn',
    prepared: 'ACGTRYSWKMBDHVN',
  }),
  Object.freeze({ id: 'unsupported-ascii', raw: '5-.?', prepared: 'NNNN' }),
  Object.freeze({ id: 'unsupported-non-ascii', raw: 'é🧬', prepared: 'NN' }),
  Object.freeze({
    id: 'ecmascript-whitespace',
    raw: '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeffA',
    prepared: 'A',
  }),
  Object.freeze({ id: 'non-ecmascript-separator', raw: 'A\u0085C', prepared: 'ANC' }),
]);

export const ambiguityCodes = Object.freeze([...'RYSWKMBDHVN']);

export const expandedQueryPreparationSuccessCases = Object.freeze([
  ...queryPreparationSuccessCases,
  ...ambiguityCodes.flatMap((code) => [
    Object.freeze({ id: `ambiguity-uppercase-${code}`, raw: code, prepared: code }),
    Object.freeze({
      id: `ambiguity-lowercase-${code.toLowerCase()}`,
      raw: code.toLowerCase(),
      prepared: code,
    }),
  ]),
]);

export const emptyAfterQueryPreparation =
  '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

export function queryLimitCases({ queryBytes, queryTransportBytes }) {
  return Object.freeze([
    Object.freeze({
      id: 'prepared-query-at-limit',
      raw: 'A'.repeat(queryBytes),
      expected: Object.freeze({ kind: 'success', prepared: 'A'.repeat(queryBytes) }),
    }),
    Object.freeze({
      id: 'prepared-query-over-limit',
      raw: 'A'.repeat(queryBytes + 1),
      expected: Object.freeze({
        kind: 'error',
        resource: 'query_bytes',
        actual: queryBytes + 1,
        limit: queryBytes,
      }),
    }),
    Object.freeze({
      id: 'raw-query-at-limit',
      raw: `${' '.repeat(queryTransportBytes - 1)}A`,
      expected: Object.freeze({ kind: 'success', prepared: 'A' }),
    }),
    Object.freeze({
      id: 'raw-query-over-limit',
      raw: `${' '.repeat(queryTransportBytes)}A`,
      expected: Object.freeze({
        kind: 'error',
        resource: 'query_transport_bytes',
        actual: queryTransportBytes + 1,
        limit: queryTransportBytes,
      }),
    }),
  ]);
}
