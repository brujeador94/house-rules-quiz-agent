import { createHash } from 'node:crypto';
import type { HouseRules, Rule } from '../domain/quiz.ts';

/**
 * Turns a house-rules page into a list of rules.
 *
 * One building writes bullet lists and another writes paragraphs, so the unit is neither of them.
 * It is the smallest piece of text that makes sense when read alone.
 */
export function parseRules(markdown: string): HouseRules {
  const { title, blocks } = readBlocks(markdown);
  const rules: Rule[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    for (const text of splitIntoStatements(block.text)) {
      const key = ruleKey(text);
      if (seen.has(key)) continue;
      seen.add(key);
      rules.push({
        id: `R${String(rules.length + 1).padStart(2, '0')}`,
        key,
        section: block.section,
        text,
        risk: riskOf(block.section, text),
      });
    }
  }
  return { buildingName: buildingNameFrom(title), rules };
}

interface Block {
  section: string;
  text: string;
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;
/** Some pages use a bold line as a heading. */
const BOLD_LINE = /^\s*(\*\*|__)([^*_]+)\1:?\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;

function readBlocks(markdown: string): { title: string; blocks: Block[] } {
  const lines = markdown
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '')
    .split('\n');

  let title = '';
  let section: string | null = null;
  let open: string[] = [];
  const blocks: Block[] = [];
  const intro: Block[] = [];

  const close = (): void => {
    const text = stripInlineMarkdown(open.join(' '));
    open = [];
    if (!text) return;
    // Text before the first section is a welcome note, not a rule.
    if (section === null) intro.push({ section: 'House rules', text });
    else blocks.push({ section, text });
  };

  for (const line of lines) {
    const heading = HEADING.exec(line) ?? BOLD_LINE.exec(line);
    if (heading) {
      close();
      const text = stripInlineMarkdown(heading[2] ?? '');
      if (heading[1] === '#' && !title) title = text;
      else section = text;
      continue;
    }
    // A table row is no sentence, so it cannot become a rule.
    if (line.trimStart().startsWith('|')) {
      close();
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      close();
      open.push(item[1] ?? '');
    } else if (line.trim() === '') {
      close();
    } else {
      open.push(line.trim());
    }
  }
  close();

  // A page without section headings is still a page of rules.
  return { title, blocks: blocks.length > 0 ? blocks : intro };
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(?<!\w)([*_])(.+?)\1(?!\w)/g, '$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const SENTENCE_END = /(?<=[.!?])\s+(?=[A-Z0-9"“(])/;

/**
 * A sentence that leans on the one before it: "It stops working at check-out time",
 * "If you arrive before that, ...", "The second ends the stay". Alone it means nothing.
 */
const LEANS_ON_PREVIOUS =
  /^(?:[\w:'’-]+,?\s+){0,4}(?:it|them|they|this|that|these|those)\b|^the (?:second|third|other|latter|same)\b|^(?:instead|otherwise|then)\b/i;

function splitIntoStatements(text: string): string[] {
  const statements: string[] = [];
  for (const sentence of text.split(SENTENCE_END)) {
    // One word is a label, not a rule.
    if (!sentence.includes(' ')) continue;
    const previous = statements.at(-1);
    if (previous !== undefined && LEANS_ON_PREVIOUS.test(sentence)) {
      statements[statements.length - 1] = `${previous} ${sentence}`;
    } else {
      statements.push(sentence);
    }
  }
  return statements;
}

function ruleKey(text: string): string {
  const normalised = text.toLowerCase().replace(/[^\p{L}\p{N}$€£%.:]+/gu, ' ').trim();
  return createHash('sha256').update(normalised).digest('hex').slice(0, 16);
}

/** "Harbor Lofts — House Rules" and "Harbor Lofts: House Rules" become "Harbor Lofts". */
function buildingNameFrom(title: string): string {
  const name = title.split(/\s+[—–|-]\s+|:\s+/)[0]?.trim();
  return name || 'This building';
}

/**
 * What a misunderstanding costs. A plain word list that anyone can read and change.
 * "npm run gold" compares the choice it leads to with the rules a person finds costly.
 */
const RISK_SIGNALS: ReadonlyArray<readonly [pattern: RegExp, points: number]> = [
  // The stay ends, or money does not come back.
  [/\b(?:end|cancel|terminate)s?\b.{0,20}\b(?:stay|booking|reservation)\b/i, 5],
  [/\b(?:no|not|without)\b.{0,15}\b(?:refund|refunded|pay back|paid back)\b/i, 5],
  [/\bfire\b|\bemergency\b|\bsafety\b|\bsmoke (?:detector|alarm)s?\b/i, 4],
  // Money, except "never charged" and "we are fine with that".
  [/[$€£]\s?\d|\d\s?[€£]/, 3],
  [/\b(?:towed|ticketed|fined|a fine|penalty)\b|(?<!\b(?:never|not) )\bcharged?\b/i, 3],
  // What a guest must or must not do. "We do not ..." is about the house.
  [/\bnot (?:allowed|permitted|possible)\b|\b(?:forbidden|prohibited|never|must|only)\b|(?<!\bwe )\bdo not\b/i, 2],
  [/\bno (?:parking|smoking|pets|part(?:y|ies)|events|visitors)\b/i, 2],
  [/\b\d{1,2}(?::\d{2}|\s?[AP]\.?M\b)/i, 1],
];

/** The topics the front desk asked about: parking, noise, check-in steps, deposits. */
const FRONT_DESK_TOPICS = /\bpark|\bcars?\b|\bgarage\b|\bnoise\b|\bquiet\b|\bcheck-?in\b|\barriv|\bdeposit|\bdamage/i;

function riskOf(section: string, text: string): number {
  let risk = FRONT_DESK_TOPICS.test(`${section} ${text}`) ? 2 : 0;
  for (const [pattern, points] of RISK_SIGNALS) {
    if (pattern.test(text)) risk += points;
  }
  return risk;
}
