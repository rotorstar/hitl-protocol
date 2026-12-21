/** Every published example is a valid v0.9 message. The accept and reject rules are in tests/fixtures/contracts.json. */
import { readFileSync, readdirSync } from 'node:fs';
import { validateDiscoveryResponse, validateFormField, validateHitlObject, validatePollResponse, validateSubmitRequest } from '@hitl-protocol/schemas/v0.9';
import { describe, expect, it } from 'vitest';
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

  it('JSON blocks of the specification', () => {
    const blocks = [...read('spec/v0.9/hitl-protocol.md').matchAll(/```json\n([\s\S]*?)```/g)]
      .filter(([, block]) => !block.includes('"..."')) // shortened
      .flatMap(([, block]) => { try { return [JSON.parse(block)]; } catch { return []; } }); // with an HTTP line or alternatives
    expect(blocks.reduce((sum, block) => sum + check(block), 0)).toBeGreaterThan(8);
    for (const field of blocks.filter((block) => block.key && block.type)) expect(validateFormField(field), JSON.stringify(field)).toBe(true);
  });
});
