/** Every published example is a valid v0.9 message, and the client in the documentation works. The accept and reject rules are in tests/fixtures/contracts.json. */
import { readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateDiscoveryResponse, validateFormField, validateHitlObject, validatePollResponse, validateSubmitRequest } from '@hitl-protocol/schemas/v0.9';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const POLL_STATES = ['pending', 'opened', 'in_progress', 'completed', 'expired', 'cancelled'];

/** Finds protocol messages by their shape, wherever a document contains them. */
function* messages(node, path = '') {
  if (node === null || typeof node !== 'object') return;
  if (node.hitl?.spec_version) yield [`${path}.hitl`, validateHitlObject, node.hitl];
  if (node.hitl_protocol) yield [path, validateDiscoveryResponse, node];
  if (node.case_id && POLL_STATES.includes(node.status) && (node.status !== 'completed' || node.result)) yield [path, validatePollResponse, node];
  if (node.action && node.submitted_via) yield [path, validateSubmitRequest, node];
  for (const [key, value] of Object.entries(node)) yield* messages(value, `${path}.${key}`);
}
function check(document) {
  const found = [...messages(document)];
  for (const [path, validate, message] of found) {
    const valid = validate(message);
    expect(valid, `${path}: ${JSON.stringify(validate.errors)}`).toBe(true);
  }
  return found.length;
}

describe('examples', () => {
  it.each(readdirSync(new URL('../../examples/', import.meta.url)).filter((file) => file.endsWith('.json')))('%s', (file) => {
    const found = check(JSON.parse(read(`examples/${file}`)));
    // Example 13 shows a service pattern next to the protocol and contains no review case.
    if (!file.startsWith('13-')) expect(found).toBeGreaterThan(0);
  });

  it('openapi.yaml', () => {
    expect(check(parse(read('schemas/openapi.yaml')).paths)).toBeGreaterThan(8);
  });

  it.each([
    ['spec/v0.9/hitl-protocol.md', 9], ['README.md', 1], ['SKILL.md', 2], ['docs/quick-start.md', 1],
    ['skills/references/service-integration.md', 4], ['profiles/surface-interop/v0.1/README.md', 1],
  ])('JSON blocks of %s', (file, expected) => {
    const blocks = [...read(file).matchAll(/```json\n([\s\S]*?)```/g)]
      .filter(([, block]) => !block.includes('"..."')) // shortened
      .flatMap(([, block]) => { try { return [JSON.parse(block)]; } catch { return []; } }); // with an HTTP line or alternatives
    expect(blocks.reduce((sum, block) => sum + check(block), 0)).toBeGreaterThanOrEqual(expected);
    const fields = blocks.flatMap((block) => block.context?.form?.fields ?? (block.key && block.type ? [block] : []));
    for (const field of fields) expect(validateFormField(field), JSON.stringify(field)).toBe(true);
  });
});

describe('client of docs/sdk-guide.md', () => {
  let server;
  let base;
  let handleReview;
  const answers = [];
  const requests = [];

  beforeAll(async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'hitl-client-')), 'client.ts');
    await writeFile(file, read('docs/sdk-guide.md').match(/```typescript\n([\s\S]*?)```/)[1]);
    ({ handleReview } = await import(file));
    server = createServer((request, response) => {
      requests.push(request);
      const [status, headers, body] = answers.shift();
      response.writeHead(status, headers).end(body && JSON.stringify(body));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  beforeEach(() => { answers.length = requests.length = 0; });

  const review = (changes = {}) => [202, { 'content-type': 'application/json' }, { hitl: { spec_version: '0.9', case_id: 'review_1', prompt: 'Send?', review_url: `${base}/review/1`, poll_url: `${base}/status`, ...changes } }];
  const headers = { authorization: 'Bearer agent' };

  it('shows the link, polls with ETag and returns the closed case', async () => {
    const closed = { status: 'completed', case_id: 'review_1', result: { action: 'confirm' } };
    answers.push(review(), [200, { etag: '"v1"', 'retry-after': '1' }, { status: 'pending', case_id: 'review_1' }], [304, { 'retry-after': '1' }], [200, {}, closed]);
    const shown = [];
    expect(await handleReview(await fetch(base), { headers, show: (...message) => { shown.push(message); } })).toEqual(closed);
    expect(shown).toEqual([['Send?', `${base}/review/1`]]);
    expect(requests.slice(1).map((request) => [request.headers.authorization, request.headers['if-none-match']])).toEqual([
      ['Bearer agent', undefined], ['Bearer agent', '"v1"'], ['Bearer agent', '"v1"'],
    ]);
  });

  it('ignores other answers', async () => {
    answers.push([200, {}, {}], [202, { 'content-type': 'application/json' }, { job: 1 }], [202, {}]);
    const show = () => { throw new Error('nothing to show'); };
    for (let i = 0; i < 3; i++) expect(await handleReview(await fetch(base), { headers, show })).toBeNull();
  });

  it.each([
    ['an unknown version', { spec_version: '1.0' }, /version/],
    ['a foreign poll address', { poll_url: 'https://attacker.example/status' }, /another origin/],
    ['an insecure review link', { review_url: 'http://jobs.example/review/1' }, /not secure/],
  ])('refuses %s before it shows anything', async (_name, changes, message) => {
    answers.push(review(changes));
    const show = () => { throw new Error('shown'); };
    await expect(handleReview(await fetch(base), { headers, show })).rejects.toThrow(message);
  });

  it('stops waiting when asked to', async () => {
    answers.push(review(), [200, {}, { status: 'pending', case_id: 'review_1' }]);
    await expect(handleReview(await fetch(base), { headers, show() {}, signal: AbortSignal.timeout(300) })).rejects.toThrow(/timeout/i);
  });
});
