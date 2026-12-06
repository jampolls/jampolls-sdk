// Standalone node test for the renderer's security-sensitive helpers: the
// vars filter in applyWidgetVisualOverrides and the esc()/coercion discipline
// in the HTML builders. No test framework or DOM needed; renderer.js is
// loaded in a vm sandbox (it is ESM-only, and this package is CJS-by-default,
// so a plain import cannot reach it from here) and the pure string-returning
// internals are exercised directly.
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, '../src/core/renderer.js'), 'utf8');

const sandbox = { window: undefined };
vm.createContext(sandbox);
vm.runInContext(
  source.replace(/^export /gm, '') +
    '\n;__exports = { esc, applyWidgetVisualOverrides, renderQuizOptions, renderQuizMatching, renderQuizBlocked, renderQuizResults };',
  sandbox
);
const {
  esc,
  applyWidgetVisualOverrides,
  renderQuizOptions,
  renderQuizMatching,
  renderQuizBlocked,
  renderQuizResults,
} = sandbox.__exports;

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

function fakeContainer() {
  const applied = new Map();
  const el = {
    style: { setProperty: (prop, val) => applied.set(prop, val) },
    classList: { toggle: () => {} },
  };
  return {
    applied,
    querySelector: sel => (sel === '.jp-widget' ? el : null),
  };
}

// ── applyWidgetVisualOverrides vars filter ──

test('applies --jp-* custom properties with trimmed values', () => {
  const c = fakeContainer();
  applyWidgetVisualOverrides(c, { '--jp-primary': '  #7c3aed  ', '--JP-Radius': '12px' }, true);
  assert.equal(c.applied.get('--jp-primary'), '#7c3aed');
  assert.equal(c.applied.get('--JP-Radius'), '12px');
});

test('rejects non --jp-* keys (plain properties and foreign custom props)', () => {
  const c = fakeContainer();
  applyWidgetVisualOverrides(
    c,
    {
      'max-width': '480px',
      position: 'fixed',
      inset: '0',
      'z-index': '2147483647',
      '--evil': 'red',
      '--jp': 'red',
      '--jp-bad!': 'red',
    },
    true
  );
  assert.equal(c.applied.size, 0);
});

test('rejects url() and expression() values, any case, after trimming', () => {
  const c = fakeContainer();
  applyWidgetVisualOverrides(
    c,
    {
      '--jp-bg': 'url(https://evil.example/x.png)',
      '--jp-surface': '  URL( //evil.example )',
      '--jp-text': 'Expression(alert(1))',
    },
    true
  );
  assert.equal(c.applied.size, 0);
});

test('non-object and null vars are a no-op', () => {
  const c = fakeContainer();
  applyWidgetVisualOverrides(c, null, true);
  applyWidgetVisualOverrides(c, 'position:fixed', true);
  assert.equal(c.applied.size, 0);
});

// ── esc() ──

test('esc escapes &, <, > and double quotes', () => {
  assert.equal(esc('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(esc('a & b "c"'), 'a &amp; b &quot;c&quot;');
});

test('esc stringifies non-strings and nullish input', () => {
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(42), '42');
});

// ── quiz HTML builders: id coercion and numeric coercion ──

test('renderQuizOptions drops non-numeric option ids from data-id', () => {
  const html = renderQuizOptions(
    { question_type: 'single_choice', options: [{ id: '"><script>x</script>', text: 'A' }] },
    [],
    false
  );
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('data-id=""'));
});

test('renderQuizOptions true/false path coerces data-id the same way', () => {
  const html = renderQuizOptions(
    { question_type: 'true_false', options: [{ id: '7" onmouseover="x', text: 'True' }] },
    [],
    false
  );
  assert.ok(html.includes('data-id=""'));
  assert.ok(!html.includes('onmouseover'));
});

test('renderQuizMatching coerces prompt and option ids in data attributes', () => {
  const html = renderQuizMatching(
    {
      prompts: [{ id: '1" onfocus="x', text: 'P' }],
      match_options: [{ id: '2"><b>', text: 'O' }],
    },
    [],
    null,
    false
  );
  assert.ok(html.includes('data-prompt-id=""'));
  assert.ok(html.includes('data-option-id=""'));
  assert.ok(!html.includes('onfocus'));
});

test('renderQuizBlocked coerces attempt counts to numbers', () => {
  const html = renderQuizBlocked(
    { embed_settings: { show_branding: false } },
    { attempts_used: '<i>1</i>', attempts_allowed: '3' }
  );
  assert.ok(!html.includes('<i>'));
  assert.ok(html.includes('0 of 3'));
});

test('renderQuizBlocked still omits the line when attempts_allowed is null', () => {
  const html = renderQuizBlocked(
    { embed_settings: { show_branding: false } },
    { attempts_used: 1, attempts_allowed: null }
  );
  assert.ok(!html.includes('jp-quiz-blocked-detail'));
});

test('renderQuizResults coerces score fields to numbers', () => {
  const html = renderQuizResults(
    { embed_settings: { reveal_score: true, pass_threshold: null, show_branding: false } },
    {
      percentage_score: 50,
      correct_answers: '<img src=x>',
      total_questions: '10',
      total_score: 'NaNish',
    }
  );
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('0/10 correct'));
  assert.ok(html.includes('0 pts'));
});

console.log(`\n${passed} tests passed`);
