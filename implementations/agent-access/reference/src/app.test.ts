import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { AgentFacts } from '@hitl-protocol/agent-access'
import { z } from 'zod'
import { createApp } from './app.js'
import { readConfig } from './config.js'
import { DomainError, hashToken, Store, type BrowserSession } from './store.js'

const BASE = 'http://127.0.0.1:8789'
const config = readConfig({ DATABASE_URL: 'postgresql://unused@127.0.0.1:1/unused', PUBLIC_BASE_URL: BASE,
  OIDC_ISSUER: 'http://localhost:8189/realms/hitl', OIDC_BROWSER_CLIENT_SECRET: 'unit-test-only',
  OIDC_INTROSPECTION_CLIENT_SECRET: 'unit-test-only', ALLOW_INSECURE_LOCALHOST: 'true' })
const facts: AgentFacts = { iss: config.OIDC_ISSUER, sub: 'owner', client_id: 'agent', jkt: 'a'.repeat(43),
  scopes: ['hitl:agent:enroll', 'bookings:prepare', 'bookings:commit'], exp: 4_000_000_000, observed_at: '2026-12-21T00:00:00Z' }
const session: BrowserSession = { token_hash: hashToken('session'), csrf_hash: hashToken('csrf'), review_ids: [],
  identity: { iss: config.OIDC_ISSUER, sub: 'owner', auth_time: 1 }, expires_at: '2026-12-21T00:15:00.000Z' }
const formHeaders = { Origin: BASE, Cookie: 'hitl-session=session; hitl-csrf=csrf', 'Content-Type': 'application/x-www-form-urlencoded' }
const formPost = { method: 'POST', body: 'csrf=csrf&action=confirm', headers: formHeaders }

let store: Store
let logged: MockInstance<typeof console.error>
const request = (path: string, init?: RequestInit) =>
  createApp(config, store, { authenticator: { authenticate: async () => facts } }).request(`${BASE}${path}`, init)
beforeEach(() => {
  store = new Store(config)
  vi.spyOn(store, 'quota').mockResolvedValue()
  vi.spyOn(store, 'session').mockImplementation(async (token) => token ? session : undefined)
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks() })

describe('errors', () => {
  it('logs an unexpected error by name, message, method and path only', async () => {
    vi.spyOn(store, 'now').mockRejectedValue(new TypeError('Database unreachable'))
    const response = await request('/health?token=query-secret', { headers: { Authorization: 'DPoP header-secret', Cookie: 'hitl-session=cookie-secret' } })
    expect(response.status).toBe(503)
    expect(logged).toHaveBeenCalledOnce()
    expect(JSON.parse(String(logged.mock.calls[0]?.[0]))).toEqual({ error: 'TypeError', message: 'Database unreachable', method: 'GET', path: '/health' })
  })
  it('does not log expected domain errors', async () => {
    vi.spyOn(store, 'now').mockRejectedValue(new DomainError(503, 'temporarily_unavailable'))
    expect((await request('/health')).status).toBe(503)
    expect(logged).not.toHaveBeenCalled()
  })
  it('reports an invalid server-produced row as a server error', async () => {
    vi.spyOn(store, 'catalog').mockImplementation(async () => z.array(z.never()).parse([{}]))
    const response = await request('/v1/catalog')
    expect([response.status, await response.json()]).toEqual([503, { error: 'temporarily_unavailable' }])
    expect(logged).toHaveBeenCalledOnce()
  })
  it.each(['/v1/agent-enrollments', '/v1/bookings/prepare', '/v1/operations/op_1/commit'])('rejects an invalid body for %s as a client error', async (path) => {
    for (const body of ['{', '{"unknown":true}']) {
      const response = await request(path, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })
      expect([response.status, await response.json()]).toEqual([400, { error: 'invalid_request' }])
    }
    expect(logged).not.toHaveBeenCalled()
  })
  it.each([['urlencoded action', formHeaders, 'csrf=csrf&action=other'],
    ['malformed multipart', { ...formHeaders, 'Content-Type': 'multipart/form-data; boundary=x' }, 'broken']])('rejects a form with %s as a client error', async (_label, headers, body) => {
    expect((await request('/review/review_1/respond', { method: 'POST', headers, body })).status).toBe(400)
    expect(logged).not.toHaveBeenCalled()
  })
  it.each(['/v1/unknown', '/.well-known/unknown'])('returns the documented JSON error for unknown path %s', async (path) => {
    const response = await request(path)
    expect([response.status, await response.json()]).toEqual([404, { error: 'not_found' }])
  })
  it('returns a page for other unknown paths', async () => {
    const response = await request('/unknown')
    expect(response.status).toBe(404)
    expect(response.headers.get('Content-Type')).toContain('text/html')
  })
})

describe('browser flow', () => {
  it('offers a way back after a cancelled sign-in', async () => {
    vi.spyOn(store, 'consumeOidcState').mockResolvedValue({ verifier: 'v', nonce: 'n', return_path: '/review/review_1' })
    const response = await request('/auth/callback?error=access_denied&state=state', { headers: { Cookie: 'hitl-session=session' } })
    const html = await response.text()
    expect(response.status).toBe(400)
    expect(html).toContain('Sign-in was cancelled')
    expect(html).toContain('href="/review/review_1"')
    expect(store.consumeOidcState).toHaveBeenCalledOnce()
  })
  const actions = [['/connect/enroll_1', '/connect/enroll_1', 'confirmEnrollment'], ['/review/review_1/respond', '/review/review_1', 'decide'],
    ['/account/agents/agent_1/revoke', '/account/agents', 'revoke']] as const
  it.each(actions)('POST %s returns to %s when sign-in is stale or the state already changed', async (path, page, method) => {
    for (const error of [new DomainError(401, 'reauthentication_required'), new DomainError(409, 'state_conflict')]) {
      vi.spyOn(store, method).mockRejectedValue(error)
      const response = await request(path, formPost)
      expect([response.status, response.headers.get('Location')]).toEqual([303, page])
    }
  })
  it.each(actions)('POST %s without a session returns to %s and records nothing', async (path, page, method) => {
    const write = vi.spyOn(store, method)
    const response = await request(path, { ...formPost, headers: { Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' } })
    expect([response.status, response.headers.get('Location'), response.headers.get('Set-Cookie')]).toEqual([303, page, null])
    expect(write).not.toHaveBeenCalled()
  })
  it.each(actions)('POST %s still reports other failures', async (path, _page, method) => {
    vi.spyOn(store, method).mockRejectedValue(new DomainError(410, 'expired'))
    expect((await request(path, formPost)).status).toBe(410)
    expect((await request(path, { ...formPost, body: 'csrf=forged&action=confirm' })).status).toBe(403)
  })
  it('allows a form submission to continue to the sign-in page', async () => {
    expect((await request('/')).headers.get('Content-Security-Policy')).toContain("form-action 'self' http://localhost:8189;")
  })
  it.each([undefined, 'hitl-session=session'])('explains how to reopen a review without case access (cookie: %s)', async (cookie) => {
    const response = await request('/review/review_1', cookie ? { headers: { Cookie: cookie } } : undefined)
    expect(response.status).toBe(404)
    expect(response.headers.has('Set-Cookie')).toBe(false)
    expect(await response.text()).toContain('Open the review link from your agent again')
  })
  it('caches only the public stylesheet', async () => {
    expect((await request('/assets/style.css')).headers.get('Cache-Control')).toBe('public, max-age=3600')
    expect((await request('/')).headers.get('Cache-Control')).toBe('no-store')
  })
})
