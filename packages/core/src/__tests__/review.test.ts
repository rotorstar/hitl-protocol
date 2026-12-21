import { describe, it, expect, afterEach, vi } from 'vitest'
import { validatePollResponse } from '@hitl-protocol/schemas/v0.8'
import { completeCase, expireCase, parseSubmission, pollCase, serializeReviewData, hashToken, ReviewError } from '../index.js'
import type { ReviewCase } from '../index.js'

function makeCase(): ReviewCase {
  return { case_id: 'case_1', type: 'confirmation', status: 'pending', owner: 'agent-a', prompt: 'Confirm?', token_hash: hashToken('review'), submit_token_hash: hashToken('submit'), inline_actions: ['confirm', 'cancel'], context: {}, created_at: '2026-10-06T00:00:00Z', expires_at: '2026-10-07T00:00:00Z', default_action: 'abort', version: 1, etag: '"v1-pending"', result: null, responded_by: null }
}

describe('Atomic local completion and request-time expiry', () => {
  afterEach(() => vi.useRealTimers())
  it('completes an unopened inline case and records claims as audit metadata only', () => {
    vi.useFakeTimers(); vi.setSystemTime('2026-10-06T01:00:00Z')
    const rc = makeCase()
    const submission = parseSubmission({ action: 'confirm', submitted_via: 'x-cli', submitted_by: { platform: 'x-cli', platform_user_id: 'claimed-user' } }, rc, 'inline_submit')
    const emitted: unknown[] = []
    completeCase(rc, submission, (record) => emitted.push(structuredClone(pollCase(record))))
    expect(rc.status).toBe('completed')
    expect(rc.responded_by).toBeNull()
    expect(rc.submission_context?.submitted_by?.platform_user_id).toBe('claimed-user')
    expect(validatePollResponse(pollCase(rc))).toBe(true)
    expect(emitted).toEqual([pollCase(rc)])
  })
  it('losing completion cannot change the winning decision, version or etag', () => {
    vi.useFakeTimers(); vi.setSystemTime('2026-10-06T01:00:00Z')
    const rc = makeCase()
    const confirm = parseSubmission({ action: 'confirm' }, rc, 'browser_submit')
    const cancel = parseSubmission({ action: 'cancel' }, rc, 'browser_submit')
    completeCase(rc, confirm)
    const winner = structuredClone(rc)
    expect(() => completeCase(rc, cancel)).toThrow('no longer accepting')
    expect(structuredClone(rc)).toEqual(winner)
  })
  it('checks the deadline again after parsing, at the exact boundary, without a timer', () => {
    vi.useFakeTimers(); vi.setSystemTime('2026-10-06T23:59:59Z')
    const rc = makeCase()
    const submission = parseSubmission({ action: 'confirm' }, rc, 'browser_submit')
    vi.setSystemTime(rc.expires_at)
    expect(() => completeCase(rc, submission)).toThrow('expired')
    expect(rc.result).toBeNull()
    expect(rc.status).toBe('expired')
    expect(validatePollResponse(pollCase(rc))).toBe(true)
  })
  it('never expires an existing terminal decision', () => {
    vi.useFakeTimers(); vi.setSystemTime('2026-10-06T01:00:00Z')
    const rc = makeCase(); completeCase(rc, parseSubmission({ action: 'confirm' }, rc, 'browser_submit'))
    const winner = structuredClone(rc)
    expect(expireCase(rc, undefined, Date.parse('2026-10-08T00:00:00Z'))).toBe(false)
    expect(structuredClone(rc)).toEqual(winner)
  })
  it.each([null, [], { action: 1 }, { action: 'confirm', data: 'bad' }, { action: 'unknown' }, { action: 'confirm', submitted_by: { name: 'forged' } }].map((body) => [body]))('rejects malformed browser requests without mutation: %j', (body) => {
    const rc = makeCase(); const before = structuredClone(rc)
    expect(() => parseSubmission(body, rc, 'browser_submit')).toThrow()
    expect(structuredClone(rc)).toEqual(before)
  })
  it('requires canonical channel metadata for inline requests and rejects unavailable inline actions', () => {
    const rc = makeCase()
    expect(() => parseSubmission({ action: 'confirm' }, rc, 'inline_submit')).toThrow('Invalid inline')
    rc.inline_actions = []
    expect(() => parseSubmission({ action: 'confirm', submitted_via: 'x-cli', submitted_by: { platform: 'x-cli', platform_user_id: 'u' } }, rc, 'inline_submit')).toThrow('original HITL')
  })
  it('rejects selections that the producer did not offer', () => {
    const rc = makeCase(); rc.type = 'selection'; rc.context = { items: [{ id: 'valid' }] }
    expect(() => parseSubmission({ action: 'select', data: { selected: ['missing'] } }, rc, 'browser_submit')).toThrow('available')
    expect(() => parseSubmission({ action: 'select', data: { selected: ['valid', 'valid'] } }, rc, 'browser_submit')).toThrow('distinct')
  })
  it('validates required and constrained input fields on the server', () => {
    const rc = makeCase(); rc.type = 'input'; rc.context = { form: { fields: [{ key: 'salary', label: 'Salary', type: 'number', required: true, validation: { min: 1, max: 5 } }] } }
    for (const data of [{}, { salary: '3' }, { salary: 10 }, { salary: 3, unknown: true }]) expect(() => parseSubmission({ action: 'submit', data }, rc, 'browser_submit')).toThrow()
    expect(parseSubmission({ action: 'submit', data: { salary: 3 } }, rc, 'browser_submit').result.data).toEqual({ salary: 3 })
  })
  it('preserves hostile text without an HTML script-data breakout', () => {
    const data = { prompt: '</script><script>alert(1)</script>' }
    const encoded = serializeReviewData(data)
    expect(encoded).not.toContain('<')
    expect(JSON.parse(encoded)).toEqual(data)
  })
  it.each([['email', 'not-email', 'user@example.com'], ['url', 'not-url', 'https://example.com/path'], ['date', '2026-02-30', '2026-02-28']])('validates %s input formats on the server', (type, invalid, valid) => {
    const rc = makeCase(); rc.type = 'input'; rc.context = { form: { fields: [{ key: 'value', label: 'Value', type, required: true }] } }
    expect(() => parseSubmission({ action: 'submit', data: { value: invalid } }, rc, 'browser_submit')).toThrow()
    expect(parseSubmission({ action: 'submit', data: { value: valid } }, rc, 'browser_submit').result.data).toEqual({ value: valid })
  })
  it.each([
    [{ type: 'text', validation: { minLength: 2, maxLength: 3, pattern: '^a' } }, ['a', 'abcd', 'ba', 5], 'ab'],
    [{ type: 'range', validation: { min: 1, max: 5 } }, [0, 6, '3', null], 5],
    [{ type: 'boolean' }, ['true', 1], false],
    [{ type: 'select', options: [{ value: 'a', label: 'A' }] }, ['b', ['a']], 'a'],
    [{ type: 'multiselect', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }, ['a', ['c'], ['a', 'a']], ['a', 'b']],
  ])('checks the value of a field: %o', (field, invalid, valid) => {
    const rc = makeCase(); rc.type = 'input'; rc.context = { form: { fields: [{ key: 'value', label: 'Value', ...field }] } }
    const parse = (value: unknown) => parseSubmission({ action: 'submit', data: { value } }, rc, 'browser_submit')
    for (const value of invalid) expect(() => parse(value), JSON.stringify(value)).toThrow(ReviewError)
    expect(parse(valid).result.data).toEqual({ value: valid })
  })
  it.each([['eq', 'b'], ['neq', 'a'], ['in', ['b', 'c']]])('accepts a conditional field only while it is visible: %s', (operator, value) => {
    const rc = makeCase(); rc.type = 'input'
    rc.context = { form: { steps: [{ title: '1', fields: [{ key: 'kind', label: 'Kind', type: 'text' }] }, { title: '2', fields: [{ key: 'more', label: 'More', type: 'text', required: true, conditional: { field: 'kind', operator, value } }] }] } }
    const parse = (data: object) => parseSubmission({ action: 'submit', data }, rc, 'browser_submit')
    expect(parse({ kind: 'a' }).result.data).toEqual({ kind: 'a' })
    expect(parse({ kind: 'b', more: 'x' }).result.data).toEqual({ kind: 'b', more: 'x' })
    expect(() => parse({ kind: 'a', more: 'x' })).toThrow('Hidden')
    expect(() => parse({ kind: 'b' })).toThrow('Required')
  })
})
