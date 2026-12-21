<p align="center">
  <img src="assets/logo-mark.svg" alt="" width="96" height="96">
</p>
<h1 align="center">HITL Protocol</h1>
<p align="center"><strong>The open standard for human decisions in agent workflows</strong></p>
<p align="center">
  <a href="https://rotorstar.github.io/hitl-protocol/">Website</a> |
  <a href="docs/quick-start.md">Quick start</a> |
  <a href="spec/v0.9/hitl-protocol.md">Specification v0.9 (draft)</a> |
  <a href="https://rotorstar.github.io/hitl-protocol/playground/index.html">Playground</a>
</p>

AI agents search, book and apply on behalf of people. Some decisions should stay with the person: which job, whether to send, what to do after an error. HITL Protocol ("human in the loop") lets a service ask the person behind any agent, with plain HTTP and no SDK.

1. The service answers **HTTP 202** with a question and a link to its own review page.
2. The agent passes the link on. For simple decisions it can show buttons in the chat.
3. The person decides.
4. The agent reads the structured result and continues.

```mermaid
sequenceDiagram
    actor P as Person
    participant A as Agent
    participant S as Service
    P->>A: "Find me a job in Berlin"
    A->>S: POST /api/applications
    S-->>A: 202 with a hitl object
    A->>P: "Which jobs should I apply for?" and the link
    P->>S: Opens the review page and selects two jobs
    A->>S: GET poll_url
    S-->>A: completed, with the two jobs
    A->>P: "Your selection is saved."
```

<p align="center">
  <a href="https://rotorstar.github.io/hitl-protocol/assets/hitl-protocol-flow.html#story=jobs&amp;flow=browser&amp;step=6">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/hitl-flow-v0.9-preview-dark.png">
      <img src="assets/hitl-flow-v0.9-preview.png" alt="Animated example: a person selects jobs on the review page of a job platform while the assistant waits" width="1000">
    </picture>
  </a>
  <br>
  <a href="https://rotorstar.github.io/hitl-protocol/assets/hitl-protocol-flow.html">Watch three example stories</a>
</p>

## What the service sends

```json
{
  "status": "human_input_required",
  "message": "3 matching jobs found. Please select which ones to apply for.",
  "hitl": {
    "spec_version": "0.9",
    "case_id": "review_abc123",
    "review_url": "https://jobs.example/review/review_abc123?token=K7xR2mN4pQ8sT1vW3xY5zA9bCdEfGhIjKlMnOpQrStU",
    "poll_url": "https://jobs.example/api/reviews/review_abc123/status",
    "type": "selection",
    "prompt": "Select which jobs to apply for",
    "timeout": "24h",
    "default_action": "skip",
    "created_at": "2026-12-21T10:00:00Z",
    "expires_at": "2026-12-22T10:00:00Z"
  }
}
```

There are five types of review. Each one has fixed actions, so an agent always knows what an answer means.

| Type | Actions | Use it to |
|---|---|---|
| `approval` | `approve`, `edit`, `reject` | release a document, a plan or a deployment |
| `selection` | `select` | choose from options |
| `input` | `submit` | collect data in a form, also in several steps |
| `confirmation` | `confirm`, `cancel` | stop before something that cannot be undone |
| `escalation` | `retry`, `skip`, `abort` | decide what happens after an error |

Agents get the answer by polling. Services can add server-sent events, signed callbacks and buttons for Telegram, Slack, Discord, WhatsApp and Teams.

A completed review records a decision. It does not execute anything and gives the agent no new rights: the service checks authorization again before it acts.

## Start here

| You want to | Read |
|---|---|
| see it running | [Quick start](docs/quick-start.md) |
| add reviews to your service | [Guide for services](skills/references/service-integration.md) |
| handle reviews in your agent | [Guide for agents](skills/references/agent-integration.md) and [checklist](agents/checklist.md) |
| teach the protocol to an agent | [`SKILL.md`](SKILL.md), also [on ClawHub](https://clawhub.ai/rotorstar/skills/hitl-protocol) |
| understand the design | [Architecture and flows](docs/architecture.md) |
| look up a rule | [Specification](spec/v0.9/hitl-protocol.md), [OpenAPI](schemas/openapi.yaml), [JSON Schemas](schemas/README.md) |
| see complete messages | [16 examples](examples/README.md) |
| deliver reviews over MCP | [MCP binding](docs/mcp-elicitation-binding.md) and [demo](implementations/mcp-server/README.md) |

<p align="center">
  <a href="https://rotorstar.github.io/hitl-protocol/playground/index.html">
    <img src="assets/hitl-playground-v0.9-preview.png" alt="Playground with the messages and the review page of an example next to each other" width="1000">
  </a>
  <br>
  <a href="https://rotorstar.github.io/hitl-protocol/playground/index.html">Try every type in the playground</a>
</p>

## Don't agents already have approvals?

Yes, for their own actions: OpenClaw, Hermes Agent, LangGraph and the OpenAI Agents SDK can all stop before a tool call. HITL Protocol answers another question: how does a service that the agent calls get a decision from the person?

| | Approval in an agent framework | HITL Protocol |
|---|---|---|
| Who asks | The agent, about its own tool call | The service, about its own domain |
| Answer | Yes or no | Five types with structured, checked results |
| Where the person decides | In the chat | On the page of the service, or with buttons |
| Works with | One framework | Any agent that speaks HTTP |
| Where the state lives | In the agent | In the service |

Use both. The [feature matrix](docs/feature-matrix.md) compares more mechanisms, among them MCP elicitation, A2A, AP2 and CHEQ.

For high-risk AI systems, the EU AI Act requires [human oversight (Article 14)](https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-14), [from 2 December 2027 for Annex III and 2 August 2028 for Annex I](https://digital-strategy.ec.europa.eu/en/news/ai-omnibus-enters-force). A review case documents what was decided and when. Who decided is documented only if your service lets the person sign in.

## Optional profiles

The core stays small. Profiles add to it without changing it:

- [Agent Access](profiles/agent-access/v0.1/README.md) (draft) connects a verified agent, limited rights, an unchangeable operation, the review by its owner and the execution. The [reference service](implementations/agent-access/README.md) uses OAuth with DPoP and PostgreSQL. It does not implement AAuth, see the [assessment](docs/aauth-readiness.md).
- [Surface Interop](profiles/surface-interop/v0.1/README.md) (draft) describes review pages that a client can render itself.

## What is in this repository

| Folder | Content |
|---|---|
| [`spec`](spec/v0.9/hitl-protocol.md) | The specification and its earlier versions |
| [`schemas`](schemas/README.md) | JSON Schemas and OpenAPI document |
| [`packages`](packages/core/README.md) | Review service, types and validators in TypeScript |
| [`implementations`](implementations/README.md) | Runnable services for Express, Hono, Next.js, FastAPI and MCP |
| [`templates`](templates/README.md) | One review page for all types |
| [`examples`](examples/README.md) | Complete message flows |
| [`tests`](tests/README.md) | Tests for all of this, also usable for your own service |

## Status

HITL Protocol is a draft. Before version 1.0, a new minor version may change rules, so agents check `spec_version`. The [changelog](CHANGELOG.md) lists every change.

| Version | Date |
|---|---|
| [0.9](spec/v0.9/hitl-protocol.md) | 2026-10-06 |
| [0.8](spec/v0.8/hitl-protocol.md) | 2026-03-26 |
| [0.7](spec/v0.7/hitl-protocol.md) | 2026-02-24 |
| [0.6](spec/v0.6/hitl-protocol.md) | 2026-02-23 |
| [0.5](spec/v0.5/hitl-protocol.md) | 2026-02-22 |

## Who uses it

| Project | Role | Version | Types |
|---|---|---|---|
| [Etienne](https://github.com/bullorosso/etienne), integration layer for Claude Agent SDK, OpenCode and Codex | Agent | 0.8 | Approval, selection, input, confirmation |

Do you use HITL Protocol? [Tell us](https://github.com/rotorstar/hitl-protocol/issues/new?template=implementation-report.md) and we add your project.

## Contributing

Questions, unclear rules and implementations in other languages are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how. Please report security problems as described in [SECURITY.md](SECURITY.md).

Code and specification are licensed under the [Apache License 2.0](LICENSE). The fonts Inter and JetBrains Mono keep their [SIL Open Font License](assets/fonts/README.md). Copyright 2026 Torsten Heissler.
