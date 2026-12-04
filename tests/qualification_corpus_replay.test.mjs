import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import zlib from "node:zlib";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPLAY = path.join(ROOT, "qualification", "corpus", "replay.mjs");
const IDENTITY = path.join(ROOT, "qualification", "corpus", "identity.json");
const SOURCES = path.join(ROOT, "qualification", "corpus", "sources.json");

const SIDES = ["heavy", "light"];
const FIELDS = [
  "sequence_id",
  "sequence",
  "locus",
  "stop_codon",
  "vj_in_frame",
  "productive",
  "rev_comp",
];
const HEADERS = SIDES.flatMap((side) =>
  FIELDS.map((field) => `${field}_${side}`),
);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function writeCanonicalJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(canonical(value), null, 2)}\n`);
}

function outputIdentity(output, sourceManifest) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(output, "manifest.json"), "utf8"),
  );
  const files = Object.fromEntries(
    fs
      .readdirSync(output)
      .sort()
      .map((filename) => {
        const bytes = fs.readFileSync(path.join(output, filename));
        return [filename, { bytes: bytes.length, sha256: sha256(bytes) }];
      }),
  );
  return {
    corpus_id: manifest.corpus_id,
    files,
    records: manifest.summary.records,
    release_review: manifest.release_review,
    schema: "cdr3po.qualification-corpus-identity/1",
    selection_implementation_sha256:
      manifest.selection.implementation.sha256,
    source_manifest_sha256: sha256(fs.readFileSync(sourceManifest)),
    strata: manifest.summary.strata,
  };
}

function csvCell(value) {
  const text = String(value ?? "");
  return `"${text.replaceAll('"', '""')}"`;
}

function side(overrides = {}) {
  return {
    locus: "",
    productive: "F",
    rev_comp: "F",
    sequence: "",
    sequence_id: "",
    stop_codon: "F",
    vj_in_frame: "T",
    ...overrides,
  };
}

function row(heavy, light) {
  const sides = { heavy: side(heavy), light: side(light) };
  return HEADERS.map((header) => {
    const separator = header.lastIndexOf("_");
    const field = header.slice(0, separator);
    const sideName = header.slice(separator + 1);
    return csvCell(sides[sideName][field]);
  }).join(",");
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function writeOasSource(inputRoot, relativePath, metadata, rows) {
  const target = path.join(inputRoot, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const csv = [
    csvCell(JSON.stringify(metadata)),
    HEADERS.map(csvCell).join(","),
    ...rows,
    "",
  ].join("\n");
  const bytes = zlib.gzipSync(Buffer.from(csv), { level: 9, mtime: 0 });
  fs.writeFileSync(target, bytes);
  return {
    bytes: bytes.length,
    expected_data_rows: rows.length,
    filename: path.basename(relativePath),
    metadata_assertions: {
      Author: metadata.Author,
      Link: metadata.Link,
      Run: metadata.Run,
      Species: metadata.Species,
    },
    oas_run: metadata.Run,
    qualification_eligible: true,
    relative_path: relativePath,
    sha256: sha256(bytes),
    source_material: "repository-safe-natural-analogue",
  };
}

function study(organism) {
  if (organism === "human") {
    return {
      bioproject: "FIXTURE-HUMAN",
      citation: "Repository-safe human fixture",
      doi: "10.0000/cdr3po.fixture.human",
      organism: "human",
    };
  }
  return {
    bioproject: "FIXTURE-MOUSE",
    citation: "Repository-safe mouse fixture",
    doi: "10.0000/cdr3po.fixture.mouse",
    organism: "mouse",
  };
}

function buildBasicFixture(workspace, { humanHeavyOverrides = {} } = {}) {
  const inputRoot = path.join(workspace, "input");
  fs.mkdirSync(inputRoot, { recursive: true });

  const humanMetadata = {
    Author: "Fixture et al., 2026",
    Link: "https://doi.org/10.0000/cdr3po.fixture.human",
    Run: "FIXTURE-H1",
    Species: "human",
    Subject: "Fixture-Donor-A",
  };
  const mouseMetadata = {
    Author: "Fixture et al., 2026",
    Link: "https://doi.org/10.0000/cdr3po.fixture.mouse",
    Run: "FIXTURE-M1",
    Species: "mouse_fixture",
    Subject: "no",
  };

  const human = writeOasSource(
    inputRoot,
    "human/human.csv.gz",
    humanMetadata,
    [
      row(
        {
          locus: "H",
          productive: "T",
          sequence: "acgt acgt",
          sequence_id: "human-heavy",
          ...humanHeavyOverrides,
        },
        {
          locus: "K",
          productive: "T",
          sequence: "AACCGGTT",
          sequence_id: "human-kappa",
        },
      ),
      row(
        {},
        {
          locus: "L",
          productive: "T",
          sequence: "TTGGCCAA",
          sequence_id: "human-lambda",
        },
      ),
      row(
        {
          locus: "H",
          productive: "T",
          sequence: "   ",
          sequence_id: "reject-empty",
        },
        {},
      ),
      row(
        {
          locus: "H",
          productive: "T",
          sequence: "ACGTX",
          sequence_id: "reject-nonnucleotide",
        },
        {},
      ),
      row(
        {
          locus: "H",
          productive: "F",
          sequence: "AAAACCCC",
          sequence_id: "reject-nonproductive",
        },
        {},
      ),
      row(
        {
          locus: "H",
          productive: "T",
          sequence: "AAAAGGGG",
          sequence_id: "reject-stop",
          stop_codon: "T",
        },
        {},
      ),
      row(
        {
          locus: "H",
          productive: "T",
          sequence: "CCCCGGGG",
          sequence_id: "reject-frame",
          vj_in_frame: "F",
        },
        {},
      ),
      row(
        {
          locus: "H",
          productive: "T",
          rev_comp: "T",
          sequence: "TTTTAAAA",
          sequence_id: "reject-reverse",
        },
        {},
      ),
      row(
        {
          locus: "K",
          productive: "T",
          sequence: "ACACACAC",
          sequence_id: "reject-heavy-wrong-locus",
        },
        {
          locus: "H",
          productive: "T",
          sequence: "TGTGTGTG",
          sequence_id: "reject-light-wrong-locus",
        },
      ),
    ],
  );
  const mouse = writeOasSource(
    inputRoot,
    "mouse/mouse.csv.gz",
    mouseMetadata,
    [
      row(
        {
          locus: "H",
          productive: "T",
          sequence: "GATTACAA",
          sequence_id: "mouse-heavy",
        },
        {
          locus: "K",
          productive: "T",
          sequence: "CCCCAAAA",
          sequence_id: "mouse-kappa",
        },
      ),
      row(
        {},
        {
          locus: "L",
          productive: "T",
          sequence: "GGGGTTTT",
          sequence_id: "mouse-lambda",
        },
      ),
    ],
  );

  human.donor_metadata = "required";
  human.study = study("human");
  mouse.donor_metadata = "none";
  mouse.study = study("mouse");

  const sourceManifest = path.join(workspace, "sources.json");
  writeCanonicalJson(sourceManifest, {
    attribution: {
      license: "repository-safe fixture",
      modification_notice: "Synthetic sequences exercise replay behavior only.",
      oas_name: "Observed Antibody Space (fixture analogue)",
    },
    corpus_id: "qualification-natural-v1-fixture",
    fixture: true,
    release_review: {
      selected_rows: "REPOSITORY_SAFE_SYNTHETIC_FIXTURE",
    },
    schema: "cdr3po.qualification-corpus-sources/1",
    selection: {
      donor_cap: {
        applies_to: "human-per-locus-stratum",
        maximum: 1,
        metadata_field: "Subject",
      },
      quota_per_stratum: 1,
      stratum_order: [
        "human-IGH",
        "human-IGK",
        "human-IGL",
        "mouse-IGH",
        "mouse-IGK",
        "mouse-IGL",
      ],
    },
    sources: [human, mouse],
  });

  return { inputRoot, sourceManifest };
}

function runReplay({ identity, inputRoot, output, reviewNewIdentity = false, sourceManifest }) {
  const args = [
    REPLAY,
    "--input-root",
    inputRoot,
    "--output",
    output,
    "--source-manifest",
    sourceManifest,
  ];
  if (identity) args.push("--identity", identity);
  if (reviewNewIdentity) args.push("--review-new-identity");
  return spawnSync(
    process.execPath,
    args,
    { cwd: ROOT, encoding: "utf8" },
  );
}

test("pins the production corpus to 300 rows across six 50-row strata", () => {
  const sources = JSON.parse(fs.readFileSync(SOURCES, "utf8"));
  const identity = JSON.parse(fs.readFileSync(IDENTITY, "utf8"));
  const expectedStrata = {
    "human-IGH": 50,
    "human-IGK": 50,
    "human-IGL": 50,
    "mouse-IGH": 50,
    "mouse-IGK": 50,
    "mouse-IGL": 50,
  };

  assert.equal(sources.corpus_id, "qualification-natural-v1");
  assert.equal(sources.fixture, false);
  assert.equal(sources.selection.quota_per_stratum, 50);
  assert.deepEqual(
    sources.selection.stratum_order,
    Object.keys(expectedStrata),
  );
  assert.equal(sources.sources.length, 16);
  assert.equal(
    sources.sources.every(
      (source) =>
        source.qualification_eligible &&
        source.source_material === "natural-observed-bcr-oas",
    ),
    true,
  );
  assert.equal(identity.corpus_id, sources.corpus_id);
  assert.equal(identity.records, 300);
  assert.deepEqual(identity.strata, expectedStrata);
  assert.equal(identity.release_review.publication_authorized, false);
});

test("replays a six-stratum fixture through the public CLI", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-replay-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const output = path.join(workspace, "output");

  const result = runReplay({
    inputRoot,
    output,
    reviewNewIdentity: true,
    sourceManifest,
  });

  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(output, "manifest.json"), "utf8"),
  );
  assert.equal(manifest.schema, "cdr3po.qualification-corpus/1");
  assert.equal(manifest.summary.records, 6);
  assert.deepEqual(
    manifest.sources.map((source) => source.filename),
    ["human.csv.gz", "mouse.csv.gz"],
  );
  assert.equal(manifest.sources[0].sha256.length, 64);
  assert.equal(manifest.sources[0].metadata_assertions, undefined);
  assert.deepEqual(
    manifest.rows.map((record) => record.id),
    [
      "natural-v1-human-igh-001",
      "natural-v1-human-igk-001",
      "natural-v1-human-igl-001",
      "natural-v1-mouse-igh-001",
      "natural-v1-mouse-igk-001",
      "natural-v1-mouse-igl-001",
    ],
  );
  assert.equal(JSON.stringify(manifest).includes("Fixture-Donor-A"), false);
  assert.deepEqual(manifest.rows[0].selection_evidence, {
    natural_source: "repository-safe-natural-analogue",
    productive: "T",
    rev_comp: "F",
    stop_codon: "F",
    vj_in_frame: "T",
  });
  assert.equal(manifest.rows[0].organism, "human");
  assert.equal(manifest.rows[0].locus, "IGH");
  assert.deepEqual(manifest.rows[0].source, {
    file: "human.csv.gz",
    id: "human-heavy",
    row: 1,
    side: "heavy",
  });
  assert.deepEqual(manifest.rows[0].study, study("human"));
  for (const rejectedId of [
    "reject-empty",
    "reject-nonnucleotide",
    "reject-nonproductive",
    "reject-stop",
    "reject-frame",
    "reject-reverse",
    "reject-heavy-wrong-locus",
    "reject-light-wrong-locus",
  ]) {
    assert.equal(JSON.stringify(manifest).includes(rejectedId), false);
  }
  assert.equal(
    fs.readFileSync(path.join(output, "human-igh.fa"), "utf8"),
    ">natural-v1-human-igh-001\nACGTACGT\n",
  );
});

test("production replay rejects synthetic or reference-derived quota sources", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-source-kind-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(sourceManifest, "utf8"));
  contract.fixture = false;
  writeCanonicalJson(sourceManifest, contract);

  const result = runReplay({
    inputRoot,
    output: path.join(workspace, "output"),
    reviewNewIdentity: true,
    sourceManifest,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /natural-observed-bcr-oas/);
});

test("requires an identity or explicit review-new-identity mode", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-mode-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const output = path.join(workspace, "output");

  const result = runReplay({ inputRoot, output, sourceManifest });

  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    /either --identity or --review-new-identity is required/,
  );
  assert.equal(fs.existsSync(output), false);
});

test("rejects canonical output identity drift", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-identity-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const firstOutput = path.join(workspace, "first-output");
  const first = runReplay({
    inputRoot,
    output: firstOutput,
    reviewNewIdentity: true,
    sourceManifest,
  });
  assert.equal(first.status, 0, first.stderr);

  const identity = path.join(workspace, "identity.json");
  const frozen = outputIdentity(firstOutput, sourceManifest);
  frozen.files["manifest.json"].sha256 = "0".repeat(64);
  writeCanonicalJson(identity, frozen);

  const result = runReplay({
    identity,
    inputRoot,
    output: path.join(workspace, "verified-output"),
    sourceManifest,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /canonical output identity drift.*manifest\.json/);
  assert.equal(fs.existsSync(path.join(workspace, "verified-output")), false);
});

test("deduplicates globally, enforces the per-stratum donor cap, and sorts by digest", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-selection-"),
  );
  const inputRoot = path.join(workspace, "input");
  const humanA = writeOasSource(
    inputRoot,
    "human/a.csv.gz",
    {
      Author: "Fixture et al., 2026",
      Link: "https://doi.org/10.0000/cdr3po.fixture.human",
      Run: "FIXTURE-HA",
      Species: "human",
      Subject: "Donor-A",
    },
    [
      row(
        { locus: "H", productive: "T", sequence: "AAAAAAAC", sequence_id: "ha-h-1" },
        { locus: "K", productive: "T", sequence: "CCCCCCCA", sequence_id: "ha-k-1" },
      ),
      row(
        { locus: "H", productive: "T", sequence: "AAAAAACC", sequence_id: "ha-h-2" },
        { locus: "L", productive: "T", sequence: "GGGGGGGA", sequence_id: "ha-l-1" },
      ),
      row(
        {},
        { locus: "K", productive: "T", sequence: "CCCCCCAA", sequence_id: "ha-k-2" },
      ),
      row(
        {},
        { locus: "L", productive: "T", sequence: "GGGGGGAA", sequence_id: "ha-l-2" },
      ),
    ],
  );
  const humanB = writeOasSource(
    inputRoot,
    "human/b.csv.gz",
    {
      Author: "Fixture et al., 2026",
      Link: "https://doi.org/10.0000/cdr3po.fixture.human",
      Run: "FIXTURE-HB",
      Species: "human",
      Subject: "Donor-B",
    },
    [
      row(
        { locus: "H", productive: "T", sequence: "TTTTTTTC", sequence_id: "hb-h" },
        { locus: "K", productive: "T", sequence: "ACACACAC", sequence_id: "hb-k" },
      ),
      row(
        {},
        { locus: "L", productive: "T", sequence: "TGTGTGTG", sequence_id: "hb-l" },
      ),
    ],
  );
  const mouse = writeOasSource(
    inputRoot,
    "mouse/mouse.csv.gz",
    {
      Author: "Fixture et al., 2026",
      Link: "https://doi.org/10.0000/cdr3po.fixture.mouse",
      Run: "FIXTURE-M2",
      Species: "mouse_fixture",
      Subject: "no",
    },
    [
      row(
        { locus: "H", productive: "T", sequence: "AGAGAGAG", sequence_id: "mouse-h-dup-1" },
        { locus: "K", productive: "T", sequence: "CTCTCTCT", sequence_id: "mouse-k-1" },
      ),
      row(
        { locus: "H", productive: "T", sequence: "AGAGAGAG", sequence_id: "mouse-h-dup-2" },
        { locus: "K", productive: "T", sequence: "GAGAGAGA", sequence_id: "mouse-k-2" },
      ),
      row(
        { locus: "H", productive: "T", sequence: "ATATATAT", sequence_id: "mouse-h-unique" },
        { locus: "L", productive: "T", sequence: "CACACACA", sequence_id: "mouse-l-1" },
      ),
      row(
        {},
        { locus: "L", productive: "T", sequence: "GTGTGTGT", sequence_id: "mouse-l-2" },
      ),
    ],
  );
  for (const source of [humanA, humanB]) {
    source.donor_metadata = "required";
    source.study = study("human");
  }
  mouse.donor_metadata = "none";
  mouse.study = study("mouse");
  const sourceManifest = path.join(workspace, "sources.json");
  writeCanonicalJson(sourceManifest, {
    attribution: {
      license: "repository-safe fixture",
      modification_notice: "Synthetic sequences exercise replay behavior only.",
      oas_name: "Observed Antibody Space (fixture analogue)",
    },
    corpus_id: "qualification-natural-v1-fixture",
    fixture: true,
    release_review: { selected_rows: "REPOSITORY_SAFE_SYNTHETIC_FIXTURE" },
    schema: "cdr3po.qualification-corpus-sources/1",
    selection: {
      donor_cap: {
        applies_to: "human-per-locus-stratum",
        maximum: 1,
        metadata_field: "Subject",
      },
      quota_per_stratum: 2,
      stratum_order: [
        "human-IGH",
        "human-IGK",
        "human-IGL",
        "mouse-IGH",
        "mouse-IGK",
        "mouse-IGL",
      ],
    },
    sources: [humanB, mouse, humanA],
  });
  const output = path.join(workspace, "output");

  const result = runReplay({
    inputRoot,
    output,
    reviewNewIdentity: true,
    sourceManifest,
  });
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(output, "manifest.json"), "utf8"),
  );
  assert.equal(manifest.summary.records, 12);
  assert.equal(new Set(manifest.rows.map((record) => record.sequence_digest)).size, 12);
  assert.equal(JSON.stringify(manifest).includes("mouse-h-dup-2"), false);

  for (const locus of ["IGH", "IGK", "IGL"]) {
    const rows = manifest.rows.filter(
      (record) => record.organism === "human" && record.locus === locus,
    );
    assert.deepEqual(
      new Set(rows.map((record) => record.source.file)),
      new Set(["a.csv.gz", "b.csv.gz"]),
    );
  }
  for (const stratum of [
    ["human", "IGH"],
    ["human", "IGK"],
    ["human", "IGL"],
    ["mouse", "IGH"],
    ["mouse", "IGK"],
    ["mouse", "IGL"],
  ]) {
    const digests = manifest.rows
      .filter(
        (record) =>
          record.organism === stratum[0] && record.locus === stratum[1],
      )
      .map((record) => record.sequence_digest);
    assert.deepEqual(digests, [...digests].sort());
  }
});

test("rejects source hash drift before parsing", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-hash-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const source = path.join(inputRoot, "human", "human.csv.gz");
  const bytes = fs.readFileSync(source);
  bytes[Math.floor(bytes.length / 2)] ^= 1;
  fs.writeFileSync(source, bytes);

  const result = runReplay({
    inputRoot,
    output: path.join(workspace, "output"),
    reviewNewIdentity: true,
    sourceManifest,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /source hash drift for human\.csv\.gz/);
});

test("rejects source row-count drift", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-rows-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(sourceManifest, "utf8"));
  contract.sources[0].expected_data_rows += 1;
  writeCanonicalJson(sourceManifest, contract);

  const result = runReplay({
    inputRoot,
    output: path.join(workspace, "output"),
    reviewNewIdentity: true,
    sourceManifest,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /source row count drift for human\.csv\.gz/);
});

test("rejects malformed source rows", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-malformed-row-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(sourceManifest, "utf8"));
  const source = path.join(inputRoot, "human", "human.csv.gz");
  const records = zlib.gunzipSync(fs.readFileSync(source)).toString("utf8").split("\n");
  records[2] = records[2].slice(0, records[2].lastIndexOf(","));
  const bytes = zlib.gzipSync(Buffer.from(records.join("\n")), {
    level: 9,
    mtime: 0,
  });
  fs.writeFileSync(source, bytes);
  contract.sources[0].bytes = bytes.length;
  contract.sources[0].sha256 = sha256(bytes);
  writeCanonicalJson(sourceManifest, contract);

  const result = runReplay({
    inputRoot,
    output: path.join(workspace, "output"),
    reviewNewIdentity: true,
    sourceManifest,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /source row 1 in human\.csv\.gz has .* columns/);
});

test("rejects an empty source sequence ID", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-empty-id-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace, {
    humanHeavyOverrides: { sequence_id: "" },
  });

  const result = runReplay({
    inputRoot,
    output: path.join(workspace, "output"),
    reviewNewIdentity: true,
    sourceManifest,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /eligible source row 1.*empty sequence ID/);
});

test("rejects a quota that only same-donor rows could satisfy", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-donor-cap-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(sourceManifest, "utf8"));
  const source = path.join(inputRoot, "human", "human.csv.gz");
  const records = zlib
    .gunzipSync(fs.readFileSync(source))
    .toString("utf8")
    .trimEnd()
    .split("\n");
  records.push(
    row(
      {
        locus: "H",
        productive: "T",
        sequence: "TTAACCGG",
        sequence_id: "human-heavy-same-donor",
      },
      {},
    ),
  );
  const bytes = zlib.gzipSync(Buffer.from(`${records.join("\n")}\n`), {
    level: 9,
    mtime: 0,
  });
  fs.writeFileSync(source, bytes);
  contract.sources[0].bytes = bytes.length;
  contract.sources[0].expected_data_rows += 1;
  contract.sources[0].sha256 = sha256(bytes);
  contract.selection.quota_per_stratum = 2;
  writeCanonicalJson(sourceManifest, contract);

  const result = runReplay({
    inputRoot,
    output: path.join(workspace, "output"),
    reviewNewIdentity: true,
    sourceManifest,
  });

  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    /stratum quota not met for human-IGH: expected 2, got 1/,
  );
});

test("rejects a stratum that cannot satisfy its exact quota", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-quota-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const contract = JSON.parse(fs.readFileSync(sourceManifest, "utf8"));
  contract.selection.quota_per_stratum = 2;
  writeCanonicalJson(sourceManifest, contract);

  const result = runReplay({
    inputRoot,
    output: path.join(workspace, "output"),
    reviewNewIdentity: true,
    sourceManifest,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stratum quota not met for human-IGH/);
});

test("rejects a nonempty output directory", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-nonempty-output-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const output = path.join(workspace, "output");
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, "keep.txt"), "preexisting\n");

  const result = runReplay({
    inputRoot,
    output,
    reviewNewIdentity: true,
    sourceManifest,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /output directory must be empty/);
  assert.equal(fs.readFileSync(path.join(output, "keep.txt"), "utf8"), "preexisting\n");
});

test("produces byte-identical files in two clean workspaces", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-determinism-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const firstOutput = path.join(workspace, "first");
  const secondOutput = path.join(workspace, "second");
  for (const output of [firstOutput, secondOutput]) {
    const result = runReplay({
      inputRoot,
      output,
      reviewNewIdentity: true,
      sourceManifest,
    });
    assert.equal(result.status, 0, result.stderr);
  }

  const firstFiles = fs.readdirSync(firstOutput).sort();
  assert.deepEqual(firstFiles, fs.readdirSync(secondOutput).sort());
  for (const filename of firstFiles) {
    assert.deepEqual(
      fs.readFileSync(path.join(firstOutput, filename)),
      fs.readFileSync(path.join(secondOutput, filename)),
    );
  }
});

test("verifies a complete frozen canonical identity", () => {
  const workspace = fs.mkdtempSync(
    path.join(os.tmpdir(), "cdr3po-corpus-verified-"),
  );
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);
  const firstOutput = path.join(workspace, "first");
  const first = runReplay({
    inputRoot,
    output: firstOutput,
    reviewNewIdentity: true,
    sourceManifest,
  });
  assert.equal(first.status, 0, first.stderr);
  const identity = path.join(workspace, "identity.json");
  writeCanonicalJson(identity, outputIdentity(firstOutput, sourceManifest));

  const verified = runReplay({
    identity,
    inputRoot,
    output: path.join(workspace, "verified"),
    sourceManifest,
  });

  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /verified frozen identity/);
});

test("corpus replay rejects unknown/duplicate CLI options, invalid UTF-8, and malformed RFC 4180 CSV quotes", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cdr3po-corpus-hardening-"));
  const { inputRoot, sourceManifest } = buildBasicFixture(workspace);

  const unknownOpt = spawnSync(
    process.execPath,
    [
      REPLAY,
      "--input-root", inputRoot,
      "--output", path.join(workspace, "out-unknown"),
      "--source-manifest", sourceManifest,
      "--review-new-identity",
      "--unknown-option", "value",
    ],
    { encoding: "utf8" },
  );
  assert.equal(unknownOpt.status, 1);
  assert.match(unknownOpt.stderr, /unknown argument: --unknown-option/);

  const duplicateOpt = spawnSync(
    process.execPath,
    [
      REPLAY,
      "--input-root", inputRoot,
      "--input-root", inputRoot,
      "--output", path.join(workspace, "out-dup"),
      "--source-manifest", sourceManifest,
      "--review-new-identity",
    ],
    { encoding: "utf8" },
  );
  assert.equal(duplicateOpt.status, 1);
  assert.match(duplicateOpt.stderr, /duplicate argument: --input-root/);

  const badUtf8Manifest = path.join(workspace, "bad-manifest.json");
  fs.writeFileSync(badUtf8Manifest, Buffer.from([0x7b, 0xff, 0x7d]));
  const utf8Result = runReplay({
    inputRoot,
    output: path.join(workspace, "out-utf8"),
    reviewNewIdentity: true,
    sourceManifest: badUtf8Manifest,
  });
  assert.equal(utf8Result.status, 1);
  assert.match(utf8Result.stderr, /invalid UTF-8/);

  // Invalid UTF-8 inside gzipped source CSV
  const badCsvGz = zlib.gzipSync(Buffer.from([0x22, 0x7b, 0xff, 0x7d, 0x22, 0x0a]), { level: 9, mtime: 0 });
  const badCsvPath = path.join(inputRoot, "bad-utf8.csv.gz");
  fs.writeFileSync(badCsvPath, badCsvGz);
  const parsedManifest = JSON.parse(fs.readFileSync(sourceManifest, "utf8"));
  parsedManifest.sources[0] = {
    ...parsedManifest.sources[0],
    bytes: badCsvGz.length,
    filename: "bad-utf8.csv.gz",
    relative_path: "bad-utf8.csv.gz",
    sha256: sha256(badCsvGz),
  };
  const badCsvManifest = path.join(workspace, "bad-csv-manifest.json");
  writeCanonicalJson(badCsvManifest, parsedManifest);
  const badCsvResult = runReplay({
    inputRoot,
    output: path.join(workspace, "out-bad-csv"),
    reviewNewIdentity: true,
    sourceManifest: badCsvManifest,
  });
  assert.equal(badCsvResult.status, 1);
  assert.match(badCsvResult.stderr, /invalid UTF-8/);

  // Malformed mid-field quote (non-RFC 4180)
  const malformedQuoteGz = zlib.gzipSync(
    Buffer.from(`"{""Subject"":""D1""}"\nsequence_id_heavy,locus_heavy\nfoo"bar"baz,H\n`),
    { level: 9, mtime: 0 },
  );
  const malformedQuotePath = path.join(inputRoot, "malformed-quote.csv.gz");
  fs.writeFileSync(malformedQuotePath, malformedQuoteGz);
  parsedManifest.sources[0] = {
    ...parsedManifest.sources[0],
    bytes: malformedQuoteGz.length,
    expected_data_rows: 1,
    filename: "malformed-quote.csv.gz",
    relative_path: "malformed-quote.csv.gz",
    sha256: sha256(malformedQuoteGz),
  };
  const quoteManifest = path.join(workspace, "malformed-quote-manifest.json");
  writeCanonicalJson(quoteManifest, parsedManifest);
  const quoteResult = runReplay({
    inputRoot,
    output: path.join(workspace, "out-quote"),
    reviewNewIdentity: true,
    sourceManifest: quoteManifest,
  });
  assert.equal(quoteResult.status, 1);
  assert.match(quoteResult.stderr, /unexpected quote inside unquoted CSV field/);
});
