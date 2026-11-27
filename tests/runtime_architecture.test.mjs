import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '..');

async function source(path) {
  return readFile(resolve(root, path), 'utf8');
}

test('adapters delegate through AnnotationRuntime', async () => {
  const [library, cli, wasm, comparator] = await Promise.all([
    source('src/contract.rs'),
    source('src/cli.rs'),
    source('src/wasm.rs'),
    source('src/compare_trust4.rs'),
  ]);

  for (const [name, text] of Object.entries({ library, cli, wasm, comparator })) {
    assert.match(text, /AnnotationRuntime/, `${name} must use the runtime seam`);
    assert.doesNotMatch(
      text,
      /build_trust4_port_context|parse_combined_fasta_segments_with_annotations|trust4_port_annotation_to_result/,
      `${name} must not rebuild or convert the biological context`,
    );
  }
});

test('obsolete public bypass modules and exports stay contracted', async () => {
  const library = await source('src/lib.rs');

  assert.doesNotMatch(library, /pub mod trust4\s*;/);
  assert.doesNotMatch(library, /pub mod json_contract\s*;/);
  for (const name of [
    'GermlineDatabase',
    'GermlineSegment',
    'GermlineReferenceAnnotation',
    'AnnotationOptions',
  ]) {
    assert.doesNotMatch(library, new RegExp(`pub struct ${name}\\b`));
  }
  for (const name of [
    'parse_fasta_segments',
    'parse_combined_fasta_segments',
    'parse_combined_fasta_segments_with_annotations',
    'normalize_dna',
  ]) {
    assert.doesNotMatch(library, new RegExp(`pub fn ${name}\\b`));
  }
});

test('runtime keeps later profile, limit, and typed-failure seams explicit', async () => {
  const [runtime, manifest] = await Promise.all([
    source('src/runtime.rs'),
    source('Cargo.toml'),
  ]);

  for (const contract of [
    'pub struct AnnotationRuntime',
    'pub struct RuntimeConfig',
    'pub enum ReferenceInput',
    'pub enum ProfileSelection',
    'pub enum RuntimeLimitPolicyId',
    'pub struct AnnotationRequest',
    'pub enum QueryScopeEvidence',
    'pub struct AnnotationRecord',
    'pub struct Cdr3poError',
  ]) {
    assert.match(runtime, new RegExp(contract));
  }
  assert.match(runtime, /legacy-query-preparation\/1/);
  assert.doesNotMatch(runtime, /pub (?:struct|enum) LegacyCustomReference/);
  assert.doesNotMatch(runtime, /pub enum RuntimeLimitPolicyId[^]*LegacyUnbounded/);
  assert.match(runtime, /#\[cfg\(feature = "repository-test-profile"\)\][^]*RepositoryTestBcr/);
  assert.match(manifest, /\[features\][^]*default = \[\][^]*repository-test-profile = \[\]/);
});

test('strict FASTA parsing has one runtime-owned authority', async () => {
  const [runtime, parser, library, comparator] = await Promise.all([
    source('src/runtime.rs'),
    source('src/runtime/reference_fasta.rs'),
    source('src/lib.rs'),
    source('src/compare_trust4.rs'),
  ]);

  assert.match(runtime, /mod reference_fasta;/);
  assert.match(parser, /pub\(super\) fn parse_combined/);
  assert.match(parser, /pub\(super\) fn parse_split/);
  assert.doesNotMatch(
    `${runtime}\n${library}`,
    /parse_fasta_segments|parse_combined_fasta_segments_with_annotations|load_legacy_(?:split_fastas|custom_reference)/,
  );
  assert.match(comparator, /AnnotationRuntime::load\(RuntimeConfig/);
  assert.doesNotMatch(comparator, /load_legacy_custom_reference|read_to_string/);
});

test('JavaScript adapters leave prepared query policy to the Rust runtime', async () => {
  const [direct, worker, transport, request, runtime] = await Promise.all([
    source('npm/src/direct.ts'),
    source('npm/src/worker.ts'),
    source('npm/src/query-transport.ts'),
    source('npm/src/request.ts'),
    source('src/runtime.rs'),
  ]);

  for (const [name, text] of Object.entries({ direct, worker })) {
    assert.match(text, /enforceRawQueryTransportLimit/, `${name} must enforce bounded transport`);
    assert.doesNotMatch(
      text,
      /preparedQuery|queryBytes|query_bytes|isEcmascriptWhitespace/,
      `${name} must not own prepared-query policy`,
    );
  }
  assert.match(transport, /queryTransportBytes/);
  assert.match(transport, /query_transport_bytes/);
  assert.doesNotMatch(transport, /queryBytes|query_bytes|isEcmascriptWhitespace/);
  assert.match(direct, /normalizeAnnotationRequest/);
  assert.match(worker, /normalizeAnnotationRequest/);
  assert.match(direct, /annotationRequestSequence/);
  assert.match(worker, /annotationRequestSequence/);
  assert.match(request, /annotation request must contain a string sequence/);
  assert.match(request, /kind: "known", organism, locus/);
  assert.match(request, /organism !== "human" && organism !== "mouse"/);
  assert.match(request, /locus !== "IGH"/);
  assert.match(runtime, /prepare_annotation_query/);
  assert.match(runtime, /is_ecmascript_whitespace/);
});
