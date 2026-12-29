import type { GuestAttempt, GuestQuestion, GuestSession, QuestionReply, RuleTopic } from '../src/http/contracts.ts';
import { answerLine, api, ApiError, askBox, chip, el, messageOf, plural, ruleCard, show, type Child } from './shared.ts';

/**
 * The guest page. The server holds the state: this page only shows it. So a reload, a second tab or
 * another phone continue at the same question.
 */

// The part after the # stays in the browser. It is never sent as part of an address.
const token = location.hash.slice(1);

const load = (): Promise<GuestSession> => api(token, 'GET', '/v1/guest/session');
const open = (retakeOf?: string): Promise<GuestSession> =>
  api(token, 'POST', '/v1/guest/attempts', retakeOf ? { retakeOf } : {});

function render(session: GuestSession): void {
  document.title = `House rules, ${session.buildingName}`;
  const { attempt } = session;
  if (!attempt) return renderStart(session);
  if (attempt.result) return renderResult(session, attempt, attempt.result);
  const next = attempt.questions.find((question) => question.pickedOptionIds === null);
  if (next) renderQuestion(session, attempt, next);
}

const building = (name: string): HTMLElement => el('p', { class: 'eyebrow' }, name);

function renderStart(session: GuestSession): void {
  const problem = el('p', { class: 'problem', role: 'alert' });
  const button = el('button', { class: 'button', type: 'button' }, 'Start the quiz');
  button.onclick = () => run(button, problem, 'Opening…', () => open());
  show(
    el('p', { class: 'eyebrow' }, 'Before you arrive'),
    el('h1', {}, 'Welcome to ', el('em', {}, session.buildingName)),
    el('p', { class: 'lead' }, 'A few short questions about the house rules, so nothing surprises you during your stay.'),
    el(
      'ul',
      { class: 'facts' },
      el('li', {}, el('strong', {}, 'Two minutes'), ' on your phone. You can stop and continue later.'),
      el('li', {}, el('strong', {}, 'Not an exam.'), ' You can check in with any score.'),
      el('li', {}, el('strong', {}, 'We help.'), ' The front desk explains what was not clear.'),
    ),
    button,
    problem,
  );
}

function renderQuestion(session: GuestSession, attempt: GuestAttempt, question: GuestQuestion): void {
  const { choose } = question;
  const several = choose > 1;
  const isLast = attempt.questions.filter((item) => item.pickedOptionIds === null).length === 1;
  const problem = el('p', { class: 'problem', role: 'alert' });
  const button = el('button', { class: 'button', type: 'submit', disabled: true }, isLast ? 'Save and see the result' : 'Save and continue');

  const inputs = question.options.map((option) => el('input', { type: several ? 'checkbox' : 'radio', name: 'option', value: option.id }));
  const picked = (): string[] => inputs.filter((input) => input.checked).map((input) => input.value);

  const form = el(
    'form',
    { class: 'question' },
    el(
      'fieldset',
      {},
      el('legend', {}, el('h1', {}, question.prompt)),
      el('p', { class: 'choose' }, several ? `Choose ${choose} answers` : 'Choose one answer'),
      ...question.options.map((option, index) => el('label', { class: 'option' }, inputs[index] ?? '', el('span', {}, option.text))),
    ),
    button,
    el('p', { class: 'quiet' }, 'A saved answer cannot be changed.'),
    problem,
  );
  form.onchange = () => {
    const full = picked().length >= choose;
    button.disabled = picked().length === 0;
    // With "Choose 2", a third tick is not possible. Untick one to change your mind.
    if (several) for (const input of inputs) input.disabled = full && !input.checked;
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    void run(button, problem, 'Saving…', () =>
      api(token, 'PUT', `/v1/guest/attempts/${attempt.id}/answers/${question.id}`, { pickedOptionIds: picked() }),
    );
  };

  show(building(session.buildingName), progress(attempt, question), form);
}

/** One line per question: filled for the ones behind you. */
function progress(attempt: GuestAttempt, current: GuestQuestion): HTMLElement {
  return el(
    'div',
    { class: 'progress' },
    el('p', { class: 'count' }, `Question ${current.position} of ${attempt.questions.length}`),
    el(
      'div',
      { class: 'bar-steps', 'aria-hidden': 'true' },
      ...attempt.questions.map((question) => el('i', { class: question.id === current.id ? 'is-now' : question.pickedOptionIds ? 'is-done' : '' })),
    ),
  );
}

function renderResult(session: GuestSession, attempt: GuestAttempt, result: NonNullable<GuestAttempt['result']>): void {
  const { review, maxScore, finalScore, passScore, passed } = result;
  // Later questions are about the mistakes that cost more, so those rules come first.
  const missed = review.filter((item) => item.score < maxScore).reverse();
  const attemptsLeft = session.attemptsAllowed - session.attemptsUsed;
  const problem = el('p', { class: 'problem', role: 'alert' });
  const retake = el('button', { class: 'button', type: 'button' }, 'Try again with new questions');
  retake.onclick = () => run(retake, problem, 'Writing new questions, up to 40 seconds…', () => open(attempt.id));

  show(
    building(session.buildingName),
    el('h1', {}, ...headline(passed, missed.length)),
    el(
      'p',
      { class: 'score' },
      el('strong', {}, `${review.length - missed.length} of ${review.length}`),
      ' right',
    ),
    el('p', { class: 'quiet' }, `Your score is ${finalScore.toFixed(2)} of ${maxScore} points, and ${passScore} is a pass. You can check in with any score.`),
    el('p', { class: 'lead' }, whatHappensNext(missed.length)),
    missed.length > 0 &&
      el(
        'section',
        { class: 'remember' },
        el('h2', {}, missed.length === 1 ? 'Remember this rule' : `Remember these ${missed.length} rules`),
        ...missed.map((item) => el('div', {}, ruleCard(item.rule), whatYouThought(item.picked, item.correct))),
      ),
    session.canRetake && el('div', { class: 'again' }, retake, el('p', { class: 'quiet' }, `If you like. It leaves out the rules you already know. ${plural(attemptsLeft, 'attempt')} left.`)),
    problem,
    el(
      'section',
      { class: 'remember' },
      el('h2', {}, 'Do you have a question?'),
      askBox({
        ask: (question) => api<QuestionReply>(token, 'POST', '/v1/guest/questions', { question }),
        topics: () => api<RuleTopic[]>(token, 'GET', '/v1/guest/rules'),
        examples: ['What time is check-in?', 'Can friends visit me?'],
      }),
      el('p', { class: 'quiet' }, 'The answer comes only from the house rules. Please leave out names and other personal data.'),
    ),
    el(
      'details',
      { class: 'attempt' },
      el('summary', {}, 'Your quiz again: every question with the right answer'),
      el(
        'ol',
        { class: 'cards' },
        ...review.map((item) =>
          el(
            'li',
            { class: 'card' },
            el('p', {}, item.score === maxScore ? chip('green', 'Right') : item.score === 0 ? chip('red', 'Not right') : chip('amber', 'Half right')),
            el('h3', {}, item.prompt),
            answerLine('You answered', item.picked),
            item.score < maxScore && answerLine('Right answer', item.correct),
          ),
        ),
      ),
    ),
  );
}

/** Only the wrong part of an answer. With "choose 2", one of the two can be right. */
function whatYouThought(picked: string[], correct: string[]): HTMLElement {
  const mistaken = picked.filter((answer) => !correct.includes(answer));
  return mistaken.length > 0 ? answerLine('You answered', mistaken) : el('p', { class: 'quiet' }, 'You found one of the two right answers.');
}

function headline(passed: boolean, missed: number): Child[] {
  if (missed === 0) return ['You know ', el('em', {}, 'every rule')];
  return passed ? ['You know the ', el('em', {}, 'house rules')] : ['A few rules ', el('em', {}, 'to remember')];
}

function whatHappensNext(missed: number): string {
  if (missed === 0) return 'Nothing left to explain. Enjoy your stay.';
  return `At check-in, the front desk goes over ${missed === 1 ? 'one rule' : `${missed} rules`} with you. Nothing else to do.`;
}

/** Runs one request behind a button. If it fails, the button comes back and the reason is shown. */
async function run(button: HTMLButtonElement, problem: HTMLElement, busy: string, work: () => Promise<GuestSession>): Promise<void> {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = busy;
  problem.textContent = '';
  try {
    render(await work());
  } catch (error) {
    // Answered or finished in another tab: show what the server has.
    if (error instanceof ApiError && error.status === 409) return void start();
    problem.textContent = messageOf(error);
    button.disabled = false;
    button.textContent = label;
  }
}

async function start(): Promise<void> {
  if (!token) {
    show(el('h1', {}, 'This link is not complete'), el('p', { class: 'lead' }, 'Please open the full link from your message, or ask the front desk for a new one.'));
    return;
  }
  try {
    render(await load());
  } catch (error) {
    const again = el('button', { class: 'button', type: 'button', onclick: () => void start() }, 'Try again');
    show(el('h1', {}, 'The quiz did not open'), el('p', { class: 'lead' }, messageOf(error)), again);
  }
}

window.addEventListener('hashchange', () => location.reload());
void start();
