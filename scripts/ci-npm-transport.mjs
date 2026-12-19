// CI fixtures only. The approved release tarball never uses this transport.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { MAX_CANDIDATE_TAR_BYTES, readCandidateTarFiles } from '../qualification/candidate/pack-tar.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const [mode, input, output, expected] = process.argv.slice(2);
const packs = ['references/human-bcr@1.fa.gz', 'references/mouse-bcr@1.fa.gz'];
const source = fs.readFileSync(input);
const tar = gunzipSync(source, { maxOutputLength: MAX_CANDIDATE_TAR_BYTES });
const files = readCandidateTarFiles(source);
const approvedSha = '7f9b82633c92c538e23d9f60e76884504cb7d83fc6226458dc580b873ec573fb';
const response = await fetch('https://registry.npmjs.org/@obenno/cdr3po/-/cdr3po-1.1.0.tgz');
assert.ok(response.ok, `npm fixture: HTTP ${response.status}`);
const approved = Buffer.from(await response.arrayBuffer());
assert.equal(sha256(approved), approvedSha);
const references = readCandidateTarFiles(approved);

// Preserve every tar header and offset. Compression can differ between platforms,
// so bind the uncompressed tar stream independently across the job boundary.
assert.ok(mode === 'strip' || mode === 'restore');
const original = sha256(tar);
for (const name of packs) {
  const pack = references.get(name).bytes;
  const member = files.get(name).bytes;
  assert.equal(member.length, pack.length);
  if (mode === 'strip') {
    assert.ok(member.equals(pack), `Unexpected bytes for ${name}`);
    const offset = tar.indexOf(pack);
    assert.ok(offset >= 0 && offset === tar.lastIndexOf(pack));
    tar.fill(0, offset, offset + pack.length);
  } else {
    assert.ok(member.every((byte) => byte === 0));
    // Locate the USTAR header in the copy; verify the entire result below.
    const offset = tar.indexOf(Buffer.from(`package/${name}\0`));
    assert.ok(offset >= 0 && offset % 512 === 0);
    pack.copy(tar, offset + 512);
  }
}
if (mode === 'restore') assert.equal(sha256(tar), expected, 'Linux tar digest mismatch');
const compressed = gzipSync(tar);
const checked = readCandidateTarFiles(compressed);
for (const name of packs) {
  const bytes = checked.get(name).bytes;
  assert.ok(mode === 'strip' ? bytes.every((v) => v === 0) : bytes.equals(references.get(name).bytes));
}
fs.writeFileSync(output, compressed, { flag: 'wx' });
console.log(mode === 'strip' ? original : sha256(compressed));
