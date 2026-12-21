# Guide for services

How a service asks the person behind an agent for a decision with [HITL Protocol v0.9](../../spec/v0.9/hitl-protocol.md). To see it working first, follow the [quick start](../../docs/quick-start.md).

## Applying service policy

Your server decides whether a person has to decide. Typical reasons: the action cannot be undone, several results fit, information is missing, or an error needs a choice.

```mermaid
flowchart TD
    A[Request from an agent] --> B{Agent allowed to ask for this?}
    B -->|No| C[401 or 403]
    B -->|Yes| D{Does a person have to decide?}
    D -->|No| E[Do it and answer 200 or 201]
    D -->|Yes| F[Prepare the operation, change nothing]
    F --> G[Create the case and answer 202]
    G --> H{Outcome}
    H -->|Decision to go ahead| I[Check rights, price and state again]
    I --> J[Execute once]
    H -->|Other decision, expired, withdrawn| K[Execute nothing]
```

An agent may tell you a preference, for example that it wants a review. It can never switch off a review that your policy requires.

## The answer 202

```json
{
  "status": "human_input_required",
  "message": "Please confirm sending 3 applications.",
  "hitl": {
    "spec_version": "0.9",
    "case_id": "review_confirm_8f2c",
    "review_url": "https://jobs.example/review/review_confirm_8f2c?token=K7xR2mN4pQ8sT1vW3xY5zA9bCdEfGhIjKlMnOpQrStU",
    "poll_url": "https://jobs.example/api/reviews/review_confirm_8f2c/status",
    "submit_url": "https://jobs.example/api/reviews/review_confirm_8f2c/submit",
    "submit_token": "X2yZ4aB6cD8eF0gH2iJ4kL6mN8oP0qR2sT4uV6wXyZ0",
    "inline_actions": ["confirm", "cancel"],
    "type": "confirmation",
    "prompt": "Send 3 applications?",
    "timeout": "24h",
    "default_action": "skip",
    "created_at": "2026-12-21T10:00:00Z",
    "expires_at": "2026-12-22T10:00:00Z"
  }
}
```

Leave out `submit_url`, `submit_token` and `inline_actions` if the person must see the page. Put only data into `context` that the agent may read. All fields are described in [section 6 of the specification](../../spec/v0.9/hitl-protocol.md#6-http-202-response) and in the [schema](../../schemas/hitl-object.schema.json).

## The endpoints

These are the routes of the reference services. Agents read the addresses from the `hitl` object, so you can choose others.

| Route | Caller | Access |
|---|---|---|
| `GET /review/{id}?token=` | Person | Review token. Set a cookie for this case and redirect to the address without the token. |
| `GET /review/{id}` | Person | Cookie |
| `POST /review/{id}/respond` | Person | Cookie, and a request from the same origin |
| `POST /api/reviews/{id}/submit` | Agent | Submit token. Only for actions in `inline_actions`. |
| `GET /api/reviews/{id}/status` | Agent | Credential of the agent that owns the case |
| `GET /api/reviews/{id}/events` | Agent | The same. Optional. |
| `GET /.well-known/hitl.json` | Anyone | Public. Optional. |

In Node.js, [`createReviewService`](../../packages/core/README.md) provides all of them. The [FastAPI service](../../implementations/reference-service/python/server.py) shows the same rules in one Python file.

## Rules that protect the decision

1. **Two tokens, two purposes.** Create 32 random bytes for the review link and another 32 for `submit_token`. Store only SHA-256 hashes, compare in constant time, and never accept one in place of the other. Otherwise a forwarded link could be used to submit as the agent.
2. **A link is not a person.** Whoever has the link can answer. If it matters who decides, let the person sign in and check that they may decide this case. Only then set `responded_by`.
3. **Opening is not reading.** Chat platforms fetch links for previews. Count a case as `opened` only when the page is loaded with the cookie.
4. **Check on the server.** Validate the body, the action for this type and, for forms, every field. Refuse unknown fields.
5. **One decision.** Check deadline and state directly before you save, in one database transaction. The first valid answer wins and never changes.
6. **Foreign cases look like missing ones.** Answer 404 in both cases.
7. **Deciding is not executing.** Check rights, price and state again before you execute, and make sure that a repeated request executes nothing twice.

## Accepting a decision

From the page:

```json
{ "action": "select", "data": { "selected": ["job_001", "job_003"] } }
```

From a chat button, relayed by the agent with `Authorization: Bearer {submit_token}`:

```json
{
  "action": "confirm",
  "submitted_via": "telegram_inline_button",
  "submitted_by": { "platform": "telegram", "platform_user_id": "123456789" }
}
```

`submitted_by` is what the agent reports. Return it as `submission_context.submitted_by`, never as `responded_by`.

| Status | `error` | When |
|---|---|---|
| 400 | for example `invalid_input` | Body, action or a field is not valid. `message` says what. |
| 401 | `invalid_token`, `session_required`, `unauthorized` | Token, cookie or credential missing or wrong |
| 403 | `cross_site_request` | The decision does not come from the review page |
| 403 | `action_not_inline`, `verification_required`, `verification_failed` | A button is not enough. Include `case_id`. |
| 404 | `not_found` | No such case for this caller |
| 409 | `duplicate_submission` | Somebody has already decided |
| 410 | `case_expired` | The deadline has passed |
| 429 | `rate_limited` | Too many requests. Send `Retry-After`. |

## Answering polls

Apply the deadline before you compare the `ETag`. Send `ETag` and `Retry-After`, answer 304 if nothing changed, and allow about 60 requests per minute and case.

```json
{
  "status": "completed",
  "case_id": "review_confirm_8f2c",
  "completed_at": "2026-12-21T10:15:00Z",
  "result": { "action": "confirm" }
}
```

States and allowed transitions: [state flow](../../docs/architecture.md#state-flow).

## The review page

Use [`templates/review.html`](../../templates/review.html), which covers all types, or your own page. It needs to work on a phone, by keyboard and with a screen reader, show the deadline, and say after the decision what happens next. Its answers need `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and a content security policy.

### Forms

A form has either `fields` or `steps`. This one asks for the hours only if the person chooses part-time:

```json
{
  "context": {
    "form": {
      "fields": [
        { "key": "start_date", "label": "Earliest start date", "type": "date", "required": true },
        {
          "key": "employment", "label": "Employment", "type": "select", "required": true,
          "options": [{ "value": "full", "label": "Full-time" }, { "value": "part", "label": "Part-time" }]
        },
        {
          "key": "hours", "label": "Hours per week", "type": "number", "required": true,
          "validation": { "min": 5, "max": 35 },
          "conditional": { "field": "employment", "operator": "eq", "value": "part" }
        },
        { "key": "salary", "label": "Expected salary (EUR per year)", "type": "number", "sensitive": true }
      ]
    }
  }
}
```

A `required` yes/no field may be answered with no. If you need consent, use a `confirmation`.

`sensitive` asks everyone who handles the value to mask it and keep it out of logs. The agent still receives it, so never ask for passwords or payment data this way. More: [section 10.3](../../spec/v0.9/hitl-protocol.md#103-input) and [example 8](../../examples/08-multi-step-input.json) with several steps.

## Several rounds

If the person answers an approval with `edit`, that case is closed. Create a new case for the revised version with `previous_case_id`, and return `next_case_id` in polls of the old one.

## Optional extras

- **Events:** send `review.opened`, `review.in_progress`, `review.completed`, `review.expired` and `review.cancelled` at `events_url`, then close the stream after the final one.
- **Callback:** if the agent sent `hitl_callback_url`, post the outcome there with `X-HITL-Signature`. Before you connect, follow the rules for [callback destinations](../../spec/v0.9/hitl-protocol.md#callback-destination-security). Without them an agent could make your server call internal addresses.
- **Proof that a human decided:** [`verification_policy`](../../spec/v0.9/hitl-protocol.md#76-verification-evidence-extension-optional). Your service verifies the proof itself.
- **Discovery:** describe your service at `/.well-known/hitl.json`:

```json
{
  "hitl_protocol": {
    "spec_version": "0.9",
    "service": { "name": "Jobs Example", "url": "https://jobs.example" },
    "capabilities": {
      "review_types": ["selection", "confirmation"],
      "transports": ["polling", "sse"],
      "default_timeout": "PT24H",
      "supports_inline_submit": true
    },
    "endpoints": {
      "reviews_base": "https://jobs.example/api/reviews",
      "review_page_base": "https://jobs.example/review"
    }
  }
}
```

If you publish a skill for your service, add [`metadata.hitl`](../../spec/v0.9/hitl-protocol.md#12-skillmd-extension) to it.

## Check your service

Validate your messages with the [schemas](../../schemas/README.md) and go through the cases in the [HTTP tests](../../tests/README.md#test-your-own-service). When it works, [tell us](https://github.com/rotorstar/hitl-protocol/issues/new?template=implementation-report.md) and we add it to the [list of implementations](../../implementations/README.md).
