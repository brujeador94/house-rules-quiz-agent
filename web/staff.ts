import type { QuestionReply, RuleTopic } from '../src/http/contracts.ts';
import { api, ApiError, askBox, el, messageOf, show, type Child } from './shared.ts';

/** What all staff pages share: the menu, signing in, calls, forms and tables. */

const KEY = 'staff-key';
// Kept for this browser tab only, and gone when it closes.
let staffKey = sessionStorage.getItem(KEY) ?? '';
let page = { title: '', open: async (): Promise<void> => undefined };

/** The menu follows the people: each group is the work of one team. */
const MENU = [
  { team: 'Front desk', items: [['/desk#arrivals', 'Arrivals'], ['/desk#ask', 'Ask the rules']] },
  { team: 'Operations', items: [['/desk#missed', 'Most missed rules'], ['/desk#quiz', 'Quiz questions']] },
  { team: 'IT', items: [['/monitor', 'Agent dashboard']] },
] as const;
export type Place = (typeof MENU)[number]['items'][number][0];

export const staff = <T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: object): Promise<T> =>
  api<T>(staffKey, method, `/v1/staff${path}`, body);

/** Asks for the key if there is none yet, then opens the page. */
export async function openStaffPage(title: string, open: () => Promise<void>): Promise<void> {
  page = { title, open };
  if (!staffKey) return renderSignIn();
  try {
    await open();
    sessionStorage.setItem(KEY, staffKey);
  } catch (error) {
    signOut(error instanceof ApiError && error.status === 401 ? 'This key is not right.' : messageOf(error));
  }
}

function renderSignIn(problem = ''): void {
  const input = el('input', { type: 'password', required: true, autocomplete: 'current-password', id: 'key' });
  const form = el(
    'form',
    { class: 'sign-in' },
    el('a', { class: 'wordmark', href: '/' }, 'House rules quiz'),
    el('h1', {}, page.title),
    el('p', { class: 'lead' }, 'This page is for staff. Guests open the link in their message instead.'),
    el('label', { htmlFor: 'key' }, 'Staff key'),
    input,
    el('p', { class: 'quiet' }, 'Your administrator has it. It is STAFF_API_KEY in the .env file, or on the Environment page of the host.'),
    el('button', { class: 'button', type: 'submit' }, 'Open'),
    el('p', { class: 'problem', role: 'alert' }, problem),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    staffKey = input.value.trim();
    void openStaffPage(page.title, page.open);
  };
  show(el('main', {}, form));
  input.focus();
}

export function signOut(problem = ''): void {
  sessionStorage.removeItem(KEY);
  staffKey = '';
  renderSignIn(problem);
}

/** One staff page: the menu on the side, and a title that says what to do here. */
export function staffPage(options: {
  place: Place;
  title: string;
  /** What this page is for, in one or two sentences. */
  intro: string;
  /** A choice for the whole menu, such as the building. */
  switcher?: HTMLElement;
  /** A choice for this page only, such as the period. */
  tools?: HTMLElement;
  content: HTMLElement;
}): void {
  const { place, title, intro, switcher, tools, content } = options;
  const team = MENU.find(({ items }) => items.some(([href]) => href === place))?.team ?? '';
  document.title = `${title}, ${team}`;
  const links = el(
    'div',
    { class: 'menu-links', id: 'menu' },
    switcher ?? null,
    ...MENU.map((group) =>
      el(
        'nav',
        { 'aria-label': group.team },
        el('p', { class: 'eyebrow' }, group.team),
        ...group.items.map(([href, label]) => {
          const link = el('a', { href }, label);
          if (href === place) link.setAttribute('aria-current', 'page');
          return link;
        }),
      ),
    ),
    el('nav', { class: 'menu-end', 'aria-label': 'More' }, el('a', { href: '/' }, 'How it works'), el('button', { type: 'button', onclick: () => signOut() }, 'Sign out')),
  );
  const toggle = el('button', { class: 'button is-quiet menu-button', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'menu' }, 'Menu');
  toggle.onclick = () => toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
  show(
    el('aside', { class: 'menu', 'aria-label': 'Menu' }, el('a', { class: 'wordmark', href: '/' }, 'House rules quiz'), toggle, links),
    el(
      'main',
      {},
      el('header', { class: 'page-head' }, el('div', {}, el('p', { class: 'eyebrow' }, team), el('h1', {}, title), el('p', { class: 'lead' }, intro)), tools ?? null),
      content,
    ),
  );
}

export function choice(label: string, active: boolean, choose: () => void): HTMLElement {
  return el('button', { type: 'button', 'aria-pressed': String(active), onclick: choose }, label);
}

/** Puts a view on the page. While it loads, the old one stays. */
export async function fill(content: HTMLElement, view: () => Promise<Child[]>): Promise<void> {
  content.setAttribute('aria-busy', 'true');
  try {
    const nodes = await view();
    content.replaceChildren(...nodes.filter((node): node is Node | string => node !== null && node !== false));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return signOut('This key is not right.');
    content.replaceChildren(el('p', { class: 'problem', role: 'alert' }, messageOf(error)));
  }
  content.removeAttribute('aria-busy');
}

/** A form with one button. Shows the problem below the button when the request fails. */
export function requestForm(options: {
  label: string;
  busy: string;
  fields?: HTMLElement[];
  quiet?: boolean;
  work: () => Promise<void>;
}): HTMLFormElement {
  const { label, busy, fields = [], quiet = false, work } = options;
  const problem = el('p', { class: 'problem', role: 'alert' });
  const button = el('button', { class: quiet ? 'button is-quiet' : 'button', type: 'submit' }, label);
  const form = el('form', { class: 'request' }, ...fields, button, problem);
  form.onsubmit = async (event) => {
    event.preventDefault();
    button.disabled = true;
    button.textContent = busy;
    problem.textContent = '';
    try {
      await work();
    } catch (error) {
      problem.textContent = messageOf(error);
    }
    button.disabled = false;
    button.textContent = label;
  };
  return form;
}

/** The question box of a person at the desk, who reads the answer to the guest. */
export function staffAskBox(building: string, examples: string[]): HTMLElement {
  const path = `/buildings/${building}`;
  return askBox({
    ask: (question) => staff<QuestionReply>('POST', `${path}/questions`, { question }),
    topics: () => staff<RuleTopic[]>('GET', `${path}/rules`),
    examples,
    notOnThePage: 'The rules page does not say this. Answer it yourself, and add the answer to the page.',
  });
}

/** A field with its name above it and, if needed, a hint below. */
export function field(label: string, input: HTMLInputElement | HTMLSelectElement, hint = ''): HTMLElement {
  return el('div', { class: 'field' }, el('label', { htmlFor: input.id }, label), input, hint ? el('p', { class: 'quiet' }, hint) : null);
}

/** A part of a page. The title is a question or a task, and the text below says how to read it. */
export function block(title: string, explanation: string, ...children: Child[]): HTMLElement {
  return el('section', { class: 'block' }, el('h2', {}, title), explanation ? el('p', { class: 'explanation' }, explanation) : null, ...children);
}

/** A number that a person should see first. */
export function tile(value: string, label: string, detail = ''): HTMLElement {
  return el('div', { class: 'tile' }, el('strong', {}, value), el('span', {}, label), detail ? el('p', { class: 'quiet' }, detail) : null);
}

export type Cell = Node | string;

export function table(columns: string[], rows: Cell[][]): HTMLTableElement {
  const cell = (content: Cell, index: number): HTMLElement => {
    // Times and numbers stay on one line.
    const node = el('td', { class: typeof content === 'string' && content.length < 16 ? 'is-short' : '' }, content);
    // On a phone there is no head row, so every cell carries the name of its column.
    node.dataset['label'] = columns[index] ?? '';
    return node;
  };
  return el(
    'table',
    {},
    el('thead', {}, el('tr', {}, ...columns.map((column) => el('th', {}, column)))),
    el('tbody', {}, ...rows.map((row) => el('tr', {}, ...row.map(cell)))),
  );
}

const COMPANY: Record<string, string> = { groq: 'Groq', cohere: 'Cohere', openrouter: 'OpenRouter', local: 'Local' };

/** "groq:openai/gpt-oss-120b" is for machines. People read "Groq gpt-oss-120b", without the date of a version. */
export function modelName(id: string): string {
  const [, provider = '', model = ''] = /^([^:]+):(.+)$/.exec(id) ?? [];
  return model ? `${COMPANY[provider] ?? provider} ${model.replace(/^.*\//, '').replace(/-\d{2}-\d{4}$/, '')}` : id;
}

export const clock = (time: string): string =>
  new Date(time).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
