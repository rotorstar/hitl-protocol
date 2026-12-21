/** The MCP demo as a real stdio process, used by clients of both protocol revisions. */
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it } from 'vitest';

const SERVER = fileURLToPath(new URL('../../implementations/mcp-server/server.js', import.meta.url));
const ERAS = { '2026-07-28': { mode: { pin: '2026-07-28' } }, '2025-11-25': { mode: 'legacy' } };
let client;
afterEach(() => client?.close());

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Connects a client; onReview plays the person who sees the consent prompt. */
async function connect(era, onReview, env = {}) {
  client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: ERAS[era], capabilities: onReview ? { elicitation: { url: {} } } : {} });
  if (onReview) client.setRequestHandler('elicitation/create', ({ params }) => onReview(params));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { PORT: String(await freePort()), ...env }, stderr: 'ignore' }));
}
async function decide(url, action) {
  const link = await fetch(url, { redirect: 'manual' });
  const cookie = link.headers.get('set-cookie').split(';')[0];
  const page = new URL(link.headers.get('location'), url);
  return fetch(`${page}/respond`, { method: 'POST', headers: { cookie, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ action }) });
}
const send = (count = 3) => client.callTool({ name: 'send_emails', arguments: { count } });
const text = (result) => result.content.map((part) => part.text).join('\n');

describe.each(Object.keys(ERAS))('MCP %s', (era) => {
  it.each([['confirm', 'Confirmed'], ['cancel', 'not to proceed']])('returns the decision "%s" made on the review page', async (action, expected) => {
    let shown;
    await connect(era, async (params) => {
      shown = params;
      // Consent comes first; the person decides in the browser a moment later.
      setTimeout(() => decide(params.url, action), 50);
      return { action: 'accept' };
    });
    const result = await send();
    expect(shown).toMatchObject({ mode: 'url', message: expect.stringContaining('3 emails') });
    expect(new URL(shown.url).pathname).toMatch(/^\/review\/review_/);
    expect(text(result)).toContain(expected);
    expect(result.structuredContent).toMatchObject({ status: 'completed', result: { action } });
  });

  it('withdraws the case when the person declines to open the page', async () => {
    let url;
    await connect(era, (params) => { url = params.url; return { action: 'decline' }; });
    expect((await send()).structuredContent).toMatchObject({ status: 'cancelled' });
    expect((await decide(url, 'confirm')).status).toBe(409);
  });

  it('hands the case to poll_review when the decision takes longer than one call', async () => {
    let url;
    await connect(era, (params) => { url = params.url; return { action: 'accept' }; }, { WAIT_SECONDS: '0.1' });
    const { structuredContent: open } = await send();
    expect(open.status).toBe('pending');
    await decide(url, 'confirm');
    const poll = await client.callTool({ name: 'poll_review', arguments: { case_id: open.case_id } });
    expect(poll.structuredContent).toMatchObject({ status: 'completed', result: { action: 'confirm' } });
  });

  it('gives a client without URL support the link and no other credential', async () => {
    await connect(era, undefined, { WAIT_SECONDS: '0.1' });
    const result = await send();
    const { hitl } = result.structuredContent;
    expect(result.structuredContent.status).toBe('human_input_required');
    expect(hitl).toMatchObject({ spec_version: '0.9', type: 'confirmation' });
    expect(hitl).not.toHaveProperty('submit_token');
    expect(text(result)).toContain(hitl.review_url);
    await decide(hitl.review_url, 'confirm');
    const poll = await client.callTool({ name: 'poll_review', arguments: { case_id: hitl.case_id } });
    expect(poll.structuredContent.status).toBe('completed');
  });
});

describe('request state of MCP 2026-07-28', () => {
  const manual = async () => {
    client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: ERAS['2026-07-28'], capabilities: { elicitation: { url: {} } }, inputRequired: { autoFulfill: false } });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { PORT: String(await freePort()) }, stderr: 'ignore' }));
    return client.callTool({ name: 'send_emails', arguments: { count: 2 } }, { allowInputRequired: true });
  };
  const retry = (state, count) => client.callTool({ name: 'send_emails', arguments: { count }, requestState: state, inputResponses: { review: { action: 'accept' } } }, { allowInputRequired: true });

  it('contains no review token and rejects changes', async () => {
    const first = await manual();
    const token = new URL(first.inputRequests.review.params.url).searchParams.get('token');
    const decoded = first.requestState + first.requestState.split('.').map((part) => Buffer.from(part, 'base64url').toString()).join();
    expect(decoded).not.toContain(token);
    await expect(retry(`${first.requestState}x`, 2)).rejects.toThrow('requestState');
  });

  it('acts on what the person confirmed, not on arguments changed afterwards', async () => {
    const first = await manual();
    await decide(first.inputRequests.review.params.url, 'confirm');
    expect(text(await retry(first.requestState, 20))).toContain('2 emails');
  });
});
