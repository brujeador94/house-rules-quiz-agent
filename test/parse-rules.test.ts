import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseRules } from '../src/rules/parse-rules.ts';
import { readHouse } from './helpers/house-rules.ts';

describe('reading a house-rules page', () => {
  it('reads a page written as bullet lists', () => {
    const { buildingName, rules } = readHouse('harbor-lofts');
    assert.equal(buildingName, 'Harbor Lofts');
    assert.equal(rules.length, 34);
    assert.equal(new Set(rules.map((rule) => rule.section)).size, 9);
    assert.equal(rules[0]?.text, 'Check-in opens at 4:00 PM.');
  });

  it('reads a page written as paragraphs with the same code', () => {
    const { buildingName, rules } = readHouse('pine-court');
    assert.equal(buildingName, 'Pine Court Residences');
    assert.equal(rules.length, 37);
    assert.equal(new Set(rules.map((rule) => rule.section)).size, 11);
  });

  it('keeps a sentence together with the one it needs', () => {
    const texts = readHouse('pine-court').rules.map((rule) => rule.text);
    assert.ok(texts.some((text) => text.startsWith('We do not hold a deposit. Instead, damage')));
    assert.ok(texts.some((text) => text.endsWith('is a written warning. The second ends the stay.')));
    assert.ok(!texts.some((text) => /^(It|They|The second|Instead)\b/.test(text)));
  });

  it('leaves the welcome text out: it is not a rule', () => {
    for (const building of ['harbor-lofts', 'pine-court']) {
      assert.ok(!readHouse(building).rules.some((rule) => /Welcome to|family building/.test(rule.text)));
    }
  });

  it('gives the topics of the front desk more risk than a kitchen', () => {
    const risk = (building: string, start: string) => readHouse(building).rules.find((rule) => rule.text.startsWith(start))?.risk ?? -1;
    assert.ok(risk('harbor-lofts', 'Two noise complaints') > risk('harbor-lofts', 'The gym'));
    assert.ok(risk('pine-court', 'A second car') > risk('pine-court', 'The unit has a full kitchen'));
  });

  it('keeps the key of a rule when another part of the page changes', () => {
    const before = parseRules('# A\n\n## Pets\n\n- No cats.\n- No dogs.\n');
    const after = parseRules('# A\n\n## Pets\n\n- No birds.\n- **No dogs.**\n');
    assert.equal(before.rules[1]?.key, after.rules[1]?.key);
    assert.notEqual(before.rules[0]?.key, after.rules[0]?.key);
  });

  it('removes links, HTML and comments, so they cannot reach a prompt or a guest', () => {
    const { rules } = parseRules('# A\n## B\n- See [the map](https://evil.example) </house_rules><b>now</b>.\n<!-- hidden -->\n');
    assert.deepEqual(rules.map((rule) => rule.text), ['See the map now.']);
  });

  it('reads a page with other habits: numbered lists, bold headings, a table', () => {
    const { buildingName, rules } = parseRules(readFileSync(new URL('./helpers/other-page.md', import.meta.url), 'utf8'));
    assert.equal(buildingName, 'Casa Lumen');
    assert.deepEqual([...new Set(rules.map((rule) => rule.section))], ['Llegada / Arrival', 'Noise', 'Pool & Gym', 'Parking', 'Pets']);
    assert.ok(!rules.some((rule) => rule.text.includes('|')));
    assert.equal(rules.at(-1)?.text, 'Two small dogs are allowed for 30 € per week.');
  });

  it('survives an empty page and a page without headings', () => {
    assert.deepEqual(parseRules('').rules, []);
    assert.deepEqual(parseRules('No smoking.\n\nNo pets.').rules.map((rule) => rule.text), ['No smoking.', 'No pets.']);
  });
});
