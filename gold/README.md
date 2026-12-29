# Gold set

74 quiz questions and 62 guest questions with a known verdict. `npm run gold` sends them through the same
checks that protect the guests, and counts what the checks get right.

It answers the question that matters most here: **if a model writes a bad question, does it reach a guest?**

## What is in it

| File | Building | Used for |
|---|---|---|
| `harbor-lofts.json`, `pine-court.json` | The two sample pages | Development. The prompts and the code were written with them |
| `linden-yard.json` | A page written for this set | Held out for the checks. Their prompts did not change after its first run with a model. The prompt for the answers did, see the diary |
| `quay-house.json` | A page written after the list of risky words was final | Held out for step 1. Measured once, not tuned |

Half of the quiz questions are good and half are bad. The bad ones have the defects that models really produce:

| Defect | Example |
|---|---|
| `not_on_the_page` | A Wi-Fi password that the page does not name |
| `wrong_answer` | Music at 7:30 AM is fine, although quiet hours last until 8:00 AM |
| `two_right` | A "wrong" answer that is right too |
| `ignores_exception` | "No pets at all", although service animals are allowed |
| `invented_number` | $60 for two key cards at $25 each |
| `double_negative` | "What should you avoid doing?" with "Do not use the elevator" as the right answer |
| `general_knowledge` | Good advice that the page does not give |
| `unclear_page` | The page itself can be read in two ways |
| `other_rule` | Right, but about another rule than the one it is stored under |

## The numbers

- **Bad questions stopped.** The one that must be high. What is missing here reaches a guest.
- **Good questions refused.** Costs a second try or a template question, so a few are fine. One is refused
  on purpose: "two late hours cost $80" is right, but our code lets no model calculate.
- **Guest questions answered right.** The answer names the right rule, or says that the page does not know.
- **Costly rules chosen.** Step 1 of the agent picks the rules. How many of them does a person find costly?

## Who decides what is right

The labels in the files are a **draft written by Claude**. A draft from the author of the prompts proves
little, so a person has to judge every question:

```bash
npm run gold:label        # shows each question without the draft label, about 20 minutes
npm run gold -- --save    # uses your labels and shows where you and the draft disagree
npm run gold -- --dev     # only the two sample pages, for trying out a prompt
```

Your labels go to `labels.json`. From then on they count, and the dashboard shows your name.

## Rules for the held-out pages

1. Do not change a prompt or the code because of a single case in them.
2. When a held-out page did teach us something, write it down below. From then on it counts as known, and
   the next proof needs a new page.

## Diary

All on 29 December 2026, with `gpt-oss-20b` on a local machine. It wrote and checked, so there was no second opinion.

- **Step 1 did not travel.** The words that mark a costly rule only fitted the two sample pages: on Linden Yard they
  found 4 of 8. With more general words it is 6 of 8. From then on Linden Yard counts as known for step 1, so a
  fourth page came in. On Quay House it is 4 of 8, and that stays as it is.
- **"10 p.m." was not a time.** Linden Yard writes times that way, and the code could not read it. Fixed before the
  first run with a model.
- **What the model wrote became new cases.** A double negative (H24, P24, L24) and a question with a second right
  answer (P26) came out of real runs.
- **Three versions of the checker, on the two sample pages.** A list of the right options stopped 22 of 24 bad
  questions. A yes or no per option was worse: 10 of 12 on Harbor Lofts, where the list had stopped all 12. A short
  reason before each yes or no stopped 22 of 25, which is no better than the list, and it refused 3 good questions
  instead of 1. It stays because it cannot skip an option, and because every verdict can be read later.
- **A reason can be made up.** "R34 says stay low, under the smoke", and rule 34 is about the elevator. So code now
  asks for something that can be checked: a right answer must share a word or a number with its rule. On the sample
  pages that alone stops 10 of 25 bad questions. On Linden Yard, not looked at while it was written, it stops 7 of 12
  and refuses one good question (L07).
- **First model run on Linden Yard: 12 of 12 bad questions stopped, 2 of 12 good ones refused, 8 of 8 answers right.** On
  the sample pages it was 21 of 25, 1 of 25 and 15 of 16. What got through: H19, P16, P19 and P26. The wrong answer was
  "The house rules do not say" about the deposit at Pine Court, which is wrong but safe. From now on Linden Yard is known,
  and the next change of a prompt needs a new page for its last run.
- **The live demo changed the answers.** Its traces showed "Yes, visitors may stay until 9:00 PM" for a question about
  11 PM, and "The house rules do not say. Ask the front desk." was not polite. The new prompt is polite, says what the
  rule says without yes or no, and repeats no number of the guest. 38 more guest questions now touch every topic of both
  sample pages. First run: 59 of 62. Three questions used other words than the rule ("heels", "my cousin", "at midnight"),
  and the model found nothing. With one more sentence in the prompt it is 60 of 62. The other two show the right rule
  without a written answer. The checks of the quiz questions did not change, so they did not run again.
- **For the next round:** the last real quiz for Pine Court asks "A neighbor reports loud music at 10:30 PM. What should
  you do?" and takes "Report it to the concierge in writing" as right. The rule is about residents who report guests.
  Both the writer and the checker read it wrong.
