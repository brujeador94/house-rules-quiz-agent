/**
 * Times, prices and counts are what guests mix up and what models make up.
 * This file finds them in a text, compares them, and changes them into believable wrong ones.
 */

export interface Value {
  text: string;
  start: number;
  end: number;
  kind: 'range' | 'time' | 'money' | 'number' | 'word';
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

// "4:00 PM", "4pm", "4 p.m." and "16:00"
const TIME = String.raw`(?:\b\d{1,2}(?::\d{2})?\s?[AP](?:M\b|\.M\.)|\b\d{1,2}:\d{2}\b)`;
// "40", "15.50" and "1,200"
const AMOUNT = String.raw`(?:\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+(?:\.\d{1,2})?)`;
const UNIT = String.raw`\s(?:kg|g|cm|km|m|minutes|hours|days|nights|weeks|years)\b`;
// "one" is left out: replacing "one free space" with "two" would break the grammar.
const COUNT_WORD = String.raw`\b(?:two|three|four|five|six|seven|eight|nine|ten)\b`;

const FINDERS: ReadonlyArray<readonly [Value['kind'], RegExp]> = [
  ['range', new RegExp(String.raw`${TIME}\s?(?:to|and|until|-|–)\s?${TIME}`, 'gi')],
  ['time', new RegExp(TIME, 'gi')],
  ['money', new RegExp(String.raw`[$€£]\s?${AMOUNT}|\b${AMOUNT}\s?[€£]`, 'g')],
  // "24 hours a day" is an expression, not a number that a guest can get wrong.
  ['number', new RegExp(String.raw`(?<![\w.,:$€£])(?!24 hours)\d+(?:\.\d+)?(?![\w:%]|\.\d)(?:${UNIT})?`, 'gi')],
  ['word', new RegExp(String.raw`${COUNT_WORD}(?:${UNIT}|(?=\s(?:\w+\s)?\w+s\b))`, 'gi')],
];

/** Every value in the text, without overlaps, in reading order. */
export function findValues(text: string): Value[] {
  const found: Value[] = [];
  for (const [kind, pattern] of FINDERS) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (!found.some((value) => start < value.end && end > value.start)) {
        found.push({ text: match[0], start, end, kind });
      }
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/**
 * The values of a text in one comparable form, so that "4 PM" equals "4:00 PM" and
 * "two hours" equals "2 hours".
 */
export function valueTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  let rest = text.toLowerCase();
  const take = (pattern: RegExp, toToken: (match: RegExpExecArray) => string): void => {
    for (const match of rest.matchAll(pattern)) tokens.add(toToken(match));
    rest = rest.replace(pattern, ' ');
  };
  take(/\bnoon\b/g, () => '12:00');
  take(/\bmidnight\b/g, () => '00:00');
  take(/\b(\d{1,2})(?::(\d{2}))?\s?([ap])\.?m\b\.?/g, ([, hour, minutes = '00', half]) => {
    const hour24 = (Number(hour) % 12) + (half === 'p' ? 12 : 0);
    return `${String(hour24).padStart(2, '0')}:${minutes}`;
  });
  take(/\b(\d{1,2}):(\d{2})\b/g, ([, hour = '', minutes]) => `${hour.padStart(2, '0')}:${minutes}`);
  const money = (currency = '', amount = ''): string => `${currency}${Number(amount.replaceAll(',', ''))}`;
  take(/([$€£])\s?(\d[\d,]*(?:\.\d+)?)/g, ([, currency, amount]) => money(currency, amount));
  take(/(\d[\d,]*(?:\.\d+)?)\s?([€£])/g, ([, amount, currency]) => money(currency, amount));
  take(/(?<![\w.])\d+(?:\.\d+)?/g, ([number]) => String(Number(number)));
  take(new RegExp(String.raw`(?<!no )\b(${NUMBER_WORDS.join('|')})\b(?! of\b)`, 'g'), ([, word = '']) =>
    String(NUMBER_WORDS.indexOf(word)),
  );
  return tokens;
}

/** Wrong values close enough to be believed: "4:00 PM" gives "3:00 PM", "5:00 PM", ... */
export function nearbyValues(value: Value): string[] {
  switch (value.kind) {
    case 'time':
      return [-60, 60, -120, 120].map((shift) => shiftTime(value.text, shift));
    case 'range': {
      const [from = '', to = ''] = value.text.match(new RegExp(TIME, 'gi')) ?? [];
      const joiner = value.text.slice(from.length, value.text.length - to.length);
      const shifts = [[60, 0], [0, -60], [-60, -60], [0, 60], [60, 60]] as const;
      return shifts.map(([a, b]) => `${shiftTime(from, a)}${joiner}${shiftTime(to, b)}`);
    }
    case 'money': {
      const amount = Number(value.text.replace(/[^\d.]/g, ''));
      const step = amount <= 20 ? 4 : amount <= 100 ? 10 : amount < 1000 ? 50 : 200;
      const digits = value.text.split('.')[1]?.length ?? 0;
      const format = new Intl.NumberFormat('en-US', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
        useGrouping: value.text.includes(','),
      });
      return around(amount, step).map((n) => value.text.replace(new RegExp(AMOUNT), format.format(n)));
    }
    case 'number': {
      const [, digits = '', unit = ''] = /^([\d.]+)(.*)$/.exec(value.text) ?? [];
      return nearbyNumbers(digits).map((n) => `${n}${unit}`);
    }
    case 'word': {
      const [, word = '', unit = ''] = /^(\w+)(.*)$/.exec(value.text) ?? [];
      const count = NUMBER_WORDS.indexOf(word.toLowerCase());
      return [count + 1, count + 2, count + 3, count - 1]
        .filter((n) => n >= 2 && n < NUMBER_WORDS.length)
        .map((n) => `${matchCase(NUMBER_WORDS[n] ?? '', word)}${unit}`);
    }
  }
}

function nearbyNumbers(digits: string): string[] {
  const amount = Number(digits);
  const decimals = digits.split('.')[1]?.length ?? 0;
  if (decimals > 0) return around(amount, 0.2).map((n) => n.toFixed(decimals));
  if (amount >= 24 && amount % 12 === 0) return [amount / 2, amount * 1.5, amount * 2].map(String);
  return around(amount, amount % 5 === 0 ? 5 : 2).map(String);
}

function around(amount: number, step: number): number[] {
  return [amount - step, amount + step, amount + 2 * step, amount - 2 * step].filter((n) => n > 0);
}

/** Moves a time and keeps its style: "4:00 PM" to "5:00 PM", "4pm" to "5pm", "07:00" to "08:00". */
function shiftTime(time: string, minutes: number): string {
  const [, hour = '', minute, space = '', half] = /^(\d{1,2})(?::(\d{2}))?(\s?)([AP]M|[AP]\.M\.)?$/i.exec(time) ?? [];
  const from = half ? (Number(hour) % 12) + (/p/i.test(half) ? 12 : 0) : Number(hour);
  const shifted = (from * 60 + Number(minute ?? 0) + minutes + 24 * 60) % (24 * 60);
  const to = Math.floor(shifted / 60);
  const rest = minute === undefined ? '' : `:${String(shifted % 60).padStart(2, '0')}`;
  if (!half) return `${String(to).padStart(hour.length, '0')}${rest}`;
  const letter = to >= 12 ? 'P' : 'A';
  return `${to % 12 || 12}${rest}${space}${half.replace(/^[ap]/, letter.toLowerCase()).replace(/^[AP]/, letter)}`;
}

function matchCase(word: string, like: string): string {
  return /^[A-Z]/.test(like) ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}
