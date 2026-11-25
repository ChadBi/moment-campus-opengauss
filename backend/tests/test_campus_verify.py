"""校园认证的邮箱域名、验证码与学校隔离回归。"""
from datetime import datetime

import pytest
import pytest_asyncio

from app.core.security import create_access_token
from app.models.school import School
from app.models.school_domain import SchoolDomain
from app.models.school_membership import SchoolMembership
from app.models.user import User

SEND = "/api/v1/users/me/education-email/send"
CONFIRM = "/api/v1/users/me/education-email/confirm"


@pytest_asyncio.fixture
async def unverified_auth_headers(db_session, test_school):
    now = datetime.now()
    user = User(
        phone="13820000003",
        nickname="认证测试用户",
        school_id=test_school["id"],
        registration_school_id=test_school["id"],
        campus_verified=False,
        created_at=now,
        updated_at=now,
    )
    db_session.add(user)
    await db_session.flush()
    db_session.add_all([
        SchoolMembership(
            user_id=user.id, school_id=test_school["id"], role="member",
            joined_at=now, created_at=now,
        ),
        SchoolDomain(school_id=test_school["id"], domain="test-uni.edu.cn", is_primary=True),
    ])
    await db_session.commit()
    return {
        "Authorization": f"Bearer {create_access_token(data={'sub': str(user.id)})}",
        "X-School-Code": test_school["code"],
    }


@pytest.mark.parametrize("email", ["student@test-uni.edu.cn", "student@qq.com", "Student@gmail.com"])
@pytest.mark.asyncio
async def test_verify_email_of_any_domain(client, unverified_auth_headers, email):
    send = await client.post(SEND, headers=unverified_auth_headers, json={"education_email": email})
    assert send.status_code == 200, send.text
    code = send.json()["code"]
    assert len(code) == 6 and code.isdigit()

    wrong_code = "000000" if code != "000000" else "000001"
    wrong = await client.post(CONFIRM, headers=unverified_auth_headers, json={"code": wrong_code})
    assert wrong.status_code == 400

    confirm = await client.post(CONFIRM, headers=unverified_auth_headers, json={"code": code})
    assert confirm.status_code == 200, confirm.text
    assert confirm.json()["campus_verified"] is True
    me = (await client.get("/api/v1/users/me", headers=unverified_auth_headers)).json()
    assert me["education_email"] == email.lower()
    assert me["campus_verified"] is True

    reuse = await client.post(CONFIRM, headers=unverified_auth_headers, json={"code": code})
    assert reuse.status_code == 400
    resend = await client.post(SEND, headers=unverified_auth_headers, json={"education_email": email})
    assert resend.status_code == 400


@pytest.mark.asyncio
async def test_send_rejects_invalid_email_and_requires_login(client, unverified_auth_headers):
    invalid = await client.post(SEND, headers=unverified_auth_headers, json={"education_email": "bad@@mail"})
    assert invalid.status_code == 422
    anonymous = await client.post(SEND, json={"education_email": "student@gmail.com"})
    assert anonymous.status_code == 401


@pytest.mark.asyncio
async def test_verify_stays_in_registration_school(client, unverified_auth_headers, db_session):
    db_session.add(School(name="另一所大学", code="another-uni", is_active=True))
    await db_session.commit()
    switched = await client.post("/api/v1/schools/another-uni/join", headers=unverified_auth_headers)
    assert switched.status_code == 200, switched.text
    assert switched.json()["switched"] is True
    headers = {**unverified_auth_headers, "X-School-Code": "another-uni"}
    blocked = await client.post(SEND, headers=headers, json={"education_email": "student@gmail.com"})
    assert blocked.status_code == 403


@pytest.mark.asyncio
async def test_live_email_response_only_reveals_delivery_result(client, unverified_auth_headers, monkeypatch):
    monkeypatch.setattr("app.api.users._should_return_campus_verify_code", lambda: False)
    monkeypatch.setattr("app.api.users._generate_verification_code", lambda: "014725")
    sent = []

    def fake_send(**kwargs):
        sent.append(kwargs)
        return len(sent) > 1

    monkeypatch.setattr("app.services.email_service.send_verification_email", fake_send)
    body = {"education_email": "student@outlook.com"}

    failed = await client.post(SEND, headers=unverified_auth_headers, json=body)
    assert failed.status_code == 503
    assert "014725" not in failed.text
    refused = await client.post(CONFIRM, headers=unverified_auth_headers, json={"code": "014725"})
    assert refused.status_code == 400

    success = await client.post(SEND, headers=unverified_auth_headers, json=body)
    assert success.status_code == 200, success.text
    assert success.json().get("code") is None
    assert "014725" not in success.text
    assert sent[-1]["to_email"] == body["education_email"]
    confirm = await client.post(CONFIRM, headers=unverified_auth_headers, json={"code": sent[-1]["code"]})
    assert confirm.status_code == 200
