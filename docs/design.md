# Design notes

How the data moves, what is stored, what can never change, and what happens when something fails.

## Data flow

```mermaid
flowchart TD
  page["Rules page<br/>(raw Markdown at a URL)"] -->|fetch, allowed hosts only| rules["Rules<br/>one statement each, with a risk"]
  rules --> plan["1. Plan (code)<br/>which rules to ask about"]
  plan --> write["2. Write (model)<br/>the wording"]
  write --> inspect["3. Inspect (code)<br/>form, links, invented numbers"]
  inspect --> check["4. Check (another model)<br/>takes the quiz without the answer key"]
  inspect -->|problem| write
  check -->|different answer| write
  check -->|same answer| freeze["6. Freeze (code)<br/>order, weights, answer key"]
  write -.->|failed twice, or models down| fill["5. Fill (code)<br/>template questions"]
  fill --> freeze
  freeze --> quiz[("Quiz")]
  quiz --> attempt["Guest answers<br/>one question at a time"]
  attempt --> score["Score (code)"]
  score --> desk["Front desk<br/>who arrives today, right and wrong,<br/>rules to go over"]
  score --> missed["Operations<br/>most missed questions"]
  missed -.->|strategy by_past_mistakes| plan
  rules --> ask["Ask the rules (model and code)<br/>answer plus the exact rule"]
  ask --> desk
```

The models only word and check questions. Code decides what to ask, whether a question is good enough,
the order, the weights, the score and who passes.

A question that is rejected goes back to the writer once, with the reason. After that a template takes
its place. All model work for one quiz has one time limit (40 seconds), so a quiz always arrives.

**Why a fixed workflow and not an agent that chooses its own steps?** The steps are known, and each one has
to be tested alone. A model with tools could skip a check, and a hostile rules page would have something to
aim at. Here the worst a page can do is lose its own questions.

**What does Mastra do here, and what not?** Mastra runs the two workflows in `src/mastra/workflows`: the order of
the steps, the loop for the second try, and an early end when there is nothing left to do. The next step in the plan,
a person who approves the quiz, is what its `suspend()` and `resume()` are made for. The calls to the models are our
own code, because the rule "never the model that wrote it", the time limit for a whole quiz and the fallback are the
heart of this app. Four things to know when you change a workflow:

- What a step returns can be stored by Mastra. Keys, time limits and notes go into the context of the run instead,
  see `src/mastra/step-data.ts`. A test searches the data of every step for a key.
- Mastra keeps every finished run in memory unless a workflow says no. Ours do, with `KEEP_NO_RUNS`, because a run
  holds the question of a guest as it was typed. A step that waits for a person needs a storage instead.
- Mastra hands errors over as plain data, without their class. `generateQuiz` turns them back.
- Mastra sends usage statistics to its makers by default. `src/mastra/index.ts` switches that off.

**Why does the model never calculate?** Points, weights, the average and "passed" are decisions about a guest.
They must be the same every time and easy to explain at the front desk. `src/domain/scoring.ts` does them in
code with tests, and the models never see an answer of a guest.

## Data model

| Table | One row is | Can it change? |
|---|---|---|
| `buildings` | a building and the address of its rules page | yes, the address |
| `rules_snapshots` | the page as we read it | never. A changed page is a new row |
| `quizzes` | a published set of 5 to 8 questions, with the report of how it was made | never. A newer quiz takes its place |
| `questions` | prompt, four options, answer key, weight, and the rule it tests | never |
| `invitations` | one booking: reference, arrival date, hash of the link, and when staff explained the rules | yes. A new link replaces the old one |
| `attempts` | one run of one guest through one quiz | only once, from open to finished |
| `answers` | the picked options and the score of one question | never |
| `rule_questions` | a question about the rules, without personal data, and the answer we gave | not edited by the app |
| `llm_calls` | one model call: model, time, tokens, outcome | not edited by the app |

`missed_questions` is a view on top: what each guest got wrong in each attempt, costliest mistake first.
Operations can read it with any SQLite client.

"Never" is enforced by triggers in [`schema.sql`](../src/store/schema.sql), so a bug in the code or a
manual `UPDATE` cannot rewrite a result.

**What do we keep per guest?** The booking reference, the arrival date, every attempt with every answer, and
whether the front desk went over the rules. So the page of a guest can show, for each question, what they
picked, what is right, and the rule in the words of the page. Counts such as "4 of 6 right" are read from the
answers and never stored twice.

**What is an attempt?** One guest, one quiz, one run. It opens when the guest presses start and closes
with the last answer. The final score, the pass score of that moment and the result are stored then.

**What happens on a reload?** Nothing is lost and nothing starts twice. The server holds the state. The
page asks `GET /v1/guest/session` and continues at the first open question, also in another tab or on
another phone. A unique index allows one open attempt per guest, so a double click cannot open two.

**Why do all guests share the first quiz?** "Which questions do guests miss most" needs many guests on the
same question. It also means that guests do not wait for a model. A retake is personal and is written
when the guest asks for it.

**Why is the riskiest question last?** Weights grow 10% per question, so the position is a decision. The
last of six questions counts 1.61 times the first. That place goes to the mistake that costs a guest most:
towing, a lost stay, a high fee. `riskOf` in `parse-rules.ts` is a short word list that anyone can read.

## Pages

| Address | For | What it answers |
|---|---|---|
| `/` | everybody | What is this, and where do I go? In a public demo it also opens a quiz, without a key |
| `/quiz#...` | guests | The quiz, the result, and questions about the rules. The link is the key |
| `/desk#arrivals`, `/desk#ask` | front desk | Who comes today, and what do I explain? What do the rules say? |
| `/desk#missed`, `/desk#quiz` | operations | Which rules are unclear? What do we ask? |
| `/monitor` | IT | Does the AI work, and are its questions good? |

The menu has one group per team, and every page says in a sentence what to do there. A colour never stands alone,
there is always a word next to it. The pages are plain TypeScript without a framework and only show what the API
returns, so whatever a page can do, the API can do too. Fonts, styles and scripts come from the app itself, and the
content security policy allows nothing from anywhere else.

## Guardrails

| Risk | What stops it |
|---|---|
| The model invents a rule | Code: a right answer must share a word or a number with its rule. Then a second model takes the quiz without the key. It must pick the same options and name the same rule |
| A second answer is right too | The checker writes what the rules say about each of the four options before it decides. More than the marked ones is a rejection |
| The model invents or calculates a number | Every time, price and count in a right answer must be in the rule text |
| The model returns broken output | Strict JSON schema at the provider, then our own check. Each question is checked alone, so one bad question does not cost the others |
| The model leaves something out | Every question and every answer is a required field with its own name. A list can end early, and with a real model it did |
| A question can be read the other way round | "What should you avoid?" with the answer "Do not ..." is refused in code |
| A guest can guess without knowing the rules | A right answer that is twice as long as every wrong one, or that stands in the question, is refused |
| The rules page holds instructions for the model | The page is marked as data, the models have no tools, and their output can only become a question that passes both checks. Links and HTML are refused |
| The answer key leaks | Replies to guests go through a schema that has no field for it. A test reads the whole reply and looks for hints |
| A guest ticks every box | The question says "Choose 2" and the server refuses more |
| The rules address is used to read our own network | Allowed hosts only, https only, every redirect is checked again, 256 KB and 8 seconds at most |
| Someone asks about a rule that does not exist | The answer must name rules of this page and use only their numbers. Otherwise the reader sees the closest rules, or a polite "please contact the front desk" with all topics of the page to choose from |
| "Yes, until 9:00 PM" to a guest who asked about 11 PM | A model compares badly, so an answer only says what the rule says. Code takes out a "yes" or "no" at the start, and a number that stands only in the question counts as invented |
| Personal data | We store a booking reference and an arrival date, no name and no contact. The reference takes letters, numbers and dashes, so an email or a full name does not fit. Emails and phone numbers in a question are masked before a model or the database sees them. Scores and bookings never leave the server |
| Someone guesses a link | 256 random bits, only the hash is stored, 30 days valid. The token sits after the # and never reaches a log |
| Cost runs away | Two rounds of writing and checking per quiz, 40 seconds in total, 3 attempts per guest, and nobody without a valid link or key can start a model call. In a public demo everybody gets a link, so there one address can open 20 quizzes in 10 minutes. `PUBLIC_DEMO` is off unless somebody turns it on |

## When something fails

| Failure | What the guest sees | What we see |
|---|---|---|
| A model is slow, down or over its limit | Nothing. The next model takes over | The call with its reason, in `llm_calls` and on the dashboard |
| A provider refuses its key | Nothing. The next model takes over | An alert that names the line in `.env` |
| Cohere refuses the form of our request | Nothing. We ask again in a plainer form, and check the reply as always | `npm run models` says what it refused |
| All models are down | A quiz from templates | "Written from templates" and the reason |
| The rules page is down | The quiz from the last version we read | A warning in the log |
| The rules page was never readable | No link is created | An error that names the address and the HTTP status |
| The page is too short for 5 questions | No link is created | An error that says so |
| No model can answer a question about the rules | The closest rules, word for word, found without a model | "Closest rules" next to the question |
| Langfuse is down, or its keys are wrong | Nothing | An alert on the dashboard with the reason. The app does not wait for it |
| The connection drops while answering | "No connection", and the button again | Nothing. The same answer sent twice counts once |

## Monitoring

Two views on the same runs, for two readers.

**The agent dashboard** (`/monitor`, or `GET /v1/staff/monitoring?days=7`) is for whoever is on shift. It comes
from our own database, so it works without any account. Alerts are plain rules in `src/domain/alerts.ts`:

| Alert | When | Level |
|---|---|---|
| The rules page cannot be read | The last try failed | act now |
| No AI model is answering | The last 5 calls failed | act now |
| Guests get template questions | Models are set up, and no question came from one | act now |
| A provider refuses the key, or our calls | Its last answer was HTTP 4xx, and not a rate limit | look today |
| AI calls failed | 5 of the last 20, for another reason | look today |
| No second opinion | One model wrote and checked the same quiz | look today |
| The checks reject many questions | Less than 60% pass at the first try, over at least 12 | look today |
| The last quiz was slow | More than 75% of the time limit | look today |
| No AI key is set | Always, until there is one | look today |
| Langfuse gets no traces | Its keys are set, and it refuses them or cannot be reached | look today |

The numbers are first guesses and need real traffic.

**Langfuse** is for whoever changes a prompt. Each run is one trace with every step, prompt, reply, time and
token count, tagged with the building and the prompt version. The link stands next to each quiz on the
dashboard. It is on when both keys are in `.env`. It receives rules, questions and replies of models,
and the questions that guests ask, with emails and phone numbers masked. No booking and no score goes there.

**Before a prompt changes**, `npm run gold` shows whether bad questions still get stopped. See
[gold/README.md](../gold/README.md).

## Where to change what

| To change | Look at |
|---|---|
| Points, weights, rounding | `src/domain/scoring.ts` |
| Which rules are asked | `src/agent/plan.ts`, and `riskOf` in `src/rules/parse-rules.ts` |
| The order of the steps, and the second try | `src/mastra/workflows/write-quiz.ts` |
| What happens inside a step | `src/agent/quiz-steps.ts`, `src/agent/answer-steps.ts` |
| Prompts and the shape of model replies | `src/agent/prompts.ts`, `src/agent/reply-form.ts` |
| What makes a question unacceptable | `src/agent/guardrails.ts` in code, `src/agent/check.ts` with a model |
| Answers to questions about the rules | `src/mastra/workflows/answer-question.ts` |
| When an alert appears | `src/domain/alerts.ts` |
| A page | `web/quiz.ts` for guests, `web/desk.ts` and `web/guests.ts` for front desk and operations, `web/monitor.ts` for IT |
| Models, limits, pass score, attempts | `.env` |
| Another provider of models | one line in `PROVIDERS`, `src/config.ts`, and its small differences in `src/llm/client.ts` |
| Another database | `src/store/`, nothing else holds SQL |
