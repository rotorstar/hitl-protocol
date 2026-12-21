/** HITL v0.9 local demo on the Next.js App Router. The protocol itself lives in @hitl-protocol/core. */
import { createDemo } from 'hitl-reference-demo'

let demo: ReturnType<typeof createDemo> | undefined

function handle(request: Request): Promise<Response> {
  if (!demo) {
    demo = createDemo('HITL reference service (Next.js)', 3459)
    demo.announce()
  }
  return demo.fetch(request)
}

export { handle as GET, handle as POST }
