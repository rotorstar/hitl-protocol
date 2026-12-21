"""The client printed in skills/references/agent-integration.md, run against the real service."""

import asyncio
import re
from pathlib import Path

import httpx
import pytest

GUIDE = Path(__file__).parents[2] / "skills" / "references" / "agent-integration.md"


@pytest.fixture
def guide(monkeypatch):
    namespace = {}
    exec(re.search(r"```python\n(.*?)```", GUIDE.read_text(), re.DOTALL)[1], namespace)
    monkeypatch.setattr(namespace["time"], "sleep", lambda seconds: None)
    return namespace


@pytest.fixture
def client(reference_server):
    async def ask_service(request):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=reference_server.app)) as service:
            return await service.request(request.method, request.url, headers=request.headers, content=request.read())

    def forward(request):
        response = asyncio.run(ask_service(request))
        return httpx.Response(response.status_code, headers=response.headers, content=response.content)

    headers = {"authorization": f"Bearer {reference_server.AGENT_KEY}"}
    with httpx.Client(transport=httpx.MockTransport(forward), base_url=reference_server.BASE_URL, headers=headers) as client:
        yield client
    reference_server.cases.clear()


def test_waits_for_the_decision(guide, client):
    response = client.post("/api/demo?type=confirmation")
    hitl = response.json()["hitl"]
    shown = []

    def person_decides(text):
        shown.append(text)
        guide["time"].sleep = lambda seconds: client.post(  # after the first poll
            hitl["submit_url"],
            headers={"authorization": f"Bearer {hitl['submit_token']}"},
            json={"action": "confirm", "submitted_via": "x-cli", "submitted_by": {"platform": "x-cli", "platform_user_id": "1"}},
        )

    case = guide["handle"](client, response, person_decides)
    assert (case["status"], case["result"]["action"]) == ("completed", "confirm")
    assert hitl["review_url"] in shown[0]


def test_refuses_unknown_versions_and_unsafe_links(guide, client):
    for change in (
        {"spec_version": "1.0"},
        {"poll_url": "https://attacker.example/status"},
        {"poll_url": "http://localhost:9/status"},
        {"review_url": "http://jobs.example/review"},
    ):
        response = client.post("/api/demo?type=confirmation")
        body = response.json()
        body["hitl"].update(change)
        response.json = lambda body=body: body
        with pytest.raises(ValueError):
            guide["handle"](client, response, pytest.fail)


def test_returns_ordinary_answers(guide, client):
    response = client.get("/.well-known/hitl.json")
    assert guide["handle"](client, response, pytest.fail) is None
    assert guide["handle"](client, httpx.Response(202), pytest.fail) is None
