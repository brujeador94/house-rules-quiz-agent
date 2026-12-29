/**
 * Turns the state of the agent into alerts. Plain rules, no model. Each one says what is wrong and
 * what to do about it, because the reader is on shift and not a developer.
 */

export interface Alert {
  /** 'act' = guests get something worse right now. 'watch' = look at it today. */
  level: 'act' | 'watch';
  title: string;
  advice: string;
}

export interface AgentState {
  hasModels: boolean;
  /** The quiz new guests get now, one per building. */
  quizzes: Array<{ building: string; origin: 'model' | 'mixed' | 'template'; independentCheck: boolean | null; seconds: number }>;
  pagesDown: Array<{ building: string; reason: string; readAt: string | null }>;
  /** Newest first. */
  lastCalls: Array<{ outcome: string }>;
  /** Questions of the latest quizzes that were checked, and how many passed at the first try. */
  firstTry: { checked: number; accepted: number };
  timeLimitSeconds: number;
}

/** First guesses. Change them when real traffic shows what is normal. */
const CALLS_TO_LOOK_AT = 20;
const FAILED_CALLS_TO_WATCH = 5;
const FAILED_IN_A_ROW = 5;
const FIRST_TRY_SHARE = 0.6;
const QUESTIONS_NEEDED = 12;
const SLOW_SHARE_OF_LIMIT = 0.75;

export function alertsFor(state: AgentState): Alert[] {
  const alerts: Alert[] = [];
  const act = (title: string, advice: string): number => alerts.push({ level: 'act', title, advice });
  const watch = (title: string, advice: string): number => alerts.push({ level: 'watch', title, advice });

  for (const { building, reason, readAt } of state.pagesDown) {
    act(
      `${building}: the rules page cannot be read`,
      `${reason}. ${readAt ? `Guests get the version we read on ${readAt.slice(0, 10)}.` : 'No quiz link can be created until it is back.'}`,
    );
  }

  const calls = state.lastCalls.slice(0, CALLS_TO_LOOK_AT);
  const failed = calls.filter(({ outcome }) => outcome !== 'ok');
  if (calls.length >= FAILED_IN_A_ROW && calls.slice(0, FAILED_IN_A_ROW).every(({ outcome }) => outcome !== 'ok')) {
    act('No model is answering', `The last ${FAILED_IN_A_ROW} calls failed. Check the keys and the limits of the providers.`);
  } else if (failed.length >= FAILED_CALLS_TO_WATCH) {
    watch(`${failed.length} of the last ${calls.length} model calls failed`, 'The next model in the chain took over. See the reasons in the table of models.');
  }

  if (!state.hasModels) {
    watch('No model key is set', 'All questions come from templates. Put GROQ_API_KEY in the .env file and restart.');
  }
  for (const { building, origin, independentCheck, seconds } of state.quizzes) {
    if (origin === 'template' && state.hasModels) {
      act(`${building}: guests get template questions`, 'No model question was ready when this quiz was written. Press "Write a new quiz" on the front desk page.');
    }
    if (independentCheck === false) {
      watch(`${building}: no second opinion`, 'The same model wrote and checked this quiz, because no other model answered.');
    }
    if (seconds > state.timeLimitSeconds * SLOW_SHARE_OF_LIMIT) {
      watch(`${building}: the last quiz took ${Math.round(seconds)} seconds`, `The limit is ${state.timeLimitSeconds}. After that, templates fill the gaps.`);
    }
  }

  const { checked, accepted } = state.firstTry;
  if (checked >= QUESTIONS_NEEDED && accepted / checked < FIRST_TRY_SHARE) {
    watch(
      `The checks reject many questions`,
      `Only ${accepted} of the last ${checked} passed at the first try. Read the reasons below, and run the gold set before you change a prompt.`,
    );
  }
  return alerts.sort((a, b) => a.level.localeCompare(b.level));
}
