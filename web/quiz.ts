import type { GuestAttempt, GuestQuestion, GuestSession, QuestionReply } from '../src/http/contracts.ts';
import { answerLine, api, ApiError, askBox, el, messageOf, plate, plural, show, sign } from './shared.ts';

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
  document.title = `House rules quiz, ${session.buildingName}`;
  const { attempt } = session;
  if (!attempt) return renderStart(session);
  if (attempt.result) return renderResult(session, attempt, attempt.result);
  const next = attempt.questions.find((question) => question.pickedOptionIds === null);
  if (next) renderQuestion(session, attempt, next);
}

function renderStart(session: GuestSession): void {
  const problem = el('p', { class: 'problem', role: 'alert' });
  const button = el('button', { class: 'primary', type: 'button' }, 'Start the quiz');
  button.onclick = () => run(button, problem, 'Opening…', () => open());
  show(
    el('h1', { class: 'nameplate' }, session.buildingName),
    el(
      'div',
      { class: 'lead' },
      el('p', {}, 'A few questions about the house rules, before you arrive. It takes about two minutes.'),
      el('p', {}, 'This is not an exam. You can check in with any score. The front desk sees which rules to explain to you.'),
    ),
    button,
    problem,
  );
}

function renderQuestion(session: GuestSession, attempt: GuestAttempt, question: GuestQuestion): void {
  const { choose } = question;
  const several = choose > 1;
  const problem = el('p', { class: 'problem', role: 'alert' });
  const button = el('button', { class: 'primary', type: 'submit', disabled: true }, 'Save answer');

  const inputs = question.options.map((option) =>
    el('input', { type: several ? 'checkbox' : 'radio', name: 'option', value: option.id }),
  );
  const picked = (): string[] => inputs.filter((input) => input.checked).map((input) => input.value);

  const form = el(
    'form',
    { class: 'question' },
    el(
      'fieldset',
      {},
      el('legend', {}, el('h1', {}, question.prompt)),
      several && el('p', { class: 'choose' }, `Choose ${choose}`),
      el(
        'div',
        { class: 'options' },
        ...question.options.map((option, index) =>
          el('label', { class: 'option' }, inputs[index] ?? '', el('span', {}, option.text)),
        ),
      ),
    ),
    el('div', { class: 'action' }, button, el('p', { class: 'quiet' }, 'You cannot change an answer after you save it.')),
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

  show(el('p', { class: 'building' }, session.buildingName), street(attempt, question), form);
}

/** The questions as houses in a street: plates for the ones behind you, outlines for the ones ahead. */
function street(attempt: GuestAttempt, current: GuestQuestion): HTMLElement {
  const label = `Question ${current.position} of ${attempt.questions.length}`;
  return el(
    'div',
    { class: 'street', role: 'img', 'aria-label': label },
    ...attempt.questions.map((question) =>
      plate(question.position, question.id === current.id ? 'current' : question.pickedOptionIds ? 'done' : 'open'),
    ),
  );
}

function renderResult(session: GuestSession, attempt: GuestAttempt, result: NonNullable<GuestAttempt['result']>): void {
  const missed = result.review.filter((item) => item.score < result.maxScore);
  const attemptsLeft = session.attemptsAllowed - session.attemptsUsed;
  const problem = el('p', { class: 'problem', role: 'alert' });
  const retake = el('button', { class: 'primary', type: 'button' }, 'Take it again');
  retake.onclick = () => run(retake, problem, 'Writing new questions, up to 40 seconds…', () => open(attempt.id));

  show(
    el('p', { class: 'building' }, session.buildingName),
    el('h1', {}, result.passed ? 'You know the house rules' : 'Some rules need a second look'),
    el(
      'p',
      { class: 'score' },
      el('strong', {}, result.finalScore.toFixed(2)),
      ` of ${result.maxScore}. You need ${result.passScore} to pass.`,
    ),
    el('p', { class: 'lead' }, whatHappensNext(result.passed, missed.length)),
    session.canRetake &&
      el(
        'div',
        { class: 'action' },
        retake,
        el(
          'p',
          { class: 'quiet' },
          `New questions, without the rules you already know. ${plural(attemptsLeft, 'attempt')} left.`,
        ),
      ),
    problem,
    el(
      'section',
      { class: 'questions' },
      el('h2', {}, 'Do you have a question about the rules?'),
      askBox((question) => api<QuestionReply>(token, 'POST', '/v1/guest/questions', { question })),
      el('p', { class: 'quiet' }, 'The answer comes only from the house rules. Please leave out names and other personal data.'),
    ),
    el(
      'ol',
      { class: 'review' },
      ...result.review.map((item) =>
        el(
          'li',
          { class: item.score < result.maxScore ? 'is-missed' : 'is-right' },
          plate(item.position),
          el(
            'div',
            {},
            el('h2', {}, item.prompt),
            answerLine('You answered', item.picked),
            item.score < result.maxScore && !saysTheSame(item.correct, item.rule) && answerLine('Right answer', item.correct),
            item.score < result.maxScore && sign(item.rule),
            el('p', { class: 'points' }, pointsLine(item.score, result.maxScore)),
          ),
        ),
      ),
    ),
  );
}

/** Template questions use the rule itself as the answer. Then the sign is enough. */
function saysTheSame(answers: string[], rule: string): boolean {
  return answers.join(' ').length === rule.length && answers.every((answer) => rule.includes(answer));
}

function pointsLine(score: number, max: number): string {
  if (score === max) return `Right, ${max} of ${max} points`;
  return `${score === 0 ? 'Not right' : 'Partly right'}, ${Number(score.toFixed(2))} of ${max} points`;
}

function whatHappensNext(passed: boolean, missed: number): string {
  if (missed === 0) return 'Nothing left to explain. See you soon.';
  return passed
    ? 'The front desk will mention the rules on the signs below when you arrive.'
    : 'The front desk will go over the rules on the signs below with you when you arrive.';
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
    show(el('h1', {}, 'This link is not complete'), el('p', {}, 'Open the full link from your message, or ask the front desk for a new one.'));
    return;
  }
  try {
    render(await load());
  } catch (error) {
    const again = el('button', { class: 'primary', type: 'button', onclick: () => void start() }, 'Try again');
    show(el('h1', {}, 'The quiz did not open'), el('p', {}, messageOf(error)), again);
  }
}

window.addEventListener('hashchange', () => location.reload());
void start();
