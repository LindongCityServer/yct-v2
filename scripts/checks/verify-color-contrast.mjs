import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

const tokensPath = join(import.meta.dirname, '..', '..', 'packages', 'design-tokens', 'src', 'tokens.css');
const tokensCss = await readFile(tokensPath, 'utf8');

function readBlock(opening) {
  const start = tokensCss.indexOf(opening);
  assert.notEqual(start, -1, `tokens.css 缺少 ${opening}`);
  const bodyStart = tokensCss.indexOf('{', start) + 1;
  const bodyEnd = tokensCss.indexOf('}', bodyStart);
  const values = new Map();
  for (const line of tokensCss.slice(bodyStart, bodyEnd).split(/\r?\n/)) {
    const match = line.match(/^\s*(--yct-[\w-]+)\s*:\s*([^;]+);/);
    if (match) {
      values.set(match[1], match[2].trim());
    }
  }
  return values;
}

function luminance(hex) {
  const channels = hex
    .replace('#', '')
    .match(/../g)
    .map((value) => parseInt(value, 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(foreground, background) {
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

const light = readBlock(':root {');
const dark = readBlock(":root[data-color-scheme='dark']");

const pairs = [
  ['正文', light, '--yct-color-text', '--yct-color-surface'],
  ['次级文字', light, '--yct-color-text-secondary', '--yct-color-surface'],
  ['弱化文字（surface）', light, '--yct-color-text-muted', '--yct-color-surface'],
  ['弱化文字（panel）', light, '--yct-color-text-muted', '--yct-color-surface-panel'],
  ['主色文字', light, '--yct-color-primary', '--yct-color-surface'],
  ['主色按钮白字', light, '--yct-color-on-primary', '--yct-color-primary'],
  ['灰色强调按钮白字', light, '--yct-color-on-primary', '--yct-color-accent-gray'],
  ['红色强调按钮白字', light, '--yct-color-on-primary', '--yct-color-accent-red'],
  ['暗色正文', dark, '--yct-color-text', '--yct-color-surface'],
  ['暗色弱化文字', dark, '--yct-color-text-muted', '--yct-color-surface'],
];

test('设计 token 的常用文字/背景组合满足 WCAG AA（≥4.5:1）', () => {
  const failures = [];
  for (const [label, tokens, foregroundToken, backgroundToken] of pairs) {
    const foreground = tokens.get(foregroundToken);
    const background = tokens.get(backgroundToken);
    assert.ok(foreground, `缺少 ${foregroundToken}`);
    assert.ok(background, `缺少 ${backgroundToken}`);
    const ratio = contrast(foreground, background);
    if (ratio < 4.5) {
      failures.push(`${label}: ${foreground} on ${background} = ${ratio.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(failures, [], `对比度不达标：\n${failures.join('\n')}`);
});
