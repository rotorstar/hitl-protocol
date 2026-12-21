# Review page

[`review.html`](review.html) is one self-contained page for all five HITL review types. It has no dependencies, no build step and loads nothing from other hosts. The reference services in this repository serve it unchanged.

| Review type | The page shows | Actions |
|---|---|---|
| Approval | Artifact, metadata, optional feedback | `approve`, `edit`, `reject` |
| Selection | Options with details, optional note | `select` |
| Input | Form with one or more steps and conditional fields | `submit` |
| Confirmation | What will happen, list of affected items | `confirm`, `cancel` |
| Escalation | Problem, editable settings, optional reason | `retry`, `skip`, `abort` |

Every action takes one step. Errors appear next to the field and focus moves to the first one. Fields marked `sensitive` are masked. Colours follow the light or dark setting of the device. The browser tests in [`tests/browser`](../tests/browser/review-page.spec.js) complete every type by keyboard and run accessibility checks. They do not replace a manual check in your own application.

## Serving the page

Replace the placeholder `{% raw %}{{hitl_data_json}}{% endraw %}` with JSON in which every `<` is written as `\u003c`. `serializeReviewData` from [`@hitl-protocol/core`](../packages/core/README.md) does this.

```json
{
  "type": "selection",
  "status": "opened",
  "prompt": "Select which jobs to apply for",
  "context": { "items": [] },
  "expires_at": "2026-12-22T10:00:00Z",
  "respond_url": "/review/review_abc123/respond"
}
```

| `status` | Page |
|---|---|
| `pending`, `opened`, `in_progress` | The decision form |
| `completed` | What was decided. Send `action` instead of `context`. |
| `expired`, `cancelled` | Why no decision is needed any more |
| `unavailable` | The text in `message`, for example for an invalid link |

After sending a decision the page reloads, so the server always decides which state is shown.

The simplest way to serve the page is `createReviewService`, which also handles the review link, the session cookie, cross-site protection and the content security policy:

```js
import { readFileSync } from 'node:fs'
import { createReviewService } from '@hitl-protocol/core'

const service = createReviewService({
  name: 'My service',
  baseUrl: 'https://service.example',
  reviewPage: readFileSync('templates/review.html', 'utf8'),
  authenticateAgent: (request) => verifyAgentCredential(request),
})

// Any framework that speaks the web-standard Request and Response:
app.all('*', (context) => service.fetch(context.req.raw))
```

If you write your own server, keep these rules from the reference services:

- Exchange the token in the review link for a short-lived cookie and redirect to a URL without the token.
- Accept decisions only from the same origin and only with that cookie.
- Send `Cache-Control: no-store`, `Referrer-Policy: no-referrer` and a content security policy with the hashes of the two inline blocks.
- Validate every decision on the server. The checks in the page only help the person.

## Not included

The page does not fetch `default_ref` values, does not save drafts and does not sign in the reviewer. Add these in your service when your policy needs them.
