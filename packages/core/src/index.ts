/** @hitl-protocol/core: tokens, state machine, decision rules and a framework-neutral review service. */

export type { ReviewCase, ReviewType, ReviewStatus, DefaultAction } from './types.js'
export { createReviewService, acceptedResponse } from './service.js'
export type { ReviewService, ReviewServiceOptions, NewReview } from './service.js'
export { generateToken, hashToken, verifyToken } from './tokens.js'
export { VALID_TRANSITIONS, TERMINAL_STATES, canTransition, transition } from './state-machine.js'
export { ReviewError, parseSubmission, completeCase, requireAnswerable, requireOpen, expireCase, isTerminal, pollCase, serializeReviewData } from './review.js'
export type { ValidatedSubmission } from './review.js'
export { REVIEW_TYPES, INLINE_ACTIONS } from './constants.js'
