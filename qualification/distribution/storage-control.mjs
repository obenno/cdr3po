import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { assertDisjointPaths, CONTROLLED_ROOT } from '../../scripts/browser-validation-lib.mjs';
import { openDirectoryPath } from '../controlled-files.mjs';

export function identifyWorkspace(root = CONTROLLED_ROOT) {
  assert.equal(root, path.resolve(root), 'qualification workspace must be canonical');
  if (root !== CONTROLLED_ROOT) assertContained(CONTROLLED_ROOT, root, 'qualification workspace');
  assertNoSymlinkComponents(root, 'qualification workspace');
  const fd = openDirectoryPath(root);
  try {
    const { dev, ino } = fs.fstatSync(fd, { bigint: true });
    return Object.freeze({
      schema: 'cdr3po.local-qualification-workspace/1',
      root,
      rootIdentity: Object.freeze({ device: String(dev), inode: String(ino) }),
    });
  } finally {
    fs.closeSync(fd);
  }
}

export function assertWorkspacePaths(workspace, paths) {
  for (const [label, value] of Object.entries(paths)) {
    const absolute = path.resolve(value);
    assertContained(workspace.root, absolute, label);
    assertNoSymlinkComponents(absolute, label);
  }
}

export async function checkWorkspacePaths(inputs, outputs, root = CONTROLLED_ROOT) {
  const workspace = identifyWorkspace(root);
  assertWorkspacePaths(workspace, { ...inputs, ...outputs });
  for (const [label, output] of Object.entries(outputs)) {
    for (const [inputLabel, input] of Object.entries(inputs)) {
      await assertDisjointPaths(output, input, `${label} must not overlap ${inputLabel}`);
    }
  }
  return workspace;
}

export async function recheckWorkspace(workspace, paths) {
  assert.deepEqual(identifyWorkspace(workspace.root), workspace, 'qualification workspace identity changed');
  assertWorkspacePaths(workspace, paths);
}

export function assertNoSymlinkComponents(candidateInput, label) {
  const candidate = path.resolve(candidateInput);
  let current = path.parse(candidate).root;
  for (const part of candidate.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const entry = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!entry) return;
    assert.ok(!entry.isSymbolicLink(), `${label} must not contain symbolic links`);
  }
}

export function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation);
}

function assertContained(root, candidate, label) {
  const relation = path.relative(root, candidate);
  assert.ok(relation !== '' && !isOutsidePath(relation),
    `${label} must be below the qualification workspace`);
}
