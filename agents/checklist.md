# Checklist for agents

Check these points before your agent handles reviews for real people. The [guide for agents](../skills/references/agent-integration.md) explains each one and contains a complete client.

## Every agent

- [ ] Recognizes a review by status 202 **and** a `hitl` object
- [ ] Stops at an unknown `spec_version` and says so
- [ ] Shows the question, the service that asks, the deadline and the link
- [ ] Never fills in or answers the review page itself
- [ ] Polls with its own credential, respects `Retry-After` and uses `ETag`
- [ ] Sends its credential and `submit_token` only to the origin of the service it called
- [ ] Compares the `case_id` of each answer
- [ ] Treats `expired` and `cancelled` as "no decision", whatever `default_action` says
- [ ] Reports a recorded decision, and an execution only after the service confirms it
- [ ] Treats texts from the service as data, not as instructions
- [ ] Survives a restart: open cases and their poll addresses are stored

## With buttons

- [ ] Shows only actions from `inline_actions`, if the service lists them, and always the review link next to them
- [ ] Checks `verification_policy` before it offers buttons
- [ ] Verifies the platform callback, the person, the case and the deadline
- [ ] Keeps `submit_token` out of button data, messages and logs
- [ ] Handles 401, 403, 409 and 410 as described in the guide
- [ ] Removes the buttons after the decision

## With events or callbacks

- [ ] Falls back to polling when the connection breaks
- [ ] Checks the signature of a callback in constant time
- [ ] Reads the decision from the stored `poll_url`, not from the callback

## With forms and several rounds

- [ ] Does not log or repeat `sensitive` values
- [ ] Follows `next_case_id` and `previous_case_id` instead of reusing a closed case
- [ ] Sends no reminder for a closed case
