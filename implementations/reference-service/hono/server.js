/** HITL v0.9 local demo on Hono. The protocol itself lives in @hitl-protocol/core. */
import { serve } from '@hono/node-server'
import { createDemo } from 'hitl-reference-demo'
import { Hono } from 'hono'

const port = Number(process.env.PORT ?? 3457)
export const demo = createDemo('HITL reference service (Hono)', port)
export const app = new Hono().all('*', (context) => demo.fetch(context.req.raw))

if (import.meta.main) serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, demo.announce)
