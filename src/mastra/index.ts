import { Mastra } from '@mastra/core';
import { answerQuestion } from './workflows/answer-question.ts';
import { writeQuiz } from './workflows/write-quiz.ts';

// Mastra sends usage statistics to its makers unless this is set.
process.env['MASTRA_TELEMETRY_DISABLED'] = '1';

/**
 * The two workflows of the app. Mastra runs the steps in order and repeats the loop. The calls to the
 * models, the checks and the score are our own code. No run is stored, see KEEP_NO_RUNS.
 */
export const mastra = new Mastra({ workflows: { writeQuiz, answerQuestion }, logger: false });
