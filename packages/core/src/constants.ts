import type { ReviewType } from '@hitl-protocol/schemas/v0.9'

export const REVIEW_TYPES = ['approval', 'selection', 'input', 'confirmation', 'escalation'] as const satisfies readonly ReviewType[]

/** Actions simple enough for a chat button. Everything else needs the review page. */
export const INLINE_ACTIONS: Readonly<Record<ReviewType, readonly string[]>> = {
  confirmation: ['confirm', 'cancel'],
  escalation: ['retry', 'skip', 'abort'],
  approval: ['approve', 'reject'],
  selection: [],
  input: [],
}
