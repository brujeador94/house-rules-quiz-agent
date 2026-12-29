import type { Reason } from '../src/agent/guardrails.ts';
import type { ModelCallsReply, MonitoringReply } from '../src/http/contracts.ts';
import { chip, el, plural } from './shared.ts';
import { block, choice, clock, fill, modelName, openStaffPage, staff, staffPage, table, tile } from './staff.ts';

/**
 * The dashboard for IT. Each part answers one question, the most urgent one first: do I have to do
 * something, are the questions good, do the models answer, do the guests learn, can I trust the
 * checks. All numbers come from one request, GET /v1/staff/monitoring.
 */

const PERIODS = [7, 30, 90];
let days = 7;

const REASON: Record<Reason, string> = {
  other_answer: 'The second AI chose another answer',
  not_in_rules: 'The rules do not answer it',
  other_rule: 'About a different rule',
  invented_number: 'A number that is not in the rule',
  not_grounded: 'The right answer is not in the rule',
  double_negative: 'Asks what to avoid, answers with "not"',
  gives_itself_away: 'The right answer gives itself away',
  rule_left_out: 'Tests one of its two rules only',
  form: 'Broken form',
  link: 'A link or HTML in it',
  repeated: 'Already in the quiz',
  no_reply: 'No usable reply',
};
const FAILURE: Record<string, string> = {
  timeout: 'too slow',
  rate_limited: 'over the limit',
  http_error: 'error of the provider',
  refused: 'refused',
  network_error: 'not reachable',
  invalid_output: 'broken reply',
};

async function open(): Promise<void> {
  await staff('GET', '/buildings');
  render();
}

function render(): void {
  const content = el('div', { class: 'content' }, el('p', { class: 'quiet' }, 'Loading…'));
  const switchTo = (period: number) => (): void => {
    days = period;
    render();
  };
  staffPage({
    place: '/monitor',
    title: 'Agent dashboard',
    intro: 'Is the AI working, and are its questions good? Start at the top: if something needs you, it says what to do.',
    tools: el('div', { class: 'periods', role: 'group', 'aria-label': 'Period' }, ...PERIODS.map((period) => choice(`${period} days`, period === days, switchTo(period)))),
    content,
  });
  void fill(content, async () => {
    const [data, { configured }] = await Promise.all([
      staff<MonitoringReply>('GET', `/monitoring?days=${days}`),
      staff<ModelCallsReply>('GET', '/model-calls?limit=1'),
    ]);
    return [status(data), atAGlance(data), quality(data), models(data, configured), guests(data), gold(data), runs(data)];
  });
}

const percent = (part: number, whole: number): string => (whole === 0 ? 'None yet' : `${Math.round((part / whole) * 100)}%`);
const seconds = (value: number | null): string => (value === null ? 'None yet' : `${value} s`);

// --- Do I have to do something? -----------------------------------------------------------------

function status({ alerts, checkedAt }: MonitoringReply): HTMLElement {
  const urgent = alerts.filter(({ level }) => level === 'act').length;
  const today = alerts.length - urgent;
  const title =
    alerts.length === 0
      ? 'The agent is healthy'
      : urgent === 0
        ? `${plural(today, 'thing')} to look at today`
        : `${plural(urgent, 'thing')} to do now${today > 0 ? `, ${today} to look at today` : ''}`;
  return el(
    'section',
    { class: `status is-${alerts.length === 0 ? 'fine' : urgent > 0 ? 'act' : 'watch'}` },
    el('h2', {}, title),
    alerts.length === 0
      ? el('p', {}, `Nothing needs you. Last look ${clock(checkedAt)}.`)
      : el(
          'ul',
          {},
          ...alerts.map(({ level, title: what, advice }) =>
            el('li', {}, level === 'act' ? chip('red', 'Do it now') : chip('amber', 'Today'), el('div', {}, el('strong', {}, what), el('p', {}, advice))),
          ),
        ),
  );
}

function atAGlance({ questions, timing, models: list }: MonitoringReply): HTMLElement {
  const { fromModel, fromTemplate, firstTry } = questions;
  const all = fromModel + fromTemplate;
  const calls = list.reduce((sum, model) => sum + model.calls, 0);
  const failed = list.reduce((sum, model) => sum + model.failures.reduce((all, { times }) => all + times, 0), 0);
  return el(
    'div',
    { class: 'tiles' },
    tile(
      percent(fromModel, all),
      'of the questions written by AI',
      all === 0 ? 'No quiz was written in this period.' : `${fromModel} of ${all}.${fromTemplate > 0 ? ' The others came straight from the rule text.' : ''}`,
    ),
    tile(
      percent(firstTry.accepted, firstTry.checked),
      'good at the first try',
      firstTry.checked === 0 ? 'No AI question was checked in this period.' : `${firstTry.accepted} of ${firstTry.checked} passed every check at once. Below 60% you get an alert.`,
    ),
    tile(
      seconds(timing.medianSeconds),
      'to write a quiz',
      timing.medianSeconds === null ? 'No AI wrote a quiz in this period.' : `Half of them take this long or less. The limit is ${timing.limitSeconds} s.`,
    ),
    tile(
      calls === 0 ? 'None yet' : `${failed} of ${calls}`,
      'AI calls failed',
      calls === 0 ? 'No AI was called in this period.' : 'When one fails, the next AI takes over. If none answers, templates do.',
    ),
  );
}

// --- Are the questions good? --------------------------------------------------------------------

function quality({ questions, perDay }: MonitoringReply): HTMLElement {
  const all = questions.fromModel + questions.fromTemplate;
  const refused = questions.rejections.reduce((sum, { times }) => sum + times, 0);
  const found = refused === 0 ? 'they found no problem' : `they found ${plural(refused, 'problem')}, and none of those questions reached a guest`;
  return block(
    'Are the questions good?',
    `What an AI writes passes checks in code and a second AI before a guest sees it. In this period ${found}.`,
    all > 0 && el('div', { class: 'charts' }, questionsPerDay(perDay), rejectionBars(questions.rejections)),
  );
}

function questionsPerDay(perDay: MonitoringReply['perDay']): HTMLElement {
  const top = niceTop(Math.max(...perDay.map((day) => day.fromModel + day.fromTemplate)));
  const chart = el('div', { class: 'columns' });
  for (const { day, fromModel, fromTemplate } of perDay) {
    const column = el(
      'div',
      { class: 'column', tabIndex: 0, role: 'img' },
      fromTemplate > 0 && bar('template', (fromTemplate / top) * 100),
      fromModel > 0 && bar('model', (fromModel / top) * 100),
    );
    column.setAttribute('aria-label', `${dayName(day)}: ${fromModel} written by AI, ${fromTemplate} from templates`);
    withTip(column, dayName(day), [
      ['model', String(fromModel), 'written by AI'],
      ['template', String(fromTemplate), 'from templates'],
    ]);
    chart.append(column);
  }
  return el(
    'figure',
    {},
    el('figcaption', {}, 'Questions per day'),
    el('p', { class: 'legend' }, el('span', { class: 'key-model' }, 'Written by AI'), el('span', { class: 'key-template' }, 'From templates')),
    el('div', { class: 'plot' }, el('div', { class: 'scale' }, el('span', {}, String(top)), el('span', {}, String(top / 2)), el('span', {}, '0')), chart),
    el('div', { class: 'ends' }, el('span', {}, dayName(perDay[0]?.day ?? '')), el('span', {}, dayName(perDay.at(-1)?.day ?? ''))),
    el(
      'details',
      {},
      el('summary', {}, 'Show as a table'),
      table(
        ['Day', 'Written by AI', 'From templates'],
        perDay.filter((day) => day.fromModel + day.fromTemplate > 0).map((day) => [dayName(day.day), String(day.fromModel), String(day.fromTemplate)]),
      ),
    ),
  );
}

function bar(kind: 'model' | 'template', height: number): HTMLElement {
  const node = el('div', { class: `bar is-${kind}` });
  node.style.height = `${height}%`;
  return node;
}

/** An even number at or above the highest column, so that the middle of the scale is a whole number. */
function niceTop(most: number): number {
  const step = most <= 10 ? 2 : most <= 40 ? 10 : most <= 100 ? 20 : 100;
  return Math.max(2, Math.ceil(most / step) * step);
}

function rejectionBars(rejections: MonitoringReply['questions']['rejections']): HTMLElement {
  const most = Math.max(1, ...rejections.map(({ times }) => times));
  return el(
    'figure',
    {},
    el('figcaption', {}, 'Why the checks refused a question'),
    rejections.length === 0
      ? el('p', { class: 'quiet' }, 'No question was refused.')
      : el(
          'dl',
          { class: 'ranking' },
          ...rejections.flatMap(({ reason, times }) => {
            const length = el('div', { class: 'bar is-model' });
            length.style.width = `${(times / most) * 100}%`;
            return [el('dt', {}, REASON[reason as Reason] ?? reason), el('dd', {}, el('div', { class: 'track' }, length), String(times))];
          }),
        ),
  );
}

// --- Do the AI models answer? -------------------------------------------------------------------

function models({ timing, runs: list, models: all }: MonitoringReply, configured: string[]): HTMLElement {
  const { quizzes, medianSeconds, p95Seconds, limitSeconds } = timing;
  const dots = el('div', { class: 'strip' });
  for (const run of list.filter((item) => item.tokens > 0)) {
    const dot = el('div', { class: 'dot', tabIndex: 0, role: 'img' });
    dot.style.left = `${Math.min(100, (run.seconds / limitSeconds) * 100)}%`;
    dot.setAttribute('aria-label', `${run.building}, ${run.seconds} seconds`);
    withTip(dot, `${run.seconds} s`, [[null, run.building, clock(run.createdAt)]]);
    dots.append(dot);
  }
  return block(
    'Do the AI models answer?',
    'If one of them is slow, down or over its limit, the next one takes over by itself.',
    configured.length > 0 && chain(configured),
    all.length === 0
      ? el('p', { class: 'empty' }, configured.length === 0 ? 'No AI key is set, so all questions come from templates.' : 'No AI call in this period.')
      : table(
          ['Model', 'Calls', 'Failed', 'Usual time', 'Slowest 5%', 'Tokens in and out'],
          all.map((model) => [
            modelName(model.model),
            String(model.calls),
            model.failures.length === 0 ? 'None' : model.failures.map(({ outcome, times }) => `${times} ${FAILURE[outcome] ?? outcome}`).join(', '),
            seconds(model.medianSeconds),
            seconds(model.p95Seconds),
            model.tokensIn === 0 ? 'None yet' : `${model.tokensIn.toLocaleString('en-US')} and ${model.tokensOut.toLocaleString('en-US')}`,
          ]),
        ),
    quizzes > 0 &&
      el(
        'figure',
        {},
        el('figcaption', {}, 'Time to write a quiz, one dot per quiz'),
        dots,
        el('div', { class: 'ends' }, el('span', {}, '0 s'), el('span', {}, `${limitSeconds} s, then templates take over`)),
        el('p', { class: 'quiet' }, `Half of ${plural(quizzes, 'quiz', 'quizzes')} took ${medianSeconds} s or less, 95 of 100 took ${p95Seconds} s or less.`),
      ),
  );
}

/** Who does what, in the order of LLM_CHAIN. The first one writes, and the next one checks its work. */
function chain(configured: string[]): HTMLElement {
  const job = (index: number): string =>
    index > 1 ? 'Backup' : configured.length === 1 ? 'Writes and checks' : index === 0 ? 'Writes' : 'Checks';
  const step = (what: string, who: string, detail: string): HTMLElement =>
    el('li', {}, el('span', { class: 'quiet' }, what), el('strong', {}, who), el('span', {}, detail));
  return el(
    'ol',
    { class: 'chain' },
    ...configured.map((id, index) => {
      const [company = '', ...model] = modelName(id).split(' ');
      return step(`${index + 1}. ${job(index)}`, company, model.join(' '));
    }),
    step(`${configured.length + 1}. If no AI answers`, 'Templates', 'no AI needed'),
  );
}

// --- Do the guests learn the rules? -------------------------------------------------------------

function guests({ buildings, asked }: MonitoringReply): HTMLElement {
  const questions = asked.answered + asked.rules_only + asked.not_on_the_page;
  return block(
    'Do the guests learn the rules?',
    'From the link to the talk at check-in, for each building.',
    table(
      ['Building', 'Links sent', 'Quiz finished', 'Passed', 'First score', 'Still to explain', 'Rules explained'],
      buildings.map((item) => [
        item.name,
        String(item.links),
        String(item.finished),
        String(item.passed),
        item.averageScore === null ? 'None yet' : `${item.averageScore.toFixed(2)} of 4`,
        String(item.toExplain),
        String(item.explained),
      ]),
    ),
    el(
      'p',
      {},
      questions === 0
        ? 'Nobody asked a question about the rules yet.'
        : `${plural(questions, 'question')} about the rules: ${asked.answered} answered, ${asked.rules_only} answered with the closest rules only, ${asked.not_on_the_page} not on the page.`,
    ),
  );
}

// --- Can I trust the checks? --------------------------------------------------------------------

function gold({ gold: result }: MonitoringReply): HTMLElement {
  const title = 'Can I trust the checks?';
  if (!result) return block(title, 'The gold set has not run yet. Run "npm run gold -- --save" and commit the result.');
  const { ranAt, checker, reviewedBy, sets } = result;
  return block(
    title,
    'The gold set is a test with questions whose verdict is known, half of them bad. It shows how many bad ones the checks stop.',
    table(
      ['Building', 'Bad questions stopped', 'Good ones refused', 'Guest questions answered right', 'Costly rules chosen'],
      sets.map((set) => [
        `${set.building}${set.heldOut ? ' (never seen before)' : ''}`,
        set.bad === 0 ? 'Not tested' : `${set.stopped} of ${set.bad}`,
        set.good === 0 ? 'Not tested' : `${set.refused} of ${set.good}`,
        set.asked === 0 ? 'Not tested' : `${set.answeredRight} of ${set.asked}`,
        `${set.pickedCostly} of ${set.picked}`,
      ]),
    ),
    el(
      'p',
      { class: 'quiet' },
      `Run on ${ranAt.slice(0, 10)}, ${checker ? `checked by ${modelName(checker)}` : 'only the checks in code'}. `,
      reviewedBy ? `Verdicts by ${reviewedBy}.` : 'The verdicts are a draft that no person has reviewed yet.',
    ),
  );
}

// --- What did the agent do? ---------------------------------------------------------------------

const LATEST = 5;

function runs({ runs: list, tracesUrl }: MonitoringReply): HTMLElement {
  const row = (run: MonitoringReply['runs'][number]): Array<Node | string> => [
    clock(run.createdAt),
    `${run.building}${run.audience === 'retake' ? ', retake' : ''}`,
    run.fromTemplate === 0 ? `${run.fromModel} by AI` : run.fromModel === 0 ? `${run.fromTemplate} templates` : `${run.fromModel} by AI, ${run.fromTemplate} templates`,
    String(run.rejected),
    `${run.seconds} s`,
    run.writers.length === 0
      ? whyTemplates(run.stoppedBecause ?? '')
      : el('span', {}, run.writers.map(modelName).join(', '), el('span', { class: 'quiet' }, `, checked by ${run.checkers.map(modelName).join(', ') || 'nobody'}`)),
  ];
  const columns = ['When', 'Building', 'Questions', 'Refused', 'Took', 'Written by'];
  const rows = list.map((run): Array<Node | string> =>
    tracesUrl ? [...row(run), el('a', { href: `${tracesUrl}${run.runId.replaceAll('-', '')}`, target: '_blank', rel: 'noopener' }, 'Open in Langfuse')] : row(run),
  );
  const heads = tracesUrl ? [...columns, 'Every step'] : columns;
  return block(
    'What did the agent do?',
    tracesUrl
      ? 'Every quiz it wrote. Langfuse shows each step with the prompt and the reply.'
      : 'Every quiz it wrote. Add the Langfuse keys to the .env file to open each step with the prompt and the reply.',
    rows.length === 0 ? el('p', { class: 'empty' }, 'No quiz in this period.') : table(heads, rows.slice(0, LATEST)),
    rows.length > LATEST && el('details', {}, el('summary', {}, `Show ${rows.length - LATEST} older ones`), table(heads, rows.slice(LATEST))),
  );
}

/** "the models did not answer (groq:openai/gpt-oss-120b timeout)" becomes "Nobody. Groq gpt-oss-120b: too slow." */
function whyTemplates(reason: string): string {
  const failed = [...reason.matchAll(/([a-z]+:[^\s;)]+) (\w+)/g)].map(([, id = '', outcome = '']) => `${modelName(id)}: ${FAILURE[outcome] ?? outcome}.`);
  return `Nobody${failed.length > 0 ? `. ${failed.join(' ')}` : reason ? `, because ${reason}.` : '.'}`;
}

const dayName = (day: string): string =>
  day && new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

// --- Tooltip ------------------------------------------------------------------------------------

const tip = el('div', { class: 'tip', role: 'tooltip', hidden: true });
document.body.append(tip);

/** Shows the exact numbers of one mark, for the pointer and for the keyboard. */
function withTip(mark: HTMLElement, title: string, lines: Array<[kind: string | null, value: string, label: string]>): void {
  const showTip = (): void => {
    tip.replaceChildren(
      el('p', {}, title),
      ...lines.map(([kind, value, label]) => el('p', { class: kind ? `key-${kind}` : '' }, el('strong', {}, value), ` ${label}`)),
    );
    tip.hidden = false;
    const at = mark.getBoundingClientRect();
    const left = Math.min(at.left + at.width / 2 + 10, window.innerWidth - tip.offsetWidth - 10);
    tip.style.left = `${left + window.scrollX}px`;
    tip.style.top = `${Math.max(0, at.top + window.scrollY - tip.offsetHeight - 8)}px`;
  };
  const hideTip = (): void => {
    tip.hidden = true;
  };
  mark.onpointerenter = showTip;
  mark.onpointerleave = hideTip;
  mark.onfocus = showTip;
  mark.onblur = hideTip;
}

void openStaffPage('Agent dashboard', open);
