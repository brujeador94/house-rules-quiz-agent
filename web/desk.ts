import type { BuildingReply, MissedQuestionReply, QuestionReply, RuleQuestionReply, StaffQuiz } from '../src/http/contracts.ts';
import { arrivalsView } from './guests.ts';
import { ApiError, askBox, chip, el, plural, ruleCard, type Child } from './shared.ts';
import { block, field, fill, modelName, openStaffPage, requestForm, staff, staffPage, type Place } from './staff.ts';

/** The pages of the front desk and of operations. The part of the address after the # says which one. */

interface View {
  title: string;
  intro: string;
  show: (building: string, content: HTMLElement) => Promise<Child[]>;
}

const VIEWS: Record<Exclude<Place, '/monitor'>, View> = {
  '/desk#arrivals': {
    title: 'Arrivals',
    intro: 'See who arrives today and which rules to explain at check-in. New booking? Create its quiz link here.',
    show: arrivalsView,
  },
  '/desk#ask': {
    title: 'Ask the rules',
    intro: 'A guest asks something? Type it here. The AI answers only from the rules page and shows the exact rule.',
    show: askView,
  },
  '/desk#missed': {
    title: 'Most missed rules',
    intro: 'The rules that guests get wrong most. If 4 of 10 guests miss a rule, change the text, not the guest.',
    show: missedView,
  },
  '/desk#quiz': {
    title: 'Quiz questions',
    intro: 'What every guest of this building is asked, with the right answers. Read a new quiz before you send links.',
    show: quizView,
  },
};

const LAST = 'building';
let buildings: BuildingReply[] = [];
let building = sessionStorage.getItem(LAST) ?? '';

const placeNow = (): keyof typeof VIEWS => {
  const place = `/desk${location.hash}`;
  return place in VIEWS ? (place as keyof typeof VIEWS) : '/desk#arrivals';
};

async function open(): Promise<void> {
  buildings = await staff<BuildingReply[]>('GET', '/buildings');
  if (!buildings.some(({ id }) => id === building)) building = buildings[0]?.id ?? '';
  render();
}

function render(): void {
  const place = placeNow();
  const { title, intro, show } = VIEWS[place];
  const content = el('div', { class: 'content' }, el('p', { class: 'quiet' }, 'Loading…'));
  const select = el('select', { id: 'building' }, ...buildings.map(({ id, name }) => el('option', { value: id, selected: id === building }, name ?? id)));
  select.onchange = () => {
    building = select.value;
    sessionStorage.setItem(LAST, building);
    render();
  };
  staffPage({ place, title, intro, switcher: field('Building', select), content });
  if (building) return void fill(content, () => show(building, content));
  content.replaceChildren(el('p', { class: 'notice' }, 'There is no building yet. Set HOUSE_RULES in the .env file and restart.'));
}

// --- Ask the rules ------------------------------------------------------------------------------

async function askView(id: string): Promise<Child[]> {
  const path = `/buildings/${id}/questions`;
  const missing = await staff<RuleQuestionReply[]>('GET', `${path}?outcome=not_on_the_page&limit=20`);
  return [
    askBox({
      ask: (question) => staff<QuestionReply>('POST', path, { question }),
      examples: ['Can my brother stay until 11 PM?', 'What time is check-out?', 'Where can I park?'],
      notOnThePage: 'The rules page does not say this. Answer it yourself, and add the answer to the page.',
    }),
    block(
      'Missing on the rules page',
      missing.length === 0
        ? 'Nothing so far. Questions that the page does not answer appear here.'
        : 'People asked this and the page has no answer. Add it to the rules page, then the AI knows it too.',
      missing.length > 0 &&
        el(
          'ul',
          { class: 'lines' },
          ...missing.map((item) =>
            el('li', {}, el('span', {}, item.question), el('span', { class: 'quiet' }, `${item.askedBy === 'guest' ? 'a guest' : 'staff'}, ${item.createdAt.slice(0, 10)}`)),
          ),
        ),
    ),
  ];
}

// --- Most missed --------------------------------------------------------------------------------

const ENOUGH_ANSWERS = 10;
const TOO_MANY = 0.4;
const FEW = 0.2;

async function missedView(id: string): Promise<Child[]> {
  const items = await staff<MissedQuestionReply[]>('GET', `/buildings/${id}/most-missed?limit=20`);
  if (items.length === 0) return [el('p', { class: 'empty' }, 'No wrong answers yet. This list fills up when guests finish the quiz.')];
  return [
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
            el('span', { class: 'quiet' }, `${item.timesMissed} of ${plural(item.timesAsked, 'guest')} got it wrong`),
            whatToDo(item),
          ),
          el(
            'div',
            {},
            ruleCard(item.rule, item.section),
            el('p', {}, el('span', { class: 'quiet' }, 'The question: '), item.prompt),
            item.mostPickedWrongAnswer &&
              el('p', {}, el('span', { class: 'quiet' }, 'What guests believe: '), `${item.mostPickedWrongAnswer.text} (${plural(item.mostPickedWrongAnswer.picks, 'pick')})`),
          ),
        ),
      ),
    ),
  ];
}

function whatToDo({ timesAsked, missRate }: MissedQuestionReply): HTMLElement {
  if (timesAsked < ENOUGH_ANSWERS) return chip('plain', `Wait for ${ENOUGH_ANSWERS} answers`);
  if (missRate >= TOO_MANY) return chip('amber', 'Rewrite this rule');
  return missRate >= FEW ? chip('plain', 'Keep an eye on it') : chip('green', 'Clear enough');
}

// --- Quiz ---------------------------------------------------------------------------------------

const STRATEGY: Record<StaffQuiz['strategy'], string> = {
  by_risk: 'the rules that cost guests most',
  by_section: 'every section of the page',
  by_past_mistakes: 'what guests got wrong before',
};

async function quizView(id: string): Promise<Child[]> {
  const quiz = await staff<StaffQuiz>('GET', `/buildings/${id}/quiz`).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  });

  const strategy = el('select', { id: 'strategy' }, ...Object.entries(STRATEGY).map(([value, label]) => el('option', { value, selected: value === quiz?.strategy }, label)));
  const renew = requestForm({
    label: 'Write a new quiz',
    busy: 'Writing, up to 40 seconds…',
    fields: [field('Ask about', strategy)],
    work: async () => {
      await staff('POST', `/buildings/${id}/quiz`, { strategy: strategy.value });
      render();
    },
  });

  const url = el('input', { id: 'url', type: 'url', required: true, value: buildings.find((item) => item.id === id)?.rulesUrl ?? '' });
  const address = requestForm({
    label: 'Use this page',
    busy: 'Checking…',
    quiet: true,
    fields: [field('Address of the rules page (Markdown)', url)],
    work: async () => {
      await staff('PUT', `/buildings/${id}`, { rulesUrl: url.value });
      await staff('POST', `/buildings/${id}/quiz`, {});
      await open();
    },
  });

  return [
    ...(quiz ? [howItWasMade(quiz), questionList(quiz)] : [el('p', { class: 'empty' }, 'There is no quiz yet. Write one below, or check the address of the rules page.')]),
    block('Not happy with it?', 'The agent writes a new quiz from the same rules. Guests who already started keep their old one.', renew),
    block('Where the rules come from', 'The agent reads this page again before it writes. Change the address if the rules moved.', address),
  ];
}

function howItWasMade({ origin, report, strategy, createdAt }: StaffQuiz): HTMLElement {
  const names = (ids: string[]): string => [...new Set(ids)].map(modelName).join(' and ');
  const { rejections, stoppedBecause } = report;
  return el(
    'section',
    { class: 'made' },
    el(
      'p',
      {},
      origin === 'model' ? chip('green', 'Written by AI, checked by AI') : origin === 'mixed' ? chip('amber', 'Partly from templates') : chip('red', 'From templates'),
      ` ${plural(report.acceptedFromModel + report.filledFromTemplate, 'question')} about ${STRATEGY[strategy]}, written on ${createdAt.slice(0, 10)}.`,
    ),
    report.writers.length > 0 &&
      el('p', {}, `${names(report.writers)} wrote it and ${names(report.checkers) || 'nobody'} checked it.${report.independentCheck === false ? ' That is the same model, so there was no second opinion.' : ''}`),
    el('p', {}, 'Each question counts 10% more than the one before. The last one is about the mistake that costs a guest most.'),
    origin !== 'model' && el('p', {}, `${plural(report.filledFromTemplate, 'question')} came straight from the rule text, because ${stoppedBecause}.`),
    rejections.length > 0 &&
      el(
        'details',
        {},
        el('summary', {}, `The checks refused ${plural(rejections.length, 'question')} before a guest could see ${rejections.length === 1 ? 'it' : 'them'}`),
        el('ul', { class: 'refused' }, ...rejections.map(({ question, problems }) => el('li', {}, question ? `“${question}” ` : '', el('span', { class: 'quiet' }, problems.join(' '))))),
      ),
  );
}

function questionList(quiz: StaffQuiz): HTMLElement {
  return el(
    'ol',
    { class: 'cards' },
    ...quiz.questions.map((question) =>
      el(
        'li',
        { class: 'card' },
        el('p', { class: 'eyebrow' }, `Question ${question.position}: ${question.section}`),
        el('h2', {}, question.prompt),
        el(
          'ul',
          { class: 'answers' },
          ...question.options.map((option) => {
            const right = question.correctOptionIds.includes(option.id);
            return el('li', { class: right ? 'is-right' : '' }, option.text, right && chip('green', 'Right answer'));
          }),
        ),
        ...question.rules.map((rule) => ruleCard(rule.text)),
        el('p', { class: 'quiet' }, `Weight ${Number(question.weight.toFixed(2))}.${question.origin === 'template' ? ' From a template.' : ''}`),
      ),
    ),
  );
}

window.addEventListener('hashchange', render);
void openStaffPage('Front desk', open);
