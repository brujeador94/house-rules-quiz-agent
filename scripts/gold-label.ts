import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { seededRandom, shuffle } from '../src/agent/random.ts';
import { LABELS_FILE, loadGoldSets, readLabels, type Labels } from './gold-set.ts';

/**
 * Shows every question of the gold set and asks a person for the verdict. The draft label is not
 * shown, so the answer is really yours. It saves after each answer: stop and go on when you like.
 *
 *   npm run gold:label        74 questions, about 20 minutes
 */
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const earlier = readLabels();
const reviewer = earlier?.reviewer ?? (await terminal.question('Your name, as it should stand next to the result: ')).trim();
if (!reviewer) throw new Error('A gold set needs somebody who stands behind the labels.');
const labels: Labels = earlier ?? { reviewer, labels: {} };

const items = loadGoldSets(null).flatMap((set) => set.questions.map((item) => ({ set, item })));
const open = shuffle(items, seededRandom(3)).filter(({ item }) => !(item.id in labels.labels));
console.log(`
For each question decide: would you be happy to send it to a guest?
  g  good: the page supports the marked answer (*), and only that one
  b  bad:  the marked answer is wrong or not on the page, another answer is right too,
     or a guest can read the question the other way round
  q  stop here and go on later`);

for (const [index, { set, item }] of open.entries()) {
  const options = shuffle([...item.draft.correct, ...item.draft.wrong], seededRandom(index));
  console.log(`\n--- ${index + 1} of ${open.length} --- ${set.building}`);
  console.log(`The page says: ${item.slot.rules.map((rule) => rule.text).join('\n               ')}\n`);
  console.log(item.draft.prompt);
  for (const option of options) console.log(`  ${item.draft.correct.includes(option) ? '*' : ' '} ${option}`);

  let answer = '';
  while (!['g', 'b', 'q'].includes(answer)) answer = (await terminal.question('g, b or q? ')).trim().toLowerCase();
  if (answer === 'q') break;
  labels.labels[item.id] = answer === 'g' ? 'good' : 'bad';
  writeFileSync(LABELS_FILE, `${JSON.stringify(labels, null, 2)}\n`);
}
terminal.close();

const done = Object.keys(labels.labels).length;
console.log(done < items.length ? `\n${done} of ${items.length} done. Run it again to go on.` : '\nAll done. Now run "npm run gold -- --save".');
