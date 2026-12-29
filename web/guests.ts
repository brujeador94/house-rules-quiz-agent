import type { GuestLineReply, InvitationReply, QuestionReply, StaffAttempt, StaffGuest } from '../src/http/contracts.ts';
import { answerLine, askBox, chip, el, messageOf, plural, ruleCard, type Child } from './shared.ts';
import { block, clock, field, fill, requestForm, staff, tile } from './staff.ts';

/** Arrivals: who comes, what they got wrong, and what to say to them. */

/** The date in the building: this page runs at its front desk. */
const today = (): string => new Date().toLocaleDateString('sv-SE');

/** Rules to explain that nobody has explained yet. */
const needsAWord = (guest: GuestLineReply): boolean => guest.goOver.length > 0 && !guest.explainedAt;
const isFinished = (guest: GuestLineReply): boolean => guest.finalScore !== null;
/** Who needs a word comes first, then who has not finished, then who is ready. */
const place = (guest: GuestLineReply): number => (needsAWord(guest) ? 0 : isFinished(guest) ? 2 : 1);

export async function arrivalsView(building: string, content: HTMLElement): Promise<Child[]> {
  const open = (guestRef: string): Promise<void> => fill(content, () => guestView(building, guestRef, content));

  const lists = el('div', {});
  const refresh = async (): Promise<void> => {
    const day = today();
    const [arriving, all] = await Promise.all([
      staff<GuestLineReply[]>('GET', `/buildings/${building}/guests?arrivesOn=${day}&limit=200`),
      staff<GuestLineReply[]>('GET', `/buildings/${building}/guests`),
    ]);
    arriving.sort((a, b) => place(a) - place(b));
    const others = all.filter((guest) => guest.arrivesOn !== day);
    const waiting = arriving.filter((guest) => !isFinished(guest)).length;
    const toExplain = arriving.filter(needsAWord).length;
    lists.replaceChildren(
      el(
        'div',
        { class: 'tiles' },
        tile(String(arriving.length), 'arrive today'),
        tile(String(toExplain), 'need a word'),
        tile(String(waiting), 'not finished'),
        tile(String(arriving.length - toExplain - waiting), 'ready'),
      ),
      el('h2', { class: 'list-title' }, 'Arriving today'),
      arriving.length > 0
        ? guestList(arriving, open)
        : el('p', { class: 'empty' }, 'Nobody with a quiz link arrives today. Create a link for a booking, or press “Try it as a guest” to see how it works.'),
      others.length > 0 ? el('details', { class: 'others' }, el('summary', {}, `Other guests (${others.length})`), guestList(others, open)) : '',
    );
  };
  await refresh();

  const side = el('aside', { class: 'side', 'aria-label': 'Quiz links and search' }, newLink(building, refresh), tryIt(building, refresh), findGuest(building, open));
  // On a small screen the forms stand below the list, so there is a short way to them.
  const toForms = el('button', { class: 'button to-forms', type: 'button', onclick: () => side.scrollIntoView({ behavior: 'smooth' }) }, 'New quiz link');
  return [toForms, el('div', { class: 'split' }, lists, side)];
}

function reference(id: string): HTMLInputElement {
  const input = el('input', { id, required: true, pattern: '[A-Za-z0-9\\-]{3,40}', placeholder: 'BOOK-1042', autocomplete: 'off' });
  input.title = 'Letters, numbers and dashes. No names, no email.';
  return input;
}

const createLink = (building: string, guestRef: string, arrivesOn: string): Promise<InvitationReply> =>
  staff<InvitationReply>('POST', `/buildings/${building}/invitations`, { guestRef, ...(arrivesOn ? { arrivesOn } : {}) });

function newLink(building: string, refresh: () => Promise<void>): HTMLElement {
  const created = el('div', { 'aria-live': 'polite' });
  const booking = reference('ref');
  const arrival = el('input', { id: 'arrival', type: 'date', value: today() });
  const form = requestForm({
    label: 'Create link',
    busy: 'Creating…',
    fields: [field('Booking number', booking), field('Day of arrival', arrival)],
    work: async () => {
      created.replaceChildren(linkBox(await createLink(building, booking.value, arrival.value)));
      booking.value = '';
      await refresh();
    },
  });
  return el('section', { class: 'card' }, el('h2', {}, 'Quiz link for a booking'), el('p', { class: 'quiet' }, 'Create it and send it to the guest before arrival.'), form, created);
}

function linkBox({ guestRef, url, replacedEarlierLink }: InvitationReply): HTMLElement {
  const copy = el('button', { class: 'button is-quiet', type: 'button' }, 'Copy link');
  copy.onclick = async () => {
    await navigator.clipboard.writeText(url);
    copy.textContent = 'Copied';
  };
  return el(
    'div',
    { class: 'link-box' },
    el('p', {}, el('strong', {}, `Link for ${guestRef}`)),
    el('code', {}, url),
    el('p', { class: 'quiet' }, `Send it now, it is shown only once.${replacedEarlierLink ? ' The earlier link has stopped working.' : ''}`),
    copy,
  );
}

/** One click to see what a guest sees, for new colleagues and for a demo. */
function tryIt(building: string, refresh: () => Promise<void>): HTMLElement {
  const problem = el('p', { class: 'problem', role: 'alert' });
  const button = el('button', { class: 'button is-quiet', type: 'button' }, 'Try it as a guest');
  button.onclick = async () => {
    // Opened before the request, so the browser does not take it for an unwanted window.
    const tab = window.open('', '_blank');
    try {
      const { url } = await createLink(building, `TRY-${Date.now().toString(36).slice(-5).toUpperCase()}`, today());
      if (tab) tab.location.href = url;
      else location.href = url;
      await refresh();
    } catch (error) {
      tab?.close();
      problem.textContent = messageOf(error);
    }
  };
  return el(
    'section',
    { class: 'card' },
    el('h2', {}, 'See what the guest sees'),
    el('p', { class: 'quiet' }, 'Opens the quiz with a test booking. Answer it, then come back: the test guest is in the list.'),
    button,
    problem,
  );
}

function findGuest(building: string, open: (guestRef: string) => Promise<void>): HTMLElement {
  const wanted = reference('find');
  const form = requestForm({
    label: 'Open',
    busy: 'Looking…',
    quiet: true,
    fields: [field('Booking number', wanted)],
    work: async () => {
      // Asks first, so a wrong number shows its message here and the list stays.
      const { guest } = await staff<StaffGuest>('GET', `/buildings/${building}/guests/${encodeURIComponent(wanted.value)}`);
      await open(guest.guestRef);
    },
  });
  return el('section', { class: 'card' }, el('h2', {}, 'Find a guest'), form);
}

function guestList(guests: GuestLineReply[], open: (guestRef: string) => Promise<void>): HTMLElement {
  return el(
    'ul',
    { class: 'guests' },
    ...guests.map((guest) =>
      el(
        'li',
        {},
        el(
          'div',
          { class: 'guest-line' },
          el('strong', {}, guest.guestRef),
          stateOf(guest),
          el('span', { class: 'quiet' }, guest.right === null ? '' : `${guest.right} of ${guest.asked} right${guest.attempts > 1 ? `, try ${guest.attempts}` : ''}`),
          el('button', { class: 'button is-quiet is-small', type: 'button', 'aria-label': `Open ${guest.guestRef}`, onclick: () => void open(guest.guestRef) }, 'Open'),
        ),
        needsAWord(guest) && rulesToSay(guest.goOver),
      ),
    ),
  );
}

const RULES_IN_THE_LIST = 3;

/** The costliest rules. The page of the guest has all of them. */
function rulesToSay(goOver: GuestLineReply['goOver']): HTMLElement {
  const more = goOver.length - RULES_IN_THE_LIST;
  return el(
    'ul',
    { class: 'say' },
    ...goOver.slice(0, RULES_IN_THE_LIST).map(({ section, rule }) => el('li', {}, el('span', { class: 'quiet' }, `${section}: `), rule)),
    more > 0 && el('li', { class: 'quiet' }, `and ${plural(more, 'more rule')}`),
  );
}

function stateOf(guest: GuestLineReply): HTMLElement {
  if (guest.explainedAt) return chip('green', 'Rules explained');
  if (guest.goOver.length > 0) return chip('amber', `Explain ${plural(guest.goOver.length, 'rule')}`);
  if (isFinished(guest)) return chip('green', 'Ready');
  return guest.status === 'in_progress' ? chip('plain', 'Answering now') : chip('plain', 'Not opened yet');
}

// --- One guest ----------------------------------------------------------------------------------

async function guestView(building: string, guestRef: string, content: HTMLElement): Promise<Child[]> {
  const path = `/buildings/${building}/guests/${encodeURIComponent(guestRef)}`;
  const { guest, attempts } = await staff<StaffGuest>('GET', path);
  const reload = (): Promise<void> => fill(content, () => guestView(building, guestRef, content));

  const back = el('button', { class: 'button is-quiet is-small', type: 'button' }, 'Back to all guests');
  back.onclick = () => void fill(content, () => arrivalsView(building, content));

  return [
    back,
    el('section', { class: 'guest-head' }, el('h1', {}, guestRef), stateOf(guest), el('p', {}, summaryOf(guest))),
    guest.goOver.length > 0 &&
      explainSection(guest, attempts, async (explained) => {
        await staff('PUT', `${path}/explained`, { explained });
        await reload();
      }),
    block(
      'The guest asks something else?',
      'The answer comes only from the rules page.',
      askBox({
        ask: (question) => staff<QuestionReply>('POST', `/buildings/${building}/questions`, { question }),
        examples: ['What time is check-out?', 'Can I bring my dog?'],
        notOnThePage: 'The rules page does not say this. Answer it yourself, and add the answer to the page.',
      }),
    ),
    ...attempts.filter((attempt) => attempt.answers.length > 0).map(answersOf),
  ];
}

function summaryOf(guest: GuestLineReply): string {
  const { finalScore, right, asked, arrivesOn, attempts } = guest;
  const arrival = arrivesOn === null ? '' : arrivesOn === today() ? ' Arrives today.' : ` Arrives on ${arrivesOn}.`;
  if (finalScore !== null) return `${right} of ${asked} questions right, ${finalScore.toFixed(2)} of 4 points.${arrival}`;
  return `${attempts === 0 ? 'The guest has not opened the quiz. Ask if the link arrived.' : 'The guest has started and not finished the quiz.'}${arrival}`;
}

/** What to say, in the words of the page, next to what the guest believed. */
function explainSection({ goOver, explainedAt }: GuestLineReply, attempts: StaffAttempt[], save: (explained: boolean) => Promise<void>): HTMLElement {
  const answers = attempts.flatMap((attempt) => attempt.answers);
  return block(
    'Say this at check-in',
    explainedAt ? `Done on ${clock(explainedAt)}.` : 'Read each rule to the guest. Then press the button, so your colleagues know it is done.',
    el(
      'ul',
      { class: 'explain' },
      ...goOver.map(({ section, rule }) => {
        const wrong = answers.find((answer) => answer.rule.includes(rule) && answer.score < 4);
        const believed = wrong?.picked.filter((answer) => !wrong.correct.includes(answer)) ?? [];
        return el('li', {}, ruleCard(rule, section), believed.length > 0 && answerLine('The guest believed', believed));
      }),
    ),
    explainedAt
      ? requestForm({ label: 'Not done after all', busy: 'Saving…', quiet: true, work: () => save(false) })
      : requestForm({ label: 'Rules explained', busy: 'Saving…', work: () => save(true) }),
  );
}

function answersOf({ number, finalScore, answers }: StaffAttempt): HTMLElement {
  const right = answers.filter((answer) => answer.score === 4).length;
  return el(
    'details',
    { class: 'attempt' },
    el('summary', {}, `All answers of attempt ${number}: ${right} of ${answers.length} right${finalScore === null ? ', not finished' : `, ${finalScore.toFixed(2)} of 4 points`}`),
    el(
      'ol',
      { class: 'cards' },
      ...answers.map((answer) =>
        el(
          'li',
          { class: 'card' },
          el('p', {}, answer.score === 4 ? chip('green', 'Right') : answer.score === 0 ? chip('red', 'Wrong') : chip('amber', 'Half right')),
          el('h3', {}, answer.prompt),
          answerLine('The guest answered', answer.picked),
          answer.score < 4 && answerLine('Right answer', answer.correct),
          el('p', { class: 'quiet' }, `${Number(answer.score.toFixed(2))} of 4 points. Weight ${Number(answer.weight.toFixed(2))}.`),
        ),
      ),
    ),
  );
}
