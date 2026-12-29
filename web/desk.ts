import type {
  BuildingReply,
  MissedQuestionReply,
  ModelCallsReply,
  QuestionReply,
  RuleQuestionReply,
  StaffQuiz,
} from '../src/http/contracts.ts';
import { guestsView } from './guests.ts';
import { ApiError, askBox, el, plate, plural, show, sign, type Child } from './shared.ts';
import { choice, fill, openStaffPage, pageHeader, requestForm, staff, table } from './staff.ts';

/** The front desk page: guests, questions about the rules, most missed questions, and the quiz itself. */

const TABS = { guests: 'Guests', ask: 'Ask the rules', missed: 'Most missed', quiz: 'Quiz' } as const;
type Tab = keyof typeof TABS;

let buildings: BuildingReply[] = [];
let building = '';
let tab: Tab = 'guests';

const nameOf = ({ id, name }: BuildingReply): string => name ?? id;

async function open(): Promise<void> {
  buildings = await staff<BuildingReply[]>('GET', '/buildings');
  building ||= buildings[0]?.id ?? '';
  render();
}

function render(): void {
  const content = el('div', { class: 'content' }, el('p', { class: 'quiet' }, 'Loading…'));
  const select = (change: () => void) => (): void => {
    change();
    render();
  };
  show(
    pageHeader(
      'Front desk',
      el(
        'nav',
        { class: 'switch', 'aria-label': 'Building' },
        ...buildings.map((item) => choice(nameOf(item), item.id === building, select(() => (building = item.id)))),
      ),
      { href: '/monitor', label: 'Monitoring' },
    ),
    building
      ? el(
          'nav',
          { class: 'tabs', 'aria-label': 'View' },
          ...Object.entries(TABS).map(([id, label]) => choice(label, id === tab, select(() => (tab = id as Tab)))),
        )
      : el('p', { class: 'notice' }, 'There is no building yet. Set HOUSE_RULES in the .env file and restart.'),
    building ? content : null,
  );
  if (building) void fill(content, () => VIEWS[tab](content));
}

const VIEWS: Record<Tab, (content: HTMLElement) => Promise<Child[]>> = {
  guests: (content) => guestsView(building, content),
  ask: askView,
  missed: missedView,
  quiz: quizView,
};

// --- Ask the rules ------------------------------------------------------------------------------

async function askView(): Promise<Child[]> {
  const path = `/buildings/${building}/questions`;
  const missing = await staff<RuleQuestionReply[]>('GET', `${path}?outcome=not_on_the_page&limit=20`);
  return [
    askBox((question) => staff<QuestionReply>('POST', path, { question })),
    el(
      'section',
      { class: 'block' },
      el('h2', {}, 'What people asked and the page does not say'),
      missing.length === 0
        ? el('p', { class: 'quiet' }, 'Nothing so far.')
        : el('p', { class: 'advice' }, 'Add the answer to the rules page. Then the quiz and the answers here know it too.'),
      el(
        'ul',
        { class: 'asked' },
        ...missing.map((item) =>
          el('li', {}, item.question, el('span', { class: 'quiet' }, ` asked by ${item.askedBy === 'guest' ? 'a guest' : 'staff'}, ${item.createdAt.slice(0, 10)}`)),
        ),
      ),
    ),
  ];
}

// --- Most missed --------------------------------------------------------------------------------

async function missedView(): Promise<Child[]> {
  const items = await staff<MissedQuestionReply[]>('GET', `/buildings/${building}/most-missed?limit=20`);
  if (items.length === 0) {
    return [el('p', { class: 'empty' }, 'No wrong answers yet. This list fills up when guests finish the quiz.')];
  }
  return [
    el(
      'p',
      { class: 'advice' },
      'Start at the top. If 4 of 10 guests miss a rule, the text is the problem: rewrite it on the rules page or put it in the welcome message. Below 10 answers, wait for more.',
    ),
    el(
      'ol',
      { class: 'missed' },
      ...items.map((item) =>
        el(
          'li',
          {},
          el(
            'div',
            { class: 'rate' },
            el('strong', {}, `${Math.round(item.missRate * 100)}%`),
            el('meter', { min: 0, max: 1, value: item.missRate, 'aria-label': 'Share of guests who missed it' }),
            el('span', { class: 'quiet' }, `${item.timesMissed} of ${plural(item.timesAsked, 'guest')}`),
          ),
          el(
            'div',
            {},
            el('h2', {}, item.prompt),
            item.mostPickedWrongAnswer &&
              el(
                'p',
                {},
                el('span', { class: 'quiet' }, 'What guests believe: '),
                `${item.mostPickedWrongAnswer.text} (${plural(item.mostPickedWrongAnswer.picks, 'pick')})`,
              ),
            sign(item.rule),
          ),
        ),
      ),
    ),
  ];
}

// --- Quiz ---------------------------------------------------------------------------------------

const STRATEGY: Record<StaffQuiz['strategy'], string> = {
  by_risk: 'what costs guests most',
  by_section: 'every section of the page',
  by_past_mistakes: 'what guests missed before',
};

async function quizView(): Promise<Child[]> {
  const [quiz, calls] = await Promise.all([
    staff<StaffQuiz>('GET', `/buildings/${building}/quiz`).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }),
    staff<ModelCallsReply>('GET', '/model-calls?limit=1'),
  ]);
  const page = buildings.find((item) => item.id === building);

  const select = el(
    'select',
    { id: 'strategy' },
    ...Object.entries(STRATEGY).map(([value, label]) => el('option', { value, selected: value === quiz?.strategy }, label)),
  );
  const renew = requestForm('Write a new quiz', 'Writing, up to 40 seconds…', [el('label', { htmlFor: 'strategy' }, 'Ask about'), select], async () => {
    await staff('POST', `/buildings/${building}/quiz`, { strategy: select.value });
    render();
  });

  const url = el('input', { id: 'url', type: 'url', required: true, value: page?.rulesUrl ?? '' });
  const address = requestForm('Change page', 'Checking…', [el('label', { htmlFor: 'url' }, 'Rules page'), url], async () => {
    await staff('PUT', `/buildings/${building}`, { rulesUrl: url.value });
    await staff('POST', `/buildings/${building}/quiz`, {});
    await open();
  });

  const made = quiz
    ? [howItWasMade(quiz), questionList(quiz)]
    : [el('p', { class: 'empty' }, 'There is no quiz yet. Write one above, or check the address of the rules page below.')];
  return [renew, ...made, address, modelTable(calls)];
}

function howItWasMade({ origin, report, strategy }: StaffQuiz): HTMLElement {
  const unique = (names: string[]): string => [...new Set(names)].join(' and ');
  const lines = [
    `It asks about ${STRATEGY[strategy]}.`,
    origin === 'template'
      ? `Written from templates, because ${report.stoppedBecause}.`
      : `Written by ${unique(report.writers)}, checked by ${unique(report.checkers)}${report.independentCheck ? '' : ' (the same model, no second opinion)'}.`,
    origin === 'mixed' ? `${plural(report.filledFromTemplate, 'question')} came from a template, because ${report.stoppedBecause}.` : '',
  ];
  return el(
    'section',
    { class: origin === 'model' ? 'made' : 'made notice' },
    el('p', {}, lines.filter(Boolean).join(' ')),
    report.rejections.length > 0 &&
      el(
        'details',
        {},
        el('summary', {}, `${plural(report.rejections.length, 'question')} rejected before a guest could see ${report.rejections.length === 1 ? 'it' : 'them'}`),
        el(
          'ul',
          {},
          ...report.rejections.map(({ question, problems }) =>
            el('li', {}, question ? `"${question}" ` : '', el('span', { class: 'quiet' }, problems.join(' '))),
          ),
        ),
      ),
  );
}

function questionList(quiz: StaffQuiz): HTMLElement {
  return el(
    'ol',
    { class: 'review' },
    ...quiz.questions.map((question) =>
      el(
        'li',
        {},
        plate(question.position),
        el(
          'div',
          {},
          el('h2', {}, question.prompt),
          el(
            'ul',
            { class: 'key' },
            ...question.options.map((option) => {
              const right = question.correctOptionIds.includes(option.id);
              return el('li', { class: right ? 'is-right' : '' }, option.text, right ? el('span', { class: 'quiet' }, ' (right)') : '');
            }),
          ),
          sign(question.rules.map((rule) => rule.text).join(' ')),
          el('p', { class: 'points' }, `${question.section}. Weight ${question.weight}.${question.origin === 'template' ? ' From a template.' : ''}`),
        ),
      ),
    ),
  );
}

function modelTable({ configured, models }: ModelCallsReply): HTMLElement {
  if (configured.length === 0) {
    return el('p', { class: 'notice' }, 'No model key is set. Add GROQ_API_KEY to the .env file and restart to get questions written by a model.');
  }
  if (models.length === 0) return el('p', { class: 'quiet' }, `No model calls yet. Ready: ${configured.join(', ')}.`);
  return table(
    ['Model', 'Calls', 'Failed', 'Average time', 'Tokens in and out'],
    models.map((model) => [
      `${model.provider}:${model.model}`,
      String(model.calls),
      String(model.failures),
      `${(model.averageLatencyMs / 1000).toFixed(1)} s`,
      `${model.inputTokens} and ${model.outputTokens}`,
    ]),
    'Model calls so far',
  );
}

void openStaffPage('Front desk', open);
