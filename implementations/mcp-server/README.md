# MCP demo: a tool that asks a person

One Node.js process runs an MCP server on stdio and a HITL review service on `localhost`. The tool `send_emails` needs a confirmation, so it asks the MCP client to open the review page. The decision comes back as the result of the same tool call.

```mermaid
sequenceDiagram
    actor H as Human
    participant C as MCP client
    participant M as MCP demo
    C->>M: tools/call send_emails
    M-->>C: input_required: open review_url, requestState
    C->>H: Ask before opening the link
    H->>M: Open review page, decide
    C->>M: tools/call again with inputResponses and requestState
    M-->>C: Tool result with the structured decision
```

## Run it

```bash
pnpm install
pnpm --filter @hitl-protocol/schemas --filter @hitl-protocol/core run build
claude mcp add hitl-demo -- node /absolute/path/to/implementations/mcp-server/server.js
```

Then ask your agent: "Send my 3 application emails with the hitl-demo tool."

| MCP client | What happens |
|---|---|
| MCP 2026-07-28 with URL elicitation | The tool returns `input_required`. The client opens the page and repeats the call. |
| MCP 2025-11-25 with URL elicitation | The SDK sends `elicitation/create` for the same handler. |
| No URL elicitation | The tool returns the HITL object with the link. The agent passes the link on and reads the result with `poll_review`. |

If the person needs longer than one tool call allows, the tool returns the open case and the agent continues with `poll_review`. Set `WAIT_SECONDS` (default 45) to match your client, and `PORT` (default 3789) for the review page.

## What to know

- Agreeing to open the link is not the decision. The tool waits for the decision on the review page.
- `requestState` is signed, expires after 15 minutes and contains the case ID only. Arguments that change between the two calls have no effect on what the person confirmed.
- The chat receives the review link, but no submit token.
- This is a local demo. It records the decision and never sends an email. Cases are lost on restart, and the review link does not prove who opened it.

The mapping between both protocols is described in the [MCP binding](../../docs/mcp-elicitation-binding.md). The tests are in [`tests/node/mcp-review.test.js`](../../tests/node/mcp-review.test.js).
