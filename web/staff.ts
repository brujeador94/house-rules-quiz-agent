import { api, ApiError, el, messageOf, show, type Child } from './shared.ts';

/** What the front desk page and the monitoring page share: signing in, calls, forms and tables. */

const KEY = 'staff-key';
// Kept for this browser tab only, and gone when it closes.
let staffKey = sessionStorage.getItem(KEY) ?? '';
let page = { title: '', open: async (): Promise<void> => undefined };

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
    el('h1', {}, page.title),
    el('label', { htmlFor: 'key' }, 'Staff key'),
    input,
    el('p', { class: 'quiet' }, 'It is the STAFF_API_KEY in the .env file.'),
    el('button', { class: 'primary', type: 'submit' }, 'Open'),
    el('p', { class: 'problem', role: 'alert' }, problem),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    staffKey = input.value.trim();
    void openStaffPage(page.title, page.open);
  };
  show(form);
  input.focus();
}

export function signOut(problem = ''): void {
  sessionStorage.removeItem(KEY);
  staffKey = '';
  renderSignIn(problem);
}

/** Title, a switch in the middle, a link to the other staff page, and the way out. */
export function pageHeader(title: string, middle: HTMLElement, other: { href: string; label: string }): HTMLElement {
  return el(
    'header',
    {},
    el('h1', {}, title),
    middle,
    el('a', { href: other.href }, other.label),
    el('button', { class: 'plain', type: 'button', onclick: () => signOut() }, 'Sign out'),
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

/** A form with one button. Shows the problem next to the button when the request fails. */
export function requestForm(label: string, busy: string, fields: HTMLElement[], work: () => Promise<void>): HTMLFormElement {
  const problem = el('p', { class: 'problem', role: 'alert' });
  const button = el('button', { class: 'primary', type: 'submit' }, label);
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

export type Cell = Node | string;

export function table(columns: string[], rows: Cell[][], caption = ''): HTMLTableElement {
  const cell = (content: Cell, index: number): HTMLElement => {
    const node = el('td', {}, content);
    // On a phone there is no head row, so every cell carries the name of its column.
    node.dataset['label'] = columns[index] ?? '';
    return node;
  };
  return el(
    'table',
    {},
    caption && el('caption', {}, caption),
    el('thead', {}, el('tr', {}, ...columns.map((column) => el('th', {}, column)))),
    el('tbody', {}, ...rows.map((row) => el('tr', {}, ...row.map(cell)))),
  );
}
