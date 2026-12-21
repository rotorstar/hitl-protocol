---
type: Guide
title: Build a client library
description: What a small HITL client library for agents should do, what it should leave out, and a complete TypeScript example.
tags: [agents, libraries]
---

# Build a client library

HITL Protocol is HTTP 202, a link and polling. An agent does not need a library for it. If you write one, for example for your agent framework, keep it small: the complete example below has about 50 lines.

## What it does

1. Recognizes a review: status 202 and a `hitl` object with a supported `spec_version`.
2. Hands the question and the link to the code that talks to the person.
3. Polls with the credential of the agent, with `ETag` and `Retry-After`.
4. Returns the closed case, whether it is `completed`, `expired` or `cancelled`.

## What it leaves out

- The review page. That belongs to the service.
- Decisions. A library never submits an answer that a person has not given.
- A default after the deadline. `default_action` tells what the service does; it is not consent.
- Frameworks and dependencies. `fetch` is enough.

## Example in TypeScript

The test suite of this repository runs this code.

```typescript
export interface ClosedCase {
  status: 'completed' | 'expired' | 'cancelled'
  case_id: string
  result?: { action: string; data?: Record<string, unknown> }
}

interface Options {
  /** Credential of the agent, the same as in the first request. */
  headers: Record<string, string>
  /** Delivers the question and the link to the person. */
  show: (prompt: string, reviewUrl: string) => void | Promise<void>
  signal?: AbortSignal
}

/** Returns null if the response is not a review, otherwise the closed case. */
export async function handleReview(response: Response, { headers, show, signal }: Options): Promise<ClosedCase | null> {
  if (response.status !== 202 || !response.headers.get('Content-Type')?.includes('json')) return null
  const { hitl } = await response.clone().json()
  if (!hitl) return null
  if (hitl.spec_version !== '0.9') throw new Error(`Unsupported HITL version ${hitl.spec_version}`)
  if (new URL(hitl.poll_url).origin !== new URL(response.url).origin) throw new Error('poll_url belongs to another origin')
  const { protocol, hostname } = new URL(hitl.review_url)
  if (protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(hostname)) throw new Error('review_url is not secure')

  await show(hitl.prompt, hitl.review_url)

  let etag = ''
  while (true) {
    const poll = await fetch(hitl.poll_url, { headers: { ...headers, ...(etag && { 'If-None-Match': etag }) }, signal })
    if (poll.ok) {
      const reviewCase = await poll.json()
      if (reviewCase.case_id !== hitl.case_id) throw new Error('The answer belongs to another case')
      if (['completed', 'expired', 'cancelled'].includes(reviewCase.status)) return reviewCase
      etag = poll.headers.get('ETag') ?? ''
    } else if (poll.status < 500 && poll.status !== 304 && poll.status !== 429) {
      throw new Error(`Polling failed with status ${poll.status}`)
    }
    await wait((Number(poll.headers.get('Retry-After')) || 30) * 1000, signal)
  }
}

function wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const timer = setTimeout(resolve, milliseconds)
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
  })
}
```

Pass `AbortSignal.timeout(...)` to stop waiting. The review may still be open then, so store `poll_url` if you want to continue later.

For a typed `hitl` object use the types and validators of [`@hitl-protocol/schemas`](../packages/schemas/README.md). The same client in Python is in the [guide for agents](../skills/references/agent-integration.md#a-complete-client).

## Libraries

There is no published library yet. If you build one, [open an issue](https://github.com/rotorstar/hitl-protocol/issues/new?template=implementation-report.md) and we list it here. Please include tests against one of the [reference services](../implementations/reference-service/README.md).
