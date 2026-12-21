import { describe, it, expect } from 'vitest'

import { generateToken, hashToken, verifyToken } from '../index.js'

describe('Token Utilities', () => {
  describe('generateToken', () => {
    it('returns a base64url string', () => {
      const token = generateToken()
      expect(token).toMatch(/^[A-Za-z0-9_-]+$/)
    })

    it('generates 256-bit tokens (43 chars base64url)', () => {
      const token = generateToken()
      expect(token.length).toBe(43)
    })

    it('generates unique tokens', () => {
      const tokens = new Set(Array.from({ length: 100 }, () => generateToken()))
      expect(tokens.size).toBe(100)
    })
  })

  describe('hashToken', () => {
    it('returns a 32-byte Buffer (SHA-256)', () => {
      const hash = hashToken('test-token')
      expect(hash).toBeInstanceOf(Buffer)
      expect(hash.length).toBe(32)
    })

    it('is deterministic', () => {
      const a = hashToken('same-token')
      const b = hashToken('same-token')
      expect(a.equals(b)).toBe(true)
    })

    it('produces different hashes for different tokens', () => {
      const a = hashToken('token-a')
      const b = hashToken('token-b')
      expect(a.equals(b)).toBe(false)
    })
  })

  describe('verifyToken', () => {
    it('returns true for matching token', () => {
      const token = generateToken()
      const hash = hashToken(token)
      expect(verifyToken(token, hash)).toBe(true)
    })

    it('returns false for wrong token', () => {
      const hash = hashToken(generateToken())
      expect(verifyToken('wrong-token', hash)).toBe(false)
    })

    it('returns false for truncated hash', () => {
      const token = generateToken()
      const hash = hashToken(token)
      expect(verifyToken(token, hash.subarray(0, 16))).toBe(false)
    })
  })
})
