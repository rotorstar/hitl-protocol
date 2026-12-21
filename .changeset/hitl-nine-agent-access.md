---
"@hitl-protocol/schemas": minor
"@hitl-protocol/core": minor
---

Make HITL v0.9 the default contract of schemas, types and validators, and keep the complete v0.8 exports under `/v0.8`.

`@hitl-protocol/core` now contains `createReviewService()`, a web-standard request handler for the review page, decisions, polling, events and discovery. Decisions are final, deadlines are checked at the time of the request, and only the agent that owns a case can poll it. The rate-limit helpers, `verifyTokenForPurpose` and the sample data are removed.
