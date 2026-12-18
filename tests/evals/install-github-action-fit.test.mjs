import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { checkFit } from '../../evals/install-github-action/grade.mjs';

const wf = (...steps) => parse(`jobs:\n  dd:\n    steps:\n      - uses: actions/checkout@v4\n${steps.join('')}      - uses: doc-detective/github-action@v2\n`);
const node = (w) => `      - uses: actions/setup-node@v4\n        with:\n          ${w}\n`;
const run = (r) => `      - run: ${r}\n`;
const fit = (fitSpec, doc) => checkFit(doc, { expected: { fit: fitSpec } }, {}).filter(p => /setup-node|Node/.test(p));

describe('install-github-action checkFit Node.js setup', () => {
  it("checks the setup-node in effect when the action runs, the last one before it", () => {
    assert.deepEqual(fit({}, wf(node('node-version-file: .nvmrc'), run('npm ci'), node('node-version: 26'))), []);
    assert.equal(fit({}, wf(node('node-version: 26'), run('npm ci'), node('node-version-file: .nvmrc'))).length, 1);
  });

  it('with project_node, wants the project install on the project Node.js, then a supported one for the action', () => {
    const spec = { project_node: 'node-version-file:\\s*\\.nvmrc|node-version:\\s*[\'"]?22' };
    assert.deepEqual(fit(spec, wf(node('node-version-file: .nvmrc'), run('npm ci'), node('node-version: 26'))), []);
    assert.equal(fit(spec, wf(node('node-version: 26'), run('npm ci'))).length, 1);
    assert.equal(fit(spec, wf(node('node-version: 26'), run('npm ci'), node('node-version-file: .nvmrc'))).length, 2);
  });
});
