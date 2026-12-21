/**
 * What the Express, Hono and Next.js demos share: sample cases, one demo agent
 * credential and the business endpoint that asks a person for a decision.
 *
 * Local demo only. Cases are lost on restart and reviewers are not signed in.
 */
import { readFileSync } from 'node:fs'
import { acceptedResponse, createReviewService, generateToken, hashToken, verifyToken } from '@hitl-protocol/core'

const read = (/** @type {string} */ path) => readFileSync(new URL(path, import.meta.url), 'utf8')

/** One sample per review type, shared with the Python demo. @type {Array<Omit<import('@hitl-protocol/core').NewReview, 'owner'>>} */
const SAMPLES = JSON.parse(read('samples.json'))

/** @param {string} name @param {number} port */
export function createDemo(name, port) {
  const baseUrl = process.env.BASE_URL ?? `http://localhost:${port}`
  const agentKey = process.env.HITL_AGENT_KEY ?? generateToken()
  const agentKeyHash = hashToken(agentKey)

  /** @param {Request} request */
  const authenticateAgent = (request) => {
    const key = request.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1]
    return key && verifyToken(key, agentKeyHash) ? 'demo-agent' : null
  }
  const service = createReviewService({ name, baseUrl, reviewPage: read('../../../templates/review.html'), authenticateAgent })

  /** @param {Request} request */
  async function fetch(request) {
    const { pathname, searchParams } = new URL(request.url)
    if (pathname === '/') return new Response(usage(baseUrl, '$HITL_AGENT_KEY'))
    if (request.method !== 'POST' || pathname !== '/api/demo') return service.fetch(request)

    // Your own endpoint: authenticate the agent, then answer 202 when a person has to decide.
    const owner = authenticateAgent(request)
    if (!owner) return Response.json({ error: 'unauthorized', message: 'Send the demo agent key as a bearer token.' }, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } })
    const sample = SAMPLES.find(({ type }) => type === (searchParams.get('type') ?? 'selection'))
    if (!sample) return Response.json({ error: 'invalid_type', message: `Use one of: ${SAMPLES.map(({ type }) => type).join(', ')}.` }, { status: 400 })
    return acceptedResponse(service.createCase({ ...sample, owner }).hitl)
  }

  return { service, fetch, announce: () => console.log(`${name}\n\n${usage(baseUrl, agentKey)}`) }
}

/** @param {string} baseUrl @param {string} key */
const usage = (baseUrl, key) => `Create a review (type: ${SAMPLES.map(({ type }) => type).join(', ')}):

  curl -X POST -H "Authorization: Bearer ${key}" "${baseUrl}/api/demo?type=selection"

Open review_url from the answer in a browser, decide, then read the result:

  curl -H "Authorization: Bearer ${key}" "<poll_url>"

The agent key is printed in the terminal at start. Set HITL_AGENT_KEY to choose your own.
`
