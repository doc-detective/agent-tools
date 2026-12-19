import assert from 'node:assert/strict';
import { supportedNode } from '../../evals/install-github-action/grade.mjs';

// Doc Detective 5.2.1+ engines: ^24.22.1 || >=26.12.1. setup-node resolves a
// partial version to the newest release that matches it.
describe('install-github-action supportedNode', () => {
  it('accepts versions whose newest match is in the supported range', () => {
    for (const v of ['24', '26', '24.x', '26.x', '24.22', '24.22.1', '24.30.0', '26.12', '26.12.1', '26.13.0', 'lts/krypton']) {
      assert.equal(supportedNode(v), true, v);
    }
  });

  it('rejects versions outside the range, and unreadable values', () => {
    for (const v of ['20', '22', '25', '24.15', '24.0.0', '24.22.0', '26.0', '26.10.x', '26.12.0', '', 'latest', 'lts/jod',
      // no release yet, and leading zeros setup-node can't resolve
      '27', '30', '27.01.0', '024', '26.012.1', [24]]) {
      assert.equal(supportedNode(v), false, v);
    }
  });
});
