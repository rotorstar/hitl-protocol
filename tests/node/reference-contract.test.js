/** One contract, checked over real HTTP against every Node adapter. tests/python runs the same scenarios. */
import { createServer } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { validateDiscoveryResponse, validateHitlObject, validatePollResponse } from '@hitl-protocol/schemas/v0.9';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import DECISIONS from '../fixtures/decisions.json' with { type: 'json' };

const ADAPTERS = {
  Express: async () => (await import('../../implementations/reference-service/express/server.js')).app,
  Hono: async () => getRequestListener((await import('../../implementations/reference-service/hono/server.js')).app.fetch),
  'Next.js': async () => {
    const route = await import('../../implementations/reference-service/nextjs/app/[[...path]]/route.ts');
    return getRequestListener((request) => route[request.method](request));
  },
};
const AGENT = { authorization: 'Bearer contract-test-key' };
const SAME_ORIGIN = { 'sec-fetch-site': 'same-origin' };
const inline = (action = 'confirm') => ({ action, submitted_via: 'x-cli', submitted_by: { platform: 'x-cli', platform_user_id: 'claimed' } });

function expectValid(validate, body) {
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
}

describe.each(Object.entries(ADAPTERS))('%s', (_name, load) => {
  let server;
  let base;

  beforeAll(async () => {
    server = createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    Object.assign(process.env, { BASE_URL: base, HITL_AGENT_KEY: 'contract-test-key' });
    server.on('request', await load());
  });
  afterAll(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));

  const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  async function create(type = 'confirmation') {
    const response = await fetch(`${base}/api/demo?type=${type}`, { method: 'POST', headers: AGENT });
    expect(response.status).toBe(202);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const { hitl } = await response.json();
    expectValid(validateHitlObject, hitl);
    return hitl;
  }
  const submit = (hitl, body = inline(), token = hitl.submit_token) => post(hitl.submit_url, body, { authorization: `Bearer ${token}` });
  async function open(hitl) {
    const link = await fetch(hitl.review_url, { redirect: 'manual' });
    expect(link.status).toBe(303);
    const cookie = link.headers.get('set-cookie').split(';')[0];
    return { cookie, page: await fetch(new URL(link.headers.get('location'), base), { headers: { cookie } }) };
  }

  it('describes itself with a valid discovery document', async () => {
    const body = await (await fetch(`${base}/.well-known/hitl.json`)).json();
    expectValid(validateDiscoveryResponse, body);
    expect(body.hitl_protocol).toMatchObject({ spec_version: '0.9', service: { url: base } });
  });

  it('creates reviews only for the agent and only for known types', async () => {
    expect((await fetch(`${base}/api/demo`, { method: 'POST' })).status).toBe(401);
    for (const type of ['constructor', '__proto__', 'toString', 'unknown']) {
      const response = await fetch(`${base}/api/demo?type=${type}`, { method: 'POST', headers: AGENT });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'invalid_type', message: expect.any(String) });
    }
  });

  it.each(Object.entries(DECISIONS))('takes a %s from the link to the polled result', async (type, { valid, invalid }) => {
    const hitl = await create(type);
    const { cookie, page } = await open(hitl);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await page.text()).toContain(hitl.prompt);
    const respond = `${base}/review/${hitl.case_id}/respond`;
    for (const body of invalid) {
      const refused = await post(respond, body, { cookie, ...SAME_ORIGIN });
      expect(refused.status, JSON.stringify(body)).toBe(400);
      expect(await refused.json()).toEqual({ error: expect.any(String), message: expect.any(String), case_id: hitl.case_id });
    }
    expect((await post(respond, valid, { cookie, ...SAME_ORIGIN })).status).toBe(200);
    const poll = await (await fetch(hitl.poll_url, { headers: AGENT })).json();
    expectValid(validatePollResponse, poll);
    expect(poll).toMatchObject({ status: 'completed', result: valid, submission_context: { mode: 'browser_submit' } });
    expect(poll).toHaveProperty('opened_at');
  });

  it('refuses decisions from other sites and without the review session', async () => {
    const hitl = await create();
    const { cookie } = await open(hitl);
    const respond = `${base}/review/${hitl.case_id}/respond`;
    expect((await post(respond, { action: 'confirm' }, { cookie, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post(respond, { action: 'confirm' }, { cookie, origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(respond, { action: 'confirm' }, SAME_ORIGIN)).status).toBe(401);
    expect((await post(respond, { action: 'confirm' }, { ...SAME_ORIGIN, authorization: `Bearer ${hitl.submit_token}` })).status).toBe(401);
    expect((await fetch(`${base}/review/${hitl.case_id}?token=${hitl.submit_token}`)).status).toBe(401);
  });

  it('accepts exactly one inline decision and keeps the token purposes apart', async () => {
    const hitl = await create();
    expect((await submit(hitl, inline(), new URL(hitl.review_url).searchParams.get('token'))).status).toBe(401);
    const statuses = (await Promise.all([submit(hitl), submit(hitl, inline('cancel')), submit(hitl)])).map(({ status }) => status);
    expect(statuses.toSorted()).toEqual([200, 409, 409]);
    const late = await submit(hitl, { action: 'unknown' });
    expect(late.status, 'a closed review answers 409, whatever the body contains').toBe(409);
    expect(await late.json()).toMatchObject({ error: 'duplicate_submission', case_id: hitl.case_id });
    const poll = await (await fetch(hitl.poll_url, { headers: AGENT })).json();
    expectValid(validatePollResponse, poll);
    expect(poll).not.toHaveProperty('responded_by');
    expect(poll.submission_context).toMatchObject({ mode: 'inline_submit', submitted_by: { platform_user_id: 'claimed' } });
  });

  it('sends actions that need the page back to the page', async () => {
    expect((await submit(await create('approval'), inline('edit'))).status).toBe(403);
    expect(await create('input')).not.toHaveProperty('submit_token');
  });

  it('lets only the owning agent poll and answers 304 while nothing changed', async () => {
    const hitl = await create();
    for (const url of [hitl.poll_url, hitl.events_url]) expect((await fetch(url)).status).toBe(401);
    const first = await fetch(hitl.poll_url, { headers: AGENT });
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(Number(first.headers.get('retry-after'))).toBeGreaterThan(0);
    const etag = first.headers.get('etag');
    for (const known of [etag, `W/${etag}`, `"older", ${etag}`]) {
      expect((await fetch(hitl.poll_url, { headers: { ...AGENT, 'if-none-match': known } })).status, known).toBe(304);
    }
  });

  it('streams the decision and closes the stream', async () => {
    const hitl = await create();
    const stream = await fetch(hitl.events_url, { headers: AGENT });
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    await submit(hitl);
    expect(await stream.text()).toMatch(/event: review\.completed\ndata: \{.*"action":\s*"confirm"/);
  });

  it('answers unknown paths with the documented error shape', async () => {
    const response = await fetch(`${base}/api/reviews/review_missing/status`, { headers: AGENT });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found', message: expect.any(String) });
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
});
