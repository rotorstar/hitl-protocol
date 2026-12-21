/**
 * HITL Protocol with MCP: a tool that needs a person to confirm.
 *
 * One process runs an MCP server on stdio and a HITL review service on localhost.
 * The tool asks the MCP client to open the review page (URL mode elicitation).
 * One handler serves MCP 2026-07-28 and 2025-11-25; see docs/mcp-elicitation-binding.md.
 *
 *   claude mcp add hitl-demo -- node /absolute/path/to/server.js
 *
 * Local demo: it records the decision and never sends an email.
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { createReviewService, isTerminal, pollCase } from '@hitl-protocol/core'
import { CLIENT_CAPABILITIES_META_KEY, createRequestStateCodec, inputRequired, inputResponse, McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

const PORT = Number(process.env.PORT ?? 3789)
const WAIT_MS = Number(process.env.WAIT_SECONDS ?? 45) * 1000 // below the usual 60 s limit for a tool call
const CASE_MINUTES = 15

const reviews = createReviewService({
  name: 'HITL MCP demo',
  baseUrl: `http://localhost:${PORT}`,
  reviewPage: readFileSync(new URL('../../templates/review.html', import.meta.url), 'utf8'),
  authenticateAgent: () => null, // the agent reads results through MCP, not over HTTP
})

// The client carries this state between calls. It is signed and names the case, never a token.
const state = createRequestStateCodec({ key: randomBytes(32), ttlSeconds: CASE_MINUTES * 60 })

const reply = (text, structuredContent) => ({ content: [{ type: 'text', text }], structuredContent })
const emails = (count) => `${count} email${count === 1 ? '' : 's'}`

/** Waits a moment for the decision, then reports the case as it is. */
async function report(caseId, signal) {
  const reviewCase = await reviews.waitForDecision(caseId, AbortSignal.any([signal, AbortSignal.timeout(WAIT_MS)])).catch((error) => {
    if (signal.aborted) throw error
    return reviews.cases.get(caseId)
  })
  const { action } = reviewCase.result ?? {}
  const text = action === 'confirm' ? `Confirmed: ${reviewCase.context.description} This demo sends nothing.`
    : action === 'cancel' ? 'The person decided not to proceed. Nothing was sent.'
      : isTerminal(reviewCase) ? `The review is ${reviewCase.status}. Nothing was sent.`
        : `Still waiting for the decision. Call poll_review with case_id "${caseId}".`
  return reply(text, pollCase(reviewCase))
}

function createServer() {
  const server = new McpServer({ name: 'hitl-demo', version: '0.9.0' }, { requestState: { verify: state.verify } })

  server.registerTool('send_emails', {
    description: 'Send prepared application emails after a person has confirmed on a review page. Demo: records the decision and sends nothing.',
    inputSchema: z.object({ count: z.number().int().min(1).max(20).describe('How many prepared emails to send') }),
  }, async ({ count }, { mcpReq }) => {
    const pending = mcpReq.requestState()
    if (pending) {
      // Second round. "accept" means that the page may be opened, not that the person has decided.
      const consent = inputResponse(mcpReq.inputResponses, 'review')
      if (consent.kind === 'elicit' && consent.action !== 'accept') reviews.cancelCase(pending.caseId, 'The person did not open the review.')
      return report(pending.caseId, mcpReq.signal)
    }

    const { hitl } = reviews.createCase({
      type: 'confirmation',
      prompt: `Send ${emails(count)}?`,
      context: { description: `${emails(count)} to the selected employers.` },
      owner: 'mcp-client',
      timeoutHours: CASE_MINUTES / 60,
      defaultAction: 'abort',
      inlineActions: [], // no submit token in the chat
    })
    const capabilities = mcpReq.envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities()
    if (!capabilities?.elicitation?.url) {
      return reply(`A person has to confirm. Give them this link: ${hitl.review_url}\nThen call poll_review with case_id "${hitl.case_id}".`, { status: 'human_input_required', message: hitl.prompt, hitl })
    }
    return inputRequired({
      inputRequests: { review: inputRequired.elicitUrl({ message: `Confirm sending ${emails(count)} on the review page.`, url: hitl.review_url }) },
      requestState: await state.mint({ caseId: hitl.case_id }),
    })
  })

  server.registerTool('poll_review', {
    description: 'Read the result of a review that a person has not answered yet.',
    inputSchema: z.object({ case_id: z.string() }),
    annotations: { readOnlyHint: true },
  }, ({ case_id }, { mcpReq }) => reviews.cases.has(case_id)
    ? report(case_id, mcpReq.signal)
    : { ...reply(`Unknown case_id: ${case_id}`), isError: true })

  return server
}

// stdout carries the protocol, so messages for people go to stderr.
serve({ fetch: reviews.fetch, port: PORT, hostname: '127.0.0.1' }, () => {
  console.error(`HITL review page: http://localhost:${PORT}`)
  serveStdio(createServer, { onerror: (error) => console.error(error) })
})
process.stdin.once('end', () => process.exit()) // the client is gone; do not keep the port
