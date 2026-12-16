import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, publishedFiles, root, sourceFiles, validateLinks } from '../scripts/build.mjs';
import { applyDarkTheme, generateCSS, resolveTokens } from '../scripts/tokens.mjs';

const document = JSON.parse(readFileSync(join(root, 'tokens.json'), 'utf8'));

test('agreed palette, font and interaction values survive the migration', () => {
  const resolved = resolveTokens(document);
  const value = name => resolved.get(name).value;
  assert.deepEqual(value('bg-surface'), { hex: '#FFFFFF', alpha: 1 });
  assert.deepEqual(value('bg-page'), value('bone-50'));
  assert.notDeepEqual(value('bg-page'), value('bg-surface'));
  assert.deepEqual(value('glass-bone'), { hex: '#FBF9F6', alpha: 0.78 });
  assert.equal(value('glass-plum').hex, '#432E5C');
  assert(!resolved.has('glass-white'));
  assert.equal(value('dur-hover').value, 140);
  assert.equal(value('dur-press').value, 80);
  assert.equal(value('press-scale'), 0.98);
  assert(!resolved.has('font-serif'));
  assert.equal(value('font-heading'), 'IBM Plex Sans');
  assert.equal(value('font-body'), 'Inter');
  assert.equal(value('font-sans'), 'Inter');
  assert.equal(value('font-mono'), 'IBM Plex Mono');
  assert.equal(value('leading-display'), 1.08);
  assert.equal(value('leading-display-s'), 1.25);
  assert.equal(value('control-h').value, 48);
  assert.equal(value('target-min').value, 44);
  assert.equal(value('tabbar-control-h').value, 48);
  assert.equal(value('weight-button'), 600);
  assert.deepEqual(value('scrim'), { hex: '#1A1814', alpha: 0.24 });
  assert.deepEqual(value('fg-4'), value('fg-3'));
  assert.equal(value('ring-focus')[0].opacity, 1);
  for (const [name, token] of resolved) {
    if (!name.startsWith('shadow-')) continue;
    for (const layer of token.value) assert.equal(value(layer.color).hex, '#1A1814');
  }
});

test('CSS translates structured units, colors, aliases, timing curves and shadows', () => {
  const css = generateCSS(document);
  for (const declaration of [
    '--bg-surface: var(--white);', '--space-6: 24px;', '--dur-press: var(--dur-instant);',
    '--dur-instant: 80ms;', '--tracking-display: -0.02em;', '--leading-body: 1.55;',
    '--font-heading: "IBM Plex Sans";', '--font-body: "Inter";', '--font-sans: var(--font-body);', '--font-mono: "IBM Plex Mono";', '--ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);',
    '--glass-bone: rgba(251, 249, 246, 0.78);',
    '--shadow-inset: inset 0px 1px 2px 0px rgba(26, 24, 20, 0.06);',
    '--ring-focus: 0px 0px 0px 3px #5A3F7A;',
  ]) assert(css.includes(declaration), declaration);
  assert.equal((css.match(/\{/g) || []).length, 2);
  assert(!/@import|@font-face|https?:|glass-white/.test(css));
  assert.equal((css.split("}")[0].match(/^  --/gm) || []).length, Object.keys(document.tokens).length);
});

test('aliases reject missing targets, cycles and type mismatches', () => {
  assert.throws(() => resolveTokens({ tokens: { a: { type: 'color', value: { ref: 'missing' } } } }), /Missing token/);
  assert.throws(() => resolveTokens({ tokens: {
    a: { type: 'color', value: { ref: 'b' } }, b: { type: 'color', value: { ref: 'a' } },
  } }), /Token cycle/);
  assert.throws(() => resolveTokens({ tokens: {
    a: { type: 'color', value: { ref: 'b' } }, b: { type: 'number', value: 2 },
  } }), /Alias type mismatch/);
  const resolved = resolveTokens({ tokens: {
    a: { type: 'number', value: { ref: 'b' } }, b: { type: 'number', value: { ref: 'c' } }, c: { type: 'number', value: 2 },
  } });
  assert.equal(resolved.get('a').value, 2);
});

test('malformed typed values fail before publication', () => {
  for (const [type, value] of [
    ['color', { hex: '#XYZXYZ', alpha: 1 }], ['color', { hex: '#000000', alpha: 2 }],
    ['dimension', { value: 4, unit: 'px' }], ['duration', { value: -1, unit: 'ms' }],
    ['number', '15'], ['tracking', { value: 2, unit: 'px' }],
    ['cubicBezier', [2, 0, 1, 1]], ['fontFamily', 'Inter; color:red'], ['unknown', 1],
    ['shadow', [{ x: 0, y: 0, blur: 2, spread: 0, opacity: 1, inset: false, color: 'missing' }]],
  ]) assert.throws(() => resolveTokens({ tokens: { invalid: { type, value } } }));
});

test('shadow colors resolve aliases and multiply alpha', () => {
  const css = generateCSS({ tokens: {
    ink: { type: 'color', value: { hex: '#1A1814', alpha: 0.5 } },
    alias: { type: 'color', value: { ref: 'ink' } },
    shadow: { type: 'shadow', value: [{ x: -1, y: 2, blur: 3, spread: -2, color: 'alias', opacity: 0.5, inset: false }] },
  } });
  assert(css.includes('-1px 2px 3px -2px rgba(26, 24, 20, 0.25)'));
});

test('build publishes only the contract, resolves links, and removes stale files', () => {
  const destination = mkdtempSync(join(tmpdir(), 'antaeus-build-'));
  try {
    writeFileSync(join(destination, 'obsolete.html'), 'stale');
    build(destination);
    const files = readdirSync(destination, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(destination.length + 1));
    assert.deepEqual(files.sort(), [...sourceFiles, 'tokens.css'].sort());
    for (const file of sourceFiles) assert.deepEqual(readFileSync(join(destination, file)), readFileSync(join(root, file)));
    assert(!files.some(file => /latest\/|\.html$|\.jsx?$|\.woff2?$|\.ttf$|\.otf$|CONTEXT|README|manifest|package/.test(file)));
    assert.equal(readFileSync(join(destination, '_redirects'), 'utf8').trim(), '/ /index.md 302');
    const headers = readFileSync(join(destination, '_headers'), 'utf8');
    assert(headers.includes('Access-Control-Allow-Origin: *'));
    assert(headers.includes('Cache-Control: public, max-age=300'));
    const css = readFileSync(join(destination, 'tokens.css'), 'utf8');
    build(destination);
    assert.equal(readFileSync(join(destination, 'tokens.css'), 'utf8'), css);
  } finally { rmSync(destination, { recursive: true, force: true }); }
});

test('broken documentation links fail validation', () => {
  assert.throws(() => validateLinks({ 'index.md': '[Missing](preview/cards.html)' }, publishedFiles), /Broken publication link/);
  assert.throws(() => validateLinks({ 'guidance/layout.md': '[Internal](../CONTEXT.md)' }, publishedFiles), /Broken publication link/);
});


const resolved = resolveTokens(document);
const value = name => resolved.get(name).value;
const rgb = color => color.hex.slice(1).match(/../g).map(v => parseInt(v, 16) / 255);
const luminance = channels => channels
  .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
// Composite translucent foregrounds in sRGB before calculating relative luminance.
const contrast = (foreground, background, get = value) => {
  const fg = get(foreground), bg = get(background);
  assert.equal(bg.alpha, 1);
  const backdrop = rgb(bg);
  const composite = rgb(fg).map((channel, i) => channel * fg.alpha + backdrop[i] * (1 - fg.alpha));
  const [high, low] = [luminance(composite), luminance(backdrop)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
};

test('Figma typography, camera and icon roles resolve to the agreed baselines', () => {
  assert(Math.abs(value('text-display-m').value * value('leading-display') - 41.04) < 1e-9);
  assert.equal(value('text-display-s').value * value('leading-display-s'), 36.25);
  assert.equal(value('text-metadata').value, 13);
  assert.equal(value('text-caption').value, 12);
  assert.equal(value('weight-metadata'), 400);
  assert.equal(value('weight-caption'), 400);
  assert.equal(value('weight-medium'), 500);
  assert.equal(value('text-camera').value, 14);
  assert.equal(value('leading-tight'), 1.35);
  assert.deepEqual(value('bg-camera'), { hex: '#26212B', alpha: 1 });
  assert.deepEqual(value('fg-camera'), { hex: '#FFFFFF', alpha: 1 });
  for (const [role, stroke] of Object.entries({ default: 1.5, back: 1.25, prominent: 2, 'check-small': 1.666667, confirmation: 1 })) {
    assert.equal(value(`icon-stroke-${role}`).value, stroke);
  }
  const css = generateCSS(document);
  assert(css.includes('--leading-display-s: var(--leading-heading);'));
  assert(css.includes('--text-metadata: var(--text-body-s);'));
  assert(css.includes('--icon-stroke-check-small: 1.666667px;'));
  assert(css.includes('--bg-camera: #26212B;'));
});

test('Figma shadow layer order survives CSS generation', () => {
  const css = generateCSS(document);
  assert(css.includes('--shadow-xs: 0px 1px 1px 0px rgba(26, 24, 20, 0.03), 0px 1px 2px 0px rgba(26, 24, 20, 0.04);'));
  assert(css.includes('--shadow-sm: 0px 1px 2px 0px rgba(26, 24, 20, 0.04), 0px 2px 6px 0px rgba(26, 24, 20, 0.05);'));
});

test('Figma text retains 4.5:1 while the lower boundary contrast is explicit', () => {
  assert.deepEqual(value('fg-3'), value('ink-600'));
  assert.deepEqual(value('fg-eyebrow'), value('ink-600'));
  assert.deepEqual(value('border-card'), { hex: '#1A1814', alpha: 0.08 });
  assert.deepEqual(value('border-input'), { hex: '#1A1814', alpha: 0.12 });
  for (const bg of ['bg-page', 'bg-surface', 'bg-surface-2', 'bg-sunken']) {
    for (const fg of ['fg-1', 'fg-2', 'fg-3']) assert(contrast(fg, bg) >= 4.5, `${fg} on ${bg}`);
    assert(contrast('fg-3', bg) < 7, `Do not claim the former metadata target on ${bg}`);
    for (const border of ['border-input', 'border-card']) assert(contrast(border, bg) < 3, `Document low-contrast ${border} on ${bg}`);
  }
  assert(contrast('fg-inverse', 'plum-500') >= 4.5, 'Primary button label');
  assert(contrast('fg-camera', 'bg-camera') >= 4.5, 'Camera placeholder instruction');
  for (const bg of ['bg-page', 'bg-surface', 'bg-surface-2']) assert(contrast('border-brand', bg) >= 3, 'Focus and selection outline');
});

test('published contrast measurements match the actual composited colors', () => {
  const guidance = readFileSync(join(root, 'guidance/color.md'), 'utf8');
  for (const [fg, bg] of [
    ['fg-3', 'bg-surface'], ['fg-3', 'bg-page'], ['fg-3', 'bg-surface-2'], ['fg-3', 'bg-sunken'],
    ['border-card', 'bg-surface'], ['border-input', 'bg-surface'],
  ]) assert(guidance.includes(`${contrast(fg, bg).toFixed(2)}:1`), `Document ${fg} on ${bg}: ${contrast(fg, bg).toFixed(2)}:1`);
});

test('dark overrides are opt-in, validated and resolved before aliases', () => {
  const css = generateCSS(document);
  assert(css.startsWith(generateCSS({ tokens: document.tokens })));
  assert(css.includes(':root[data-theme="dark"] {'));
  assert(css.includes('--ring-focus: 0px 0px 0px 3px #C9B8D8;'));
  const dark = resolveTokens(applyDarkTheme(document));
  assert.deepEqual(dark.get('fg-4'), dark.get('fg-3'));
  assert.deepEqual(dark.get('border-card'), dark.get('border-hairline'));
  for (const [name, override, error] of [
    ['bogus', document.tokens.white, /Unknown dark/],
    ['fg-1', document.tokens['space-4'], /Invalid dark/],
    ['fg-3', { type: 'color', value: { ref: 'fg-4' } }, /cycle/],
  ]) assert.throws(() => generateCSS({ ...document, dark: { [name]: override } }), error);
});

test('semantic text, statuses, actions and controls have contrast in both themes', () => {
  for (const graph of [resolved, resolveTokens(applyDarkTheme(document))]) {
    const get = name => graph.get(name).value;
    for (const role of ['danger', 'success', 'warning', 'info', 'action']) {
      assert(contrast('fg-' + role, 'bg-' + role, get) >= 4.5, role);
    }
    assert(contrast('fg-action', 'bg-action-hover', get) >= 4.5);
    for (const bg of ['bg-page', 'bg-surface', 'bg-surface-2', 'bg-sunken']) {
      for (const fg of ['fg-1', 'fg-2', 'fg-3', 'fg-brand', 'fg-danger']) {
        assert(contrast(fg, bg, get) >= 4.5, `${fg} on ${bg}`);
      }
      assert(contrast('border-control', bg, get) >= 3);
    }
  }
});
