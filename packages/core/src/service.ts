/**
 * A HITL v0.9 review service as one web-standard handler: Request in, Response out.
 *
 * Cases live in this process. A production service adds persistence, key management
 * and, where its policy needs it, reviewer sign-in. The review link and the submit
 * token prove possession only; they never identify a person.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { validateHitlObject } from '@hitl-protocol/schemas/v0.9'
import type { DefaultAction, DiscoveryResponse, HitlObject, ReviewType } from '@hitl-protocol/schemas/v0.9'
import { INLINE_ACTIONS, REVIEW_TYPES } from './constants.js'
import { ReviewError, completeCase, expireCase, isTerminal, parseSubmission, pollCase, requireAnswerable, requireOpen, serializeReviewData } from './review.js'
import { transition } from './state-machine.js'
import { generateToken, hashToken, verifyToken } from './tokens.js'
import type { ReviewCase } from './types.js'

const HOUR = 3_600_000
const SESSION_MS = 8 * HOUR
const RETENTION_MS = 24 * HOUR
const MAX_TIMEOUT_HOURS = 7 * 24
const POLL_INTERVAL_SECONDS = 30
const POLLS_PER_MINUTE = 60
const HEARTBEAT_MS = 15_000
const MAX_BODY_BYTES = 100_000
const COOKIE = 'hitl_review'

/** Everything about a case is private: it may contain tokens, decisions or personal data. */
const PRIVATE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }

export interface ReviewServiceOptions {
  name: string
  /** Public origin of the service. HTTPS, except on localhost. */
  baseUrl: string
  /** Contents of templates/review.html. */
  reviewPage: string
  /** Returns the verified agent principal, or null when the credential is missing or invalid. */
  authenticateAgent: (request: Request) => string | null | Promise<string | null>
}

export interface NewReview {
  type: ReviewType
  prompt: string
  /** The verified agent principal that may read this case. */
  owner: string
  context?: Record<string, unknown>
  timeoutHours?: number
  defaultAction?: DefaultAction
  /** Actions an agent may relay from a chat button. Defaults to the simple actions of the review type. */
  inlineActions?: readonly string[]
  previousCaseId?: string
}

export interface ReviewService {
  fetch: (request: Request) => Promise<Response>
  createCase: (input: NewReview) => { reviewCase: ReviewCase; hitl: HitlObject }
  /** Resolves once the case is completed, expired or cancelled. */
  waitForDecision: (caseId: string, signal?: AbortSignal) => Promise<ReviewCase>
  cancelCase: (caseId: string, reason?: string) => void
  readonly cases: ReadonlyMap<string, ReviewCase>
}

/** The HTTP 202 answer a business endpoint gives when a person has to decide. */
export function acceptedResponse(hitl: HitlObject): Response {
  return json({ status: 'human_input_required', message: hitl.prompt, hitl }, 202, { 'Retry-After': String(POLL_INTERVAL_SECONDS) })
}

export function createReviewService(options: ReviewServiceOptions): ReviewService {
  const { name, authenticateAgent } = options
  const { origin: baseUrl, pathname } = new URL(options.baseUrl)
  if (pathname !== '/') throw new TypeError('baseUrl must be an origin without a path, for example https://reviews.example.com.')
  const reviewPage = options.reviewPage.replaceAll('\r\n', '\n')
  const contentSecurityPolicy = policyFor(reviewPage)
  const sessionKey = randomBytes(32)
  const cases = new Map<string, ReviewCase>()
  const polls = new WeakMap<ReviewCase, { count: number; resetAt: number }>()
  const changes = new EventEmitter().setMaxListeners(0)
  const notify = (rc: ReviewCase) => { changes.emit(rc.case_id) }

  const discovery: DiscoveryResponse = {
    hitl_protocol: {
      spec_version: '0.9',
      service: { name, url: baseUrl },
      capabilities: { review_types: [...REVIEW_TYPES], transports: ['polling', 'sse'], default_timeout: 'PT24H', supports_inline_submit: true },
      endpoints: { reviews_base: `${baseUrl}/api/reviews`, review_page_base: `${baseUrl}/review` },
      rate_limits: { poll_recommended_interval_seconds: POLL_INTERVAL_SECONDS, max_requests_per_minute: POLLS_PER_MINUTE },
    },
  }

  function createCase(input: NewReview): { reviewCase: ReviewCase; hitl: HitlObject } {
    const now = Date.now()
    for (const [id, old] of cases) if (Date.parse(old.expires_at) + RETENTION_MS < now) cases.delete(id)

    const { type, prompt, owner, context = {}, timeoutHours = 24, defaultAction = 'skip', inlineActions = INLINE_ACTIONS[type] } = input
    if (!(timeoutHours > 0 && timeoutHours <= MAX_TIMEOUT_HOURS)) throw new TypeError('Invalid review: timeoutHours must be more than 0 and at most 168 (7 days).')
    const reviewToken = generateToken()
    const submitToken = generateToken()
    const reviewCase: ReviewCase = {
      case_id: `review_${randomBytes(12).toString('hex')}`,
      type, prompt, owner, context,
      status: 'pending',
      token_hash: hashToken(reviewToken),
      submit_token_hash: hashToken(submitToken),
      inline_actions: [...inlineActions],
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + timeoutHours * HOUR).toISOString(),
      default_action: defaultAction,
      version: 1,
      etag: '"v1-pending"',
      result: null,
      responded_by: null,
    }
    const { case_id, created_at, expires_at } = reviewCase
    const api = `${baseUrl}/api/reviews/${case_id}`
    const hitl: HitlObject = {
      spec_version: '0.9',
      case_id,
      review_url: `${baseUrl}/review/${case_id}?token=${reviewToken}`,
      poll_url: `${api}/status`,
      events_url: `${api}/events`,
      ...(inlineActions.length > 0 && { submit_url: `${api}/submit`, submit_token: submitToken, inline_actions: [...inlineActions] }),
      ...(input.previousCaseId && { previous_case_id: input.previousCaseId }),
      type, prompt, context,
      timeout: Number.isInteger(timeoutHours) ? `${timeoutHours}h` : `PT${Math.ceil(timeoutHours * 60)}M`,
      default_action: defaultAction,
      created_at, expires_at,
    }
    if (!validateHitlObject(hitl)) {
      throw new TypeError(`Invalid review: ${validateHitlObject.errors?.map((error) => `${error.instancePath} ${error.message}`).join('; ')}`)
    }
    requireAnswerable(reviewCase)
    cases.set(case_id, reviewCase)
    return { reviewCase, hitl }
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/.well-known/hitl.json') return Response.json(discovery, { headers: { 'Cache-Control': 'public, max-age=86400' } })
    const [, area, caseId = '', action = ''] = url.pathname.match(/^\/(review|api\/reviews)\/([\w-]+)(?:\/(\w+))?$/) ?? []
    switch (`${request.method} ${area}/${action}`) {
      case 'GET review/': return showReview(request, caseId, url.searchParams.get('token'))
      case 'POST review/respond': return respond(request, caseId)
      case 'POST api/reviews/submit': return submit(request, caseId)
      case 'GET api/reviews/status': return poll(request, await ownedCase(request, caseId))
      case 'GET api/reviews/events': return stream(await ownedCase(request, caseId))
      default: throw new ReviewError('not_found', 404, 'No such endpoint.')
    }
  }

  function findCase(caseId: string): ReviewCase {
    const rc = cases.get(caseId)
    if (!rc) throw new ReviewError('not_found', 404, 'Review case not found.')
    expireCase(rc, notify)
    return rc
  }

  /** A foreign case looks exactly like a missing one. */
  async function ownedCase(request: Request, caseId: string): Promise<ReviewCase> {
    const principal = await authenticateAgent(request)
    if (!principal) throw new ReviewError('unauthorized', 401, 'Send the credential of the agent that created this case.', { 'WWW-Authenticate': 'Bearer' })
    const rc = findCase(caseId)
    if (rc.owner !== principal) throw new ReviewError('not_found', 404, 'Review case not found.')
    return rc
  }

  // Browser: the token in the link is exchanged once for a cookie that is valid for this case only.

  function showReview(request: Request, caseId: string, token: string | null): Response {
    try {
      const rc = findCase(caseId)
      if (token !== null) {
        if (!verifyToken(token, rc.token_hash)) throw new ReviewError('invalid_token', 401, 'This review link is not valid. Ask your agent to send it again.')
        return new Response(null, { status: 303, headers: { ...PRIVATE, Location: `/review/${caseId}`, 'Set-Cookie': sessionCookie(rc) } })
      }
      requireSession(request, rc)
      if (rc.status === 'pending') transition(rc, 'opened', notify)
      const { type, status, prompt, context, expires_at, result } = rc
      // A closed case shows only what was decided, not the request details or the submitted data.
      return page(isTerminal(rc)
        ? { type, status, prompt, action: result?.action }
        : { type, status, prompt, context, expires_at, respond_url: `/review/${caseId}/respond` })
    } catch (error) {
      if (!(error instanceof ReviewError)) throw error
      return page({ status: 'unavailable', message: error.message }, error.status)
    }
  }

  async function respond(request: Request, caseId: string): Promise<Response> {
    const site = request.headers.get('sec-fetch-site')
    const sameOrigin = site ? site === 'same-origin' : request.headers.get('origin') === baseUrl
    if (!sameOrigin) throw new ReviewError('cross_site_request', 403, 'Decisions are accepted only from the review page.')
    const rc = findCase(caseId)
    requireSession(request, rc)
    return decide(request, rc, 'browser_submit')
  }

  // Agent: a chat button was pressed and the agent relays it with the submit token.

  async function submit(request: Request, caseId: string): Promise<Response> {
    const rc = findCase(caseId)
    const token = request.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1]
    if (!token || !verifyToken(token, rc.submit_token_hash)) throw new ReviewError('invalid_token', 401, 'Invalid submit token.', { 'WWW-Authenticate': 'Bearer' })
    return decide(request, rc, 'inline_submit')
  }

  async function decide(request: Request, rc: ReviewCase, mode: 'browser_submit' | 'inline_submit'): Promise<Response> {
    const { case_id } = rc
    try {
      requireOpen(rc, notify)
      completeCase(rc, parseSubmission(await readJson(request), rc, mode), notify)
    } catch (error) {
      if (!(error instanceof ReviewError)) throw error
      return json({ error: error.code, message: error.message, case_id }, error.status)
    }
    return json({ status: 'completed', case_id, completed_at: rc.completed_at })
  }

  function poll(request: Request, rc: ReviewCase): Response {
    const now = Date.now()
    let window = polls.get(rc)
    if (!window || now >= window.resetAt) polls.set(rc, window = { count: 0, resetAt: now + 60_000 })
    window.count++
    const limits = { 'X-RateLimit-Limit': String(POLLS_PER_MINUTE), 'X-RateLimit-Remaining': String(Math.max(0, POLLS_PER_MINUTE - window.count)) }
    if (window.count > POLLS_PER_MINUTE) {
      const retryAfter = String(Math.ceil((window.resetAt - now) / 1000))
      throw new ReviewError('rate_limited', 429, `Too many requests. Retry in ${retryAfter} seconds.`, { ...limits, 'Retry-After': retryAfter })
    }
    const headers = { ...limits, ETag: rc.etag, 'Retry-After': String(POLL_INTERVAL_SECONDS) }
    // The header may list several versions, and proxies mark them as weak (W/).
    if (request.headers.get('if-none-match')?.includes(rc.etag)) return new Response(null, { status: 304, headers: { ...PRIVATE, ...headers } })
    return json(pollCase(rc), 200, headers)
  }

  function stream(rc: ReviewCase): Response {
    const encoder = new TextEncoder()
    let stop = () => {}
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const write = (text: string) => controller.enqueue(encoder.encode(text))
        const send = () => {
          write(`event: review.${rc.status}\ndata: ${JSON.stringify(pollCase(rc))}\nid: ${rc.version}\n\n`)
          if (isTerminal(rc)) { stop(); controller.close() }
        }
        if (isTerminal(rc)) return send()
        stop = watch(rc, send, () => write(': keep-alive\n\n'))
        if (rc.status === 'pending') write(': waiting\n\n')
        else send()
      },
      cancel: () => stop(),
    })
    return new Response(body, { headers: { ...PRIVATE, 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' } })
  }

  /** Reports every state change. The timer exists only while someone is watching and also resolves the deadline. */
  function watch(rc: ReviewCase, onChange: () => void, onIdle?: () => void): () => void {
    changes.on(rc.case_id, onChange)
    const timer = setInterval(() => { if (!expireCase(rc, notify)) onIdle?.() }, HEARTBEAT_MS)
    timer.unref()
    return () => { clearInterval(timer); changes.off(rc.case_id, onChange) }
  }

  async function waitForDecision(caseId: string, signal?: AbortSignal): Promise<ReviewCase> {
    const rc = findCase(caseId)
    signal?.throwIfAborted()
    if (isTerminal(rc)) return rc
    const { promise, resolve, reject } = Promise.withResolvers<ReviewCase>()
    const onAbort = () => reject(signal?.reason)
    const stop = watch(rc, () => { if (isTerminal(rc)) resolve(rc) })
    signal?.addEventListener('abort', onAbort, { once: true })
    return promise.finally(() => { stop(); signal?.removeEventListener('abort', onAbort) })
  }

  function cancelCase(caseId: string, reason?: string): void {
    const rc = findCase(caseId)
    if (isTerminal(rc)) return
    if (reason) rc.cancel_reason = reason
    transition(rc, 'cancelled', notify)
  }

  // Sessions are signed, not stored: nothing to clean up, and a second device simply gets its own.

  const sign = (rc: ReviewCase, expires: string) => createHmac('sha256', sessionKey).update(`${rc.case_id}.${expires}`).digest('base64url')

  function sessionCookie(rc: ReviewCase): string {
    const expires = String(Date.now() + SESSION_MS)
    const secure = baseUrl.startsWith('https:') ? '; Secure' : ''
    return `${COOKIE}=${expires}.${sign(rc, expires)}; Path=/review/${rc.case_id}; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${secure}`
  }

  function requireSession(request: Request, rc: ReviewCase): void {
    const [, expires = '', signature = ''] = request.headers.get('cookie')?.match(new RegExp(`(?:^|; )${COOKIE}=(\\d+)\\.([\\w-]+)`)) ?? []
    const expected = Buffer.from(sign(rc, expires))
    const actual = Buffer.from(signature)
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected) || Number(expires) < Date.now()) {
      throw new ReviewError('session_required', 401, 'Open the review link you received again to continue.')
    }
  }

  function page(data: Record<string, unknown>, status = 200): Response {
    const html = reviewPage.replace('{{hitl_data_json}}', () => serializeReviewData(data))
    return new Response(html, { status, headers: { ...PRIVATE, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': contentSecurityPolicy } })
  }

  return {
    cases, createCase, waitForDecision, cancelCase,
    async fetch(request) {
      try {
        return await handle(request)
      } catch (error) {
        if (error instanceof ReviewError) return json({ error: error.code, message: error.message }, error.status, error.headers)
        console.error('HITL review service:', error)
        return json({ error: 'internal_error', message: 'The review service could not process this request.' }, 500)
      }
    },
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...PRIVATE, ...headers } })
}

async function readJson(request: Request): Promise<unknown> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) throw new ReviewError('payload_too_large', 413, 'The submission is too large.')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ReviewError('invalid_json', 400, 'Expected a JSON body.')
  }
}

/** Only the page's own inline script and style may run; nothing is loaded from anywhere else. */
function policyFor(html: string): string {
  const hashes = (tag: string) => [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))]
    .map(([, source = '']) => `'sha256-${createHash('sha256').update(source).digest('base64')}'`).join(' ')
  return `default-src 'none'; script-src ${hashes('script')}; style-src ${hashes('style')}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
}
