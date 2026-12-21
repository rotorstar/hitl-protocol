# @hitl-protocol/core

A review service for [HITL Protocol v0.9](https://github.com/rotorstar/hitl-protocol) as one function: a web-standard `Request` goes in, a `Response` comes out. It works with every Node.js framework.

The package is not on npm yet. The [quick start](https://github.com/rotorstar/hitl-protocol/blob/main/docs/quick-start.md#add-it-to-your-own-api) shows how to install it from the repository.

## Review service

```typescript
import { acceptedResponse, createReviewService } from '@hitl-protocol/core'

const service = createReviewService({
  name: 'Jobs Example',
  baseUrl: 'https://jobs.example',
  reviewPage, // text of templates/review.html
  authenticateAgent: (request) => findAgent(request), // the ID of the agent, or null
})

const { reviewCase, hitl } = service.createCase({
  type: 'confirmation',
  prompt: 'Send 3 applications?',
  owner: agentId,
})
const response = acceptedResponse(hitl) // 202, not cached

const { status, result } = await service.waitForDecision(reviewCase.case_id)
```

| Member | Purpose |
|---|---|
| `fetch(request)` | Answers the review page, decisions, polls, events and discovery |
| `createCase(options)` | Creates a case and its `hitl` object |
| `waitForDecision(caseId, signal?)` | Resolves when the case is completed, expired or cancelled |
| `cancelCase(caseId, reason?)` | Withdraws a question |
| `cases` | Read access to all cases |

Options of `createCase`: `type`, `prompt` and `owner` are required. `context`, `timeoutHours` (24), `defaultAction` (`skip`), `inlineActions` and `previousCaseId` are optional. Pass `inlineActions: []` if the person must see the page.

The service keeps cases in the memory of one process and does not identify the person who opens a link. For several processes, or if it matters who decides, build on the functions below and use your own database and sign-in.

## Building blocks

| Function | Purpose |
|---|---|
| `generateToken()`, `hashToken()`, `verifyToken()`, `verifyTokenForPurpose()` | 256-bit tokens, stored as SHA-256 hash and compared in constant time. A review token never works as a submit token. |
| `parseSubmission(body, reviewCase, mode)` | Checks a decision from the page (`browser_submit`) or from a button (`inline_submit`), including form fields |
| `completeCase(reviewCase, submission)` | Checks deadline and state again and records the decision once |
| `expireCase()`, `pollCase()`, `isTerminal()` | Deadline, poll answer, final states |
| `transition()`, `canTransition()`, `VALID_TRANSITIONS`, `TERMINAL_STATES` | The [state machine](https://rotorstar.github.io/hitl-protocol/docs/architecture.html#state-flow) |
| `REVIEW_TYPES`, `INLINE_ACTIONS` | Types and the actions that work as buttons |
| `ReviewError` | Error with `status` and `code` for the HTTP answer |

`submitted_by` in a decision from a button is what the agent reported. The package never turns it into `responded_by`.

## License

Apache-2.0
