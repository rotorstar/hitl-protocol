import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { validateDiscoveryResponse, validateHitlObject, validatePollResponse } from '@hitl-protocol/schemas/v0.9'
import type { HitlObject } from '@hitl-protocol/schemas/v0.9'
import { acceptedResponse, createReviewService } from '../index.js'
import type { NewReview, ReviewService } from '../index.js'

const BASE = 'https://service.example'
const PAGE = '<html><style>a{}</style><script type="application/json" id="hitl-data">{{hitl_data_json}}</script><script>run()</script></html>'
const confirmation: NewReview = { type: 'confirmation', prompt: 'Send 2 emails?', owner: 'agent-a', context: { description: 'Two emails' } }
const inline = (action = 'confirm') => ({ action, submitted_via: 'x-cli', submitted_by: { platform: 'x-cli', platform_user_id: 'claimed' } })
const PRIVATE = 'no-store'

let service: ReviewService
beforeEach(() => {
  service = createReviewService({
    name: 'Test',
    baseUrl: BASE,
    reviewPage: PAGE,
    authenticateAgent: (request) => request.headers.get('authorization')?.match(/^Bearer key-(.+)$/)?.[1] ?? null,
  })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const send = (url: string, init?: RequestInit) => service.fetch(new Request(new URL(url, BASE), init))
const asAgent = (agent = 'agent-a', headers = {}) => ({ headers: { authorization: `Bearer key-${agent}`, ...headers } })
const submit = (hitl: HitlObject, body: unknown = inline(), token = hitl.submit_token) =>
  send(hitl.submit_url!, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })

async function openSession(hitl: HitlObject) {
  const redirect = await send(hitl.review_url)
  const cookie = redirect.headers.get('set-cookie')!.split(';')[0]!
  return { redirect, cookie }
}
const decide = (hitl: HitlObject, cookie: string, body: unknown, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) =>
  send(`/review/${hitl.case_id}/respond`, { method: 'POST', headers: { cookie, ...headers }, body: JSON.stringify(body) })
const pageData = async (response: Response) => JSON.parse((await response.text()).match(/id="hitl-data">([\s\S]*?)<\/script>/)![1]!)

describe('creating a case', () => {
  it('returns a schema-valid v0.9 object and a private 202 response', async () => {
    const { hitl, reviewCase } = service.createCase(confirmation)
    expect(validateHitlObject(hitl), JSON.stringify(validateHitlObject.errors)).toBe(true)
    expect(hitl.spec_version).toBe('0.9')
    expect(reviewCase.owner).toBe('agent-a')
    const response = acceptedResponse(hitl)
    expect(response.status).toBe(202)
    expect(response.headers.get('cache-control')).toBe(PRIVATE)
    expect(await response.json()).toMatchObject({ status: 'human_input_required', message: 'Send 2 emails?', hitl: { case_id: hitl.case_id } })
  })
  it('offers no inline submission when no action is allowed inline', () => {
    const { hitl } = service.createCase({ ...confirmation, inlineActions: [] })
    expect(hitl).not.toHaveProperty('submit_url')
    expect(hitl).not.toHaveProperty('submit_token')
  })
  it('refuses to create a case that violates the wire contract', () => {
    expect(() => service.createCase({ ...confirmation, prompt: 'x'.repeat(501) })).toThrow(/prompt/)
    expect(service.cases.size).toBe(0)
  })
  it.each([
    ['a selection without items', { type: 'selection' }, /items/],
    ['a selection with a numeric id', { type: 'selection', context: { items: [{ id: 1, title: 'One' }] } }, /items/],
    ['an input without a form', { type: 'input' }, /fields/],
    ['a field without a label', { type: 'input', context: { form: { fields: [{ key: 'a', type: 'text' }] } } }, /label/],
    ['a broken pattern', { type: 'input', context: { form: { fields: [{ key: 'a', label: 'A', type: 'text', validation: { pattern: '(' } }] } } }, /regular expression/i],
    ['no time to answer', { timeoutHours: 0 }, /7 days/],
    ['more than seven days', { timeoutHours: 169 }, /7 days/],
    ['a deadline that is not a number', { timeoutHours: Number.NaN }, /7 days/],
  ] satisfies [string, Partial<NewReview>, RegExp][])('refuses a review that nobody can answer: %s', (_name, change, message) => {
    expect(() => service.createCase({ ...confirmation, context: {}, ...change })).toThrow(message)
    expect(service.cases.size).toBe(0)
  })
  it.each([[24, '24h'], [168, '168h'], [0.25, 'PT15M']])('writes a timeout of %d hours as %s', (timeoutHours, timeout) => {
    expect(service.createCase({ ...confirmation, timeoutHours }).hitl.timeout).toBe(timeout)
  })
  it('refuses a base address with a path, because its links would not work', () => {
    expect(() => createReviewService({ name: 'Test', baseUrl: `${BASE}/reviews`, reviewPage: PAGE, authenticateAgent: () => null })).toThrow(/origin/)
  })
  it('links a follow-up case to its predecessor', () => {
    const first = service.createCase(confirmation).hitl
    expect(service.createCase({ ...confirmation, previousCaseId: first.case_id }).hitl.previous_case_id).toBe(first.case_id)
  })
})

describe('browser review', () => {
  it('exchanges the URL token for a case-scoped cookie and a token-free URL', async () => {
    const { hitl } = service.createCase(confirmation)
    const { redirect, cookie } = await openSession(hitl)
    expect(redirect.status).toBe(303)
    expect(redirect.headers.get('location')).toBe(`/review/${hitl.case_id}`)
    expect(redirect.headers.get('set-cookie')).toMatch(new RegExp(`; Path=/review/${hitl.case_id}; HttpOnly; SameSite=Lax; Max-Age=\\d+; Secure$`))
    expect(redirect.headers.get('cache-control')).toBe(PRIVATE)
    expect(redirect.headers.get('referrer-policy')).toBe('no-referrer')

    const page = await send(`/review/${hitl.case_id}`, { headers: { cookie } })
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toMatch(/default-src 'none'.*script-src 'sha256-[^']+'.*style-src 'sha256-/)
    expect(page.headers.get('content-security-policy')).not.toContain('unsafe')
    expect(await pageData(page)).toMatchObject({ status: 'opened', prompt: 'Send 2 emails?', respond_url: `/review/${hitl.case_id}/respond` })
  })
  it('does not count a link preview as an opened review', async () => {
    const { hitl, reviewCase } = service.createCase(confirmation)
    await send(hitl.review_url)
    expect(reviewCase.status).toBe('pending')
  })
  it('lets the same link be opened again on another device', async () => {
    const { hitl } = service.createCase(confirmation)
    const [first, second] = [await openSession(hitl), await openSession(hitl)]
    for (const { cookie } of [first, second]) expect((await send(`/review/${hitl.case_id}`, { headers: { cookie } })).status).toBe(200)
  })
  it('answers an unusable link with a page, not with JSON', async () => {
    const { hitl } = service.createCase(confirmation)
    for (const [path, status] of [[`/review/${hitl.case_id}?token=wrong`, 401], [`/review/${hitl.case_id}`, 401], ['/review/review_missing', 404], [`/review/${hitl.case_id}?token=${hitl.submit_token}`, 401]] as const) {
      const response = await send(path)
      expect(response.status).toBe(status)
      expect(response.headers.get('content-type')).toContain('text/html')
      expect(await pageData(response)).toMatchObject({ status: 'unavailable' })
    }
  })
  it('rejects a cookie from another case and an expired or altered cookie', async () => {
    const a = service.createCase(confirmation).hitl; const b = service.createCase(confirmation).hitl
    const { cookie } = await openSession(a)
    expect((await send(`/review/${b.case_id}`, { headers: { cookie } })).status).toBe(401)
    expect((await send(`/review/${a.case_id}`, { headers: { cookie: cookie.replace(/=(\d)/, '=9$1') } })).status).toBe(401)
    vi.useFakeTimers({ now: Date.now() + 9 * 3600_000 })
    expect((await send(`/review/${a.case_id}`, { headers: { cookie } })).status).toBe(401)
  })
  it('accepts a same-origin decision and shows it on the next visit', async () => {
    const { hitl, reviewCase } = service.createCase(confirmation)
    const { cookie } = await openSession(hitl)
    const response = await decide(hitl, cookie, { action: 'confirm', data: {} })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe(PRIVATE)
    expect(reviewCase.submission_context).toEqual({ mode: 'browser_submit' })
    expect(await pageData(await send(`/review/${hitl.case_id}`, { headers: { cookie } }))).toEqual({ type: 'confirmation', status: 'completed', prompt: 'Send 2 emails?', action: 'confirm' })
  })
  it.each([
    ['cross-site', { 'sec-fetch-site': 'cross-site' }],
    ['same-site but other origin', { 'sec-fetch-site': 'same-site' }],
    ['foreign Origin without Fetch Metadata', { origin: 'https://evil.example' }],
    ['no browser headers at all', {}],
  ])('rejects a decision that is %s', async (_name, headers) => {
    const { hitl, reviewCase } = service.createCase(confirmation)
    const { cookie } = await openSession(hitl)
    expect((await decide(hitl, cookie, { action: 'confirm' }, headers as Record<string, string>)).status).toBe(403)
    expect(reviewCase.result).toBeNull()
  })
  it('falls back to Origin for browsers without Fetch Metadata', async () => {
    const { hitl } = service.createCase(confirmation)
    const { cookie } = await openSession(hitl)
    expect((await decide(hitl, cookie, { action: 'confirm' }, { origin: BASE })).status).toBe(200)
  })
  it('never accepts a submit token or claimed identity on the browser path', async () => {
    const { hitl, reviewCase } = service.createCase(confirmation)
    const { cookie } = await openSession(hitl)
    expect((await send(`/review/${hitl.case_id}/respond`, { method: 'POST', headers: { authorization: `Bearer ${hitl.submit_token}`, 'sec-fetch-site': 'same-origin' }, body: '{"action":"confirm"}' })).status).toBe(401)
    expect((await decide(hitl, cookie, { action: 'confirm', submitted_by: { name: 'forged' } })).status).toBe(400)
    expect(reviewCase.result).toBeNull()
  })
  it('keeps hostile text inert in the page', async () => {
    const hostile = "$& $` {{hitl_data_json}} </script><script>alert(1)</script>"
    const { hitl } = service.createCase({ ...confirmation, prompt: hostile, context: { description: hostile } })
    const { cookie } = await openSession(hitl)
    const html = await (await send(`/review/${hitl.case_id}`, { headers: { cookie } })).text()
    expect(html).not.toContain('<script>alert(1)')
    expect(JSON.parse(html.match(/id="hitl-data">([\s\S]*?)<\/script>/)![1]!)).toMatchObject({ prompt: hostile, context: { description: hostile } })
  })
})

describe('inline submission', () => {
  it('records the reported origin without treating it as identity', async () => {
    const { hitl } = service.createCase(confirmation)
    expect((await submit(hitl)).status).toBe(200)
    const poll = await (await send(hitl.poll_url, asAgent())).json()
    expect(validatePollResponse(poll), JSON.stringify(validatePollResponse.errors)).toBe(true)
    expect(poll).not.toHaveProperty('responded_by')
    expect(poll.submission_context).toMatchObject({ mode: 'inline_submit', submitted_by: { platform_user_id: 'claimed' } })
  })
  it('separates token purposes and limits inline actions', async () => {
    const { hitl } = service.createCase({ type: 'approval', prompt: 'Deploy?', owner: 'agent-a', context: { artifact: { title: 'v2' } } })
    const reviewToken = new URL(hitl.review_url).searchParams.get('token')!
    expect((await submit(hitl, inline('approve'), reviewToken)).status).toBe(401)
    expect((await send(hitl.submit_url!, { method: 'POST', body: '{}' })).status).toBe(401)
    const refused = await submit(hitl, inline('edit'))
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: 'action_not_inline', case_id: hitl.case_id })
  })
  it.each([['null', null], ['array', []], ['non-string action', { action: 4 }]])('rejects a malformed body: %s', async (_name, body) => {
    const { hitl, reviewCase } = service.createCase(confirmation)
    expect((await submit(hitl, body)).status).toBe(400)
    expect(reviewCase.result).toBeNull()
  })
  it('rejects invalid JSON and oversized bodies', async () => {
    const { hitl } = service.createCase(confirmation)
    const raw = (body: string) => send(hitl.submit_url!, { method: 'POST', headers: { authorization: `Bearer ${hitl.submit_token}` }, body })
    expect((await raw('{broken')).status).toBe(400)
    expect((await raw(JSON.stringify({ action: 'confirm', data: { note: 'x'.repeat(200_000) } }))).status).toBe(413)
  })
})

describe('one final decision', () => {
  function delayed(hitl: HitlObject, action: string) {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start(value) { controller = value } })
    const init = { method: 'POST', headers: { authorization: `Bearer ${hitl.submit_token}` }, body, duplex: 'half' }
    const response = send(hitl.submit_url!, init as RequestInit)
    return { response, finish() { controller.enqueue(new TextEncoder().encode(JSON.stringify(inline(action)))); controller.close() } }
  }
  it('accepts exactly one of two simultaneous decisions', async () => {
    const { hitl, reviewCase } = service.createCase(confirmation)
    const requests = [delayed(hitl, 'confirm'), delayed(hitl, 'cancel')]
    for (const request of requests) request.finish()
    const statuses = (await Promise.all(requests.map(({ response }) => response))).map(({ status }) => status)
    expect(statuses.toSorted()).toEqual([200, 409])
    expect(reviewCase.result?.action).toBe(statuses[0] === 200 ? 'confirm' : 'cancel')
  })
  it('checks the deadline after the body has arrived', async () => {
    const { hitl, reviewCase } = service.createCase(confirmation)
    const request = delayed(hitl, 'confirm')
    reviewCase.expires_at = '2000-01-01T00:00:00Z'
    request.finish()
    expect((await request.response).status).toBe(410)
    expect(reviewCase.result).toBeNull()
  })
  it('keeps result and ETag when a second decision is refused', async () => {
    const { hitl, reviewCase } = service.createCase(confirmation)
    await submit(hitl)
    const before = structuredClone({ result: reviewCase.result, etag: reviewCase.etag })
    expect((await submit(hitl, inline('cancel'))).status).toBe(409)
    expect({ result: reviewCase.result, etag: reviewCase.etag }).toEqual(before)
  })
})

describe('polling', () => {
  it('requires the credential of the agent that owns the case', async () => {
    const { hitl } = service.createCase(confirmation)
    const anonymous = await send(hitl.poll_url)
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get('www-authenticate')).toBe('Bearer')
    for (const url of [hitl.poll_url, hitl.events_url!]) expect((await send(url, asAgent('agent-b'))).status).toBe(404)
    const own = await send(hitl.poll_url, asAgent())
    expect(own.status).toBe(200)
    expect(own.headers.get('cache-control')).toBe(PRIVATE)
  })
  it('answers 304 until the state changes and resolves expiry first', async () => {
    const { hitl, reviewCase } = service.createCase(confirmation)
    const etag = (await send(hitl.poll_url, asAgent())).headers.get('etag')!
    expect((await send(hitl.poll_url, asAgent('agent-a', { 'if-none-match': etag }))).status).toBe(304)
    reviewCase.expires_at = '2000-01-01T00:00:00Z'
    const expired = await send(hitl.poll_url, asAgent('agent-a', { 'if-none-match': etag }))
    const body = await expired.json()
    expect(body).toMatchObject({ status: 'expired', default_action: 'skip' })
    expect(validatePollResponse(body)).toBe(true)
  })
  it('limits each case to 60 polls a minute', async () => {
    const [a, b] = [service.createCase(confirmation).hitl, service.createCase(confirmation).hitl]
    for (let i = 0; i < 60; i++) expect((await send(a.poll_url, asAgent())).status).toBe(200)
    const limited = await send(a.poll_url, asAgent())
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await send(b.poll_url, asAgent())).status).toBe(200)
    vi.useFakeTimers({ now: Date.now() + 61_000 })
    expect((await send(a.poll_url, asAgent())).status).toBe(200)
  })
  it('reports a cancelled case with its reason', async () => {
    const { hitl } = service.createCase(confirmation)
    service.cancelCase(hitl.case_id, 'No longer needed')
    const body = await (await send(hitl.poll_url, asAgent())).json()
    expect(body).toMatchObject({ status: 'cancelled', reason: 'No longer needed' })
    expect(validatePollResponse(body)).toBe(true)
  })
})

describe('event stream', () => {
  it('sends state changes and ends after the final one', async () => {
    const { hitl } = service.createCase(confirmation)
    const response = await send(hitl.events_url!, asAgent())
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(response.headers.get('cache-control')).toBe(PRIVATE)
    const { cookie } = await openSession(hitl)
    await send(`/review/${hitl.case_id}`, { headers: { cookie } })
    await submit(hitl)
    const text = await response.text()
    expect(text.match(/^event: .+$/gm)).toEqual(['event: review.opened', 'event: review.completed'])
    const last = JSON.parse(text.match(/^data: .+$/gm)!.at(-1)!.slice(6))
    expect(last).toMatchObject({ case_id: hitl.case_id, completed_at: expect.any(String), result: { action: 'confirm' } })
  })
  it('sends the current state to a client that reconnects after the decision', async () => {
    const { hitl } = service.createCase(confirmation)
    await submit(hitl)
    expect(await (await send(hitl.events_url!, asAgent())).text()).toContain('event: review.completed')
  })
  it('notices expiry without any other request and leaves no timer behind', async () => {
    vi.useFakeTimers()
    const { hitl } = service.createCase({ ...confirmation, timeoutHours: 1 })
    expect(vi.getTimerCount()).toBe(0)
    const response = await send(hitl.events_url!, asAgent())
    const text = response.text()
    await vi.advanceTimersByTimeAsync(3600_000 + 30_000)
    expect(await text).toContain('event: review.expired')
    expect(vi.getTimerCount()).toBe(0)
  })
  it('stops its timer when the client disconnects', async () => {
    vi.useFakeTimers()
    const { hitl } = service.createCase(confirmation)
    const response = await send(hitl.events_url!, asAgent())
    expect(vi.getTimerCount()).toBe(1)
    await response.body!.cancel('gone')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('waiting in process', () => {
  it('resolves with the final case', async () => {
    const { hitl } = service.createCase(confirmation)
    const waiting = service.waitForDecision(hitl.case_id)
    await submit(hitl)
    expect((await waiting).result?.action).toBe('confirm')
    expect((await service.waitForDecision(hitl.case_id)).status).toBe('completed')
  })
  it('stops when the caller aborts', async () => {
    vi.useFakeTimers()
    const { hitl } = service.createCase(confirmation)
    const abort = new AbortController()
    const waiting = service.waitForDecision(hitl.case_id, abort.signal)
    abort.abort(new Error('client left'))
    await expect(waiting).rejects.toThrow('client left')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('service surface', () => {
  it('publishes a schema-valid discovery document', async () => {
    const response = await send('/.well-known/hitl.json')
    const body = await response.json()
    expect(validateDiscoveryResponse(body), JSON.stringify(validateDiscoveryResponse.errors)).toBe(true)
    expect(body.hitl_protocol.spec_version).toBe('0.9')
    expect(response.headers.get('cache-control')).toContain('public')
  })
  it('answers unknown paths and methods with the documented error shape', async () => {
    const { hitl } = service.createCase(confirmation)
    for (const [path, init] of [['/nope', {}], [`/api/reviews/${hitl.case_id}/status`, { method: 'POST' }]] as const) {
      const response = await send(path, init)
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'not_found', message: expect.any(String) })
    }
  })
  it('hides internal errors from the caller and logs them', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = createReviewService({ name: 'x', baseUrl: BASE, reviewPage: PAGE, authenticateAgent: () => { throw new Error('secret detail') } })
    const response = await broken.fetch(new Request(`${BASE}/api/reviews/review_x/status`))
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('secret detail')
    expect(log).toHaveBeenCalledOnce()
  })
  it('drops cases one day after their deadline', () => {
    vi.useFakeTimers()
    const { hitl } = service.createCase({ ...confirmation, timeoutHours: 1 })
    vi.advanceTimersByTime(26 * 3600_000)
    service.createCase(confirmation)
    expect(service.cases.has(hitl.case_id)).toBe(false)
  })
})
