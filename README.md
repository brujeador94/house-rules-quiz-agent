# House rules quiz agent

Guests get a short quiz about the house rules before they arrive. When they arrive, the front desk sees what each
guest got right and wrong, and the exact rules to explain. Operations sees which rules most guests get wrong, and IT
sees whether the agent works.

The app reads the rules from a Markdown page at a configurable URL. A language model writes the questions, a
second model checks them, and plain code decides everything that matters: what to ask, what is good enough,
the score, and who passes. Both sample buildings run with the same code.

https://github.com/user-attachments/assets/fa43143c-eb29-408e-85fa-e56de7f6b560

## TRY IT LIVE

**https://house-rules-quiz-agent.onrender.com**

Two buttons on the start page open a quiz as a guest: no key, no account, nothing to install. The front desk and the agent
dashboard ask for a staff key, and the reviewers have it in my email. The AI is real, the buildings and the guests are
made up. The free server sleeps when nobody uses it, so the first page can take about a minute.


## HOW TO RUN

You need Node 22.18 or newer. Node 24 is what I recommend.

```bash
git clone https://github.com/brujeador94/house-rules-quiz-agent.git
cd house-rules-quiz-agent
npm install
npm run setup      # creates .env with a random staff key, and prints the key
npm start
```

This is for your own computer: open http://localhost:3000 in a browser there. The start page explains the steps and leads to the pages of each team, which ask for the staff key once. "Try it as a guest" on the page Arrivals opens the quiz with a test booking. To fill every page with
data, run `npm run demo` in a second terminal: it sends 24 made-up guests through the API.

| Team | Page | What they do there |
|---|---|---|
| Front desk | Arrivals | See who arrives today and which rules to explain. Create the quiz link of a booking |
| Front desk | Ask the rules | Type what a guest asks, and get the answer with the exact rule |
| Operations | Most missed rules | See which rules guests get wrong, and which text to rewrite |
| Operations | Quiz questions | Read every question with its right answer, or ask for a new quiz |
| IT | Agent dashboard | See if the AI works and how good its questions are, and what to do when it does not |

To let models write the questions, put free keys in `.env` before `npm start`. Groq writes the questions
(`GROQ_API_KEY`), Cohere checks them (`COHERE_API_KEY`), and OpenRouter is the backup (`OPENROUTER_API_KEY`). One key
is enough to start. Without any key the app still works: the questions come from templates, and the dashboard says so.

| Command | What it does |
|---|---|
| `npm run start:local` | The same app, with the rules pages served from this folder. No internet needed |
| `npm run build`, then `npm run start:demo` | The public demo: made-up guests, and buttons on the start page that open a quiz without a key |
| `npm test` | 255 tests. No key and no internet needed |
| `npm run models` | Asks every AI model one small question. Shows in seconds which ones work, and why another one does not |
| `npm run gold` | Sends 74 quiz questions with a known verdict through the checks, and 62 guest questions to "Ask the rules". Counts what they get right |
| `npm run eval` | Writes four quizzes with the real models and prints how many questions pass, and why others fail. Add `-- --show` to read them, or `-- --one` for one quiz only |
| `docker build -t quiz .` and `docker run -p 3000:3000 --env-file .env quiz` | The same in a container |

**Put it online for free:** at Render choose New, then Blueprint, and connect this repository. It asks for the keys
once. [render.yaml](render.yaml) does the rest: it starts the public demo, with made-up guests and a quiz for every
visitor. The staff key stands on the Environment page of the service as `STAFF_API_KEY`. The free plan sleeps after 15
minutes without visitors, needs about a minute to wake up and loses its disk each time, so it is for a demo and not for
real guests.

**Another building:** add `id=url` to `HOUSE_RULES` in `.env`, or send the URL to
`PUT /v1/staff/buildings/{id}` while the app runs. No code change.

**Where to look first in the code:** [write-quiz.ts](src/mastra/workflows/write-quiz.ts) is the workflow,
[guardrails.ts](src/agent/guardrails.ts) says what a question may not do, and [scoring.ts](src/domain/scoring.ts) is
the score.

**API:** the reference is at http://localhost:3000/docs, and the whole flow in `curl` is in
[docs/api.md](docs/api.md). Data flow, data model, guardrails, alerts and failures are in
[docs/design.md](docs/design.md).

## HOW IT WORKS

It is a fixed workflow, run by [Mastra](https://mastra.ai). The steps never change, so each one can be tested alone.

1. **Plan** (code): rank the rules by what a mistake costs the guest, and choose which ones to ask.
2. **Write** (model): one question per chosen rule, as JSON with a strict schema.
3. **Inspect** (code): every right answer shares a word or number with its rule and has no number that the rule
   does not have. No links, no double negative, no answer that gives itself away.
4. **Check** (another model): it takes the quiz without the answer key, and says for every option what the rules say.
   If it answers differently, the question is out. Rejected questions go back to step 2 once, with the reason.
5. **Fill** (code): a template question for every slot that is still empty.
6. **Freeze** (code): order, weights and answer key are stored and never change.

Groq `gpt-oss-120b` writes and Cohere `command-a` checks, so the second opinion comes from another company. When
one of them is slow, down or over its limit, Groq `gpt-oss-20b` and then the free router of OpenRouter take over. Each
call has 15 seconds and one quiz has 40 seconds in total.

**Ask the rules.** The front desk, and guests after their quiz, can ask a question in their own words. The model
reads the whole page and answers like a polite front desk. Code checks that the answer names real rules and uses only
their numbers, and takes out a "yes" or "no" at the start, because a model compares badly. The exact rule always stands
next to the answer. If the page does not say it, the answer says so and points to the front desk, and the guest can pick
from every topic of the page. A topic shows its rules word for word, without a model.

**No model calculates anything.** Points, weights, the average and "passed" are computed in code, with tests. The
models never see what a guest answered.

## WHEN A GUEST ARRIVES

1. The booking system sends the booking reference and the arrival date to the API, and gets a link for the
   message before arrival. Until that is connected, the front desk creates the link by hand.
2. The guest answers on the phone. Each answer is stored with the time, the options picked and the points.
3. On the day, the page Arrivals starts with the guests who arrive today. Who needs a word is on top.
4. One click shows one guest: how many right, what the guest believed, and the rules to say out loud, costliest first.
   "Rules explained" notes that it was done.
5. Everybody gets the keys. The quiz tells the front desk what to talk about. It is not a gate.

![Start, question and result on the phone of a guest](docs/images/guest.png)

![The list of guests who arrive today](docs/images/arriving-today.png)

![One guest: what to explain, and what the guest believed](docs/images/one-guest.png)

![The rules guests miss most, and what to do about them](docs/images/most-missed.png)

*Real screens. The guests in them are made up.*

## MONITORING

The agent dashboard (`/monitor`) starts with what needs a person now, in words that say what to do. Below that, each part
answers one question: are the questions good, do the AI models answer, do the guests learn the rules, can I trust the
checks, and what did the agent do. The same data is at `GET /v1/staff/monitoring`. It needs no account anywhere.

![The agent dashboard](docs/images/monitoring.png)

*A real screen with a made-up week: a script played the guests and the models.*

With two free Langfuse keys in `.env`, every run is also a trace in Langfuse, with each step, prompt, reply, time and
token count. The dashboard links to it, and says so when Langfuse refuses the keys. It gets the questions that guests ask, with emails and phone numbers masked, but no booking and no score.

![One run in Langfuse, step by step](docs/images/langfuse.png)

*A real run. The checker refused one question, and the second try passed. The times are those of a slow local machine.*

## HOW WELL IT WORKS

Two questions, two kinds of proof.

**Does the code do what it should?** 255 tests, with simulated models: scoring, API, database rules, checks, attacks
hidden in the rules page, and what happens when a model is slow, down or wrong. 46 bugs were put into the code on
purpose, one by one, and the tests catch all of them.

**Does a bad question reach a guest?** The [gold set](gold/README.md) has 74 quiz questions with a known verdict, half of
them bad, and 62 questions a guest could ask, which touch every topic of both sample pages. No prompt for the quiz changed
after the first model run on the held-out page.

| | Both sample pages | Linden Yard, held out |
|---|---|---|
| Bad questions stopped | 21 of 25 | 12 of 12 |
| of these by code alone, without a model | 12 | 8 |
| Good questions refused, which costs a second try | 1 of 25 | 2 of 12 |
| Guest questions answered right | 52 of 54 | 8 of 8 |
| Costly rules among those picked in step 1 | 15 of 16 | 6 of 8 |

The 4 bad ones that got through: two had a second right answer, and two asked about something the page leaves open.

The 2 guest questions that count as wrong show the right rule without a written answer, because the model had repeated a
time or a size of the guest. Claude read the 47 written answers: none is wrong, and three leave out a second rule that would
help. The prompt for the answers changed when Linden Yard was known, so its 8 of 8 says little about a new page.

**What does a real quiz look like?** In two live runs, at the end of the AI LOG, Groq wrote all 48 questions of eight
quizzes. Claude read them one by one: 45 are fine, three are confusing and none is wrong. A small model on a local machine
did worse: of 12 questions 10 were fine, one was confusing and one was wrong. So a person should read a new quiz before
guests get it. That step is the first one in NOT BUILT.

**What these numbers do not say:**

- The gold set ran with `gpt-oss-20b` on a slow local machine, which wrote and checked. With Groq and Cohere it has not
  run yet.
- The verdicts are a draft by Claude until a person confirms them with `npm run gold:label`.
- Step 1 is weaker on new pages. On Quay House, a page it had never seen, 4 of its 8 rules were costly ones.

## DECISIONS

- **A question the house rules do not support:** it should not reach a guest, so two checks stand in its way. Its answer must have a word or number of the rule in it, and a second model must find the same answer without seeing the key. After two failures a template question takes its place. How often that works is measured above.
- **What "passed" means:** 3.00 of 4 points or more. It does not block check-in. The agent on shift sees one line per guest with the result, the number of right answers, and the exact rules to say out loud.
- **Retakes:** yes, until the quiz is passed, 3 attempts in total. A retake is a new attempt without the rules the guest already knows. The old attempt stays as it was.
- **What is immutable:** questions, options, correct answers and weights, from the moment the quiz is published. Answers and finished attempts too. Database triggers refuse any change, and a correction is a new quiz.
- **What to do with the most missed questions:** fix the text, not the guest. When 4 of 10 guests or more miss a rule, rewrite it on the rules page or put it in the welcome message. The list also shows what guests believe instead.

More that the brief left open:

- **Ticking every box.** "Proportional to the correctly selected answers" would give full points to a guest who ticks all four. So the question says "Choose 2" and the API refuses more. The formula stays exactly as in the brief, and a wrong pick costs the place of a right one.
- **Order.** Weights grow 10% per question, so the position matters. The costliest mistake goes last.
- **One shared quiz.** All guests of a building get the same first quiz. Otherwise "most missed" would compare questions that only one guest has seen.
- **Mastra for the workflow, our own code for the rest.** Mastra runs the steps, the loop for the second try and, next, the pause for an approval. It does not call the models: which model checks, the time limit and the fallback are what this app is about, so they are in our code with tests. It costs 0.4 seconds at the start and 70 MB of memory. Its usage statistics are switched off.
- **No vector database.** A page has about 35 rules, so the model reads all of them and search cannot miss one. Above 80 rules a word search picks the closest ones first.

## ASSUMPTIONS

- One link per booking. The person who booked answers for the group.
- A booking reference and an arrival date are all we need to know about a guest. No names, no emails.
- Models get the rules page and, for "Ask the rules", the question. Emails and phone numbers in it are masked first. Scores and bookings never go to a model, so a free plan is fine even if the provider trains on it.
- "Per attempt" means two things: each attempt keeps its own list of misses, costliest first, and operations gets a ranking over all guests. The ranking counts first attempts only, because a retake asks about rules the guest was just told about.
- A half right answer counts as missed, because the front desk still has something to explain.
- The score is rounded to two decimals. The guest sees, the database stores and the pass mark compares the same number.
- Rules pages are in English, with headings. Lists and plain paragraphs both work, tables are skipped.
- The rules page can be wrong or even hostile. It is treated as data, never as instructions.
- One server is enough for the front desks of a few buildings.

**What I would ask the buildings.** The quiz can only be as clear as the page:

- Harbor Lofts: "Between quiet hours, music and TV must not be heard from the hallway." During quiet hours, or outside them?
- Harbor Lofts: a lost key card costs $25, but every door on the page opens with a code. Are there key cards?
- Pine Court: there is no self check-in and the concierge leaves at 11:00 PM. What does a guest do who arrives later?

## NOT BUILT

- **Approval before a quiz goes live.** Staff can read every question with its answer key and ask for a new quiz, but the quiz is live at once. The real run above shows why this comes next. Mastra can pause a workflow with `suspend()` and go on with `resume()`. That needs a storage for paused runs, and a button on the page Quiz questions.
- **The connection to a booking system.** The API takes the reference and the arrival date and returns the link. Something else has to call it and send the link.
- **Staff accounts.** There is one shared staff key, so we do not know which agent did what.
- **Alerts that call somebody.** They are on the dashboard and in the API, and nobody gets a message.
- **A better sense for costly rules.** Step 1 finds them with a short list of English words. On a page it had never seen, it picked 4 costly rules in 8. A model could rank the rules, with the list as a fallback.
- **Postgres and more than one server.** SQLite needs no setup. All SQL is in `src/store`. The rate limit would have to move out of memory too.
- **Other languages**, both for the page and for the questions.
- **A second try with the models after an outage.** The template quiz stays until staff presses "Write a new quiz". An alert says so.
- **Deleting old guest data** after a fixed time.
- **Automated browser tests.** The API is tested. The pages were only walked through in Chrome.

**What is still a PoC:** the shared staff key, the free key of Cohere (1,000 calls a month, for tests only), the pass score
of 75%, the limit of 4 of 10 guests and the limits of the alerts. These numbers are my guess, and data from real guests
should replace them. **What I consider production grade:** the scoring, the storage, and what happens when a model fails.
The checks around the models stop most bad questions and not all, as the real run shows, so a person has to approve a
quiz before real guests get it.

## AI LOG

I used Claude (Opus 5.6) in the Claude app. It wrote the code, the tests and the first version of this README. I
gave it the brief, the two rules files and my limits: Node and TypeScript, a REST API, Groq first with a fallback
model, clear assumptions and guardrails. After the first version I asked for the front desk view per guest, Langfuse,
a dashboard, a gold set and "Ask the rules". Claude had left out an agent framework. I asked for Mastra, and it
moved both workflows there. The tests check the same as before, and all of them passed. I also wanted Cohere next to
Groq, so now one company writes the questions and another one checks them. When I used the first pages myself, I could
not tell what to do on them. So they were built again: a start page with the steps, one menu by team, and on every page a
sentence that says what it is for.

What was wrong on the way. Claude found most of it while testing its own work:

| Problem | Found by |
|---|---|
| A model stopped after 1 of 6 questions, and another time after 2 of 3 wrong answers. Every question and answer is a required field now | Running it with a real model |
| "What should you avoid doing?" had "Do not use the elevator" as its right answer, which says the opposite. The model that checked it agreed. Code refuses it now | Reading the questions of the third run |
| A question for two rules tested one of them, and a retake would have skipped the other | Reading the questions of the fourth run |
| A "wrong" answer was right too, and the checker missed it. Two new versions of the checker did not change that with a small model, so it is a case in the gold set now | Reading the questions of the fifth run |
| The checker made up a reason: "R34 says stay low, under the smoke", and rule 34 is about the elevator. Code now asks that a right answer shares a word or number with its rule. That alone stops 17 of 37 bad questions | Reading its verdicts on the gold set |
| Links into Langfuse led to "Trace not found", although every test passed | Following one into a real Langfuse server |
| "Yes, visitors may stay until 9:00 PM", said to a guest who asked about 11 PM. The rule was right and the "yes" was wrong. Now an answer only says what the rule says, and a number from the question counts as invented | Reading the traces of the live demo |
| "The house rules do not say. Ask the front desk." is no way to talk to a guest. The answers are polite now, and one without an answer offers all topics of the page | Trying the live demo as a guest |
| Cohere refused 5 of 5 calls: its guide shows a field that its server does not know. The backup did its work and every quiz was complete, but neither the dashboard nor the evaluation said why. Now the app asks in the form that the server takes, with a plainer one behind it, and both name the reason of a failure | My first live run |
| The first repair took the refused field out of the request, and the next models got that damaged request too. The request is never changed now, and a test checks that | Asking every model one question, with `npm run models` |
| The newest model of Cohere thinks before it answers. 4 of 5 checks came too late or were cut, and a quiz took three times as long. A model that answers at once checks now | My second live run |
| Wrong Langfuse keys crashed the app when it stopped | A test with wrong keys |
| Moved to Mastra one to one, the old code would have put the key of a model into the data that goes from step to step. Keys stay out of it, and a test checks that | Reading how Mastra stores a run |
| Mastra kept every finished run in memory: 26 MB per 1,000 quizzes and questions, with the question of a guest as it was typed. Nothing is kept now | Running both workflows 3,000 times |
| The words that mark a costly rule only fitted the two sample pages | The held-out page of the gold set |
| The limit per IP address would block guests who share the Wi-Fi of the building. It is per link now | API tests that failed with status 429 |
| Template questions did not pass through the guardrails, only model questions did | Writing the test with an attack hidden in the rules page |
| A quiz made before a model key was set stayed forever | Going through the first start as a reviewer |
| Reading the quiz with GET could start a model call | The same review |
| `docker run --env-file .env` made the container unreachable, because `.env` changed its host address | Thinking the documented command through, then running it |
| Prices like €1,200 and times like 22:00 broke the templates. Both sample pages hide this | Trying a third page with other habits. It is a test now |
| 3 of 18 bugs put into the code on purpose were not caught by the tests. With more tests, and 28 more bugs for the new parts, all 46 are | Breaking the code to test the tests |

Facts checked on the web and not taken from memory: Groq switched off the Llama 3 models that many examples still use,
and its free plan allows 8,000 tokens per minute. The free models of OpenRouter change often. The prompts, the model names
and the fallback follow from that. For Cohere the web was not enough: its guide, its API reference and its server describe
the JSON schema in three different ways, and only a live call showed which one works.

**My decisions.** No model calculates anything: the score is code with tests. The front desk sees every right and wrong
answer of a guest, because it talks about them at check-in. Everything runs on free plans. No company name, no real guest
and no key is in this repository, and nobody may reuse the code without asking me.

**Live runs with Groq and Cohere**, on 29 December 2026 with `npm run eval -- --show`, four quizzes each:

| | First run | Second run |
|---|---|---|
| Questions written by the model | 24 of 24 | 24 of 24 |
| Right at the first try | 22 (92%) | 23 (96%) |
| Seconds for one quiz | 4 to 6 | 11 to 20 |
| Checks by Cohere that worked | 0 of 5: our request had the wrong form | 1 of 5: its model thinks too long |
| Read one by one by Claude | 23 fine, 1 confusing | 22 fine, 2 confusing |

- Groq `gpt-oss-120b` wrote every question. When Cohere did not answer, Groq `gpt-oss-20b` checked instead. No question
  came from a template and no quiz took longer than its limit. This is what the fallback is for.
- Three questions were refused, and all three passed at the second try. In two, the right answer was much longer than the
  wrong ones, so a guest could guess it. In one, the checker chose another answer than the writer.
- The confusing ones: "Parking is free after 8:00 PM" counts as wrong, and on the street it is true. "You hear loud music at
  10 PM and want to address it" makes a rule for residents a rule for guests. "Be with an adult" is said to the parent.
- `command-a-plus`, the newest model of Cohere, thinks before it answers and cannot be told to stop. So the chain has
  `command-a` now, which answers at once. `npm run eval -- --one` shows in seconds who writes and who checks. In a third run Cohere checked a quiz of 6 questions: all were right at the first try, in 10 seconds.

## TIME SPENT
- Reading the brief and understanding the business problem: 20 min
- Building with AI (Claude): 2 h 45 min
- Testing: 40 min
- Debugging: 30 min
- Publishing (GitHub, video, live demo): 1 h 10 min

Total: about 5 h 25 min of my own time.

## LICENSE

All rights reserved. This is not open source: please ask me before you copy, use or change any part of it. The people who
review this challenge may download and run it for the review. The details are in [LICENSE](LICENSE).
