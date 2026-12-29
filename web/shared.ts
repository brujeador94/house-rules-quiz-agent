import type { QuestionReply } from '../src/http/contracts.ts';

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
  const title = screen.querySelector<HTMLElement>('h1, h2');
  if (title) {
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }
  window.scrollTo({ top: 0 });
}

/** The number of a question, as a house-number plate. */
export function plate(position: number, state: 'done' | 'current' | 'open' = 'done'): HTMLElement {
  return el('span', { class: `plate is-${state}` }, String(position));
}

/** A house rule with its exact wording, as a sign on the wall. */
export function sign(rule: string): HTMLElement {
  return el('p', { class: 'sign' }, rule);
}

/** One answer goes on the line, two go into a list. */
export function answerLine(label: string, answers: string[]): HTMLElement {
  const title = el('span', { class: 'quiet' }, `${label}: `);
  if (answers.length === 1) return el('p', {}, title, answers[0] ?? '');
  return el('div', {}, title, el('ul', {}, ...answers.map((answer) => el('li', {}, answer))));
}

/** One question about the rules, and the answer with the rules it comes from. */
export function askBox(ask: (question: string) => Promise<QuestionReply>): HTMLElement {
  const input = el('input', { required: true, minLength: 3, maxLength: 300, autocomplete: 'off', placeholder: 'Can my brother stay for one night?' });
  input.setAttribute('aria-label', 'Your question about the house rules');
  const button = el('button', { class: 'primary', type: 'submit' }, 'Ask');
  const answer = el('div', { class: 'answer', 'aria-live': 'polite' });
  const form = el('form', { class: 'request' }, input, button);
  form.onsubmit = async (event) => {
    event.preventDefault();
    button.disabled = true;
    button.textContent = 'Reading the rules…';
    try {
      const { text, rules } = await ask(input.value);
      answer.replaceChildren(el('p', {}, text), ...rules.map((rule) => sign(rule.text)));
    } catch (error) {
      answer.replaceChildren(el('p', { class: 'problem' }, messageOf(error)));
    }
    button.disabled = false;
    button.textContent = 'Ask';
  };
  return el('div', { class: 'ask' }, form, answer);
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

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
