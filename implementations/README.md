# Implementations

## Services in this repository

| Service | Language | What it shows |
|---|---|---|
| [Reference service](reference-service/README.md) | Express, Hono, Next.js, FastAPI | All five review types with polling, events and buttons. Runs on your computer with example data. |
| [MCP server](mcp-server/README.md) | Node.js | The same reviews, delivered through an MCP client |
| [Agent Access reference](agent-access/README.md) | TypeScript, PostgreSQL | A protected booking: verified agent, limited rights, review by the owner, explicit execution |

All of them speak HITL v0.9. The reference service and the MCP server keep their cases in memory and do not know who opens a review link. The Agent Access reference stores everything in a database and lets the owner sign in.

## Packages

| Package | Content |
|---|---|
| [`@hitl-protocol/core`](../packages/core/README.md) | The review service behind all Node.js demos |
| [`@hitl-protocol/schemas`](../packages/schemas/README.md) | JSON Schemas, TypeScript types and validators for v0.9 and v0.8 |
| [`@hitl-protocol/agent-access`](https://github.com/rotorstar/hitl-protocol/tree/main/packages/agent-access) | Contracts and checks of the Agent Access profile, only for this repository |

## Projects that use HITL Protocol

| Project | Role | Version | Types |
|---|---|---|---|
| [Etienne](https://github.com/bullorosso/etienne) | Agent | 0.8 | Approval, selection, input, confirmation |

## Add yours

[Open an issue](https://github.com/rotorstar/hitl-protocol/issues/new?template=implementation-report.md) or send a pull request for this page. Please name the language, the role (service, agent or library), the protocol version, the supported types and how you tested it.

Before that, check your implementation with the [schemas](../schemas/README.md) and the [tests](../tests/README.md#test-your-own-service).
