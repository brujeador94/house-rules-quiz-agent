import { z } from 'zod';
import { loadConfig } from '../src/config.ts';
import { callModel } from '../src/llm/client.ts';
import { toStrictJsonSchema } from '../src/llm/json-schema.ts';

/**
 * Asks every model in LLM_CHAIN one small question, in the same form as the app does. Says in a few
 * seconds which ones answer, and why another one does not. Never prints a key.
 *
 *   npm run models
 */
const { models, modelsWithoutKey, modelTimeoutMs } = loadConfig({ STAFF_API_KEY: 'not-used-by-this-little-check', ...process.env });

// The parts of a real request: a form with a list, a sentence and a yes or no.
const Reply = z.object({ slot_1: z.object({ rule_ids: z.array(z.string()), about_A: z.string(), A: z.boolean() }) });
const request = {
  system: 'You check a statement against one rule. Reply as JSON.',
  user: 'Rule R01: Check-in opens at 4:00 PM.\nslot_1: A guest can check in at 5:00 PM. Give the rule, one short reason, and true or false.',
  schemaName: 'models_check',
  jsonSchema: toStrictJsonSchema(Reply),
  maxOutputTokens: 500,
};

let working = 0;
for (const model of models) {
  const name = `${model.provider}:${model.model}`;
  const clock = performance.now();
  try {
    const { json, refused } = await callModel(model, request, AbortSignal.timeout(modelTimeoutMs));
    const { A } = Reply.parse(json).slot_1;
    working += 1;
    console.log(`works   ${name}, ${((performance.now() - clock) / 1000).toFixed(1)} s${A ? '' : ', but its answer is wrong'}`);
    for (const reason of refused) console.log(`        It refused a stricter form first. ${reason}`);
  } catch (error) {
    console.log(`FAILED  ${name}: ${error instanceof z.ZodError ? 'The reply does not have the form we asked for' : (error as Error).message}`);
  }
}
for (const name of modelsWithoutKey) console.log(`no key  ${name}`);
console.log(`\n${working} of ${models.length + modelsWithoutKey.length} models work. ${working === 0 ? 'Without one, all questions come from templates.' : 'The first one that works writes, the next one checks.'}`);
