import { answerQuestion, type RuleAnswer } from '../agent/answer-question.ts';
import type { RuleTopic } from '../http/contracts.ts';
import type { ModelChain } from '../llm/chain.ts';
import type { RulesSource } from '../rules/rules-source.ts';
import type { Building } from '../store/buildings.ts';
import type { Database } from '../store/database.ts';
import { insertRuleQuestion, type RuleQuestion } from '../store/rule-questions.ts';
import { explained } from './quiz-service.ts';

export interface QuestionService {
  /** Answers from the current rules page and keeps the question for operations. */
  ask(building: Building, question: string, askedBy: RuleQuestion['askedBy']): Promise<RuleQuestion>;
  /** Everything the page says, by heading. Needs no model, so it is what a reader gets when there is no answer. */
  topics(building: Building): Promise<RuleTopic[]>;
}

export function createQuestionService(deps: {
  db: Database;
  rules: RulesSource;
  chain: ModelChain;
  deadlineMs: number;
  now: () => Date;
  onAnswered: (answer: RuleAnswer, building: Building, askedBy: RuleQuestion['askedBy']) => void;
}): QuestionService {
  const { db, rules, chain, deadlineMs, now, onAnswered } = deps;
  return {
    ask: (building, question, askedBy) =>
      explained(async () => {
        const { house } = await rules.load(building);
        const answer = await answerQuestion({ house, question }, { chain, deadlineMs });
        const item: RuleQuestion = {
          id: answer.runId,
          askedBy,
          question: answer.question,
          outcome: answer.outcome,
          text: answer.text,
          rules: answer.rules.map(({ section, text }) => ({ section, text })),
          createdAt: now().toISOString(),
        };
        insertRuleQuestion(db, building.id, item);
        onAnswered(answer, building, askedBy);
        return item;
      }),

    topics: (building) =>
      explained(async () => {
        const { house } = await rules.load(building);
        const byTopic = Map.groupBy(house.rules, ({ section }) => section);
        return [...byTopic].map(([topic, group]) => ({ topic, rules: group.map(({ text }) => text) }));
      }),
  };
}
