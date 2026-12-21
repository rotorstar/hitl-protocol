# HITL Protocol Interactive Playground

An interactive page for the HITL Protocol v0.9 draft. It shows review types, transport options, the case lifecycle and complete flows with fictional data and simulated outcomes. The published version is at https://rotorstar.github.io/hitl-protocol/playground/index.html.

## Usage

Open `index.html` directly in any browser:

```bash
# macOS
open playground/index.html

# Linux
xdg-open playground/index.html

# Or serve the repository root and open /playground/index.html
npx serve .
```

This playground does not call the reference runtime or verify users, signatures or real side effects. A service signature demonstrates integrity and issuer authenticity; it is not proof of a human decision.

## Features

The playground includes interactive tabs for:

1. **Protocol Overview** — Core concept, case lifecycle state machine, HITL object anatomy, transport options, and all 5 review types
2. **Job Search** — Selection + Confirmation flow with configurable delivery mode (Telegram/Desktop/QR), transport (Poll/SSE/Callback), and scenarios (happy path, timeout, case withdrawn before a decision)
3. **Deployment** — Approval flow with signed responses, audit trail, and timeout scenarios
4. **Content Review** — Multi-round edit cycle with 1-3 review rounds and case chain visualization
5. **Agent Deal (ADL)** — Integration with Agent Deal Language negotiation protocol
6. **Input Form** — Configurable fields, validation, conditional visibility, sensitive values, multi-step forms and progress
7. **Inline** — Telegram/Slack/Discord buttons, explicit confirm/cancel decisions, browser fallback and optional verification step-up
8. **Compare** — Comparison of HITL with AG-UI, A2UI, Adaptive Cards, Slack Block Kit, MCP elicitation and CHEQ. The sources are section 17 of the [specification](../spec/v0.9/hitl-protocol.md) and the [feature matrix](../docs/feature-matrix.md)

The URL stores the selected tab and its controls, so you can share a configuration as a link. The colours follow the light or dark setting of the system.

## Checks

- `pnpm test:playground` renders 226 configurations and validates every example against the JSON schemas. It also checks keyboard use, the clipboard fallback, reflow from 320 px and accessibility in the light and dark theme. Add `--browser=firefox` or `--browser=webkit` for another browser.
- `pnpm capture:playground` runs the same checks and refreshes the preview image `assets/hitl-playground-v0.9-preview.png`.

## Contributing

Improvements to the playground are welcome. The playground is one HTML file with inline CSS and JavaScript and needs no build step. It loads the logo and the fonts from `../assets/`, so serve the repository root and open `/playground/index.html`.
