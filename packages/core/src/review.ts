/** Decision rules shared by every caller. They do not authenticate a person. */
import { validateFormField, validateSubmitRequest } from '@hitl-protocol/schemas/v0.9'
import addFormats from 'ajv-formats'
import type { FormField, ReviewResult, SubmissionContext, SubmitRequest } from '@hitl-protocol/schemas/v0.9'
import type { ReviewCase } from './types.js'
import { TERMINAL_STATES, transition } from './state-machine.js'

export class ReviewError extends Error {
  constructor(public readonly code: string, public readonly status: number, message: string, public readonly headers: Record<string, string> = {}) {
    super(message)
  }
}

export interface ValidatedSubmission {
  result: ReviewResult
  submission_context: SubmissionContext
}

const ACTIONS = {
  approval: ['approve', 'edit', 'reject'],
  selection: ['select'],
  input: ['submit'],
  confirmation: ['confirm', 'cancel'],
  escalation: ['retry', 'skip', 'abort'],
} as const

const INPUT_FORMATS = new Map([['email', addFormats.get('email')], ['url', addFormats.get('uri')]])

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Browser requests have no inline channel claims; inline requests use the canonical v0.9 schema. */
export function parseSubmission(body: unknown, rc: ReviewCase, mode: 'browser_submit' | 'inline_submit'): ValidatedSubmission {
  if (!isObject(body) || typeof body.action !== 'string' || (body.data !== undefined && !isObject(body.data))) {
    throw new ReviewError('invalid_submission', 400, 'Expected an action string and an optional data object.')
  }
  let submissionContext: SubmissionContext = { mode: 'browser_submit' }
  if (mode === 'inline_submit') {
    if (!validateSubmitRequest(body)) throw new ReviewError('invalid_submission', 400, 'Invalid inline submission.')
    const inline = body as unknown as SubmitRequest
    // This service has no proof provider; never silently ignore required proof material.
    if (inline.verification_evidence?.length) throw new ReviewError('unsupported_verification', 400, 'This service does not verify external evidence.')
    if (!rc.inline_actions.includes(body.action)) throw new ReviewError('action_not_inline', 403, 'Use the original HITL review URL for this action.')
    submissionContext = { mode, submitted_via: inline.submitted_via, submitted_by: inline.submitted_by }
  } else if (Object.keys(body).some((key) => key !== 'action' && key !== 'data')) {
    throw new ReviewError('invalid_submission', 400, 'Browser submissions contain only action and data.')
  }
  if (!(ACTIONS[rc.type] as readonly string[]).includes(body.action)) {
    throw new ReviewError('invalid_action', 400, 'Unknown action for this review type.')
  }
  const data = isObject(body.data) ? body.data : {}
  if (rc.type === 'selection') {
    const items = Array.isArray(rc.context.items) ? rc.context.items : []
    const ids = new Set(items.filter(isObject).map((item) => item.id))
    if (!Array.isArray(data.selected) || data.selected.length === 0 || new Set(data.selected).size !== data.selected.length || data.selected.some((id) => typeof id !== 'string' || !ids.has(id))) {
      throw new ReviewError('invalid_selection', 400, 'Select one or more distinct available items.')
    }
  }
  if (rc.type === 'input') validateInput(data, rc.context.form)
  return { result: { action: body.action, data }, submission_context: submissionContext }
}

/** Fails when a review is created whose form or list nobody could answer. */
export function requireAnswerable({ type, context }: Pick<ReviewCase, 'type' | 'context'>): void {
  if (type === 'input') formFields(context.form)
  const { items } = context
  if (type === 'selection' && !(Array.isArray(items) && items.length > 0 && items.every((item) => isObject(item) && typeof item.id === 'string'))) {
    throw new TypeError('Invalid review: a selection needs context.items, each with a text as id.')
  }
}

/** The fields of a form across all steps. */
function formFields(form: unknown): FormField[] {
  const steps: unknown[] = isObject(form) && Array.isArray(form.steps) ? form.steps : [form]
  return steps.flatMap((step) => {
    if (!isObject(step) || !Array.isArray(step.fields)) throw new TypeError('Invalid review: an input needs context.form with fields or steps.')
    return step.fields.map((field: unknown) => {
      if (!validateFormField(field)) throw new TypeError(`Invalid form field: ${validateFormField.errors?.[0]?.message}`)
      if (field.validation?.pattern) new RegExp(field.validation.pattern) // throws if it is not a regular expression
      return field
    })
  })
}

function validateInput(data: Record<string, unknown>, form: unknown): void {
  const invalid = (message: string) => new ReviewError('invalid_input', 400, message)
  const fields = formFields(form)
  if (Object.keys(data).some((key) => !fields.some((field) => field.key === key))) throw invalid('Unknown form field.')
  for (const field of fields) {
    const value = data[field.key]
    if (!isVisible(field, data)) {
      if (value !== undefined) throw invalid('Hidden form fields must be omitted.')
    } else if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
      if (field.required) throw invalid(`Required field: ${field.key}.`)
    } else {
      const problem = problemWith(field, value)
      if (problem) throw invalid(`${problem}: ${field.key}.`)
    }
  }
}

function isVisible({ conditional }: FormField, data: Record<string, unknown>): boolean {
  if (!conditional) return true
  const { operator, value: expected } = conditional
  const value = data[conditional.field]
  switch (operator) {
    case 'eq': return value === expected
    case 'neq': return value !== expected
    case 'in': return Array.isArray(expected) && expected.includes(value)
    case 'gt': return Number(value) > Number(expected)
    case 'lt': return Number(value) < Number(expected)
  }
}

function problemWith({ type, options = [], validation: rules = {} }: FormField, value: unknown): string | undefined {
  const isOffered = (item: unknown) => options.some((option) => option.value === item)
  switch (type) {
    case 'number':
    case 'range':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'Invalid field type'
      return value < (rules.min ?? -Infinity) || value > (rules.max ?? Infinity) ? 'Value out of range' : undefined
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'Invalid field type'
    case 'select':
      return isOffered(value) ? undefined : 'Invalid choice'
    case 'multiselect':
      return Array.isArray(value) && value.every(isOffered) && new Set(value).size === value.length ? undefined : 'Invalid choice'
  }
  if (typeof value !== 'string') return 'Invalid field type'
  if (type === 'date' && !isDate(value)) return 'Invalid date'
  const format = INPUT_FORMATS.get(type)
  if (format instanceof RegExp ? !format.test(value) : typeof format === 'function' && !format(value)) return `Invalid ${type}`
  const { minLength = 0, maxLength = Infinity, pattern } = rules
  return value.length < minLength || value.length > maxLength || (pattern && !new RegExp(pattern).test(value)) ? 'Invalid value' : undefined
}

function isDate(value: string): boolean {
  const date = new Date(value)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export const isTerminal = (rc: ReviewCase): boolean => TERMINAL_STATES.includes(rc.status)

/** Applies the deadline. Call before every read or write of a case. */
export function expireCase(rc: ReviewCase, onTransition?: (rc: ReviewCase) => void, now = Date.now()): boolean {
  if (isTerminal(rc)) return false
  const deadline = Date.parse(rc.expires_at)
  if (!Number.isFinite(deadline)) throw new ReviewError('invalid_case', 500, 'Invalid review deadline.')
  if (now < deadline) return false
  transition(rc, 'expired', onTransition)
  return true
}

/** A closed case answers 410 or 409, whatever a late decision contains. */
export function requireOpen(rc: ReviewCase, onTransition?: (rc: ReviewCase) => void, now = Date.now()): void {
  expireCase(rc, onTransition, now)
  if (rc.status === 'expired') throw new ReviewError('case_expired', 410, 'This review case has expired.')
  if (isTerminal(rc)) throw new ReviewError('duplicate_submission', 409, 'This review case is no longer accepting responses.')
}

/** No await between final state/deadline check and mutation: atomic within the local process. */
export function completeCase(rc: ReviewCase, submission: ValidatedSubmission, onTransition?: (rc: ReviewCase) => void, now = Date.now()): void {
  const decision = structuredClone(submission)
  requireOpen(rc, onTransition, now)
  // transition cannot fail after the final check; observers run only after all decision fields are set.
  rc.result = decision.result
  rc.submission_context = decision.submission_context
  transition(rc, 'completed', onTransition)
}

export function pollCase(rc: ReviewCase): Record<string, unknown> {
  const response: Record<string, unknown> = { case_id: rc.case_id, status: rc.status, created_at: rc.created_at, expires_at: rc.expires_at }
  for (const key of ['opened_at', 'completed_at', 'expired_at', 'cancelled_at'] as const) if (rc[key]) response[key] = rc[key]
  if (rc.status === 'completed' && rc.result) {
    response.result = rc.result
    if (rc.submission_context) response.submission_context = rc.submission_context
    if (rc.responded_by) response.responded_by = rc.responded_by
  }
  if (rc.status === 'expired') response.default_action = rc.default_action
  if (rc.status === 'cancelled' && rc.cancel_reason) response.reason = rc.cancel_reason
  return response
}

/** HTML script-data contexts require escaping '<', even for type=application/json. */
export function serializeReviewData(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}
