import asyncio
import os
import sys
from contextlib import asynccontextmanager
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from shared.broker_client import BrokerClient
from shared.logger import get_logger
from shared.models import MaintenanceIssue, Technician
from shared.enums import Urgency
from shared.validators import validate_room_number, validate_urgency
from shared.exceptions import HotelOSException, InvalidInputError
from shared.events import (MAINTENANCE_REPORTED, MAINTENANCE_ASSIGNED,
                           MAINTENANCE_RESOLVED, ROOM_MAINTENANCE)
from algorithms.priority_queue import MaintenancePriorityQueue
from config import BROKER_URL, MAINTENANCE_URL, MAINTENANCE_PORT

logger = get_logger("maintenance")
broker: Optional[BrokerClient] = None

issue_queue = MaintenancePriorityQueue()
issues_db = {}
technicians = [
    Technician("T1", "Bob", "plumbing"),
    Technician("T2", "Alice", "electrical"),
    Technician("T3", "Carol", "hvac"),
    Technician("T4", "David", "general"),
    Technician("T5", "Sara", "furniture"),
]
TECH_HOME_FLOORS = {"Bob": 1, "Alice": 2, "Carol": 3, "David": 2, "Sara": 1}
ISSUE_TYPE_TO_SPECIALTY = {
    "plumbing": "plumbing",
    "electrical": "electrical",
    "hvac": "hvac",
    "general": "general",
    "furniture": "furniture",
    "appliance": "furniture",
    "others": "general",
}
assignment_lock = asyncio.Lock()


def normalize_issue_type(value: Optional[str]) -> str:
    raw = (value or "General").strip()
    aliases = {
        "air conditioning": "HVAC",
        "ac": "HVAC",
        "hvac": "HVAC",
        "hvac / air conditioning": "HVAC",
    }
    key = raw.lower()
    display = aliases.get(key, raw.title())
    allowed = {"Plumbing", "Electrical", "HVAC", "General", "Furniture", "Appliance", "Others"}
    if display not in allowed:
        raise InvalidInputError("Invalid issue type")
    return display


def infer_issue_type(description: str) -> str:
    text = (description or "").lower()
    if not text.strip():
        return "Others"
    keyword_map = [
        ("Furniture", ("bed", "chair", "table", "sofa", "door", "window", "cabinet", "drawer", "wardrobe", "furniture", "broken furniture")),
        ("Plumbing", ("shower", "sink", "toilet", "leak", "water", "drain", "bath", "pipe", "faucet", "plumbing")),
        ("Electrical", ("light", "lamp", "socket", "electric", "power", "outlet", "switch", "charger")),
        ("HVAC", ("ac", "a/c", "air condition", "air conditioner", "cooling", "heating", "heater", "hvac", "temperature")),
        ("Appliance", ("tv", "television", "fridge", "mini fridge", "safe", "kettle", "remote", "appliance")),
    ]
    for issue_type, keywords in keyword_map:
        if any(keyword in text for keyword in keywords):
            return issue_type
    return "General"


def issue_specialty(issue: MaintenanceIssue) -> str:
    return ISSUE_TYPE_TO_SPECIALTY.get(issue.issue_type.lower(), "general")


def room_floor(room_id: int) -> int:
    return max(1, room_id // 100)


def technician_score(tech: Technician, issue: MaintenanceIssue) -> int:
    target = issue_specialty(issue)
    if tech.specialization == target:
        skill_score = 0
    elif tech.specialization == "general":
        skill_score = 20
    else:
        skill_score = 50
    floor_distance = abs(TECH_HOME_FLOORS.get(tech.name, 2) - room_floor(issue.room_id))
    return skill_score + floor_distance


async def assign_pending_issues():
    free = [t for t in technicians if not t.busy]
    if not free:
        return
    for issue in issue_queue.all_issues():
        if not free:
            break
        tech = min(free, key=lambda t: technician_score(t, issue))
        issue_queue.remove(issue.issue_id)
        issue.assign(tech.name, tech.specialization)
        tech.busy = True
        free.remove(tech)
        await broker.publish(MAINTENANCE_ASSIGNED, issue.to_dict())
        logger.info(
            f"Assigned {issue.issue_id} ({issue.issue_type}) to {tech.name} "
            f"[{tech.specialization}, floor {TECH_HOME_FLOORS.get(tech.name)}]"
        )

@asynccontextmanager
async def lifespan(app):
    global broker
    broker = BrokerClient(BROKER_URL, "maintenance", MAINTENANCE_URL)
    await asyncio.sleep(0.5)
    logger.info("Maintenance Service ready.")
    yield

app = FastAPI(title="Maintenance Service", lifespan=lifespan)

@app.exception_handler(HotelOSException)
async def hotelos_exception_handler(request, exc):
    return JSONResponse(status_code=400, content={"error": str(exc)})

@app.post("/events")
async def receive_event(body: dict):
    if broker:
        await broker.handle(body.get("event"), body.get("payload", {}))
    return {"ok": True}

@app.get("/")
def health():
    return {"service": "maintenance", "open_issues": len(issue_queue)}

class ReportReq(BaseModel):
    room_id: int
    description: Optional[str] = None
    urgency: str
    issue_type: Optional[str] = None
    report_photo: Optional[str] = None

@app.post("/report")
async def report_issue(req: ReportReq):
    rid = validate_room_number(req.room_id)
    urgency = validate_urgency(req.urgency)
    description = (req.description or "").strip()
    if len(description) > 200:
        raise InvalidInputError("Description max 200 chars")
    issue_type = normalize_issue_type(req.issue_type) if req.issue_type else infer_issue_type(description)
    if not description:
        description = "No description provided"

    async with assignment_lock:
        issue = MaintenanceIssue(
            rid,
            description,
            Urgency(urgency),
            report_photo=req.report_photo or "",
            issue_type=issue_type,
        )
        issue_queue.push(issue)
        issues_db[issue.issue_id] = issue
        await broker.publish(MAINTENANCE_REPORTED, issue.to_dict())
        await broker.publish(ROOM_MAINTENANCE, {
            "room_id": rid,
            "status": "Maintenance",
            "issue_id": issue.issue_id,
        })
        logger.info(f"Reported {issue.issue_id} for room {rid}, urgency {urgency}, type {issue_type}")
        await assign_pending_issues()

    return issue.to_dict()

class ResolveReq(BaseModel):
    issue_id: str
    resolved_photo: Optional[str] = None

@app.post("/resolve")
async def resolve_issue(req: ResolveReq):
    issue = issues_db.get(req.issue_id)
    if not issue:
        raise InvalidInputError(f"Issue {req.issue_id} not found")

    async with assignment_lock:
        if req.resolved_photo:
            issue.resolved_photo = req.resolved_photo
        issue.resolve()
        for t in technicians:
            if t.name == issue.assigned_to:
                t.busy = False
        await broker.publish(MAINTENANCE_RESOLVED, issue.to_dict())
        await broker.publish(ROOM_MAINTENANCE, {
            "room_id": issue.room_id,
            "status": "Ready",
            "issue_id": issue.issue_id,
        })
        logger.info(f"Resolved {issue.issue_id}")

        await assign_pending_issues()

    return issue.to_dict()

@app.get("/issues")
def list_issues():
    return [i.to_dict() for i in issues_db.values()]

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=MAINTENANCE_PORT)
