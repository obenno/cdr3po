// CI fixtures only. The approved release tarball never uses this transport.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';
import { readCandidateTarArchive, readCandidateTarFiles } from '../qualification/candidate/pack-tar.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const packs = ['references/human-bcr@1.fa.gz', 'references/mouse-bcr@1.fa.gz'];
const isZeroed = (bytes) => bytes.every((byte) => byte === 0);

// Preserve every tar header and offset. Compression can differ between platforms,
// so bind the uncompressed tar stream independently across the job boundary.
export function transformTarball(mode, source, approved, expected) {
  assert.ok(mode === 'strip' || mode === 'restore');
  const { tar, files } = readCandidateTarArchive(source);
  const references = readCandidateTarFiles(approved);
  const original = sha256(tar);
  for (const name of packs) {
    const pack = references.get(name).bytes;
    const member = files.get(name).bytes;
    assert.equal(member.length, pack.length);
    if (mode === 'strip') {
      assert.ok(member.equals(pack), `Unexpected bytes for ${name}`);
      assert.equal(tar.indexOf(pack), tar.lastIndexOf(pack), `Duplicate bytes for ${name}`);
      member.fill(0);
    } else {
      assert.ok(isZeroed(member), `Nonzero placeholder for ${name}`);
      pack.copy(member);
    }
  }
  if (mode === 'restore') assert.equal(sha256(tar), expected, 'Linux tar digest mismatch');

  const compressed = gzipSync(tar);
  const checked = readCandidateTarArchive(compressed);
  for (const name of packs) {
    const bytes = checked.files.get(name).bytes;
    const pack = references.get(name).bytes;
    if (mode === 'strip') {
      assert.ok(isZeroed(bytes));
      assert.ok(!checked.tar.includes(pack), `Reference bytes remain for ${name}`);
    } else {
      assert.ok(bytes.equals(pack));
    }
  }
  return { compressed, digest: mode === 'strip' ? original : sha256(compressed) };
}

if (import.meta.main) {
  const [mode, input, output, expected] = process.argv.slice(2);
  const source = fs.readFileSync(input);
  const approvedSha = '7f9b82633c92c538e23d9f60e76884504cb7d83fc6226458dc580b873ec573fb';
  const response = await fetch('https://registry.npmjs.org/@obenno/cdr3po/-/cdr3po-1.1.0.tgz');
  assert.ok(response.ok, `npm fixture: HTTP ${response.status}`);
  const approved = Buffer.from(await response.arrayBuffer());
  assert.equal(sha256(approved), approvedSha);
  const { compressed, digest } = transformTarball(mode, source, approved, expected);
  fs.writeFileSync(output, compressed, { flag: 'wx' });
  console.log(digest);
}
