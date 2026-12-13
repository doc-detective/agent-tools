import assert from 'node:assert/strict';
import { recordsFor, overlaps, stripTests } from '../../evals/training-data/from-examples.mjs';
import { checkRecord } from '../../evals/training-data/filter.mjs';

const spec = { tests: [{ testId: 'open', steps: [{ goTo: 'http://localhost:8092/index.html' }] }] };
const files = {
  'prose.md': '# Open\n\nGo to the page.\n', 'inline.md': '# Open\n\nGo to the page.\n\n<!-- step {"goTo":"http://localhost:8092/index.html"} -->\n',
  'prose.rst': 'Open\n====\n\nGo to the page.\n', 'inline.rst': 'Open\n====\n\nGo to the page.\n\n.. step {"goTo":"http://localhost:8092/index.html"}\n',
  'prose.txt': 'x', 'inline.txt': 'y',
  'standalone.spec.json': JSON.stringify(spec),
};

describe('from-examples recordsFor', () => {
  const recs = recordsFor('open-page', files, 0);
  const of = (task, withSpec) => recs.filter(r => r.task === task && !!r.spec === withSpec);

  it('makes one generate record from one prose format, rotated by index', () => {
    assert.equal(of('generate', false).length, 1);
    assert.equal(of('generate', false)[0].format, 'md');
    assert.equal(recordsFor('open-page', files, 1).find(r => r.task === 'generate').format, 'rst');
    assert.deepEqual(JSON.parse(of('generate', false)[0].answer), spec);
  });

  it('makes inline records for every supported format, with and without the spec', () => {
    assert.deepEqual(of('inline', false).map(r => r.format), ['md', 'rst']);
    assert.deepEqual(of('inline', true).map(r => r.format), ['md', 'rst']);
    assert.deepEqual(of('inline', true)[0].spec, spec);
    assert.equal(of('inline', false)[1].answer, files['inline.rst']);
  });

  it('makes records that pass the filter\'s shape check', () => {
    for (const r of recs) assert.equal(checkRecord(r), null, `${r.id}: ${checkRecord(r)}`);
    assert.equal(new Set(recs.map(r => r.id)).size, recs.length);
  });

  it('leaves out inline records when the example defines custom file types', () => {
    const custom = recordsFor('x', { ...files, 'doc-detective.json': '{"fileTypes":[]}' }, 0);
    assert.deepEqual(custom.map(r => r.task), ['generate']);
  });

  it('makes nothing without a standalone spec', () => {
    const { 'standalone.spec.json': _, ...rest } = files;
    assert.deepEqual(recordsFor('x', rest, 0), []);
  });
});

describe('stripTests', () => {
  it('removes MDX and HTML-comment test markup, keeping the prose and other comments', () => {
    const page = '# Schemas\n\nRun `manni meta schemas`.\n\n{/* test {"testId":"t"} */}\n{/* step {"runShell":{"command":"x",\n  "exitCodes":[0]}} */}\n{/* test end */}\n{/* cite x */}\n'
      + '<!-- test {"testId":"u"} -->\nText.\n<!-- step {"goTo":"y"} -->\n<!-- test end -->\n<!-- note -->\n';
    assert.equal(stripTests(page), '# Schemas\n\nRun `manni meta schemas`.\n\n{/* cite x */}\nText.\n<!-- note -->\n');
  });
});

describe('from-examples overlaps', () => {
  const held = ['# Title\n\nClick **Save changes** to store your profile settings on the server.\n'];
  it('flags a long line shared with a held-out page', () =>
    assert.ok(overlaps('Intro.\n\nClick **Save changes** to store your profile settings on the server.\n', held)));
  it('ignores short shared lines', () => assert.ok(!overlaps('# Title\n\nSomething else entirely here.\n', held)));
  it('ignores shared markup declarations', () => {
    const dt = '<!DOCTYPE task PUBLIC "-//OASIS//DTD DITA Task//EN" "task.dtd">';
    assert.ok(!overlaps(`${dt}\n<task id="a"/>\n`, [`${dt}\n<task id="b"/>\n`]));
  });
});
