---
type: Guide
title: Quick start
description: Run a HITL service in a few minutes, answer a review in the browser and add the same flow to your own API.
tags: [getting started, services]
---

# Quick start

You run a service, an agent calls it, and one step needs the decision of a person. In five minutes you see the whole flow on your computer. Then you add it to your own API.

You need Node.js 24 or newer, pnpm 12 or newer, and Git. For Python see [other languages](#other-frameworks-and-languages).

## 1. Start a service

```bash
git clone https://github.com/rotorstar/hitl-protocol.git
cd hitl-protocol
pnpm install
pnpm --filter "./packages/*" run build
HITL_AGENT_KEY=local-demo-key pnpm --filter hitl-reference-express start
```

The service runs at `http://localhost:3456` and only on your computer.

## 2. Be the agent

Open a second terminal and ask the service for something that needs a decision:

```bash
curl -X POST -H "Authorization: Bearer local-demo-key" \
  "http://localhost:3456/api/demo?type=selection"
```

The answer has status 202 and a `hitl` object. Copy `review_url` and `poll_url` from it.

## 3. Be the person

Open `review_url` in a browser, choose one or more jobs and send your selection.

## 4. Read the decision

```bash
curl -H "Authorization: Bearer local-demo-key" "PASTE_POLL_URL_HERE"
```

```json
{
  "status": "completed",
  "case_id": "review_4b1f0c",
  "completed_at": "2026-12-21T10:15:00Z",
  "result": { "action": "select", "data": { "selected": ["job_001"] } }
}
```

Try the other types with `?type=approval`, `input`, `confirmation` or `escalation`. For `confirmation` the answer also contains `submit_url` and `submit_token`, with which an agent relays the press of a chat button.

## Add it to your own API

`createReviewService` provides the review page, the decision, polling and events. You write two things: how you recognize an agent, and when a person has to decide.

```js
import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { acceptedResponse, createReviewService } from '@hitl-protocol/core'
import { Hono } from 'hono'

const service = createReviewService({
  name: 'Jobs Example',
  // the public address: HTTPS, except on your own computer
  baseUrl: process.env.BASE_URL ?? 'http://localhost:3000',
  // a copy of templates/review.html
  reviewPage: readFileSync('review.html', 'utf8'),
  // your code: returns the ID of the agent, or null
  authenticateAgent: (request) => findAgent(request.headers.get('authorization')),
})

const app = new Hono()

app.post('/api/applications', async (context) => {
  const agent = await findAgent(context.req.header('authorization'))
  if (!agent) return context.json({ error: 'unauthorized' }, 401)

  // your code: returns [{ id, title, description }]
  const jobs = await findJobs(await context.req.json())
  const { reviewCase, hitl } = service.createCase({
    type: 'selection',
    prompt: 'Select which jobs to apply for',
    owner: agent,
    context: { items: jobs },
  })

  continueAfter(reviewCase.case_id, agent).catch(console.error)
  return acceptedResponse(hitl)
})

async function continueAfter(caseId, agent) {
  const { status, result } = await service.waitForDecision(caseId)
  if (status !== 'completed') return
  // your code: check the rights again, then act once
  await apply(agent, result.data.selected)
}

app.all('*', (context) => service.fetch(context.req.raw))
serve({ fetch: app.fetch, port: 3000 })
```

The packages are not on npm yet. Build archives from the clone and install both in your project:

```bash
pnpm --filter @hitl-protocol/schemas --filter @hitl-protocol/core \
  pack --pack-destination "$PWD/archives"
cd /path/to/your/project
npm install /path/to/hitl-protocol/archives/*.tgz hono @hono/node-server
```

## Other frameworks and languages

All variants behave the same and use the same review page. To deliver reviews through an MCP client, see the [MCP server](../implementations/mcp-server/README.md).

| Framework | Start | Address |
|---|---|---|
| [Express](../implementations/reference-service/express/server.js) | `pnpm --filter hitl-reference-express start` | `http://localhost:3456` |
| [Hono](../implementations/reference-service/hono/server.js) | `pnpm --filter hitl-reference-hono start` | `http://localhost:3457` |
| [FastAPI](../implementations/reference-service/python/server.py) | see below | `http://localhost:3458` |
| [Next.js](https://github.com/rotorstar/hitl-protocol/tree/main/implementations/reference-service/nextjs) | `pnpm --filter hitl-reference-nextjs dev` | `http://localhost:3459` |

Start the FastAPI variant like this:

```bash
cd implementations/reference-service/python
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
HITL_AGENT_KEY=local-demo-key .venv/bin/python server.py
```

## Before you go live

The demo keeps cases in memory and does not know who opens the link. A real service also needs:

- a database, so that cases survive a restart and only one decision is saved
- HTTPS and a check of every agent credential
- sign-in for the person, if it matters who decides
- a second check of rights, price and state before it executes the decision

The [Agent Access reference](../implementations/agent-access/README.md) shows all of this with PostgreSQL and OAuth.

## Next steps

- [Guide for services](../skills/references/service-integration.md): all rules, error codes and forms
- [Guide for agents](../skills/references/agent-integration.md): the other side
- [Architecture and flows](architecture.md): the whole picture in nine diagrams
- [Examples](../examples/README.md): complete message flows for every type
