# Guide for agents

How an agent handles reviews of [HITL Protocol v0.9](../../spec/v0.9/hitl-protocol.md). The short version is in the [skill](../../SKILL.md). Before you go live, use the [checklist](../../agents/checklist.md).

## A complete client

This is all an agent needs for every review type. A test runs this code against the reference service.

```python
import time

import httpx


def handle(client: httpx.Client, response: httpx.Response, show) -> dict | None:
    """Return the closed review, or None if the response is not a review.

    `client` sends the agent's credential. `show` delivers a text to the person.
    """
    if response.status_code != 202 or "json" not in response.headers.get("Content-Type", ""):
        return None
    hitl = response.json().get("hitl")
    if hitl is None:
        return None
    if hitl["spec_version"] != "0.9":
        raise ValueError(f"Unsupported HITL version {hitl['spec_version']}")
    if origin(hitl["poll_url"]) != origin(response.url):
        raise ValueError("poll_url belongs to another origin; do not send the credential there")
    scheme, host, _ = origin(hitl["review_url"])
    if scheme != "https" and host not in ("localhost", "127.0.0.1"):
        raise ValueError("review_url is not secure; do not show it")
    show(f"{response.url.host} asks: {hitl['prompt']}\n{hitl['review_url']}")
    return wait_for_decision(client, hitl)


def origin(url) -> tuple:
    url = httpx.URL(url)
    return url.scheme, url.host, url.port


def wait_for_decision(client: httpx.Client, hitl: dict, max_wait: float = 24 * 3600) -> dict:
    deadline = time.monotonic() + max_wait
    etag = ""
    while time.monotonic() < deadline:
        response = client.get(hitl["poll_url"], headers={"If-None-Match": etag} if etag else {})
        if response.status_code == 200:
            case = response.json()
            if case["case_id"] != hitl["case_id"]:
                raise ValueError("The answer belongs to another case")
            if case["status"] in ("completed", "expired", "cancelled"):
                return case
            etag = response.headers.get("ETag", "")
        elif response.status_code not in (304, 429) and response.status_code < 500:
            response.raise_for_status()
        delay = response.headers.get("Retry-After", "")
        time.sleep(int(delay) if delay.isdigit() else 30)
    raise TimeoutError("Stopped waiting. The review may still be open.")
```

The same check applies to `events_url` and `submit_url` before you send a credential or `submit_token` there. If a service uses a second host for its API, add that origin to a fixed list in your configuration instead of removing the check.

Look at `status` before you use the result:

```python
case = handle(client, response, show)
if case is None:
    use(response)  # an ordinary answer
elif case["status"] == "completed":
    action, data = case["result"]["action"], case["result"].get("data", {})
else:
    show("No decision was made.")  # expired or cancelled
```

## How to deliver the link

| Your agent runs | Do this |
|---|---|
| as a bot in a chat | Send the link as a message or as a link button |
| on the person's computer | Offer to open the browser, for example with `webbrowser.open(url)` |
| on a remote machine | Print the link |
| behind an MCP client | Use [URL elicitation](../../docs/mcp-elicitation-binding.md) |

Accept only `https` links. `http` is allowed for `localhost` during development.

Say who asks and until when. Useful texts:

| Moment | Text |
|---|---|
| Review requested | "Jobs Example asks: Select which jobs to apply for. Please decide by 10:00 tomorrow: LINK" |
| `completed` | "Your selection is saved: 2 jobs." |
| `expired` | "The deadline passed. No decision was made. Shall I ask again?" |
| `cancelled` | "The service withdrew the question." and the reason |

## Buttons in the chat

A service allows buttons by sending `submit_url` and `submit_token`. `inline_actions` lists the allowed actions; if it is missing, all simple actions of the type are allowed. Use buttons for `confirmation`, `escalation` and for `approval` without `edit`. `selection` and `input` need the page.

```mermaid
sequenceDiagram
    actor P as Person
    participant A as Agent
    participant S as Service
    S-->>A: 202 with submit_url, submit_token, inline_actions
    A->>P: Question, buttons, review link
    P->>A: Presses a button
    A->>A: Check sender, case, action and deadline
    A->>S: POST submit_url with submit_token
    S-->>A: 200, decision recorded
    A->>P: Replace the buttons with the decision
```

The request:

```http
POST {submit_url}
Authorization: Bearer {submit_token}
Content-Type: application/json

{
  "action": "confirm",
  "submitted_via": "telegram_inline_button",
  "submitted_by": { "platform": "telegram", "platform_user_id": "123456789" }
}
```

`submitted_via` is one of `telegram_inline_button`, `slack_block_action`, `discord_component`, `whatsapp_reply_button`, `teams_adaptive_card`, or your own value that starts with `x-`.

| Answer | What you do |
|---|---|
| 200 | Show the decision and remove the buttons |
| 401 | Send the review link instead |
| 403 | Buttons are not enough for this decision. Send the original `review_url`. |
| 409 | Somebody has already decided. Poll and show the result. |
| 410 | The deadline has passed |

Rules:

- Submit only after the person has pressed a button. Check that the callback really comes from the platform and from the person you asked.
- Put a random reference into the button data and keep case, `submit_url` and `submit_token` in your own storage. Telegram allows only 64 bytes there.
- Never put `submit_token` into button data, messages or logs.
- If `verification_policy` covers `inline_submit` and you cannot provide the proof, send the review link. Never create proof yourself.

Limits per platform are in [section 7.7 of the specification](../../spec/v0.9/hitl-protocol.md#77-channel-native-rendering).

## Faster than polling

Polling always works. Two options save time; both only tell you that it is worth polling now.

**Events.** If `events_url` is present, open it with your credential after the same check of its origin. The events are `review.opened`, `review.in_progress`, `review.reminder`, `review.completed`, `review.expired` and `review.cancelled`. If the connection breaks, go back to polling.

**Callback.** Send `hitl_callback_url` in your first request. Check `X-HITL-Signature`, an HMAC-SHA256 of the exact body, in constant time. Then poll the address you stored. Never take an address from the callback.

## Forms

For `input`, `context.form` has either `fields` or `steps`. Use it to tell the person what to expect, for example "3 steps, 8 fields". The values arrive in `result.data` under the `key` of each field. Do not log or repeat values of fields with `sensitive: true`. While a person fills in a long form, a poll may contain `progress`.

## Several rounds

After `edit` on an approval, revise the document with the feedback in `result.data`. The next review is a new case that names the old one in `previous_case_id`. A closed case never changes. If the poll answer contains `next_case_id`, the service has already opened the next one.

## Reminders

`reminder_at` is one time or a list of times. Send the link again at these times if the case is still open.

## Improvement hints from a service

Some services add `improvement_suggestions` to a normal successful answer. This field is not part of the protocol. Show the result first, offer to improve it, and stop after two rounds. [Example 13](../../examples/13-quality-improvement-loop.json) shows such a service.
