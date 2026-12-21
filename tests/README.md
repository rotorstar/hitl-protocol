# Tests

These suites check the HITL v0.9 contract and every demo in this repository. Run them from the repository root after `pnpm install` and `pnpm run build`.

| Suite | Command | What it checks |
|---|---|---|
| Contract | `pnpm --filter @hitl-protocol/schemas test` | Accept and reject rules of v0.8 and v0.9 from [`fixtures/contracts.json`](fixtures/contracts.json) |
| Core | `pnpm --filter @hitl-protocol/core test` | Tokens, states, decisions, expiry and the review service |
| Node.js demos | `pnpm --filter hitl-tests-node test` | Express, Hono and Next.js over real HTTP, the MCP demo as a real process, and all published examples |
| Review page | `pnpm --filter hitl-tests-browser test:browser` | Keyboard, errors, themes, narrow screens and accessibility in Chromium |
| Python demo | `pytest tests/python` | The FastAPI server, and the same contract rules as above |

Prepare the Python suite with `pip install -r tests/python/requirements.txt -r implementations/reference-service/python/requirements.txt` in a virtual environment. Prepare the browser suite with `pnpm --filter hitl-tests-browser exec playwright install chromium`.

## Test your own service

1. Validate your messages with [`@hitl-protocol/schemas`](../packages/schemas/README.md), or run the cases in `fixtures/contracts.json` against your validator.
2. Use [`node/reference-contract.test.js`](node/reference-contract.test.js) as a checklist for HTTP behavior: access to a case, one immutable decision, expiry, ETag, events and cross-site requests.
3. [`fixtures/decisions.json`](fixtures/decisions.json) lists valid and invalid decisions for each review type.
