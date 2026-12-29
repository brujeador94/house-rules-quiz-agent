import { z } from 'zod';
import { STRATEGIES } from '../domain/quiz.ts';

/**
 * The shape of every request and reply. The server checks requests with these, removes every field
 * of a reply that is not listed here, and builds the API documentation from them. The web pages
 * import the types. So the answer key cannot reach a guest by accident: GuestQuestion has no field
 * for it.
 */

// --- Shared -------------------------------------------------------------------------------------

export const ErrorReply = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

const Option = z.object({ id: z.string(), text: z.string() });

/** A question about the rules, from a guest or from reception. */
export const QuestionBody = z.object({
  question: z.string().trim().min(3).max(300).describe('One question about the house rules. No names and no other personal data.'),
});

export const QuestionReply = z.object({
  outcome: z
    .enum(['answered', 'rules_only', 'not_on_the_page'])
    .describe('rules_only: there is no safe written answer, only the rules that come closest. not_on_the_page: the front desk has to answer.'),
  text: z.string(),
  /** Where the answer comes from, with the exact wording of the page. */
  rules: z.array(z.object({ section: z.string(), text: z.string() })),
});

/** One heading of the rules page with every rule below it, word for word. */
export const RuleTopic = z.object({ topic: z.string(), rules: z.array(z.string()) });

// --- Guest --------------------------------------------------------------------------------------

export const GuestQuestion = z.object({
  id: z.string(),
  position: z.number(),
  prompt: z.string(),
  /** How many options to pick. The server refuses more. */
  choose: z.number(),
  options: z.array(Option),
  pickedOptionIds: z.array(z.string()).nullable(),
});

export const GuestReview = z.object({
  position: z.number(),
  prompt: z.string(),
  picked: z.array(z.string()),
  correct: z.array(z.string()),
  score: z.number(),
  rule: z.string(),
});

export const GuestResult = z.object({
  finalScore: z.number(),
  maxScore: z.number(),
  passScore: z.number(),
  passed: z.boolean(),
  review: z.array(GuestReview),
});

export const GuestAttempt = z.object({
  id: z.string(),
  number: z.number(),
  questions: z.array(GuestQuestion),
  /** Null until the last question is answered. */
  result: GuestResult.nullable(),
});

export const GuestSession = z.object({
  buildingName: z.string(),
  attemptsUsed: z.number(),
  attemptsAllowed: z.number(),
  canRetake: z.boolean(),
  attempt: GuestAttempt.nullable(),
});

export const StartAttemptBody = z
  .object({ retakeOf: z.uuid().optional().describe('Id of the finished attempt to retake. Leave out to start or continue.') })
  .default({});

export const AnswerBody = z.object({ pickedOptionIds: z.array(z.string().max(8)).min(1).max(4) });

// --- Staff --------------------------------------------------------------------------------------

export const BuildingId = z.string().regex(/^[a-z0-9-]{2,40}$/, 'Use lowercase letters, numbers and dashes');

export const BuildingReply = z.object({ id: z.string(), name: z.string().nullable(), rulesUrl: z.string() });

/** What a visitor of a public demo sees of a building. */
export const DemoBuilding = BuildingReply.pick({ id: true, name: true });

export const BuildingBody = z.object({ rulesUrl: z.url().max(500) });

export const NewQuizBody = z.object({ strategy: z.enum(STRATEGIES).optional() }).default({});

export const StaffQuestion = z.object({
  id: z.string(),
  position: z.number(),
  weight: z.number(),
  kind: z.enum(['single', 'multiple']),
  prompt: z.string(),
  options: z.array(Option),
  correctOptionIds: z.array(z.string()),
  section: z.string(),
  rules: z.array(z.object({ key: z.string(), text: z.string() })),
  origin: z.enum(['model', 'template']),
});

export const StaffQuiz = z.object({
  id: z.string(),
  buildingId: z.string(),
  audience: z.enum(['shared', 'retake']),
  strategy: z.enum(STRATEGIES),
  origin: z.enum(['model', 'mixed', 'template']),
  promptVersion: z.string(),
  createdAt: z.string(),
  questions: z.array(StaffQuestion),
  report: z.object({
    runId: z.string(),
    modelsAvailable: z.boolean(),
    writers: z.array(z.string()),
    checkers: z.array(z.string()),
    independentCheck: z.boolean().nullable(),
    acceptedFromModel: z.number(),
    acceptedAtOnce: z.number().optional().describe('Passed every check at the first try. Missing in quizzes from before version 1.1.'),
    filledFromTemplate: z.number(),
    rejections: z.array(
      z.object({
        round: z.number(),
        slot: z.number(),
        question: z.string().nullable(),
        reasons: z.array(z.string()).optional(),
        problems: z.array(z.string()),
      }),
    ),
    stoppedBecause: z.string().nullable(),
    durationMs: z.number(),
  }),
});

export const InvitationBody = z.object({
  guestRef: z
    .string()
    .regex(/^[A-Za-z0-9-]{3,40}$/, 'Use the booking reference: letters, numbers and dashes. No names, no email')
    .describe('Booking reference. Never a name or an email.'),
  arrivesOn: z.iso.date().optional().describe('Day of arrival, for the list of today. 2026-12-30'),
});

export const InvitationReply = z.object({
  guestRef: z.string(),
  url: z.string().describe('Send this link to the guest. It is shown once: we store only a hash of it.'),
  expiresAt: z.string(),
  replacedEarlierLink: z.boolean(),
});

export const GuestLineReply = z.object({
  guestRef: z.string(),
  arrivesOn: z.string().nullable(),
  status: z.enum(['not_started', 'in_progress', 'passed', 'go_over_rules']),
  attempts: z.number(),
  finalScore: z.number().nullable(),
  right: z.number().nullable().describe('Questions that were fully right in the last finished attempt.'),
  asked: z.number().nullable(),
  completedAt: z.string().nullable(),
  lastAttemptId: z.string().nullable(),
  goOver: z.array(z.object({ section: z.string(), rule: z.string() })),
  explainedAt: z.string().nullable().describe('When the front desk went over the rules with this guest.'),
});

export const ExplainedBody = z.object({ explained: z.boolean() });

export const StaffAttempt = z.object({
  id: z.string(),
  number: z.number(),
  startedAt: z.string(),
  completedAt: z.string().nullable(),
  finalScore: z.number().nullable(),
  passScore: z.number().nullable(),
  passed: z.boolean().nullable(),
  quizId: z.string(),
  answers: z.array(
    z.object({
      questionId: z.string(),
      position: z.number(),
      weight: z.number(),
      section: z.string(),
      prompt: z.string(),
      picked: z.array(z.string()).describe('The answers of the guest, as text.'),
      correct: z.array(z.string()),
      score: z.number(),
      rule: z.string(),
    }),
  ),
  /** Costliest mistake first. */
  missed: z.array(
    z.object({
      questionId: z.string(),
      position: z.number(),
      prompt: z.string(),
      score: z.number(),
      weightedPointsLost: z.number(),
    }),
  ),
});

export const StaffGuest = z.object({
  guest: GuestLineReply,
  /** Newest first. */
  attempts: z.array(StaffAttempt),
});

export const RuleQuestionReply = QuestionReply.extend({
  id: z.string(),
  askedBy: z.enum(['guest', 'staff']),
  question: z.string(),
  createdAt: z.string(),
});

export const MissedQuestionReply = z.object({
  questionId: z.string(),
  section: z.string(),
  prompt: z.string(),
  rule: z.string(),
  timesAsked: z.number(),
  timesMissed: z.number(),
  missRate: z.number(),
  averageScore: z.number(),
  mostPickedWrongAnswer: z.object({ text: z.string(), picks: z.number() }).nullable(),
});

export const ModelCallsReply = z.object({
  configured: z.array(z.string()),
  models: z.array(
    z.object({
      provider: z.string(),
      model: z.string(),
      calls: z.number(),
      failures: z.number(),
      averageLatencyMs: z.number(),
      inputTokens: z.number(),
      outputTokens: z.number(),
    }),
  ),
  recent: z.array(
    z.object({
      runId: z.string(),
      purpose: z.string(),
      provider: z.string(),
      model: z.string(),
      servedBy: z.string().nullable(),
      outcome: z.string(),
      httpStatus: z.number().nullable(),
      latencyMs: z.number(),
      inputTokens: z.number().nullable(),
      outputTokens: z.number().nullable(),
      error: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
});

/** Result of the gold set, see gold/README.md. */
export const GoldResultReply = z.object({
  ranAt: z.string(),
  promptVersion: z.string(),
  checker: z.string().nullable().describe('The model that checked. Null when only the checks in code ran.'),
  reviewedBy: z.string().nullable().describe('The person who labelled the cases. Null while the labels are a draft.'),
  sets: z.array(
    z.object({
      building: z.string(),
      heldOut: z.boolean(),
      picked: z.number().describe('Rules that step 1 chose for a quiz.'),
      pickedCostly: z.number().describe('How many of them a person finds costly to get wrong.'),
      bad: z.number(),
      stopped: z.number(),
      stoppedByCode: z.number(),
      good: z.number(),
      refused: z.number(),
      asked: z.number(),
      answeredRight: z.number(),
    }),
  ),
});

const Outcomes = z.array(z.object({ outcome: z.string(), times: z.number() }));

export const MonitoringReply = z.object({
  days: z.number(),
  checkedAt: z.string(),
  alerts: z.array(z.object({ level: z.enum(['act', 'watch']), title: z.string(), advice: z.string() })),
  questions: z.object({
    fromModel: z.number(),
    fromTemplate: z.number(),
    firstTry: z.object({ checked: z.number(), accepted: z.number() }),
    rejections: z.array(z.object({ reason: z.string(), times: z.number() })),
  }),
  perDay: z.array(z.object({ day: z.string(), fromModel: z.number(), fromTemplate: z.number() })),
  timing: z.object({
    quizzes: z.number(),
    medianSeconds: z.number().nullable(),
    p95Seconds: z.number().nullable(),
    limitSeconds: z.number(),
  }),
  models: z.array(
    z.object({
      model: z.string(),
      calls: z.number(),
      failures: Outcomes,
      medianSeconds: z.number().nullable(),
      p95Seconds: z.number().nullable(),
      tokensIn: z.number(),
      tokensOut: z.number(),
    }),
  ),
  runs: z.array(
    z.object({
      runId: z.string(),
      createdAt: z.string(),
      building: z.string(),
      audience: z.enum(['shared', 'retake']),
      strategy: z.string(),
      fromModel: z.number(),
      fromTemplate: z.number(),
      rejected: z.number(),
      seconds: z.number(),
      tokens: z.number(),
      writers: z.array(z.string()),
      checkers: z.array(z.string()),
      stoppedBecause: z.string().nullable(),
    }),
  ),
  buildings: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      links: z.number(),
      finished: z.number(),
      passed: z.number(),
      averageScore: z.number().nullable(),
      toExplain: z.number(),
      explained: z.number(),
    }),
  ),
  asked: z.object({ answered: z.number(), rules_only: z.number(), not_on_the_page: z.number() }),
  gold: GoldResultReply.nullable(),
  tracesUrl: z.string().nullable().describe('Langfuse, if it is connected. Add the ID of a run without its dashes to see every step of it.'),
});

export type GuestSession = z.infer<typeof GuestSession>;
export type GuestAttempt = z.infer<typeof GuestAttempt>;
export type GuestQuestion = z.infer<typeof GuestQuestion>;
export type StaffAttempt = z.infer<typeof StaffAttempt>;
export type StaffQuiz = z.infer<typeof StaffQuiz>;
export type BuildingReply = z.infer<typeof BuildingReply>;
export type DemoBuilding = z.infer<typeof DemoBuilding>;
export type GuestLineReply = z.infer<typeof GuestLineReply>;
export type MissedQuestionReply = z.infer<typeof MissedQuestionReply>;
export type InvitationReply = z.infer<typeof InvitationReply>;
export type ModelCallsReply = z.infer<typeof ModelCallsReply>;
export type StaffGuest = z.infer<typeof StaffGuest>;
export type QuestionReply = z.infer<typeof QuestionReply>;
export type RuleTopic = z.infer<typeof RuleTopic>;
export type RuleQuestionReply = z.infer<typeof RuleQuestionReply>;
export type MonitoringReply = z.infer<typeof MonitoringReply>;
