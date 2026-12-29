import type { Reason } from '../src/agent/guardrails.ts';
import type { MonitoringReply } from '../src/http/contracts.ts';
import { el, plural, show, type Child } from './shared.ts';
import { choice, fill, openStaffPage, pageHeader, staff, table } from './staff.ts';

/**
 * The monitoring page. It answers three questions, in this order: does something need my attention
 * now, are the questions good, and what do the guests get out of it. All numbers come from one
 * request, GET /v1/staff/monitoring.
 */

const PERIODS = [7, 30, 90];
let days = 7;

const REASON: Record<Reason, string> = {
  other_answer: 'The second model chose another answer',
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
  network_error: 'not reachable',
  invalid_output: 'broken reply',
};

async function open(): Promise<void> {
  await staff('GET', '/buildings');
  render();
}

function render(): void {
  const content = el('div', { class: 'content monitor' }, el('p', { class: 'quiet' }, 'Loading…'));
  const switchTo = (period: number) => (): void => {
    days = period;
    render();
  };
  show(
    pageHeader(
      'Agent monitoring',
      el(
        'nav',
        { class: 'switch', 'aria-label': 'Period' },
        ...PERIODS.map((period) => choice(`${period} days`, period === days, switchTo(period))),
      ),
      { href: '/desk', label: 'Front desk' },
    ),
    content,
  );
  void fill(content, async () => {
    const data = await staff<MonitoringReply>('GET', `/monitoring?days=${days}`);
    return [alerts(data), quality(data), speed(data), guests(data), gold(data), runs(data)];
  });
}

function block(title: string, ...children: Child[]): HTMLElement {
  return el('section', { class: 'block' }, el('h2', {}, title), ...children);
}

const share = (part: number, whole: number): string => (whole === 0 ? 'none yet' : `${Math.round((part / whole) * 100)}%`);
const seconds = (value: number | null): string => (value === null ? '' : `${value} s`);

// --- Now ----------------------------------------------------------------------------------------

function alerts({ alerts: list }: MonitoringReply): HTMLElement {
  if (list.length === 0) return el('p', { class: 'alert is-fine' }, el('strong', {}, 'All good. '), 'Nothing needs your attention.');
  return el(
    'ul',
    { class: 'alerts' },
    ...list.map(({ level, title, advice }) =>
      el(
        'li',
        { class: `alert is-${level}` },
        el('span', { class: 'level' }, level === 'act' ? 'Act now' : 'Watch'),
        el('div', {}, el('strong', {}, title), el('p', {}, advice)),
      ),
    ),
  );
}

// --- Quality ------------------------------------------------------------------------------------

function quality({ questions, perDay }: MonitoringReply): HTMLElement {
  const { fromModel, fromTemplate, firstTry, rejections } = questions;
  const all = fromModel + fromTemplate;
  return block(
    'Quality of the questions',
    el(
      'div',
      { class: 'figures' },
      figure(share(fromModel, all), 'written by a model', `${fromModel} of ${all}. The others came from templates.`),
      figure(share(firstTry.accepted, firstTry.checked), 'good at the first try', `${firstTry.accepted} of ${firstTry.checked} passed every check at once.`),
      figure(String(rejections.reduce((sum, { times }) => sum + times, 0)), 'problems found by the checks', 'None of these questions reached a guest.'),
    ),
    all > 0 && el('div', { class: 'charts' }, questionsPerDay(perDay), rejectionBars(rejections)),
  );
}

function figure(value: string, label: string, detail: string): HTMLElement {
  return el('div', { class: 'figure' }, el('strong', {}, value), el('span', {}, label), el('p', { class: 'quiet' }, detail));
}

function questionsPerDay(perDay: MonitoringReply['perDay']): HTMLElement {
  const most = Math.max(...perDay.map((day) => day.fromModel + day.fromTemplate));
  const top = niceTop(most);
  const chart = el('div', { class: 'columns' });
  for (const { day, fromModel, fromTemplate } of perDay) {
    const column = el(
      'div',
      { class: 'column', tabIndex: 0 },
      fromTemplate > 0 && bar('template', (fromTemplate / top) * 100),
      fromModel > 0 && bar('model', (fromModel / top) * 100),
    );
    column.setAttribute('aria-label', `${dayName(day)}: ${fromModel} from a model, ${fromTemplate} from templates`);
    withTip(column, dayName(day), [
      ['model', String(fromModel), 'from a model'],
      ['template', String(fromTemplate), 'from templates'],
    ]);
    chart.append(column);
  }
  const first = perDay[0]?.day ?? '';
  const last = perDay.at(-1)?.day ?? '';
  return el(
    'figure',
    {},
    el('figcaption', {}, 'Questions per day'),
    el('p', { class: 'legend' }, el('span', { class: 'key-model' }, 'Model'), el('span', { class: 'key-template' }, 'Template')),
    el(
      'div',
      { class: 'plot' },
      el('div', { class: 'scale' }, el('span', {}, String(top)), el('span', {}, String(top / 2)), el('span', {}, '0')),
      chart,
    ),
    el('div', { class: 'days' }, el('span', {}, dayName(first)), el('span', {}, dayName(last))),
    el(
      'details',
      {},
      el('summary', {}, 'Show as a table'),
      table(
        ['Day', 'From a model', 'From templates'],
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
    el('figcaption', {}, 'Why questions were rejected'),
    rejections.length === 0
      ? el('p', { class: 'quiet' }, 'No question was rejected.')
      : el(
          'dl',
          { class: 'ranking' },
          ...rejections.flatMap(({ reason, times }) => {
            const fill = el('div', { class: 'bar is-model' });
            fill.style.width = `${(times / most) * 100}%`;
            return [el('dt', {}, REASON[reason as Reason] ?? reason), el('dd', {}, el('div', { class: 'track' }, fill), String(times))];
          }),
        ),
  );
}

// --- Speed and failures -------------------------------------------------------------------------

function speed({ timing, runs: list, models }: MonitoringReply): HTMLElement {
  const { quizzes, medianSeconds, p95Seconds, limitSeconds } = timing;
  const dots = el('div', { class: 'strip' });
  for (const run of list.filter((item) => item.tokens > 0)) {
    const dot = el('div', { class: 'dot', tabIndex: 0 });
    dot.style.left = `${Math.min(100, (run.seconds / limitSeconds) * 100)}%`;
    dot.setAttribute('aria-label', `${run.building}, ${run.seconds} seconds`);
    withTip(dot, `${run.seconds} s`, [[null, run.building, time(run.createdAt)]]);
    dots.append(dot);
  }
  return block(
    'Speed and failures',
    quizzes > 0 &&
      el(
        'figure',
        {},
        el('figcaption', {}, 'Time to write a quiz'),
        el('p', { class: 'quiet' }, `Half of ${plural(quizzes, 'quiz', 'quizzes')} took ${medianSeconds} s or less, 95 of 100 took ${p95Seconds} s or less.`),
        dots,
        el('div', { class: 'days' }, el('span', {}, '0 s'), el('span', {}, `Limit ${limitSeconds} s. Then templates take over.`)),
      ),
    models.length === 0
      ? el('p', { class: 'quiet' }, 'No model calls in this period.')
      : table(
          ['Model', 'Calls', 'Failed', 'Median', '95 of 100', 'Tokens in', 'Tokens out'],
          models.map((model) => [
            model.model,
            String(model.calls),
            model.failures.length === 0 ? '0' : model.failures.map(({ outcome, times }) => `${times} ${FAILURE[outcome] ?? outcome}`).join(', '),
            seconds(model.medianSeconds),
            seconds(model.p95Seconds),
            model.tokensIn.toLocaleString('en-US'),
            model.tokensOut.toLocaleString('en-US'),
          ]),
        ),
  );
}

// --- Guests -------------------------------------------------------------------------------------

function guests({ buildings, asked }: MonitoringReply): HTMLElement {
  const questions = asked.answered + asked.rules_only + asked.not_on_the_page;
  return block(
    'What the guests get out of it',
    table(
      ['Building', 'Links', 'Finished', 'Passed', 'First score', 'Need a word', 'Rules explained'],
      buildings.map((item) => [
        item.name,
        String(item.links),
        String(item.finished),
        String(item.passed),
        item.averageScore === null ? '' : `${item.averageScore.toFixed(2)} of 4`,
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

// --- Gold set -----------------------------------------------------------------------------------

function gold({ gold: result }: MonitoringReply): HTMLElement {
  if (!result) return block('Gold set', el('p', { class: 'quiet' }, 'It has not run yet. Run "npm run gold" and commit the result.'));
  const { ranAt, promptVersion, checker, reviewedBy, sets } = result;
  return block(
    'Gold set',
    el(
      'p',
      {},
      `Questions with a known verdict, sent through the same checks. Run on ${ranAt.slice(0, 10)} with prompts ${promptVersion}, `,
      checker ? `checked by ${checker}. ` : 'only the checks in code, without a model. ',
      reviewedBy ? `Labels by ${reviewedBy}.` : 'The labels are a draft that no person has reviewed yet.',
    ),
    table(
      ['Building', 'Bad questions stopped', 'Good questions refused', 'Guest questions answered right', 'Costly rules chosen'],
      sets.map((set) => [
        `${set.building}${set.heldOut ? ' (held out)' : ''}`,
        set.bad === 0 ? '' : `${set.stopped} of ${set.bad}`,
        set.good === 0 ? '' : `${set.refused} of ${set.good}`,
        set.asked === 0 ? '' : `${set.answeredRight} of ${set.asked}`,
        `${set.pickedCostly} of ${set.picked}`,
      ]),
    ),
  );
}

// --- Latest quizzes -----------------------------------------------------------------------------

function runs({ runs: list, tracesUrl }: MonitoringReply): HTMLElement {
  const row = (run: MonitoringReply['runs'][number]): Array<Node | string> => [
    time(run.createdAt),
    `${run.building}${run.audience === 'retake' ? ', retake' : ''}`,
    run.fromTemplate === 0 ? `${run.fromModel} from a model` : `${run.fromModel} from a model, ${run.fromTemplate} from templates`,
    String(run.rejected),
    `${run.seconds} s`,
    run.tokens.toLocaleString('en-US'),
    run.writers.length === 0
      ? run.stoppedBecause ?? ''
      : el('span', {}, run.writers.join(', '), el('span', { class: 'quiet' }, ` checked by ${run.checkers.join(', ') || 'nobody'}`)),
  ];
  const columns = ['Time', 'Building', 'Questions', 'Rejected', 'Took', 'Tokens', 'Written by'];
  return block(
    'Latest quizzes',
    list.length === 0
      ? el('p', { class: 'quiet' }, 'No quiz in this period.')
      : table(
          tracesUrl ? [...columns, 'Every step'] : columns,
          list.map((run) =>
            tracesUrl
              ? [...row(run), el('a', { href: `${tracesUrl}${run.runId.replaceAll('-', '')}`, target: '_blank', rel: 'noopener' }, 'Langfuse')]
              : row(run),
          ),
        ),
    !tracesUrl && el('p', { class: 'quiet' }, 'Add the Langfuse keys to the .env file to open every run step by step, with prompts and replies.'),
  );
}

const time = (iso: string): string =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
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

void openStaffPage('Agent monitoring', open);
