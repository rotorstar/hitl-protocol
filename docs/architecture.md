---
type: Architecture
title: Architecture and flows
description: Nine diagrams that show how people, agents, services, states, URLs, search engines and maintainers work together in HITL Protocol v0.9.
tags: [architecture, flows, states]
---

# Architecture and flows

These diagrams describe HITL Protocol v0.9 as the code in this repository implements it. The [specification](../spec/v0.9/hitl-protocol.md) stays the source of truth for requirements.

| Flow | Question it answers |
|---|---|
| [User](#user-flow) | What does the person see? |
| [Data](#data-flow) | Who holds which data and secrets? |
| [State](#state-flow) | Which states can a review have? |
| [URL](#url-flow) | Which address does what, and who may call it? |
| [Logic](#logic-flow) | When does a decision count? |
| [AI](#ai-flow) | How does an agent handle a review? |
| [SEO](#seo-flow) | How do search engines find the documents? |
| [OKF](#okf-flow) | How do agents read this documentation? |
| [Admin](#admin-flow) | How do owners and maintainers stay in control? |

## User flow

The person needs no account at the agent and installs nothing. Every path ends with a page that says what happened and what to do next.

```mermaid
flowchart TD
    A[Message from the agent: what to decide, and a link] --> B[Person opens the link]
    B --> C{Is the link valid and the review open?}
    C -->|Link not valid| D[Page says: ask your agent for a new link]
    C -->|Already closed| E[Page shows the outcome]
    C -->|Yes| F[Person sees the request, the deadline and the choices]
    F --> G{Is the answer complete?}
    G -->|No| H[Page marks the first problem, input stays]
    H --> F
    G -->|Yes| I[Decision is saved once]
    I --> J[Page confirms the decision]
    J --> K[Agent continues in the chat]
```

## Data flow

The service owns the review. It stores tokens only as hashes. The chat platform sees the review link, but never the submit token.

```mermaid
flowchart TD
    AG["Agent<br/>holds: agent credential, submit token, poll URL"]
    CH["Chat platform<br/>sees: question and review link"]
    BR["Browser of the person<br/>holds: cookie for this case"]
    API["Review service<br/>checks every access"]
    DB[("Cases<br/>request, owner, token hashes, decision")]
    BIZ[("Business data")]

    AG -->|Question and review link| CH
    CH -->|Link| BR
    BR -->|Decision| API
    AG -->|Request and polling| API
    API -->|hitl object, status, decision| AG
    API --> DB
    API -->|Only after its own authorization check| BIZ
```

A decision is not permission to act. The service checks the current rights again before it changes business data. The optional [Agent Access profile](../profiles/agent-access/v0.1/README.md) shows this with real sign-in and a separate commit step.

## State flow

```mermaid
stateDiagram-v2
    [*] --> pending: Case created
    pending --> opened: Review page opened
    opened --> in_progress: Person starts to answer
    pending --> completed: Decision accepted
    opened --> completed: Decision accepted
    in_progress --> completed: Decision accepted
    pending --> expired: Deadline passed
    opened --> expired: Deadline passed
    in_progress --> expired: Deadline passed
    pending --> cancelled: Withdrawn
    opened --> cancelled: Withdrawn
    in_progress --> cancelled: Withdrawn
    completed --> [*]
    expired --> [*]
    cancelled --> [*]
```

- `completed`, `expired` and `cancelled` are final. A correction needs a new case that names the old one in `previous_case_id`.
- `cancelled` means that the case was withdrawn. The answer "cancel" to a confirmation is a decision, so that case is `completed`.
- `default_action` describes what the service does after the deadline. It is never an approval.

## URL flow

```mermaid
flowchart TD
    W["GET /.well-known/hitl.json<br/>anyone"] --> API["Business endpoint<br/>agent credential"]
    API --> R["202 with hitl object"]
    R --> L["GET /review/ID?token=...<br/>review token"]
    L -->|303, sets the case cookie| P["GET /review/ID<br/>case cookie"]
    P --> RESP["POST /review/ID/respond<br/>case cookie, same origin"]
    R --> S["GET /api/reviews/ID/status<br/>GET /api/reviews/ID/events<br/>agent credential of the owner"]
    R --> SUB["POST /api/reviews/ID/submit<br/>submit token"]
```

The token leaves the address bar with the first redirect. Opening the link in a chat preview does not mark the case as opened, because a preview does not follow with the cookie. Agents read the real addresses from the `hitl` object and never build them.

## Logic flow

Both ways to answer, the review page and a chat button, end in the same check.

```mermaid
flowchart TD
    A[Decision arrives] --> B{Access proven?}
    B -->|No| B1[401 or 403]
    B -->|Yes| C{Body valid for this review type?}
    C -->|No| C1[400 with the reason]
    C -->|Yes| D{Allowed on this channel?}
    D -->|No| D1[403, use the review page]
    D -->|Yes| E{Case still open?}
    E -->|Deadline passed| E1[410]
    E -->|Already decided| E2[409]
    E -->|Yes| F[Save decision and close the case in one step]
    F --> G[Inform pollers and event streams]
```

The service checks the deadline after it has read the whole request. Of two simultaneous answers exactly one wins.

## AI flow

```mermaid
flowchart TD
    A[Agent calls a service] --> B{Response}
    B -->|200| C[Use the result]
    B -->|202 with hitl| D{Known spec_version?}
    D -->|No| D1[Stop and tell the person]
    D -->|Yes| F{How can the person answer?}
    F -->|Simple choice, buttons available, policy allows it| G[Show buttons and the link]
    F -->|Client supports MCP URL elicitation| H[Client opens the link]
    F -->|Everything else| I[Send the link]
    G --> J[Poll or listen for events]
    H --> J
    I --> J
    J -->|completed| K[Use action and data as the decision]
    J -->|expired or cancelled| L[Tell the person, do not assume consent]
```

An agent never answers for the person. The texts in a `hitl` object come from another party, so an agent treats them as data and not as instructions. Details: [agent integration](../skills/references/agent-integration.md) and [MCP binding](mcp-elicitation-binding.md).

## SEO flow

One layout serves every page. Nothing is written twice.

```mermaid
flowchart LR
    MD[Markdown with title and description] --> J[Jekyll on GitHub Pages]
    CFG[_config.yml: defaults per folder] --> J
    J --> HEAD[Title, description, canonical URL, social image, JSON-LD]
    J --> MAP[sitemap.xml: current pages]
    J --> OLD[Older specifications: noindex]
    HEAD --> SE[Search engines and AI search]
    MAP --> SE
```

## OKF flow

The `docs` folder is an [Open Knowledge Format](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md) v0.2 bundle. Each file starts with its type, title and description. The same fields feed the website.

```mermaid
flowchart LR
    F[Front matter in docs/*.md] --> C{Check in CI}
    C -->|Field missing or link broken| X[Build fails]
    C -->|Fine| I[docs/index.md]
    F --> L[llms.txt]
    F --> W[Website pages]
    S[SKILL.md] --> L
    I --> AG[Agents and knowledge catalogs]
    L --> AG
```

## Admin flow

Two groups administrate something: owners of connected agents, and maintainers of this repository. Neither needs an extra admin tool.

```mermaid
flowchart TD
    subgraph Owner of an agent
        O1[Agent asks for access] --> O2[Owner signs in and confirms limits]
        O2 --> O3[Agent works within the limits]
        O3 --> O4[Owner opens connected agents and revokes]
        O4 --> O5[Next request of the agent is rejected]
    end
    subgraph Maintainer of the project
        M1[Pull request] --> M2{CI: tests, audits, documents}
        M2 -->|Red| M1
        M2 -->|Green| M3[Merge into main]
        M3 --> M4[GitHub Pages publishes the site]
        M4 -->|Problem| M5[Revert the merge]
        M5 --> M4
    end
```

The owner flow is part of the [Agent Access reference](../implementations/agent-access/README.md).
