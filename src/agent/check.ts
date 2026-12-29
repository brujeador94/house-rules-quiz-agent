import type { HouseRules, Option, QuestionDraft } from '../domain/quiz.ts';
import type { CallDetails, ModelChain } from '../llm/chain.ts';
import type { ModelRef } from '../llm/client.ts';
import type { Finding } from './guardrails.ts';
import { CheckedQuestion, checkerMessage, checkerTokenBudget, CHECKER_SYSTEM, type QuestionToCheck } from './prompts.ts';
import { shuffle, type Random } from './random.ts';
import { replyForm } from './reply-form.ts';

/**
 * Step 4 of the agent. A second model takes the quiz without seeing the answer key. If it picks
 * other options than the writer marked as correct, the question is wrong, ambiguous or not
 * supported by the page. We do not try to find out which of the three: the question is out.
 *
 * The gold set runs through this same function, so it measures what guests really get.
 */
export async function checkBlind(
  input: { house: HouseRules; questions: readonly QuestionToCheck[]; writer: ModelRef | undefined; runId: string },
  chain: ModelChain,
  deadline: AbortSignal,
  onCall?: (call: CallDetails) => void,
): Promise<{ model: ModelRef; verdicts: Map<number, Finding | 'confirmed'> }> {
  const { house, questions, writer, runId } = input;
  const form = replyForm(questions.map(({ slot }) => slot), () => CheckedQuestion);
  const { data, model } = await chain.ask(
    {
      runId,
      purpose: 'check',
      system: CHECKER_SYSTEM,
      user: checkerMessage(house, questions),
      schemaName: 'quiz_answers',
      askFor: form.askFor,
      accept: form.accept,
      maxOutputTokens: checkerTokenBudget(questions.length),
      avoid: writer,
      onCall,
    },
    deadline,
  );

  const verdicts = new Map<number, Finding | 'confirmed'>();
  for (const { slot, fields } of form.read(data)) {
    const question = questions.find((other) => other.slot === slot);
    if (question) verdicts.set(slot.slot, verdictOn(question, fields));
  }
  return { model, verdicts };
}

function verdictOn({ slot, options, draft }: QuestionToCheck, answer: CheckedQuestion): Finding | 'confirmed' {
  const isRight: Record<string, boolean> = { a: answer.A, b: answer.B, c: answer.C, d: answer.D };
  const picked = options.filter(({ id }) => isRight[id]);
  if (picked.length === 0) return { reason: 'not_in_rules', message: 'The house rules do not answer this question.' };
  if (picked.length !== draft.correct.length || picked.some(({ text }) => !draft.correct.includes(text))) {
    const read = picked.map(({ text }) => `"${text}"`).join(' and ');
    return { reason: 'other_answer', message: `A reader of the rules chose ${read} as correct. Make the right and wrong answers clearer.` };
  }
  const cited = new Set(answer.rule_ids.map(ruleNumber));
  if (!slot.rules.some((rule) => cited.has(ruleNumber(rule.id)))) {
    return { reason: 'other_rule', message: 'The question is about a different rule than the slot asked for.' };
  }
  return 'confirmed';
}

/** "R07", "r7" and "[R07]" are the same rule. */
export function ruleNumber(id: string): number {
  return Number(/\d+/.exec(id)?.[0]);
}

const OPTION_IDS = ['a', 'b', 'c', 'd'] as const;

export function toOptions(draft: QuestionDraft, random: Random): Option[] {
  // Models like to put the right answer first. Shuffling removes that pattern.
  return shuffle([...draft.correct, ...draft.wrong], random).map((text, index) => ({ id: OPTION_IDS[index] ?? 'd', text }));
}

export function correctIds(options: readonly Option[], draft: QuestionDraft): string[] {
  return options.filter((option) => draft.correct.includes(option.text)).map((option) => option.id);
}
