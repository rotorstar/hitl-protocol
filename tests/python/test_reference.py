"""The scenarios of tests/node/reference-contract.test.js against the Python service."""

import asyncio
import json
import re
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from test_contract_matrix import VALIDATORS

DECISIONS = json.loads((Path(__file__).parents[1] / "fixtures" / "decisions.json").read_text())
SAME_ORIGIN = {"sec-fetch-site": "same-origin"}
PAST = datetime(2000, 1, 1, tzinfo=timezone.utc)


def inline(action="confirm"):
    return {"action": action, "submitted_via": "x-cli", "submitted_by": {"platform": "x-cli", "platform_user_id": "claimed"}}


def assert_valid(schema, body):
    assert not [error.message for error in VALIDATORS["0.9"][schema].iter_errors(body)]


@pytest.fixture
def run(reference_server):
    """Run an async scenario with an HTTP client that is connected to the real application."""

    def runner(scenario):
        async def connected():
            transport = httpx.ASGITransport(app=reference_server.app)
            async with httpx.AsyncClient(transport=transport, base_url=reference_server.BASE_URL) as client:
                await scenario(client)

        asyncio.run(connected())
        reference_server.cases.clear()

    return runner


@pytest.fixture
def agent(reference_server):
    return {"authorization": f"Bearer {reference_server.AGENT_KEY}"}


@pytest.fixture
def create(agent):
    async def new_case(client, type="confirmation"):
        response = await client.post(f"/api/demo?type={type}", headers=agent)
        assert response.status_code == 202
        assert response.headers["cache-control"] == "no-store"
        hitl = response.json()["hitl"]
        assert_valid("hitl-object", hitl)
        return hitl

    return new_case


async def submit(client, hitl, body=None, token=None):
    return await client.post(hitl["submit_url"], headers={"authorization": f"Bearer {token or hitl['submit_token']}"}, json=body or inline())


async def open_review(client, hitl):
    link = await client.get(hitl["review_url"])
    assert link.status_code == 303
    assert re.search(rf"Path=/review/{hitl['case_id']}; SameSite=lax", link.headers["set-cookie"])
    cookie = {"cookie": link.headers["set-cookie"].split(";")[0]}
    client.cookies.clear()
    return cookie, await client.get(link.headers["location"], headers=cookie)


def page_data(response):
    return json.loads(re.search(r'id="hitl-data">(.*?)</script>', response.text, re.DOTALL)[1])


def test_discovery(run):
    async def scenario(client):
        body = (await client.get("/.well-known/hitl.json")).json()
        assert_valid("discovery-response", body)
        assert body["hitl_protocol"]["spec_version"] == "0.9"

    run(scenario)


def test_only_the_agent_creates_known_types(run, agent):
    async def scenario(client):
        assert (await client.post("/api/demo")).status_code == 401
        for name in ("constructor", "__proto__", "unknown"):
            response = await client.post(f"/api/demo?type={name}", headers=agent)
            assert response.status_code == 400
            assert response.json().keys() == {"error", "message"}

    run(scenario)


@pytest.mark.parametrize("review_type", DECISIONS)
def test_from_link_to_polled_result(run, create, agent, review_type):
    async def scenario(client):
        hitl = await create(client, review_type)
        cookie, page = await open_review(client, hitl)
        assert page.status_code == 200
        assert "default-src 'none'" in page.headers["content-security-policy"]
        assert page_data(page)["prompt"] == hitl["prompt"]
        respond = f"/review/{hitl['case_id']}/respond"
        for body in DECISIONS[review_type]["invalid"]:
            refused = await client.post(respond, headers=cookie | SAME_ORIGIN, content=json.dumps(body))
            assert refused.status_code == 400, body
            assert refused.json().keys() == {"error", "message", "case_id"}
        valid = DECISIONS[review_type]["valid"]
        assert (await client.post(respond, headers=cookie | SAME_ORIGIN, json=valid)).status_code == 200
        poll = (await client.get(hitl["poll_url"], headers=agent)).json()
        assert_valid("poll-response", poll)
        assert poll["result"] == valid and poll["submission_context"] == {"mode": "browser_submit"}
        closed = page_data(await client.get(f"/review/{hitl['case_id']}", headers=cookie))
        assert closed == {"type": review_type, "status": "completed", "prompt": hitl["prompt"], "action": valid["action"]}

    run(scenario)


def test_refuses_other_sites_and_missing_sessions(run, create, reference_server):
    async def scenario(client):
        hitl, other = await create(client), await create(client)
        cookie, _ = await open_review(client, hitl)
        respond = f"/review/{hitl['case_id']}/respond"
        for headers in ({"sec-fetch-site": "cross-site"}, {"origin": "https://evil.example"}, {}):
            assert (await client.post(respond, headers=cookie | headers, json={"action": "confirm"})).status_code == 403
        assert (await client.post(respond, headers=SAME_ORIGIN, json={"action": "confirm"})).status_code == 401
        assert (await client.post(f"/review/{other['case_id']}/respond", headers=cookie | SAME_ORIGIN, json={"action": "confirm"})).status_code == 401
        refused = await client.get(f"/review/{hitl['case_id']}?token={hitl['submit_token']}")
        assert refused.status_code == 401 and page_data(refused)["status"] == "unavailable"
        assert (await client.post(respond, headers=cookie | {"origin": reference_server.BASE_URL}, json={"action": "confirm"})).status_code == 200

    run(scenario)


def test_exactly_one_inline_decision(run, create, agent):
    async def scenario(client):
        hitl = await create(client)
        review_token = httpx.URL(hitl["review_url"]).params["token"]
        assert (await submit(client, hitl, token=review_token)).status_code == 401
        responses = await asyncio.gather(submit(client, hitl), submit(client, hitl, inline("cancel")), submit(client, hitl))
        assert sorted(response.status_code for response in responses) == [200, 409, 409]
        late = await submit(client, hitl, {"action": "unknown"})
        assert late.status_code == 409, "a closed review answers 409, whatever the body contains"
        assert late.json()["error"] == "duplicate_submission" and late.json()["case_id"] == hitl["case_id"]
        poll = (await client.get(hitl["poll_url"], headers=agent)).json()
        assert_valid("poll-response", poll)
        assert "responded_by" not in poll
        assert (await submit(client, await create(client, "approval"), inline("edit"))).status_code == 403

    run(scenario)


@pytest.mark.parametrize("value", ["NaN", "-Infinity", "1e999", '"\\ud800"', "[" * 40000 + "]" * 40000, "broken"])
def test_refuses_what_it_could_not_return_as_json(run, create, agent, value):
    async def scenario(client):
        hitl = await create(client, "approval")
        cookie, _ = await open_review(client, hitl)
        body = f'{{"action": "approve", "data": {{"feedback": {value}}}}}'
        answer = await client.post(f"/review/{hitl['case_id']}/respond", headers=cookie | SAME_ORIGIN, content=body.encode())
        poll = await client.get(hitl["poll_url"], headers=agent)
        assert poll.status_code == 200
        if answer.status_code == 200:
            assert json.dumps(poll.json()["result"]["data"]) == json.dumps(json.loads(body)["data"])
        else:
            assert answer.status_code == 400 and answer.json()["case_id"] == hitl["case_id"]
            assert poll.json()["status"] == "opened"

    run(scenario)


def test_deadline_is_checked_after_the_body_has_arrived(run, create, agent, reference_server):
    async def scenario(client):
        hitl = await create(client)
        case = reference_server.cases[hitl["case_id"]]

        async def slow_body():
            case.expires_at = PAST
            yield json.dumps(inline()).encode()

        etag = (await client.get(hitl["poll_url"], headers=agent)).headers["etag"]
        late = await client.post(hitl["submit_url"], headers={"authorization": f"Bearer {hitl['submit_token']}"}, content=slow_body())
        assert late.status_code == 410
        poll = await client.get(hitl["poll_url"], headers=agent | {"if-none-match": etag})
        assert poll.status_code == 200
        assert_valid("poll-response", poll.json())
        assert poll.json()["status"] == "expired" and poll.json()["default_action"] == "skip"

    run(scenario)


def test_polling_access_etag_and_rate_limit(run, create, agent):
    async def scenario(client):
        hitl = await create(client)
        for url in (hitl["poll_url"], hitl["events_url"]):
            assert (await client.get(url)).status_code == 401
        first = await client.get(hitl["poll_url"], headers=agent)
        assert first.headers["cache-control"] == "no-store"
        etag = first.headers["etag"]
        for known in (etag, f"W/{etag}", f'"older", {etag}'):
            assert (await client.get(hitl["poll_url"], headers=agent | {"if-none-match": known})).status_code == 304
        codes = [(await client.get(hitl["poll_url"], headers=agent)).status_code for _ in range(57)]
        assert codes == [200] * 56 + [429]

    run(scenario)


def test_event_stream_ends_with_the_decision(run, create, agent):
    async def scenario(client):
        hitl = await create(client)
        stream = asyncio.create_task(client.get(hitl["events_url"], headers=agent))
        await asyncio.sleep(0.05)
        await submit(client, hitl)
        text = (await stream).text
        assert re.findall(r"^event: (.+)$", text, re.MULTILINE) == ["review.completed"]
        assert json.loads(re.search(r"^data: (.+)$", text, re.MULTILINE)[1])["result"]["action"] == "confirm"

    run(scenario)


def test_hostile_text_stays_inert(run, create, reference_server):
    async def scenario(client):
        hitl = await create(client)
        case = reference_server.cases[hitl["case_id"]]
        case.prompt = "{{hitl_data_json}} </script><script>alert(1)</script>"
        _, page = await open_review(client, hitl)
        assert "<script>alert(1)" not in page.text
        assert page_data(page)["prompt"] == case.prompt

    run(scenario)


def test_unknown_paths_use_the_error_shape(run, agent):
    async def scenario(client):
        for path in ("/nope", "/api/reviews/review_missing/status"):
            response = await client.get(path, headers=agent)
            assert response.status_code == 404
            assert response.json().keys() == {"error", "message"}

    run(scenario)
