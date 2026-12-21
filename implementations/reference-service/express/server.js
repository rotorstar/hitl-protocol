/** HITL v0.9 local demo on Express. The protocol itself lives in @hitl-protocol/core. */
import { getRequestListener } from '@hono/node-server'
import express from 'express'
import { createDemo } from 'hitl-reference-demo'

const port = Number(process.env.PORT ?? 3456)
export const demo = createDemo('HITL reference service (Express)', port)
export const app = express().disable('x-powered-by').use(getRequestListener(demo.fetch))

if (import.meta.main) app.listen(port, '127.0.0.1', demo.announce)
