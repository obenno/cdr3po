import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { transformTarball } from '../scripts/ci-npm-transport.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const first = Buffer.from('synthetic pack one');
const second = Buffer.alloc(513, 0xa5);

function member(name, data, prefix = '') {
  const header = Buffer.alloc(512);
  header.write(name);
  header.write('0000644\0' + '0000000\0'.repeat(2), 100);
  header.write(data.length.toString(8).padStart(11, '0'), 124);
  header.write('00000000000', 136);
  header.fill(0x20, 148, 156);
  header.write('0', 156);
  header.write('ustar', 257);
  header.write('00', 263);
  header.write(prefix, 345);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}

function tar(one, two, software = Buffer.from('package/references/human-bcr@1.fa.gz\0decoy')) {
  return Buffer.concat([
    member('package/README.md', software),
    member('package/references/human-bcr@1.fa.gz', one),
    member('mouse-bcr@1.fa.gz', two, 'package/references'),
    Buffer.alloc(1024),
  ]);
}

const original = tar(first, second);
const approved = gzipSync(tar(first, second, Buffer.from('approved fixture')));
const zeroed = tar(Buffer.alloc(first.length), Buffer.alloc(second.length));

test('CI transport changes only the two payloads despite a decoy name and split USTAR prefix', () => {
  const stripped = transformTarball('strip', gzipSync(original), approved);
  assert.deepEqual(gunzipSync(stripped.compressed), zeroed);
  assert.equal(stripped.digest, sha256(original));

  const restored = transformTarball('restore', stripped.compressed, approved, stripped.digest);
  assert.deepEqual(gunzipSync(restored.compressed), original);
  assert.equal(restored.digest, sha256(restored.compressed));
});

test('strip rejects an altered pack even at the approved length', () => {
  const changed = Buffer.from(second);
  changed[512] ^= 1;
  assert.throws(() => transformTarball('strip', gzipSync(tar(first, changed)), approved), /Unexpected bytes/);
});

test('strip rejects a copy of a pack in another member', () => {
  const duplicate = gzipSync(tar(first, second, first));
  assert.throws(() => transformTarball('strip', duplicate, approved), /Duplicate bytes/);
});

test('restore rejects a nonzero placeholder before overwriting it', () => {
  const placeholder = Buffer.alloc(first.length);
  placeholder[0] = 1;
  const altered = gzipSync(tar(placeholder, Buffer.alloc(second.length)));
  assert.throws(() => transformTarball('restore', altered, approved, sha256(original)), /Nonzero placeholder/);
});

test('restore requires the expected digest of the entire original tar', () => {
  assert.throws(() => transformTarball('restore', gzipSync(zeroed), approved, sha256(zeroed)), /Linux tar digest mismatch/);
});
