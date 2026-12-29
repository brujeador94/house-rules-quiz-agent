import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findProblems } from '../src/agent/guardrails.ts';
import { findValues, nearbyValues, valueTokens } from '../src/agent/values.ts';
import type { QuestionDraft, Slot } from '../src/domain/quiz.ts';
import { readHouse } from './helpers/house-rules.ts';

const { rules } = readHouse('harbor-lofts');
const ruleThat = (start: string) => {
  const rule = rules.find(({ text }) => text.startsWith(start));
  assert.ok(rule, `no rule starts with "${start}"`);
  return rule;
};

const parking: Slot = { slot: 1, kind: 'single', rules: [ruleThat('A spot must be booked')] };
const good: QuestionDraft = {
  prompt: 'You come by car and want to use the garage. What does a spot cost?',
  correct: ['$18 per night, booked in advance'],
  wrong: ['Nothing, it is part of the reservation', '$18 for the whole stay', '$25 per night, paid on arrival'],
};
const problemsOf = (change: Partial<QuestionDraft>, slot = parking, accepted: QuestionDraft[] = []) =>
  findProblems({ ...good, ...change }, slot, accepted)
    .map(({ message }) => message)
    .join(' ');

describe('checks without a model', () => {
  it('accept a good question', () => assert.equal(problemsOf({}), ''));

  it('reject a wrong number of answers', () => {
    assert.match(problemsOf({ wrong: good.wrong.slice(1) }), /exactly 1 correct and 3 wrong/);
    assert.match(problemsOf({ correct: [...good.correct, 'Also this'] }), /exactly 1 correct and 3 wrong/);
    assert.match(problemsOf({}, { ...parking, kind: 'multiple' }), /exactly 2 correct and 2 wrong/);
  });

  it('reject a price, time or count that the rule does not have', () => {
    assert.match(problemsOf({ correct: ['$20 per night, booked in advance'] }), /not in the rule: \$20/);
    assert.match(problemsOf({ correct: ['$18 per night, from 4 PM'] }), /not in the rule: 16:00/);
    assert.match(problemsOf({ correct: ['$18 per night for two cars'] }), /not in the rule: 2/);
  });

  it('accept the same value in another spelling', () => {
    const gym: Slot = { slot: 1, kind: 'single', rules: [ruleThat('The gym on the ground floor')] };
    assert.equal(problemsOf({ correct: ['From 6 AM to 11 PM'] }, gym), '');
    const code: Slot = { slot: 1, kind: 'single', rules: [ruleThat('Your door code arrives')] };
    assert.equal(problemsOf({ correct: ['2 hours before check-in, by SMS'] }, code), '');
  });

  it('reject two answers that say the same', () => {
    assert.match(problemsOf({ wrong: ['$18 per night - booked in advance!', 'Nothing', 'It depends'] }), /say the same/);
  });

  it('reject answers that point at other answers, because the order is shuffled', () => {
    for (const answer of ['All of the above', 'None of these', 'Both of them', 'Options A and B']) {
      assert.match(problemsOf({ wrong: [answer, 'Nothing', 'It depends'] }), /must stand alone/, answer);
    }
  });

  it('reject links, HTML and Markdown', () => {
    for (const answer of ['See https://evil.example', 'www.evil.example', '<img src=x onerror=alert(1)>', '[pay here](x)', '**bold**']) {
      assert.match(problemsOf({ wrong: [answer, 'Nothing', 'It depends'] }), /not allowed/, answer);
    }
  });

  it('reject a question that contains its own answer or an internal rule ID', () => {
    assert.match(problemsOf({ prompt: 'It is $18 per night, booked in advance. What does a spot cost?' }), /already contains/);
    assert.match(problemsOf({ prompt: 'According to R15, what does a spot cost?' }), /Rule IDs/);
  });

  it('reject a correct answer that has nothing from the rule in it', () => {
    const alarm: Slot = { slot: 1, kind: 'single', rules: [ruleThat('Do not use the elevator')] };
    const ask = (correct: string): string => problemsOf({ prompt: 'A fire alarm sounds. What do you do?', correct: [correct], wrong: ['Take the elevator down', 'Stay and wait', 'Go to the roof'] }, alarm);
    assert.match(ask('Stay low, under the smoke'), /nothing in common with the rule/);
    assert.equal(ask('Leave without the elevator'), '');
    const party: Slot = { slot: 1, kind: 'single', rules: [ruleThat('Parties and events')] };
    assert.equal(problemsOf({ prompt: 'What is not possible on the terrace?', correct: ['A small party'], wrong: ['A photo', 'A coffee', 'A talk'] }, party), '');
  });

  it('reject a double negative, which says the opposite of the rule', () => {
    const alarm: Slot = { slot: 1, kind: 'single', rules: [ruleThat('Do not use the elevator')] };
    const wrong = ['Use the elevator to leave quickly', 'Stay in the unit until it stops', 'Call the front desk and wait'];
    const ask = (prompt: string, correct: string): string => problemsOf({ prompt, correct: [correct], wrong }, alarm);
    // Written by a real model, and accepted by the model that checked it.
    assert.match(ask('If a fire alarm sounds, what should you avoid doing?', 'Do not use the elevator during a fire alarm'), /what to avoid/);
    assert.match(ask('What must you never do in a fire?', 'You must not use the elevator'), /what to avoid/);
    assert.match(ask('What aren’t you allowed to do?', 'Don’t use the elevator'), /what to avoid/);
    assert.equal(ask('What should you avoid when a fire alarm sounds?', 'The elevator'), '');
    assert.equal(ask('A fire alarm sounds. What do you do?', 'Do not use the elevator, take the stairs'), '');
    assert.equal(ask('You cannot sleep because of an alarm. Can you take the elevator?', 'No, not during a fire alarm'), '');
  });

  it('reject a "choose two" question that tests only one of its two rules', () => {
    const keys = readHouse('pine-court').rules.filter(({ text }) => /^(A missing key|Check-in is from)/.test(text)).reverse();
    const slot: Slot = { slot: 1, kind: 'multiple', rules: keys };
    const ask = (correct: string[]): string => problemsOf({ prompt: 'Which two are true about keys and arrival?', correct, wrong: ['A new key is free', 'You can check in at any time'] }, slot);
    // Written by a real model, and accepted by the model that checked it.
    assert.match(ask(['It forces a lock change', 'A missing key costs $60']), /same rule/);
    assert.match(ask(['Check-in is from 3:00 PM', 'The concierge is there until 11:00 PM']), /same rule/);
    assert.equal(ask(['A missing key costs $60', 'You can leave your bags with the concierge before 3:00 PM']), '');
    assert.equal(ask(['A missing key costs $60', 'Ask the concierge for a key']), '', 'words of both rules are no proof');
  });

  it('reject a correct answer that is much longer than the wrong ones', () => {
    const wrong = ['Nothing', 'It depends', '$25 per night'];
    assert.match(problemsOf({ correct: ['$18 per night, booked in advance, it is not in the price'], wrong }), /can guess it/);
    assert.equal(problemsOf({ correct: ['$18 per night'], wrong }), '');
    assert.equal(problemsOf({ wrong: ['No', 'Yes', 'Maybe for $18 per night'] }), '');
  });

  it('reject empty and endless texts', () => {
    assert.match(problemsOf({ prompt: 'Cost?' }), /10 to 260 characters/);
    assert.match(problemsOf({ wrong: ['', 'Nothing', 'It depends'] }), /1 to 180 characters/);
    assert.match(problemsOf({ wrong: ['x'.repeat(181), 'Nothing', 'It depends'] }), /1 to 180 characters/);
  });

  it('reject a repeated question', () => assert.match(problemsOf({}, parking, [good]), /already in the quiz/));
});

describe('comparing values', () => {
  const same: Array<[string, string]> = [
    ['4:00 PM', '4 pm'],
    ['4:30 p.m.', '4:30PM'],
    ['12:00 AM', 'midnight'],
    ['12:00 PM', 'noon'],
    ['two hours', '2 hours'],
    ['2.0 m', '2 m'],
    ['$40.00', '$40'],
    ['€1,200', '€1200'],
    ['30 €', '€30'],
    ['22:00', '10 PM'],
    ['07:00', '7am'],
  ];
  for (const [a, b] of same) {
    it(`"${a}" is "${b}"`, () => assert.deepEqual(valueTokens(a), valueTokens(b)));
  }
  it('does not read a floor name as a number', () => assert.deepEqual(valueTokens('level B1'), new Set()));
  it('does not mix up money and a plain number', () => assert.notDeepEqual(valueTokens('$18'), valueTokens('18')));
});

describe('believable wrong values', () => {
  const cases: Array<[text: string, wrong: string[]]> = [
    ['Check-in opens at 4:00 PM.', ['3:00 PM', '5:00 PM', '2:00 PM', '6:00 PM']],
    ['Check-out by 11am.', ['10am', '12pm', '9am', '1pm']],
    ['Quiet from 10 p.m. to 7 a.m. every day.', ['11 p.m. to 7 a.m.', '10 p.m. to 6 a.m.', '9 p.m. to 6 a.m.', '10 p.m. to 8 a.m.', '11 p.m. to 8 a.m.']],
    ['Breakfast ends at 11:30 a.m.', ['10:30 a.m.', '12:30 p.m.', '9:30 a.m.', '1:30 p.m.']],
    ['The gym closes at 23:00.', ['22:00', '00:00', '21:00', '01:00']],
    ['Quiet hours run from 22:00 to 07:00.', ['23:00 to 07:00', '22:00 to 06:00', '21:00 to 06:00', '22:00 to 08:00', '23:00 to 08:00']],
    ['A deposit of €1,200 is held.', ['€1,000', '€1,400', '€1,600', '€800']],
    ['Parking costs €15.50 per day.', ['€11.50', '€19.50', '€23.50', '€7.50']],
    ['It is 30 € per week.', ['20 €', '40 €', '50 €', '10 €']],
    ['Vehicles taller than 2.0 m do not fit.', ['1.8 m', '2.2 m', '2.4 m', '1.6 m']],
    ['Released within 7 days.', ['5 days', '9 days', '11 days', '3 days']],
    ['Photos within 48 hours.', ['24 hours', '72 hours', '96 hours']],
    ['Two keys are handed over.', ['Three', 'Four', 'Five']],
  ];
  for (const [text, wrong] of cases) {
    it(text, () => assert.deepEqual(findValues(text).flatMap(nearbyValues), wrong));
  }
});
