# The flow in HTTP calls

Everything the web pages do is also possible with plain calls. The full reference with all fields is at
`/docs` while the app runs.

These commands need `curl` and `jq`, and the app running with `npm start` or `npm run start:local`.

```bash
API=http://localhost:3000/v1
STAFF="Authorization: Bearer $(grep ^STAFF_API_KEY= .env | cut -d= -f2)"
JSON="Content-Type: application/json"
```

## 1. The booking system or the front desk creates a link

The arrival date is optional. With it, the guest appears in the list of that day.

```bash
LINK=$(curl -s -X POST "$API/staff/buildings/harbor-lofts/invitations" -H "$STAFF" -H "$JSON" \
  -d "{\"guestRef\":\"BOOK-1042\",\"arrivesOn\":\"$(date +%F)\"}" | jq -r .url)
GUEST="Authorization: Bearer ${LINK#*#}"
```

## 2. The guest starts

Calling this again returns the same open attempt.

```bash
curl -s -X POST "$API/guest/attempts" -H "$GUEST" -H "$JSON" -d '{}' | jq '.attempt.questions[0]'
```

## 3. The guest answers

One call per question. The last answer closes the attempt and the reply holds the result. This loop picks
the first options of every question:

```bash
SESSION=$(curl -s "$API/guest/session" -H "$GUEST")
ATTEMPT=$(jq -r .attempt.id <<<"$SESSION")
jq -c '.attempt.questions[] | {id, picks: {pickedOptionIds: [.options[:.choose][].id]}}' <<<"$SESSION" |
while read -r Q; do
  curl -s -X PUT "$API/guest/attempts/$ATTEMPT/answers/$(jq -r .id <<<"$Q")" -H "$GUEST" -H "$JSON" \
    -d "$(jq -c .picks <<<"$Q")" > /tmp/last.json
done
jq '.attempt.result | {finalScore, passScore, passed}' /tmp/last.json
```

## 4. The guest retakes the quiz

Possible until the quiz is passed, 3 attempts in total. The new quiz has no question about a rule the guest
already knows.

```bash
curl -s -X POST "$API/guest/attempts" -H "$GUEST" -H "$JSON" -d "{\"retakeOf\":\"$ATTEMPT\"}" |
  jq '{attemptsUsed, questions: [.attempt.questions[].prompt]}'
```

## 5. The guest arrives

Who comes today, what this guest got right and wrong, and a note that the rules were explained:

```bash
DESK="$API/staff/buildings/harbor-lofts"
curl -s "$DESK/guests?arrivesOn=$(date +%F)" -H "$STAFF" | jq '.[] | {guestRef, status, right, asked}'
curl -s "$DESK/guests/BOOK-1042" -H "$STAFF" | jq
curl -s -X PUT "$DESK/guests/BOOK-1042/explained" -H "$STAFF" -H "$JSON" -d '{"explained":true}' | jq .explainedAt
```

## 6. Somebody asks about a rule

The answer comes with the exact rules behind it. Guests can do the same with their link, after the quiz:
`POST /v1/guest/questions`.

```bash
curl -s -X POST "$DESK/questions" -H "$STAFF" -H "$JSON" -d '{"question":"Can my friends stay until 11 PM?"}' |
  jq '{outcome, text, rules}'
curl -s "$DESK/rules" -H "$STAFF" | jq '.[] | {topic, rules: (.rules | length)}'
```

The second call returns every rule by topic, word for word. The pages offer the topics when a question has no answer.

## 7. Operations looks at the whole picture

```bash
curl -s "$DESK/most-missed?limit=3" -H "$STAFF" | jq
curl -s "$API/staff/monitoring?days=7" -H "$STAFF" | jq '{alerts, questions, models}'
```

## Another building, or a new quiz

```bash
curl -s -X PUT "$API/staff/buildings/hill-house" -H "$STAFF" -H "$JSON" \
  -d '{"rulesUrl":"https://raw.githubusercontent.com/OWNER/REPO/main/rules.md"}'
curl -s -X POST "$API/staff/buildings/harbor-lofts/quiz" -H "$STAFF" -H "$JSON" \
  -d '{"strategy":"by_section"}' | jq '{origin, report}'
```

## A public demo

With `PUBLIC_DEMO=true` a visitor gets a quiz link without a key. `npm run start:demo` turns it on. Everywhere else the
list is empty and the second call answers 404.

```bash
curl -s "$API/demo/buildings" | jq
curl -s -X POST "$API/demo/buildings/harbor-lofts/invitations" -H "$JSON" -d '{}' | jq -r .url
```

## Errors

Every error has the same shape: `{"error": {"code": "already_answered", "message": "..."}}`.

| Status | Codes |
|---|---|
| 400 | `invalid_request`, `unknown_option`, `too_many_options`, `rules_url_refused` |
| 401 | `unauthorized` |
| 404 | `not_found` |
| 409 | `already_answered`, `attempt_completed`, `retake_not_allowed`, `quiz_not_finished` |
| 410 | `link_expired` |
| 422 | `not_enough_rules` |
| 429 | `too_many_requests` |
| 502 | `rules_unavailable` |
