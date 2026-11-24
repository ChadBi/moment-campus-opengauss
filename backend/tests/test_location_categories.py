"""Category contract, legacy clients and the administrator write boundary."""

import json

import pytest
from sqlalchemy import select

from app.core.location_categories import infer_location_category_v1
from app.core.security import create_access_token
from app.models.admin_operation_log import AdminOperationLog
from app.models.location import Location
from app.models.school import School
from app.models.school_membership import SchoolMembership
from app.models.user import User


@pytest.mark.parametrize(("name", "description", "expected"), [
    ("第一食堂", "场所类型：教学楼\n旧地址保留", "study"),
    ("南门", "场所类型: 宿舍", "residence"),
    ("东区体育馆", None, "sports"),
    ("临湖轩", None, "other"),
    ("图书馆南门", None, "other"),
    ("食堂", "场所类型：其他", "other"),
])
def test_category_inference_is_conservative(name, description, expected):
    assert infer_location_category_v1(name, description) == expected


async def _headers(db, school_id, school_code, role):
    user = User(
        phone="13990000001" if role == "admin" else "13990000002",
        nickname=role, school_id=school_id, registration_school_id=school_id, role=role,
        campus_verified=True,
    )
    db.add(user)
    await db.flush()
    db.add(SchoolMembership(
        user_id=user.id, school_id=school_id, role="admin" if role == "admin" else "member",
    ))
    await db.commit()
    return {
        "Authorization": f"Bearer {create_access_token(data={'sub': str(user.id)})}",
        "X-School-Code": school_code,
    }


@pytest.mark.asyncio
async def test_create_returns_structured_category_for_both_client_generations(client, db_session, test_school):
    headers = await _headers(db_session, test_school["id"], test_school["code"], "admin")
    payload = {
        "name": "一号楼", "latitude": 31.5, "longitude": 120.3,
        "description": "场所类型：食堂\n二楼有窗口",
    }
    old = await client.post("/api/v1/locations", json=payload, headers=headers)
    assert old.status_code == 200
    location = old.json()["location"]
    assert location["location_category"] == "dining"
    assert location["description"] == payload["description"]
    assert location["is_verified"] is True

    explicit = await client.post(
        "/api/v1/locations", json={**payload, "name": "二号楼", "location_category": "sports"},
        headers=headers,
    )
    assert explicit.status_code == 200
    assert explicit.json()["location"]["location_category"] == "sports"

    invalid = await client.post(
        "/api/v1/locations", json={**payload, "location_category": "unsupported"}, headers=headers,
    )
    assert invalid.status_code == 422

    public = {"X-School-Code": test_school["code"]}
    listing = await client.get("/api/v1/locations", headers=public)
    assert listing.status_code == 200
    assert {row["id"]: row["location_category"] for row in listing.json()}[location["id"]] == "dining"
    detail = await client.get(f"/api/v1/locations/{location['id']}", headers=public)
    assert detail.status_code == 200
    assert detail.json()["location"]["location_category"] == "dining"


@pytest.mark.asyncio
async def test_admin_change_is_school_scoped_and_audited(client, db_session, test_school):
    headers = await _headers(db_session, test_school["id"], test_school["code"], "admin")
    member = await _headers(db_session, test_school["id"], test_school["code"], "user")
    foreign = School(code="foreign-uni", name="外校", is_active=True)
    db_session.add(foreign)
    await db_session.flush()
    local = Location(school_id=test_school["id"], name="图书馆", latitude=31, longitude=120, is_verified=True)
    remote = Location(school_id=foreign.id, name="外校图书馆", latitude=31, longitude=120, is_verified=True)
    db_session.add_all([local, remote])
    await db_session.commit()

    payload = {"location_category": "public_space"}
    path = f"/api/v1/admin/locations/{local.id}/category"
    denied = await client.patch(path, headers=member, json=payload)
    assert denied.status_code == 403
    cross_school = await client.patch(f"/api/v1/admin/locations/{remote.id}/category", headers=headers, json=payload)
    assert cross_school.status_code == 404
    invalid = await client.patch(path, headers=headers, json={"location_category": "unsupported"})
    assert invalid.status_code == 422
    saved = await client.patch(path, headers=headers, json=payload)
    assert saved.status_code == 200
    assert saved.json()["location_category"] == "public_space"
    assert saved.json()["is_verified"] is True
    repeated = await client.patch(path, headers=headers, json=payload)
    assert repeated.status_code == 200

    audit = (await db_session.execute(select(AdminOperationLog).where(
        AdminOperationLog.target_id == local.id,
        AdminOperationLog.action == "update_location_category",
    ))).scalar_one()
    assert json.loads(audit.detail) == {"old": "study", "new": "public_space"}
