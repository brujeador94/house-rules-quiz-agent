import type { GuestLineReply, InvitationReply, QuestionReply, StaffAttempt, StaffGuest } from '../src/http/contracts.ts';
import { answerLine, askBox, el, plate, plural, sign, type Child } from './shared.ts';
import { fill, requestForm, staff, table, type Cell } from './staff.ts';

/** The first tab of the front desk: who arrives, what they got wrong, and what to say to them. */

type GuestStatus = GuestLineReply['status'];

const STATUS: Record<GuestStatus, string> = {
  passed: 'Passed',
  go_over_rules: 'Go over rules',
  in_progress: 'Taking the quiz',
  not_started: 'Not started',
};
/** Who needs a word comes first. */
const ORDER: GuestStatus[] = ['go_over_rules', 'in_progress', 'not_started', 'passed'];

/** The date in the building: this page runs at its front desk. */
const today = (): string => new Date().toLocaleDateString('sv-SE');

export async function guestsView(building: string, content: HTMLElement): Promise<Child[]> {
  const day = today();
  const open = (guestRef: string): Promise<void> => fill(content, () => guestView(building, guestRef, content));

  const lists = el('div', { class: 'lists' });
  const refresh = async (): Promise<void> => {
    const [arriving, all] = await Promise.all([
      staff<GuestLineReply[]>('GET', `/buildings/${building}/guests?arrivesOn=${day}&limit=200`),
      staff<GuestLineReply[]>('GET', `/buildings/${building}/guests`),
    ]);
    // Who still needs a word comes first. Once the rules are explained, the guest moves to the end.
    const place = (guest: GuestLineReply): number => (guest.explainedAt ? ORDER.length : ORDER.indexOf(guest.status));
    arriving.sort((a, b) => place(a) - place(b));
    const others = all.filter((guest) => guest.arrivesOn !== day);
    lists.replaceChildren(
      el('h2', {}, 'Arriving today'),
      arriving.length > 0
        ? guestTable(arriving, open)
        : el('p', { class: 'quiet' }, 'No guest with a quiz link arrives today.'),
      el('h2', {}, 'Other guests'),
      others.length > 0 ? guestTable(others, open) : el('p', { class: 'quiet' }, 'None yet. Create the first quiz link above.'),
    );
  };
  await refresh();

  const reference = (id: string): HTMLInputElement => {
    const input = el('input', { id, required: true, pattern: '[A-Za-z0-9\\-]{3,40}', placeholder: 'BOOK-1042', autocomplete: 'off' });
    input.title = 'Letters, numbers and dashes. No names, no email.';
    return input;
  };

  const wanted = reference('find');
  const find = requestForm('Open', 'Looking…', [el('label', { htmlFor: 'find' }, 'Find a booking'), wanted], async () => {
    // Asks first, so a wrong reference shows its message here and the list stays.
    const guest = await staff<StaffGuest>('GET', `/buildings/${building}/guests/${encodeURIComponent(wanted.value)}`);
    await open(guest.guest.guestRef);
  });

  const created = el('div', { 'aria-live': 'polite' });
  const input = reference('ref');
  const arrival = el('input', { id: 'arrival', type: 'date', value: day });
  const create = requestForm(
    'Create quiz link',
    'Creating…',
    [el('label', { htmlFor: 'ref' }, 'New booking'), input, el('label', { htmlFor: 'arrival' }, 'arrives'), arrival],
    async () => {
      const invitation = await staff<InvitationReply>('POST', `/buildings/${building}/invitations`, {
        guestRef: input.value,
        ...(arrival.value ? { arrivesOn: arrival.value } : {}),
      });
      created.replaceChildren(linkBox(invitation));
      input.value = '';
      await refresh();
    },
  );
  return [el('div', { class: 'forms' }, find, create), created, lists];
}

function linkBox({ guestRef, url, replacedEarlierLink }: InvitationReply): HTMLElement {
  const copy = el('button', { type: 'button' }, 'Copy link');
  copy.onclick = async () => {
    await navigator.clipboard.writeText(url);
    copy.textContent = 'Copied';
  };
  return el(
    'div',
    { class: 'link-box' },
    el('p', {}, `Link for ${guestRef}. ${replacedEarlierLink ? 'The earlier link has stopped working. ' : ''}Copy it now, it is shown once.`),
    el('code', {}, url),
    copy,
    el('a', { href: url, target: '_blank', rel: 'noopener' }, 'Open it as the guest'),
  );
}

function guestTable(guests: GuestLineReply[], open: (guestRef: string) => Promise<void>): HTMLElement {
  return table(
    ['Booking', 'Result', 'Right answers', 'Say this at check-in'],
    guests.map((guest): Cell[] => [
      el('button', { class: 'link', type: 'button', onclick: () => void open(guest.guestRef) }, guest.guestRef),
      statusOf(guest),
      guest.right === null ? '' : `${guest.right} of ${guest.asked}`,
      whatToSay(guest),
    ]),
  );
}

function statusOf({ status, attempts }: GuestLineReply): HTMLElement {
  return el(
    'span',
    {},
    el('span', { class: `status is-${status}` }, STATUS[status]),
    attempts > 1 && el('span', { class: 'quiet' }, ` in ${attempts} attempts`),
  );
}

function whatToSay({ goOver, finalScore, explainedAt }: GuestLineReply): Cell {
  if (explainedAt) return el('span', { class: 'quiet' }, `Rules explained, ${clock(explainedAt)}`);
  if (finalScore === null) return '';
  if (goOver.length === 0) return 'Nothing, this guest knows the rules';
  return el('ul', { class: 'go-over' }, ...goOver.map(({ section, rule }) => el('li', {}, el('strong', {}, `${section}: `), rule)));
}

const clock = (time: string): string =>
  new Date(time).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// --- One guest ----------------------------------------------------------------------------------

async function guestView(building: string, guestRef: string, content: HTMLElement): Promise<Child[]> {
  const path = `/buildings/${building}/guests/${encodeURIComponent(guestRef)}`;
  const { guest, attempts } = await staff<StaffGuest>('GET', path);
  const reload = (): Promise<void> => fill(content, () => guestView(building, guestRef, content));

  const back = el('button', { class: 'link', type: 'button' }, 'Back to all guests');
  back.onclick = () => void fill(content, () => guestsView(building, content));

  return [
    back,
    el(
      'section',
      { class: 'guest-head' },
      el('h2', {}, guestRef),
      statusOf(guest),
      el('p', {}, summaryOf(guest)),
    ),
    guest.goOver.length > 0 && explainSection(guest, attempts, async (explained) => {
      await staff('PUT', `${path}/explained`, { explained });
      await reload();
    }),
    el(
      'section',
      { class: 'block' },
      el('h2', {}, 'The guest asks something else?'),
      askBox((question) => staff<QuestionReply>('POST', `/buildings/${building}/questions`, { question })),
    ),
    ...attempts.filter((attempt) => attempt.answers.length > 0).map(answersOf),
  ];
}

function summaryOf({ finalScore, right, asked, arrivesOn, attempts }: GuestLineReply): string {
  const arrival = arrivesOn === null ? '' : arrivesOn === today() ? ' Arrives today.' : ` Arrives on ${arrivesOn}.`;
  if (finalScore === null) return `${attempts === 0 ? 'The quiz was not opened yet.' : 'The quiz is not finished.'}${arrival}`;
  return `${right} of ${asked} questions right, ${finalScore.toFixed(2)} of 4 points.${arrival}`;
}

/** What to say, in the words of the page, next to what the guest believed. */
function explainSection(
  { goOver, explainedAt }: GuestLineReply,
  attempts: StaffAttempt[],
  save: (explained: boolean) => Promise<void>,
): HTMLElement {
  const answers = attempts.flatMap((attempt) => attempt.answers);
  return el(
    'section',
    { class: 'block' },
    el('h2', {}, `Go over ${plural(goOver.length, 'rule')}`),
    el(
      'ul',
      { class: 'explain' },
      ...goOver.map(({ section, rule }) => {
        const wrong = answers.find((answer) => answer.rule.includes(rule) && answer.score < 4);
        const believed = wrong?.picked.filter((answer) => !wrong.correct.includes(answer)) ?? [];
        return el(
          'li',
          {},
          sign(rule),
          el('p', {}, el('span', { class: 'quiet' }, `${section}. `), believed.length > 0 ? `The guest believed: ${believed.join(' and ')}` : ''),
        );
      }),
    ),
    explainedAt
      ? requestForm('Take it back', 'Saving…', [el('p', {}, `Rules explained, ${clock(explainedAt)}.`)], () => save(false))
      : requestForm('Rules explained', 'Saving…', [], () => save(true)),
  );
}

function answersOf({ number, finalScore, answers }: StaffAttempt): HTMLElement {
  return el(
    'section',
    { class: 'block' },
    el('h2', {}, `Attempt ${number}${finalScore === null ? ', not finished' : `: ${finalScore.toFixed(2)} of 4 points`}`),
    el(
      'ol',
      { class: 'review' },
      ...answers.map((answer) => {
        const result = answer.score === 4 ? 'Right' : answer.score === 0 ? 'Wrong' : 'Half right';
        return el(
          'li',
          { class: answer.score === 4 ? 'is-right' : 'is-missed' },
          plate(answer.position),
          el(
            'div',
            {},
            el('h3', {}, answer.prompt),
            answerLine('The guest answered', answer.picked),
            answer.score < 4 && answerLine('Right answer', answer.correct),
            el('p', { class: 'points' }, `${result}, ${Number(answer.score.toFixed(2))} of 4 points. Weight ${Number(answer.weight.toFixed(2))}.`),
          ),
        );
      }),
    ),
  );
}
