"""HITL Protocol v0.9: independent reference service in Python (FastAPI).

It follows the same contract as the Node service in packages/core, written separately
so that the protocol is proven by two implementations. Local demo only: cases live in
this process, are lost on restart, and reviewers are not signed in.

    pip install -r requirements.txt
    python server.py
"""

import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, StreamingResponse
from jsonschema import Draft202012Validator, FormatChecker
from starlette.exceptions import HTTPException

ROOT = Path(__file__).parents[3]
PORT = int(os.environ.get("PORT", "3458"))
BASE_URL = os.environ.get("BASE_URL", f"http://localhost:{PORT}").rstrip("/")
AGENT_KEY = os.environ.get("HITL_AGENT_KEY") or secrets.token_urlsafe(32)
SESSION_KEY = secrets.token_bytes(32)
SESSION_SECONDS = 8 * 3600
POLLS_PER_MINUTE = 60
HEARTBEAT_SECONDS = 15
MAX_BODY_BYTES = 100_000

SAMPLES = {sample["type"]: sample for sample in json.loads((ROOT / "implementations/reference-service/demo/samples.json").read_text("utf-8"))}
REVIEW_PAGE = (ROOT / "templates/review.html").read_text("utf-8")
INLINE_REQUEST = Draft202012Validator(json.loads((ROOT / "schemas/submit-request.schema.json").read_text("utf-8")))

ACTIONS = {
    "approval": ["approve", "edit", "reject"],
    "selection": ["select"],
    "input": ["submit"],
    "confirmation": ["confirm", "cancel"],
    "escalation": ["retry", "skip", "abort"],
}
INLINE_ACTIONS = {"approval": ["approve", "reject"], "confirmation": ["confirm", "cancel"], "escalation": ["retry", "skip", "abort"]}
TERMINAL = {"completed", "expired", "cancelled"}
TRANSITIONS = {
    "pending": {"opened"} | TERMINAL,
    "opened": {"in_progress"} | TERMINAL,
    "in_progress": TERMINAL,
}


class ReviewError(Exception):
    def __init__(self, status: int, code: str, message: str, headers: dict[str, str] | None = None):
        self.status, self.body, self.headers = status, {"error": code, "message": message}, headers


# Cases


@dataclass
class Case:
    type: str
    prompt: str
    context: dict[str, Any]
    owner: str
    review_hash: bytes
    submit_hash: bytes
    id: str = field(default_factory=lambda: f"review_{secrets.token_hex(12)}")
    status: str = "pending"
    created_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))
    expires_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc) + timedelta(hours=24))
    default_action: str = "skip"
    version: int = 1
    times: dict[str, str] = field(default_factory=dict)
    decision: dict[str, Any] = field(default_factory=dict)
    changed: asyncio.Event = field(default_factory=asyncio.Event)
    polls: tuple[int, float] = (0, 0.0)

    @property
    def inline_actions(self) -> list[str]:
        return INLINE_ACTIONS.get(self.type, [])

    @property
    def etag(self) -> str:
        return f'"v{self.version}-{self.status}"'

    def transition(self, status: str) -> None:
        if status not in TRANSITIONS.get(self.status, set()):
            raise ValueError(f"Invalid transition: {self.status} to {status}")
        self.status = status
        self.times[f"{status}_at"] = timestamp(datetime.now(timezone.utc))
        self.version += 1
        waiting, self.changed = self.changed, asyncio.Event()
        waiting.set()

    def expire(self) -> None:
        """Apply the deadline. Called before every read or write."""
        if self.status not in TERMINAL and datetime.now(timezone.utc) >= self.expires_at:
            self.transition("expired")

    def require_open(self) -> None:
        """A closed case answers 410 or 409, whatever a late decision contains."""
        self.expire()
        if self.status == "expired":
            raise ReviewError(410, "case_expired", "This review case has expired.")
        if self.status in TERMINAL:
            raise ReviewError(409, "duplicate_submission", "This review case is no longer accepting responses.")

    def complete(self, decision: dict[str, Any]) -> None:
        """No await between the final check and the change, so exactly one decision wins."""
        self.require_open()
        self.decision = decision
        self.transition("completed")

    def poll(self) -> dict[str, Any]:
        body = {"case_id": self.id, "status": self.status, "created_at": timestamp(self.created_at), "expires_at": timestamp(self.expires_at), **self.times, **self.decision}
        return body | {"default_action": self.default_action} if self.status == "expired" else body


cases: dict[str, Case] = {}


def timestamp(value: datetime) -> str:
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def digest(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def matches(token: str | None, expected: bytes) -> bool:
    return token is not None and hmac.compare_digest(digest(token), expected)


# Decisions


def is_visible(form_field: dict[str, Any], data: dict[str, Any]) -> bool:
    rule = form_field.get("conditional")
    if not rule:
        return True
    value, expected = data.get(rule["field"]), rule["value"]
    match rule["operator"]:
        case "eq":
            return value == expected
        case "neq":
            return value != expected
        case "in":
            return value in expected
        case "gt":
            return value is not None and value > expected
        case "lt":
            return value is not None and value < expected
    return False


def field_schema(form_field: dict[str, Any]) -> dict[str, Any]:
    rules = form_field.get("validation", {})
    choices = [option["value"] for option in form_field.get("options", [])]
    match form_field["type"]:
        case "number" | "range":
            return {"type": "number", "minimum": rules.get("min", float("-inf")), "maximum": rules.get("max", float("inf"))}
        case "boolean":
            return {"type": "boolean"}
        case "select":
            return {"enum": choices}
        case "multiselect":
            return {"type": "array", "items": {"enum": choices}, "uniqueItems": True, "minItems": 1 if form_field.get("required") else 0}
    limits = {key: rules[key] for key in ("minLength", "maxLength", "pattern") if key in rules}
    formats = {"date": {"format": "date"}, "email": {"format": "email"}, "url": {"format": "uri"}}
    return {"type": "string", "minLength": 1, **formats.get(form_field["type"], {}), **limits}


def data_schema(case: Case, data: dict[str, Any]) -> dict[str, Any]:
    """The JSON Schema that the submitted data must match for this case."""
    if case.type == "selection":
        ids = [item["id"] for item in case.context["items"]]
        return {"properties": {"selected": {"type": "array", "items": {"enum": ids}, "minItems": 1, "uniqueItems": True}}, "required": ["selected"]}
    if case.type == "input":
        form = case.context["form"]
        fields = [item for step in form.get("steps", [form]) for item in step["fields"]]
        visible = [item for item in fields if is_visible(item, data)]
        return {
            "properties": {item["key"]: field_schema(item) for item in visible},
            "required": [item["key"] for item in visible if item.get("required")],
            "additionalProperties": False,
        }
    return {}


def parse_decision(body: Any, case: Case, inline: bool) -> dict[str, Any]:
    if not isinstance(body, dict) or not isinstance(body.get("action"), str) or not isinstance(body.get("data", {}), dict):
        raise ReviewError(400, "invalid_submission", "Expected an action string and an optional data object.")
    context: dict[str, Any] = {"mode": "browser_submit"}
    if inline:
        if not INLINE_REQUEST.is_valid(body):
            raise ReviewError(400, "invalid_submission", "Invalid inline submission.")
        if body.get("verification_evidence"):
            raise ReviewError(400, "unsupported_verification", "This service does not verify external evidence.")
        if body["action"] not in case.inline_actions:
            raise ReviewError(403, "action_not_inline", "Use the original HITL review URL for this action.")
        context = {"mode": "inline_submit", "submitted_via": body["submitted_via"], "submitted_by": body["submitted_by"]}
    elif body.keys() - {"action", "data"}:
        raise ReviewError(400, "invalid_submission", "Browser submissions contain only action and data.")
    if body["action"] not in ACTIONS[case.type]:
        raise ReviewError(400, "invalid_action", "Unknown action for this review type.")
    data = body.get("data", {})
    try:
        problem = next(Draft202012Validator(data_schema(case, data), format_checker=FormatChecker()).iter_errors(data), None)
    except TypeError:  # a condition compared a number with text
        raise ReviewError(400, "invalid_data", "The submitted data has the wrong type.") from None
    if problem:
        name = ".".join(str(part) for part in problem.absolute_path) or "data"
        raise ReviewError(400, "invalid_data", f"Check the submitted value: {name}.")
    return {"result": {"action": body["action"], "data": data}, "submission_context": context}


async def read_json(request: Request) -> Any:
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_BODY_BYTES:
            raise ReviewError(413, "payload_too_large", "The submission is too large.")
    try:
        value = json.loads(body)
        json.dumps(value, allow_nan=False, ensure_ascii=False).encode()  # refuses NaN, 1e999 and broken text, which no answer could contain
        return value
    except (ValueError, RecursionError):
        raise ReviewError(400, "invalid_json", "Expected a JSON body.") from None


# Access


def bearer(request: Request) -> str | None:
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    return token if scheme.lower() == "bearer" and token else None


def authenticate_agent(request: Request) -> str:
    if not matches(bearer(request), digest(AGENT_KEY)):
        raise ReviewError(401, "unauthorized", "Send the credential of the agent that created this case.", {"WWW-Authenticate": "Bearer"})
    return "demo-agent"


def find_case(case_id: str, owner: str | None = None) -> Case:
    """A case of another agent looks exactly like a missing one."""
    case = cases.get(case_id)
    if not case or (owner and case.owner != owner):
        raise ReviewError(404, "not_found", "Review case not found.")
    case.expire()
    return case


def session_signature(case: Case, expires: str) -> str:
    return hmac.new(SESSION_KEY, f"{case.id}.{expires}".encode(), hashlib.sha256).hexdigest()


def require_session(request: Request, case: Case) -> None:
    expires, _, signature = request.cookies.get("hitl_review", "").partition(".")
    if not hmac.compare_digest(signature.encode(), session_signature(case, expires).encode()) or int(expires) < time.time():
        raise ReviewError(401, "session_required", "Open the review link you received again to continue.")


# Routes

app = FastAPI(title="HITL reference service (FastAPI)", docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def keep_private(request: Request, call_next):
    """Everything about a case may contain tokens, decisions or personal data."""
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-store")
    response.headers.update({"Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff"})
    return response


@app.exception_handler(ReviewError)
async def review_error(_request: Request, error: ReviewError):
    return JSONResponse(error.body, error.status, error.headers)


@app.exception_handler(HTTPException)
async def unknown_endpoint(_request: Request, _error: HTTPException):
    return JSONResponse({"error": "not_found", "message": "No such endpoint."}, 404)


def usage(key: str) -> str:
    return f"""Create a review (type: {", ".join(SAMPLES)}):

  curl -X POST -H "Authorization: Bearer {key}" "{BASE_URL}/api/demo?type=selection"

Open review_url from the answer in a browser, decide, then read the result:

  curl -H "Authorization: Bearer {key}" "<poll_url>"

The agent key is printed in the terminal at start. Set HITL_AGENT_KEY to choose your own.
"""


@app.get("/", response_class=PlainTextResponse)
async def home():
    return usage("$HITL_AGENT_KEY")


@app.post("/api/demo")
async def create_demo(request: Request, type: str = "selection"):
    """Your own endpoint: authenticate the agent, then answer 202 when a person has to decide."""
    owner = authenticate_agent(request)
    if type not in SAMPLES:
        raise ReviewError(400, "invalid_type", f"Use one of: {', '.join(SAMPLES)}.")
    review_token, submit_token = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    case = Case(**SAMPLES[type], owner=owner, review_hash=digest(review_token), submit_hash=digest(submit_token))
    cases[case.id] = case
    api = f"{BASE_URL}/api/reviews/{case.id}"
    hitl = {
        "spec_version": "0.9",
        "case_id": case.id,
        "review_url": f"{BASE_URL}/review/{case.id}?token={review_token}",
        "poll_url": f"{api}/status",
        "events_url": f"{api}/events",
        "type": case.type,
        "prompt": case.prompt,
        "context": case.context,
        "timeout": "24h",
        "default_action": case.default_action,
        "created_at": timestamp(case.created_at),
        "expires_at": timestamp(case.expires_at),
    }
    if case.inline_actions:
        hitl |= {"submit_url": f"{api}/submit", "submit_token": submit_token, "inline_actions": case.inline_actions}
    return JSONResponse({"status": "human_input_required", "message": case.prompt, "hitl": hitl}, 202, {"Retry-After": "30"})


def content_security_policy() -> str:
    def hashes(tag: str) -> str:
        sources = re.findall(rf"<{tag}>(.*?)</{tag}>", REVIEW_PAGE, re.DOTALL)
        return " ".join(f"'sha256-{base64.b64encode(digest(source)).decode()}'" for source in sources)

    return f"default-src 'none'; script-src {hashes('script')}; style-src {hashes('style')}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"


PAGE_HEADERS = {"Content-Security-Policy": content_security_policy()}


def page(data: dict[str, Any], status: int = 200) -> HTMLResponse:
    return HTMLResponse(REVIEW_PAGE.replace("{{hitl_data_json}}", json.dumps(data).replace("<", "\\u003c")), status, PAGE_HEADERS)


@app.get("/review/{case_id}")
async def show_review(case_id: str, request: Request, token: str | None = None):
    try:
        case = find_case(case_id)
        if token is not None:
            if not matches(token, case.review_hash):
                raise ReviewError(401, "invalid_token", "This review link is not valid. Ask your agent to send it again.")
            expires = str(int(time.time()) + SESSION_SECONDS)
            response = Response(status_code=303, headers={"Location": f"/review/{case.id}"})
            response.set_cookie("hitl_review", f"{expires}.{session_signature(case, expires)}", max_age=SESSION_SECONDS, path=f"/review/{case.id}", secure=BASE_URL.startswith("https:"), httponly=True, samesite="lax")
            return response
        require_session(request, case)
    except ReviewError as error:
        return page({"status": "unavailable", "message": error.body["message"]}, error.status)
    if case.status == "pending":
        case.transition("opened")
    data = {"type": case.type, "status": case.status, "prompt": case.prompt}
    if case.status in TERMINAL:
        return page(data | {"action": case.decision.get("result", {}).get("action")})
    return page(data | {"context": case.context, "expires_at": timestamp(case.expires_at), "respond_url": f"/review/{case.id}/respond"})


async def decide(request: Request, case: Case, inline: bool) -> dict[str, Any]:
    try:
        case.require_open()
        case.complete(parse_decision(await read_json(request), case, inline))
    except ReviewError as error:
        error.body["case_id"] = case.id
        raise
    return {"status": "completed", "case_id": case.id, "completed_at": case.times["completed_at"]}


@app.post("/review/{case_id}/respond")
async def respond(case_id: str, request: Request):
    site = request.headers.get("sec-fetch-site")
    same_origin = site == "same-origin" if site else request.headers.get("origin") == BASE_URL
    if not same_origin:
        raise ReviewError(403, "cross_site_request", "Decisions are accepted only from the review page.")
    case = find_case(case_id)
    require_session(request, case)
    return await decide(request, case, inline=False)


@app.post("/api/reviews/{case_id}/submit")
async def submit(case_id: str, request: Request):
    case = find_case(case_id)
    if not case.inline_actions or not matches(bearer(request), case.submit_hash):
        raise ReviewError(401, "invalid_token", "Invalid submit token.", {"WWW-Authenticate": "Bearer"})
    return await decide(request, case, inline=True)


@app.get("/api/reviews/{case_id}/status")
async def poll_status(case_id: str, request: Request):
    case = find_case(case_id, authenticate_agent(request))
    now = time.monotonic()
    count, reset = case.polls if now < case.polls[1] else (0, now + 60)
    case.polls = (count + 1, reset)
    headers = {"X-RateLimit-Limit": str(POLLS_PER_MINUTE), "X-RateLimit-Remaining": str(max(0, POLLS_PER_MINUTE - count - 1))}
    if count >= POLLS_PER_MINUTE:
        retry_after = str(int(reset - now) + 1)
        raise ReviewError(429, "rate_limited", f"Too many requests. Retry in {retry_after} seconds.", headers | {"Retry-After": retry_after})
    headers |= {"ETag": case.etag, "Retry-After": "30"}
    # The header may list several versions, and proxies mark them as weak (W/).
    if case.etag in request.headers.get("if-none-match", ""):
        return Response(status_code=304, headers=headers)
    return JSONResponse(case.poll(), headers=headers)


@app.get("/api/reviews/{case_id}/events")
async def event_stream(case_id: str, request: Request):
    case = find_case(case_id, authenticate_agent(request))

    async def events():
        yield ": waiting\n\n"
        seen = 1  # version 1 is the pending state the agent already knows
        while True:
            case.expire()
            changed = case.changed
            if case.version != seen:
                seen = case.version
                yield f"event: review.{case.status}\ndata: {json.dumps(case.poll())}\nid: {seen}\n\n"
            if case.status in TERMINAL:
                return
            try:
                await asyncio.wait_for(changed.wait(), HEARTBEAT_SECONDS)
            except TimeoutError:
                yield ": keep-alive\n\n"

    return StreamingResponse(events(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})


@app.get("/.well-known/hitl.json")
async def discovery():
    document = {
        "spec_version": "0.9",
        "service": {"name": "HITL reference service (FastAPI)", "url": BASE_URL},
        "capabilities": {"review_types": list(ACTIONS), "transports": ["polling", "sse"], "default_timeout": "PT24H", "supports_inline_submit": True},
        "endpoints": {"reviews_base": f"{BASE_URL}/api/reviews", "review_page_base": f"{BASE_URL}/review"},
        "rate_limits": {"poll_recommended_interval_seconds": 30, "max_requests_per_minute": POLLS_PER_MINUTE},
    }
    return JSONResponse({"hitl_protocol": document}, headers={"Cache-Control": "public, max-age=86400"})


if __name__ == "__main__":
    import uvicorn

    print(usage(AGENT_KEY))
    uvicorn.run(app, host="127.0.0.1", port=PORT)
