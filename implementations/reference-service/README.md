# Reference service

One HITL v0.9 service, four frameworks. All variants have the same routes, the same example data and the same [review page](../../templates/README.md). The [quick start](../../docs/quick-start.md) explains the first run.

| Variant | Start from the root of the repository | Port |
|---|---|---|
| [Express](express/server.js) | `pnpm --filter hitl-reference-express start` | 3456 |
| [Hono](hono/server.js) | `pnpm --filter hitl-reference-hono start` | 3457 |
| [FastAPI](python/server.py) | see below | 3458 |
| [Next.js](https://github.com/rotorstar/hitl-protocol/tree/main/implementations/reference-service/nextjs) | `pnpm --filter hitl-reference-nextjs dev` | 3459 |

Prepare the Node.js variants once with `pnpm install` and `pnpm --filter "./packages/*" run build`. Start the Python variant like this:

```bash
cd implementations/reference-service/python
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python server.py
```

| Variable | Meaning |
|---|---|
| `HITL_AGENT_KEY` | Credential that the agent must send. If it is missing, the service creates one and prints it at the start. |
| `BASE_URL` | Address in the links, by default `http://localhost` with the port |

## How it is built

The Node.js variants are thin adapters. The protocol is in [`createReviewService`](../../packages/core/README.md), which takes a standard `Request` and returns a `Response`. [`demo/`](https://github.com/rotorstar/hitl-protocol/tree/main/implementations/reference-service/demo) adds the example data and the route that creates a review. The Python variant implements the same rules in one file, for reading and for services that are not written in JavaScript.

`POST /api/demo?type=` creates a review of type `selection`, `approval`, `input`, `confirmation` or `escalation`. The other routes are listed in the [guide for services](../../skills/references/service-integration.md#the-endpoints).

## Relay a button

```bash
curl -s -X POST -H "Authorization: Bearer $HITL_AGENT_KEY" "http://localhost:3456/api/demo?type=confirmation"
```

Take `submit_url` and `submit_token` from the answer:

```bash
curl -X POST "$SUBMIT_URL" -H "Authorization: Bearer $SUBMIT_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"confirm","submitted_via":"x-cli","submitted_by":{"platform":"x-cli","platform_user_id":"me"}}'
```

## Limits

The service listens only on your computer. It keeps cases in memory, does not know who opens a link and executes nothing. What a real service needs in addition is listed in the [quick start](../../docs/quick-start.md#before-you-go-live).

The [tests](../../tests/README.md) run the same scenarios against all four variants.
