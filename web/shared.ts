import type { QuestionReply, RuleTopic } from '../src/http/contracts.ts';

/** Small helpers for all pages. All text goes in as text, never as HTML. */

export type Child = Node | string | null | false;
type Props<K extends keyof HTMLElementTagNameMap> = Partial<
  Omit<HTMLElementTagNameMap[K], 'style' | 'children'> & { class: string; onclick: (event: MouseEvent) => void }
> &
  Record<`aria-${string}`, string>;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props<K> = {} as Props<K>,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name === 'class') node.className = String(value);
    else if (name.startsWith('aria-')) node.setAttribute(name, String(value));
    else Object.assign(node, { [name]: value });
  }
  node.append(...children.filter((child): child is Node | string => child !== null && child !== false));
  return node;
}

/** Puts a new screen on the page and moves the focus to its title, also for screen readers. */
export function show(...children: Child[]): void {
  const screen = document.getElementById('screen');
  if (!screen) return;
  screen.replaceChildren(...children.filter((child): child is Node | string => child !== null && child !== false));
  const title = screen.querySelector<HTMLElement>('h1');
  if (title) {
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }
  window.scrollTo({ top: 0 });
}

export type Tone = 'green' | 'amber' | 'red' | 'plain';

/** A short state, always with words, so nobody has to know what a colour means. */
export function chip(tone: Tone, text: string): HTMLElement {
  return el('span', { class: `chip is-${tone}` }, text);
}

/** A house rule in the exact words of the page. */
export function ruleCard(rule: string, section = ''): HTMLElement {
  return el('div', { class: 'rule' }, el('p', { class: 'eyebrow' }, section ? `House rule: ${section}` : 'House rule'), el('p', { class: 'rule-text' }, rule));
}

/** One answer goes on the line, two go into a list. */
export function answerLine(label: string, answers: string[]): HTMLElement {
  const title = el('span', { class: 'quiet' }, `${label}: `);
  if (answers.length === 1) return el('p', {}, title, answers[0] ?? '');
  return el('div', {}, title, el('ul', {}, ...answers.map((answer) => el('li', {}, answer))));
}

/** One question about the rules, and the answer with the rules it comes from. */
export function askBox(options: {
  ask: (question: string) => Promise<QuestionReply>;
  /** Everything the page says, by topic. Shown when there is no answer. */
  topics: () => Promise<RuleTopic[]>;
  examples: string[];
  /** The front desk needs other words than a guest when the page does not say it. */
  notOnThePage?: string;
}): HTMLElement {
  const { ask, topics, examples, notOnThePage } = options;
  const input = el('input', { required: true, minLength: 3, maxLength: 300, autocomplete: 'off', placeholder: 'Write a question about the house rules' });
  input.setAttribute('aria-label', 'Your question about the house rules');
  const button = el('button', { class: 'button', type: 'submit' }, 'Ask');
  const answer = el('div', { class: 'answer', 'aria-live': 'polite' });
  const form = el('form', { class: 'row' }, input, button);
  form.onsubmit = async (event) => {
    event.preventDefault();
    button.disabled = true;
    button.textContent = 'Reading the rules…';
    try {
      const { outcome, text, rules } = await ask(input.value);
      answer.replaceChildren(
        el('p', { class: 'answer-text' }, (outcome === 'not_on_the_page' && notOnThePage) || text),
        ...rules.map((rule) => ruleCard(rule.text, rule.section)),
      );
      if (outcome !== 'answered') answer.append(topicPicker(await topics()));
    } catch (error) {
      answer.replaceChildren(el('p', { class: 'problem' }, messageOf(error)));
    }
    button.disabled = false;
    button.textContent = 'Ask';
  };
  const suggestions = examples.map((example) =>
    el('button', { class: 'suggestion', type: 'button', onclick: () => { input.value = example; form.requestSubmit(); } }, example),
  );
  return el('div', { class: 'ask' }, form, el('p', { class: 'suggestions' }, el('span', { class: 'quiet' }, 'For example: '), ...suggestions), answer);
}

/** What the page does answer. A click shows every rule of that topic, word for word. */
function topicPicker(topics: RuleTopic[]): HTMLElement {
  const chosen = el('div', { class: 'answer', 'aria-live': 'polite' });
  const buttons = topics.map(({ topic, rules }) => {
    const button = el('button', { class: 'suggestion', type: 'button', 'aria-pressed': 'false' }, topic || 'House rules');
    button.onclick = () => {
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      chosen.replaceChildren(...rules.map((rule) => ruleCard(rule, topic)));
    };
    return button;
  });
  return el('div', {}, el('p', { class: 'suggestions' }, el('span', { class: 'quiet' }, 'The house rules can help you with: '), ...buttons), chosen);
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api<T>(token: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new ApiError(0, 'offline', 'No connection. Check your internet and try again.');
  }
  const reply = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, reply?.error?.code ?? 'unknown', reply?.error?.message ?? 'The server did not answer as expected.');
  }
  return reply as T;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.';
}

/** The date where the browser is. For the front desk that is the date in the building, wherever the server runs. */
export const today = (): string => new Date().toLocaleDateString('sv-SE');

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
