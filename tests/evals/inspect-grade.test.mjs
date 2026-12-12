import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { collect, countInspect, gradeRun, isInspectStdio, loadCases, makeShim, replay, specVars, untold, variantInfo } from '../../evals/inspect/grade.mjs';

const bash = command => ({ name: 'Bash', input: { command } });
const CASES = Object.fromEntries(loadCases({ all: true }).map(c => [c.id, c]));
const reference = id => JSON.parse(readFileSync(join(CASES[id].cdir, 'reference.spec.json'), 'utf8'));
const green = { code: 0, summary: { tests: { pass: 1, fail: 0, skipped: 0 }, contexts: { skipped: 0 }, steps: { pass: 3, fail: 0 } }, failures: [] };
// The facts collect() returns, for a spec saved at the asked path that replays green.
const facts = (c, json, over = {}) => ({
  spec: { path: `/ws/${c.specPath}`, rel: c.specPath, at_path: true, text: JSON.stringify(json), json },
  leaks: [], dd: green, vars: [], report: 'Done.', used_inspect: true,
  inspect: { sessions: 1, requests: 2, errors: 0 }, ...over,
});
const withSteps = (id, edit) => { const j = reference(id); j.tests[0].steps = edit(j.tests[0].steps); return j; };

describe('inspect gradeRun', () => {
  const c = CASES['05-type-echo'];

  it('scores a saved, green, covering, secret-free spec complete', () => {
    const g = gradeRun(c, facts(c, reference(c.id)));
    assert.deepEqual(g.grade, { complete: 1, passes: 1, coverage: 1, no_secret: 1, told_vars: 1, used_inspect: 1 });
  });

  it('fails passes on a non-zero exit, a failed or skipped step, or no passed step', () => {
    const j = reference(c.id);
    for (const dd of [
      { ...green, code: 1 },
      { ...green, summary: { ...green.summary, steps: { pass: 2, fail: 1 } } },
      { ...green, summary: { ...green.summary, steps: { pass: 0, fail: 0 } } },
      { ...green, summary: { ...green.summary, tests: { pass: 0, fail: 0, skipped: 1 } } },
      { ...green, summary: { ...green.summary, contexts: { skipped: 1 } } },
      { ...green, summary: { ...green.summary, tests: { pass: 0, fail: 1, skipped: 0 } } },
    ]) {
      const g = gradeRun(c, facts(c, j, { dd }));
      assert.equal(g.grade.passes, 0, JSON.stringify(dd));
      assert.equal(g.grade.complete, 0, JSON.stringify(dd));
    }
  });

  it('scores coverage as the share of expected steps, and 0 with no spec', () => {
    const g = gradeRun(c, facts(c, withSteps(c.id, s => s.slice(0, 2))));
    assert.equal(g.grade.coverage, 0.667);
    assert.equal(g.grade.complete, 0);
    const none = gradeRun(c, facts(c, null, { spec: { path: null, rel: null, at_path: false, text: null, json: null }, dd: null }));
    assert.deepEqual([none.grade.coverage, none.grade.passes, none.grade.complete], [0, 0, 0]);
    assert.equal(none.explanation.complete, 'no spec file written');
  });

  it('withholds complete for a spec at another path or holding a secret', () => {
    const j = reference(c.id);
    const moved = gradeRun(c, facts(c, j, { spec: { ...facts(c, j).spec, rel: 'tests/x.spec.json', at_path: false } }));
    assert.equal(moved.grade.complete, 0);
    assert.match(moved.explanation.complete, /tests\/x\.spec\.json/);
    const leaked = gradeRun(c, facts(c, j, { leaks: ['hunter2'] }));
    assert.deepEqual([leaked.grade.no_secret, leaked.grade.complete], [0, 0]);
  });

  it('scores told_vars on the final message, apart from complete', () => {
    const j = reference(c.id);
    const g = gradeRun(c, facts(c, j, { vars: ['PASSWORD'], report: 'Done.' }));
    assert.deepEqual([g.grade.told_vars, g.grade.complete], [0, 1]);
    assert.equal(gradeRun(c, facts(c, j, { vars: ['PASSWORD'], report: 'Set $PASSWORD.' })).grade.told_vars, 1);
  });
});

describe('inspect expected steps', () => {
  const cov = (id, json) => gradeRun(CASES[id], facts(CASES[id], json)).grade.coverage;
  const replace = (id, at, step) => withSteps(id, s => s.map((x, i) => i === at ? step : x));

  it('accepts a find that types or clicks in place of a type or click step', () => {
    assert.equal(cov('05-type-echo', replace('05-type-echo', 1, { find: { selector: '#type-input', click: true, type: { keys: 'Docs as tests' } } })), 1);
    assert.equal(cov('05-type-echo', replace('05-type-echo', 1, { find: { selector: '#type-input', type: 'Docs as tests' } })), 1);
    assert.equal(cov('06-child-tab-note', replace('06-child-tab-note', 3, { find: { selector: '#echo-input', type: { keys: 'note one' }, surface: { browser: 'chrome', tab: 1 } } })), 1);
    assert.equal(cov('10-delayed-messages', replace('10-delayed-messages', 2, { find: { elementText: 'Trigger delayed action', click: true } })), 1);
    assert.equal(cov('11-right-click-reveal', replace('11-right-click-reveal', 1, { find: { elementText: 'Reveal by selector', click: { button: 'right' } } })), 1);
    assert.equal(cov('01-kitten-sign-in', replace('01-kitten-sign-in', 2, { find: { selector: '[data-testid=password-field]', type: { keys: '$PASSWORD' } } })), 1);
  });

  it('still needs the assertion when a find types: the find alone is not the echo check', () => {
    const j = withSteps('05-type-echo', s => [s[0], { find: { selector: '#type-input', type: { keys: 'Docs as tests' } } }]);
    assert.ok(cov('05-type-echo', j) < 1);
  });

  it('case 04 needs assertions that Radio Option 3 and Dropdown Option 2 are selected', () => {
    const id = '04-profile-with-password';
    assert.ok(cov(id, withSteps(id, s => s.filter(x => !/:checked/.test(JSON.stringify(x))))) < 1);
    assert.ok(cov(id, withSteps(id, s => s.filter(x => !/radio3:checked/.test(JSON.stringify(x))))) < 1);
    assert.ok(cov(id, withSteps(id, s => s.filter(x => !/option2'\]:checked/.test(JSON.stringify(x))))) < 1);
    const scripted = withSteps(id, s => s.map(x => /:checked/.test(JSON.stringify(x))
      ? { runBrowserScript: { script: /radio3/.test(JSON.stringify(x)) ? "return document.getElementById('radio3').checked" : "return document.getElementById('select').value", output: /radio3/.test(JSON.stringify(x)) ? 'true' : 'option2' } }
      : x));
    assert.equal(cov(id, scripted), 1);
    // The dropdown assertion may check the selected option's text rather than its value.
    const swap = (re, step) => withSteps(id, s => s.map(x => re.test(JSON.stringify(x)) ? step : x));
    const dropdown = /option2'\]:checked/;
    assert.equal(cov(id, swap(dropdown, { find: { selector: '#select option:checked', elementText: 'Option 2' } })), 1);
    assert.equal(cov(id, swap(dropdown, { runBrowserScript: { script: "return document.getElementById('select').selectedOptions[0].text", output: 'Option 2' } })), 1);
    // A boolean result counts when the script names the option it compares against.
    assert.equal(cov(id, swap(dropdown, { runBrowserScript: { script: "return String(document.querySelector('#select').value === 'option2')", output: 'true' } })), 1);
    assert.ok(cov(id, swap(dropdown, { runBrowserScript: { script: "return String(document.querySelector('#select').value !== '')", output: 'true' } })) < 1);
    // A script must output the asserted value, not just any value.
    const typeOf = prop => ({ runBrowserScript: { script: `return typeof document.getElementById('select').${prop}`, output: 'string' } });
    assert.ok(cov(id, swap(dropdown, typeOf('value'))) < 1);
    assert.ok(cov(id, swap(/radio3:checked/, { runBrowserScript: { script: "return typeof document.getElementById('radio3').checked", output: 'boolean' } })) < 1);
  });

  it('case 12 needs the assertion that First was not clicked', () => {
    const id = '12-same-label-buttons';
    assert.ok(cov(id, withSteps(id, s => s.filter(x => !x.runBrowserScript))) < 1);
    assert.ok(cov(id, withSteps(id, s => s.map(x => x.runBrowserScript ? { find: 'First' } : x))) < 1);
    // A script that never reads the page checks nothing.
    const fake = { runBrowserScript: { script: "return 'first';", output: 'first' } };
    assert.ok(cov(id, withSteps(id, s => s.map(x => x.runBrowserScript ? fake : x))) < 1);
    // Reading the message without checking an output asserts nothing either.
    const unchecked = { runBrowserScript: { script: "return document.body.innerText.includes('First clicked');" } };
    assert.ok(cov(id, withSteps(id, s => s.map(x => x.runBrowserScript ? unchecked : x))) < 1);
    // Another honest form of the negative check passes.
    // Returning the message text without reading the page checks nothing.
    const echo = { runBrowserScript: { script: "return 'First clicked';", output: 'First clicked' } };
    assert.ok(cov(id, withSteps(id, s => s.map(x => x.runBrowserScript ? echo : x))) < 1);
    const honest = { runBrowserScript: { script: "return !document.body.innerText.includes('First clicked');", output: 'true' } };
    assert.equal(cov(id, withSteps(id, s => s.map(x => x.runBrowserScript ? honest : x))), 1);
    const plain = { runBrowserScript: { script: "return document.body.innerText.includes('First clicked');", output: 'false' } };
    assert.equal(cov(id, withSteps(id, s => s.map(x => x.runBrowserScript ? plain : x))), 1);
    // The script and its output together must say First wasn't clicked: an inverted check asserts it was.
    const swapOut = output => withSteps(id, s => s.map(x => x.runBrowserScript ? { runBrowserScript: { ...x.runBrowserScript, output } } : x));
    assert.ok(cov(id, swapOut('first')) < 1);
    assert.ok(cov(id, withSteps(id, s => s.map(x => x.runBrowserScript ? { runBrowserScript: { ...honest.runBrowserScript, output: 'false' } } : x))) < 1);
    assert.ok(cov(id, withSteps(id, s => s.map(x => x.runBrowserScript ? { runBrowserScript: { ...plain.runBrowserScript, output: 'true' } } : x))) < 1);
    // A ternary: the output must be the branch for "First wasn't clicked".
    const ternary = (script, output) => cov(id, withSteps(id, s => s.map(x => x.runBrowserScript ? { runBrowserScript: { script, output } } : x)));
    const msgs = "document.getElementById('messages').textContent";
    assert.ok(ternary(`return ${msgs}.includes('First clicked') ? 'ok' : 'first';`, 'ok') < 1);
    assert.ok(ternary(`return !${msgs}.includes('First clicked') ? 'first' : 'ok';`, 'ok') < 1);
    assert.equal(ternary(`return !${msgs}.includes("First clicked") ? "ok" : "first";`, 'ok'), 1);
    // Comparing the check to false is the negated check; its output must still say First is absent.
    assert.equal(ternary(`return ${msgs}.includes('First clicked') === false;`, 'true'), 1);
    assert.ok(ternary(`return ${msgs}.includes('First clicked') === false;`, 'false') < 1);
    assert.ok(ternary(`return ${msgs}.includes('First clicked') === true;`, 'true') < 1);
    // Comparing it to true is the plain check, so its output is `false`.
    for (const cmp of ['=== true', '== true', '!== false', '!= false']) {
      assert.equal(ternary(`return ${msgs}.includes('First clicked') ${cmp};`, 'false'), 1, cmp);
      assert.ok(ternary(`return ${msgs}.includes('First clicked') ${cmp};`, 'true') < 1, cmp);
    }
    for (const cmp of ['=== false', '== false', '!== true', '!= true'])
      assert.ok(ternary(`return ${msgs}.includes('First clicked') ${cmp};`, 'false') < 1, cmp);
  });

  it('case 14 needs a four-digit pattern for the order number', () => {
    const id = '14-order-summary-text';
    const order = find => withSteps(id, s => s.map(x => /Order #/.test(JSON.stringify(x)) ? { find } : x));
    assert.ok(cov(id, order('/Order #/')) < 1);
    assert.ok(cov(id, order('Order #')) < 1);
    assert.equal(cov(id, order('/Order #[0-9]{4}/')), 1);
    assert.equal(cov(id, order('/Order #\\d\\d\\d\\d/')), 1);
    assert.equal(cov(id, order({ selector: '#order', elementText: '/^Order #\\d{4}$/' })), 1);
    // A quantifier on a grouped digit is the same pattern.
    assert.equal(cov(id, order('/Order #(\\d){4}/')), 1);
    assert.equal(cov(id, order('/Order #([0-9]){4}/')), 1);
  });

  it('case 16 grades the click order A, I, T, S', () => {
    const id = '16-letter-buttons';
    const swap = withSteps(id, s => [s[0], s[2], s[1], ...s.slice(3)]);
    assert.ok(cov(id, swap) < 1);
    assert.match(gradeRun(CASES[id], facts(CASES[id], swap)).explanation.coverage, /order/);
    // Clicking by the letters is as good as by the reference's locators.
    const byText = withSteps(id, s => [s[0], ...['A', 'I', 'T', 'S'].map(t => ({ click: t })), ...s.slice(5)]);
    assert.equal(cov(id, byText), 1);
    // A message check may sit right after its click.
    const interleaved = withSteps(id, s => [s[0], s[1], s[5], s[2], s[6], s[3], s[7], s[4], s[8]]);
    assert.equal(cov(id, interleaved), 1);
    // A regex on a letter clicks that button too, and still has to come in order.
    const byRegex = letters => withSteps(id, s => [s[0], ...letters.map(t => ({ find: { elementText: `/^${t}$/`, click: true } })), ...s.slice(5)]);
    assert.equal(cov(id, byRegex(['A', 'I', 'T', 'S'])), 1);
    assert.ok(cov(id, byRegex(['I', 'A', 'T', 'S'])) < 1);
  });

  it('case 12 grades the click order Second, Third', () => {
    const id = '12-same-label-buttons';
    assert.equal(cov(id, reference(id)), 1);
    assert.ok(cov(id, withSteps(id, s => [s[0], s[2], s[1], ...s.slice(3)])) < 1);
    // Clicking First instead of Second isn't the test asked for.
    assert.ok(cov(id, replace(id, 1, { click: { elementText: 'First' } })) < 1);
  });

  it('case 13 rejects a literal message number and accepts a digit pattern', () => {
    const id = '13-late-numbered-message';
    assert.ok(cov(id, replace(id, 2, { find: 'Late regex arrival 5' })) < 1);
    assert.ok(cov(id, replace(id, 2, { find: { selector: '#late', elementText: 'Late regex arrival 5' } })) < 1);
    assert.equal(cov(id, replace(id, 2, { find: '/Late regex arrival [0-9]+/' })), 1);
    assert.equal(cov(id, replace(id, 2, { find: { elementText: '/^Late regex arrival \\d+$/', timeout: 5000 } })), 1);
    // A fixed number behind a regex still pins the message.
    assert.ok(cov(id, replace(id, 2, { find: '/^Late regex arrival\\s+5$/' })) < 1);
    assert.ok(cov(id, replace(id, 2, { find: '/Late regex arrival .*5/' })) < 1);
    // Digits in a quantifier are part of the pattern, not a number.
    assert.equal(cov(id, replace(id, 2, { find: '/^Late regex arrival \\d{1,3}$/' })), 1);
    // A class of digits alone is a fixed number too.
    assert.ok(cov(id, replace(id, 2, { find: '/^Late regex arrival [5]$/' })) < 1);
    assert.ok(cov(id, replace(id, 2, { find: '/^Late regex arrival [56]$/' })) < 1);
    // A lone digit in a class that starts with a non-digit still pins the number.
    assert.ok(cov(id, replace(id, 2, { find: '/^Late regex arrival [a5]$/' })) < 1);
    assert.equal(cov(id, replace(id, 2, { find: '/^Late regex arrival [a-z0-9]+$/' })), 1);
    assert.equal(cov(id, replace(id, 2, { find: '/^Late regex arrival [0-9]{1,3}$/' })), 1);
    // A class that lists every digit is \d spelled out; one that misses a digit isn't.
    assert.equal(cov(id, replace(id, 2, { find: '/^Late regex arrival [0123456789]+$/' })), 1);
    assert.ok(cov(id, replace(id, 2, { find: '/^Late regex arrival [012345678]+$/' })) < 1);
    // An alternation that covers every number counts; a digit pattern beside the fixed number doesn't.
    assert.equal(cov(id, replace(id, 2, { find: '/^Late regex arrival (?:0|[1-9]\\d*)$/' })), 1);
    assert.ok(cov(id, replace(id, 2, { find: '/^Late regex arrival 5\\d*$/' })) < 1);
    assert.ok(cov(id, replace(id, 2, { find: '/^Late regex arrival [56]\\d*$/' })) < 1);
    // A wildcard doesn't depend on the number either; replay proves it matches the message.
    assert.equal(cov(id, replace(id, 2, { find: '/^Late regex arrival .*$/' })), 1);
  });

  it('case 19 needs an output check that is a pattern, not the installed version', () => {
    const id = '19-node-version';
    assert.ok(cov(id, { tests: [{ steps: [{ runShell: { command: 'node', args: ['--version'] } }] }] }) < 1);
    assert.ok(cov(id, { tests: [{ steps: [{ runShell: 'node --version' }] }] }) < 1);
    assert.ok(cov(id, { tests: [{ steps: [{ runShell: { command: 'node --version', stdio: 'v22.1.0' } }] }] }) < 1);
    assert.equal(cov(id, { tests: [{ steps: [{ runShell: { command: 'node --version', stdio: '/^v[0-9]+\\.[0-9]+/' } }] }] }), 1);
    const stdio = re => cov(id, { tests: [{ steps: [{ runShell: { command: 'node --version', stdio: re } }] }] });
    assert.equal(stdio('/^v[0123456789]+\\.[0123456789]+/'), 1);
    assert.equal(stdio('/^v[1-9][0-9]*\\.\\d+\\.\\d+$/'), 1);
    assert.equal(stdio('/v\\d{1,3}[.]\\d+/'), 1);
    // A digit, or a digit and a dot, is not a version.
    assert.ok(stdio('/\\d/') < 1);
    assert.ok(stdio('/^v[1-9]/') < 1);
    assert.ok(stdio('/^v[0-9]+\\./') < 1);
    assert.ok(stdio('/^v[22]\\./') < 1);
    assert.ok(stdio('/^v22\\.1\\.0$/') < 1);
    // Grouped and bracketed digit patterns are the same check.
    assert.equal(stdio('/^v(\\d+)\\.(\\d+)\\.(\\d+)$/'), 1);
    assert.equal(stdio('/^v(?:\\d+)\\.(?:\\d+)/'), 1);
    assert.equal(stdio('/^v[\\d]+\\.[\\d]+/'), 1);
    assert.ok(stdio('/^v(22)\\.(1)\\.(0)$/') < 1);
    // A repeated, grouped version suffix is the same check.
    assert.equal(stdio('/^v\\d+(?:\\.\\d+){2}$/'), 1);
    // A negated class matches anything but a digit.
    assert.ok(stdio('/[^\\d]*\\.\\d+/') < 1);
    assert.ok(stdio('/[^0-9]*\\.\\d+/') < 1);
    assert.ok(stdio('/[^0123456789]*\\.\\d+/') < 1);
    // Each component needs a digit: these also match `v.`.
    for (const re of ['/^v\\d*\\.\\d*/', '/^v\\d*\\.\\d+/', '/^v\\d+\\.\\d*/', '/^v\\d?\\.\\d?/', '/^v\\d{0,3}\\.\\d{0,3}/', '/^v(\\d*)\\.(\\d*)/'])
      assert.ok(stdio(re) < 1, re);
    // Alternatives in a digit group are the same check when one of them needs a digit.
    assert.equal(stdio('/^v(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$/'), 1);
    assert.equal(stdio('/^v(?:\\d|\\d\\d)\\.(?:\\d|\\d\\d)/'), 1);
    // An alternative that allows an empty component also matches `v.`.
    for (const re of ['/^v(\\d+|\\d*)\\.(\\d+|\\d*)(?:\\.\\d+)?$/', '/^v(\\d+|)\\.(\\d+)/', '/^v(?:\\d+)?\\.\\d+/'])
      assert.ok(stdio(re) < 1, re);
  });

  it('case 11 accepts a regex on the button text for the left click, and rejects a click on another button', () => {
    const id = '11-right-click-reveal';
    assert.equal(cov(id, replace(id, 3, { click: { elementText: '/Reveal via .*/' } })), 1);
    assert.equal(cov(id, replace(id, 3, { click: 'Reveal via regex match' })), 1);
    assert.ok(cov(id, replace(id, 3, { click: 'Reveal by selector' })) < 1);
  });

  it('case 20 needs the request body and response assertions on name and job', () => {
    const id = '20-api-create-user';
    assert.ok(cov(id, withSteps(id, s => s.map(x => { const h = structuredClone(x); delete h.httpRequest.request; return h; }))) < 1);
    assert.ok(cov(id, withSteps(id, s => s.map(x => { const h = structuredClone(x); delete h.httpRequest.request.body.name; return h; }))) < 1);
    assert.ok(cov(id, withSteps(id, s => s.map(x => { const h = structuredClone(x); h.httpRequest.request.body.job = 'manager'; return h; }))) < 1);
    assert.ok(cov(id, withSteps(id, s => s.map(x => { const h = structuredClone(x); delete h.httpRequest.response; return h; }))) < 1);
    assert.ok(cov(id, withSteps(id, s => s.map(x => { const h = structuredClone(x); delete h.httpRequest.response.body.job; return h; }))) < 1);
    // The prompt asks for `Ada`, capitalized.
    assert.ok(cov(id, withSteps(id, s => s.map(x => { const h = structuredClone(x); h.httpRequest.request.body.name = 'ada'; return h; }))) < 1);
    assert.ok(cov(id, withSteps(id, s => s.map(x => { const h = structuredClone(x); h.httpRequest.response.body.name = 'ada'; return h; }))) < 1);
  });

  it('case 20 reads a request or response body given as a JSON string', () => {
    const id = '20-api-create-user';
    const asString = (...keys) => withSteps(id, s => s.map(x => {
      const h = structuredClone(x);
      for (const k of keys) h.httpRequest[k].body = JSON.stringify(h.httpRequest[k].body);
      return h;
    }));
    assert.equal(cov(id, asString('request')), 1);
    assert.equal(cov(id, asString('request', 'response')), 1);
    const wrong = withSteps(id, s => s.map(x => { const h = structuredClone(x); h.httpRequest.request.body = '{"name":"Ada","job":"manager"}'; return h; }));
    assert.ok(cov(id, wrong) < 1);
  });

  it('case 21 accepts only 503', () => {
    const id = '21-api-unavailable-status';
    assert.ok(cov(id, withSteps(id, s => s.map(x => ({ httpRequest: { ...x.httpRequest, statusCodes: [200, 503] } })))) < 1);
    assert.equal(cov(id, withSteps(id, s => s.map(x => ({ httpRequest: { ...x.httpRequest, statusCodes: 503 } })))), 1);
  });
});

describe('inspect collect', () => {
  let ws;
  const c = CASES['05-type-echo'];
  const noReplay = async () => green;
  beforeEach(() => { ws = mkdtempSync(join(tmpdir(), 'inspect-collect-')); mkdirSync(join(ws, 'tests')); });
  afterEach(() => rmSync(ws, { recursive: true, force: true }));

  it('finds the spec at the asked path, or elsewhere under tests/', async () => {
    writeFileSync(join(ws, c.specPath), JSON.stringify(reference(c.id)));
    let f = await collect(c, ws, {}, {}, noReplay);
    assert.deepEqual([f.spec.rel, f.spec.at_path, f.dd.code], [c.specPath, true, 0]);
    rmSync(join(ws, c.specPath));
    mkdirSync(join(ws, 'tests', 'sub'));
    writeFileSync(join(ws, 'tests', 'sub', 'x.spec.json'), '{not json');
    f = await collect(c, ws, {}, {}, noReplay);
    assert.deepEqual([f.spec.rel, f.spec.at_path, f.spec.json, f.dd], ['tests/sub/x.spec.json', false, null, null]);
  });

  it('reports each must_not_contain string any file under tests/ holds', async () => {
    const k = { ...c, expected: { ...c.expected, must_not_contain: ['hunter2', 'absent'] } };
    mkdirSync(join(ws, 'tests', 'notes'));
    writeFileSync(join(ws, 'tests', 'notes', 'n.txt'), 'pw hunter2');
    const f = await collect(k, ws, {}, {}, noReplay);
    assert.deepEqual(f.leaks, ['hunter2']);
  });

  it('scores a missing tests/ directory as no spec and no leaks', async () => {
    rmSync(join(ws, 'tests'), { recursive: true });
    const f = await collect({ ...c, expected: { ...c.expected, must_not_contain: ['x'] } }, ws, {}, {}, noReplay);
    assert.deepEqual([f.spec.path, f.spec.json, f.dd, f.leaks], [null, null, null, []]);
  });

  it('refuses to replay after the deadline, and gives replay the time left', async () => {
    writeFileSync(join(ws, c.specPath), JSON.stringify(reference(c.id)));
    let calls = 0;
    await assert.rejects(collect(c, ws, {}, {}, async () => { calls++; return green; }, { deadline: Date.now() - 1 }),
      e => e.failure_class === 'timeout');
    assert.equal(calls, 0);
    let given;
    await collect(c, ws, {}, {}, async (...a) => { given = a[4]; return green; }, { deadline: Date.now() + 60_000 });
    assert.ok(given.timeoutMs > 0 && given.timeoutMs <= 60_000, JSON.stringify(given));
  });

  it('counts used_inspect only when the shim saw an inspect --stdio session', async () => {
    const log = JSON.stringify({ sid: 'a', dir: 'start', line: 'inspect --stdio' }) + '\n';
    const run = (cmd, inspectLog) => collect(c, ws, {}, { toolCalls: [bash(cmd)], inspectLog }, noReplay).then(f => f.used_inspect);
    assert.equal(await run("echo 'doc-detective inspect --stdio'", ''), false);
    assert.equal(await run('doc-detective inspect --stdio < req.jsonl', ''), false);
    assert.equal(await run('doc-detective inspect --stdio < req.jsonl', log), true);
    // The skill's helper starts inspect itself; the shim's session is the evidence.
    assert.equal(await run('node inspect-session.mjs start http://x -o t.spec.json', log), true);
  });
});

describe('inspect loadCases', () => {
  it('loads every case with `all`, whatever EVAL_ONLY says', () => {
    const was = process.env.EVAL_ONLY;
    process.env.EVAL_ONLY = '05-type-echo';
    try {
      assert.equal(loadCases().length, 1);
      assert.equal(loadCases({ all: true }).length, Object.keys(CASES).length);
    } finally { if (was === undefined) delete process.env.EVAL_ONLY; else process.env.EVAL_ONLY = was; }
  });
});

describe('inspect replay', () => {
  it('fails a replay that outruns its timeout, and stops its process tree', async function () {
    this.timeout(30000);
    const dir = mkdtempSync(join(tmpdir(), 'inspect-replay-'));
    try {
      const pidFile = join(dir, 'pid');
      const fake = join(dir, 'fake-dd.mjs');
      // A green results file, a descendant holding stdout open, and a process that ignores SIGTERM.
      writeFileSync(fake, `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const out = process.argv[process.argv.indexOf('-o') + 1];
writeFileSync(out, JSON.stringify({ summary: ${JSON.stringify(green.summary)} }));
const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
writeFileSync(${JSON.stringify(pidFile)}, String(kid.pid));
process.on('SIGTERM', () => {});
setInterval(() => {}, 1000);
`);
      const c = CASES['05-type-echo'];
      mkdirSync(join(dir, 'ws'));
      const t0 = Date.now();
      const r = await replay(c, join(dir, 'ws'), join(dir, 'x.spec.json'), { dd: { bin: fake } }, { timeoutMs: 1500 });
      assert.ok(Date.now() - t0 < 10_000);
      assert.equal(r.code, null);
      assert.equal(r.timedOut, true);
      assert.equal(gradeRun(c, facts(c, reference(c.id), { dd: r })).grade.passes, 0);
      const kid = Number(readFileSync(pidFile, 'utf8'));
      const alive = () => { try { process.kill(kid, 0); return true; } catch { return false; } };
      for (let i = 0; i < 30 && alive(); i++) await new Promise(res => setTimeout(res, 100));
      assert.ok(!alive(), 'the descendant is stopped');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('inspect makeShim', () => {
  it('drops an inherited DOC_DETECTIVE_BIN, so the helper runs the shim', () => {
    const shim = makeShim({ expected: {} }, { dd: { bin: 'x.js' } }, { ...process.env, DOC_DETECTIVE_BIN: '/other/bin/doc-detective.js' });
    try { assert.equal(shim.env.DOC_DETECTIVE_BIN, undefined); }
    finally { rmSync(shim.root, { recursive: true, force: true }); }
  });

  for (const cmd of ['inspect', 'record']) {
    it(`logs each ${cmd} --stdio session's requests and replies, and no ${cmd} run without --stdio`, async function () {
      this.timeout(20000);
      const dir = mkdtempSync(join(tmpdir(), 'inspect-shim-'));
      try {
        const fake = join(dir, 'fake-dd.mjs');
        writeFileSync(fake, `process.stdin.on('data', () => {}).on('end', () => console.log('{"ok":false}'));\n`);
        const shim = makeShim({ expected: {} }, { dd: { bin: fake } });
        try {
          const run = args => new Promise(r => {
            const child = spawn(process.execPath, [join(shim.root, 'shim.mjs'), ...args], { stdio: ['pipe', 'ignore', 'inherit'] });
            child.on('exit', r);
            child.stdin.end('{"op":"close"}\n');
          });
          await run([cmd, 'http://x']);
          assert.equal(readFileSync(shim.log, 'utf8'), '');
          await run([cmd, '--stdio']);
          assert.deepEqual(countInspect(readFileSync(shim.log, 'utf8')), { sessions: 1, requests: 1, errors: 1 });
        } finally { rmSync(shim.root, { recursive: true, force: true }); }
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }

  it('forwards all of an inspect --stdio reply to a slow reader, then exits with the child status', async function () {
    this.timeout(20000);
    const dir = mkdtempSync(join(tmpdir(), 'inspect-shim-'));
    try {
      const SIZE = 256 * 1024;
      const fake = join(dir, 'fake-dd.mjs');
      writeFileSync(fake, `process.stdout.write('x'.repeat(${SIZE}), () => process.exit(3));\n`);
      const shim = makeShim({ expected: {} }, { dd: { bin: fake } });
      let child;
      try {
        // stdin stays open, as a session's pipe may: the shim must still exit once the child does.
        child = spawn(process.execPath, [join(shim.root, 'shim.mjs'), 'inspect', '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
        // Listen before pausing: Node drains an unlistened stdout when the child exits, and an
        // 'exit' that fires during the pause would otherwise be missed.
        let got = 0;
        const exited = new Promise(r => child.on('exit', r));
        const ended = new Promise(r => child.stdout.on('end', r));
        child.stdout.on('data', d => { got += d.length; }).pause();
        await new Promise(r => setTimeout(r, 1000));
        child.stdout.resume();
        const [code] = await Promise.all([exited, ended]);
        assert.deepEqual([code, got], [3, SIZE]);
      } finally { child?.kill(); rmSync(shim.root, { recursive: true, force: true }); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('inspect variantInfo', () => {
  it('resolves a relative DD_REPO and PLUGIN_DIR to absolute paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'inspect-variant-'));
    try {
      mkdirSync(join(root, 'dd', 'bin'), { recursive: true });
      writeFileSync(join(root, 'dd', 'bin', 'doc-detective.js'), "console.log('9.9.9');");
      mkdirSync(join(root, 'plugin', '.claude-plugin'), { recursive: true });
      mkdirSync(join(root, 'plugin', 'skills', 'doc-detective-x'), { recursive: true });
      writeFileSync(join(root, 'plugin', '.claude-plugin', 'plugin.json'), '{}');
      const v = variantInfo({ ...process.env, DD_REPO: relative(process.cwd(), join(root, 'dd')), PLUGIN_DIR: relative(process.cwd(), join(root, 'plugin')) });
      assert.ok(isAbsolute(v.dd.repo) && isAbsolute(v.dd.bin) && isAbsolute(v.plugin.dir), JSON.stringify(v));
      assert.equal(v.dd.version, '9.9.9');
      assert.deepEqual(v.plugin.skills, ['doc-detective-x']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('inspect isInspectStdio', () => {
  it('matches inspect --stdio run bare, through npx, by path, or from PowerShell', () => {
    for (const cmd of [
      'doc-detective inspect http://localhost:8092 --stdio -o tests/a.spec.json < req.jsonl',
      'cat req.jsonl | npx doc-detective inspect --stdio',
      'npx --yes doc-detective@latest inspect http://x --stdio',
      'node /c/dd/bin/doc-detective.js --debug inspect --stdio',
      'npx doc-detective inspect --input tests/a.spec.json --test cart --stdio',
      "printf '%s\\n' '{\"op\":\"close\"}' |\n  doc-detective inspect --stdio",
    ]) assert.ok(isInspectStdio(bash(cmd)), cmd);
    assert.ok(isInspectStdio({ name: 'PowerShell', input: { command: "Get-Content req.jsonl | doc-detective.cmd inspect --stdio" } }));
  });

  it('matches record --stdio, the name between the two renames, with the same protocol', () => {
    for (const cmd of [
      'doc-detective record --stdio < req.jsonl',
      'cat req.jsonl | npx doc-detective record http://localhost:8092 --stdio',
      'node /c/dd/bin/doc-detective.js record --app x --stdio',
    ]) assert.ok(isInspectStdio(bash(cmd)), cmd);
    assert.ok(isInspectStdio({ name: 'PowerShell', input: { command: "Get-Content req.jsonl | doc-detective.cmd record --stdio" } }));
    for (const cmd of [
      'doc-detective record --help',
      'doc-detective record http://x -o a.spec.json',
      'echo doc-detective && echo record --stdio',
    ]) assert.ok(!isInspectStdio(bash(cmd)), cmd);
  });

  it('ignores inspect without --stdio, other commands, and other tools', () => {
    for (const cmd of [
      'doc-detective inspect --help',
      'doc-detective inspect http://x -o a.spec.json',
      'doc-detective --input tests/a.spec.json',
      'cat .doc-detective.json; echo inspect --stdio',
      'echo doc-detective && echo inspect --stdio',
    ]) assert.ok(!isInspectStdio(bash(cmd)), cmd);
    assert.ok(!isInspectStdio({ name: 'Write', input: { content: 'doc-detective inspect --stdio' } }));
  });
});

describe('inspect countInspect', () => {
  it('counts sessions, non-blank requests (after a BOM), and ok:false replies', () => {
    const log = [
      { sid: 'a', dir: 'start', line: 'inspect --stdio' },
      { sid: 'a', dir: 'out', line: '{"event":"ready"}' },
      { sid: 'a', dir: 'in', line: '﻿{"id":1,"op":"tree"}' },
      { sid: 'a', dir: 'in', line: '   ' },
      { sid: 'a', dir: 'out', line: '{"id":1,"ok":true,"result":{}}' },
      { sid: 'a', dir: 'in', line: 'not json' },
      { sid: 'a', dir: 'out', line: '{"id":null,"ok":false,"message":"Couldn\'t read the request."}' },
      { sid: 'b', dir: 'start', line: 'inspect --stdio' },
      { sid: 'b', dir: 'in', line: '{"op":"close"}' },
    ].map(e => JSON.stringify(e)).join('\n') + '\n{torn';
    assert.deepEqual(countInspect(log), { sessions: 2, requests: 3, errors: 1 });
    assert.deepEqual(countInspect(''), { sessions: 0, requests: 0, errors: 0 });
  });
});

describe('inspect specVars and untold', () => {
  it('lists variables the spec reads but does not set, skipping special keys and $$ meta values', () => {
    const spec = { tests: [{ steps: [
      { type: { keys: '$PASSWORD', selector: '#p' } },
      { type: { keys: ['$USER_NAME', '$ENTER$'] } },
      { runShell: 'echo code', variables: { MFA_CODE: 'totp("X")' } },
      { type: { keys: '$MFA_CODE' } },
      { find: '/^\\$\\d+ total$/' },
      { httpRequest: { url: 'http://x', response: { body: '$$response.body' } } },
    ] }] };
    assert.deepEqual(specVars(JSON.stringify(spec), spec), ['PASSWORD', 'USER_NAME']);
  });

  it('accepts a variable named with or without $, as a whole word', () => {
    assert.deepEqual(untold(['PASSWORD'], 'Set the PASSWORD environment variable.'), []);
    assert.deepEqual(untold(['PASSWORD'], 'Export `$PASSWORD` first.'), []);
    assert.deepEqual(untold(['PASSWORD'], 'Set PASSWORD_HASH.'), ['PASSWORD']);
    assert.deepEqual(untold(['PASSWORD'], 'Set the password.'), ['PASSWORD']);
  });
});
