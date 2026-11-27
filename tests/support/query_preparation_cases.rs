#[derive(Clone, Copy, Debug)]
pub struct QueryPreparationSuccessCase {
    pub id: &'static str,
    pub raw: &'static str,
    pub prepared: &'static str,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QueryLimitExpectation {
    Success,
    ResourceLimitExceeded {
        resource: &'static str,
        actual: usize,
        limit: usize,
    },
}

#[derive(Clone, Debug)]
pub struct QueryLimitCase {
    pub id: &'static str,
    pub raw: String,
    pub expectation: QueryLimitExpectation,
}

const AMBIGUITY_CASES: &[QueryPreparationSuccessCase] = &[
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-R",
        raw: "R",
        prepared: "R",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-r",
        raw: "r",
        prepared: "R",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-Y",
        raw: "Y",
        prepared: "Y",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-y",
        raw: "y",
        prepared: "Y",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-S",
        raw: "S",
        prepared: "S",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-s",
        raw: "s",
        prepared: "S",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-W",
        raw: "W",
        prepared: "W",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-w",
        raw: "w",
        prepared: "W",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-K",
        raw: "K",
        prepared: "K",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-k",
        raw: "k",
        prepared: "K",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-M",
        raw: "M",
        prepared: "M",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-m",
        raw: "m",
        prepared: "M",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-B",
        raw: "B",
        prepared: "B",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-b",
        raw: "b",
        prepared: "B",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-D",
        raw: "D",
        prepared: "D",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-d",
        raw: "d",
        prepared: "D",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-H",
        raw: "H",
        prepared: "H",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-h",
        raw: "h",
        prepared: "H",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-V",
        raw: "V",
        prepared: "V",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-v",
        raw: "v",
        prepared: "V",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase-N",
        raw: "N",
        prepared: "N",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase-n",
        raw: "n",
        prepared: "N",
    },
];

pub const SUCCESS_CASES: &[QueryPreparationSuccessCase] = &[
    QueryPreparationSuccessCase {
        id: "canonical-uppercase",
        raw: "ACGT",
        prepared: "ACGT",
    },
    QueryPreparationSuccessCase {
        id: "canonical-lowercase",
        raw: "acgt",
        prepared: "ACGT",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-uppercase",
        raw: "RYSWKMBDHVN",
        prepared: "RYSWKMBDHVN",
    },
    QueryPreparationSuccessCase {
        id: "ambiguity-lowercase",
        raw: "ryswkmbdhvn",
        prepared: "RYSWKMBDHVN",
    },
    QueryPreparationSuccessCase {
        id: "all-supported-mixed",
        raw: "aCgTrYsWkMbDhVn",
        prepared: "ACGTRYSWKMBDHVN",
    },
    QueryPreparationSuccessCase {
        id: "unsupported-ascii",
        raw: "5-.?",
        prepared: "NNNN",
    },
    QueryPreparationSuccessCase {
        id: "unsupported-non-ascii",
        raw: "é🧬",
        prepared: "NN",
    },
    QueryPreparationSuccessCase {
        id: "ecmascript-whitespace",
        raw: "\u{0009}\u{000a}\u{000b}\u{000c}\u{000d}\u{0020}\u{00a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}A",
        prepared: "A",
    },
    QueryPreparationSuccessCase {
        id: "non-ecmascript-separator",
        raw: "A\u{0085}C",
        prepared: "ANC",
    },
];

pub const EMPTY_AFTER_REMOVAL: &str = "\u{0009}\u{000a}\u{000b}\u{000c}\u{000d}\u{0020}\u{00a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";

pub fn expanded_success_cases() -> impl Iterator<Item = QueryPreparationSuccessCase> {
    SUCCESS_CASES.iter().chain(AMBIGUITY_CASES).copied()
}

pub fn limit_cases(query_bytes: usize, query_transport_bytes: usize) -> Vec<QueryLimitCase> {
    vec![
        QueryLimitCase {
            id: "prepared-query-at-limit",
            raw: "A".repeat(query_bytes),
            expectation: QueryLimitExpectation::Success,
        },
        QueryLimitCase {
            id: "prepared-query-over-limit",
            raw: "A".repeat(query_bytes + 1),
            expectation: QueryLimitExpectation::ResourceLimitExceeded {
                resource: "query_bytes",
                actual: query_bytes + 1,
                limit: query_bytes,
            },
        },
        QueryLimitCase {
            id: "raw-query-at-limit",
            raw: format!("{}A", " ".repeat(query_transport_bytes - 1)),
            expectation: QueryLimitExpectation::Success,
        },
        QueryLimitCase {
            id: "raw-query-over-limit",
            raw: format!("{}A", " ".repeat(query_transport_bytes)),
            expectation: QueryLimitExpectation::ResourceLimitExceeded {
                resource: "query_transport_bytes",
                actual: query_transport_bytes + 1,
                limit: query_transport_bytes,
            },
        },
    ]
}
