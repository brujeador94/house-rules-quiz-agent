import type { DemoBuilding, InvitationReply } from '../src/http/contracts.ts';
import { api, el, messageOf, today } from './shared.ts';

/**
 * In a public demo the start page opens a quiz without a booking and without a key. Everywhere else the
 * server names no building here, and the page stays as it is.
 */

const NO_KEY = '';

const buildings = await api<DemoBuilding[]>(NO_KEY, 'GET', '/v1/demo/buildings').catch(() => []);
const forStaff = document.getElementById('for-staff');
if (forStaff && buildings.length > 0) {
  const problem = el('p', { class: 'problem', role: 'alert' });
  forStaff.before(
    el(
      'div',
      { class: 'try' },
      el('p', {}, el('strong', {}, 'Try it as a guest.'), ' No key needed.'),
      el('p', { class: 'actions' }, ...buildings.map((building) => quizButton(building, problem))),
      problem,
    ),
    el('p', { class: 'quiet' }, 'For staff, with the staff key:'),
  );
  // One main button is enough, and in a demo that is the quiz.
  for (const link of forStaff.children) link.classList.add('is-quiet');
  document.getElementById('trying-it-out')?.replaceChildren('Only trying it out? The buttons at the top of this page open a quiz, without a key.');
}

function quizButton({ id, name }: DemoBuilding, problem: HTMLElement): HTMLElement {
  // Right after a start the server has not read every rules page. Then the ID gives the name: pine-court.
  const label = `Quiz of ${name ?? id.replaceAll('-', ' ').replace(/\b[a-z]/g, (letter) => letter.toUpperCase())}`;
  const button = el('button', { class: 'button', type: 'button' }, label);
  button.onclick = async () => {
    button.disabled = true;
    button.textContent = 'Opening…';
    problem.textContent = '';
    // The first visitor after a start waits until there is a quiz.
    const slow = setTimeout(() => {
      button.textContent = 'The agent is writing the quiz…';
    }, 2_000);
    try {
      const { url } = await api<InvitationReply>(NO_KEY, 'POST', `/v1/demo/buildings/${id}/invitations`, { arrivesOn: today() });
      location.href = url;
    } catch (error) {
      problem.textContent = messageOf(error);
    }
    clearTimeout(slow);
    // Also when it worked: "back" can show this page as it was.
    button.disabled = false;
    button.textContent = label;
  };
  return button;
}
