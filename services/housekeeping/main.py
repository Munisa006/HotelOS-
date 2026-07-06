"""
Housekeeping microservice — checkout cleaning only (after guest leaves).
"""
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
from shared.validators import validate_room_number
from shared.exceptions import HotelOSException, InvalidInputError
from shared.events import (
    ROOM_VACATED,
    ROOM_CLEANING_STARTED, ROOM_CLEANED,
)
from shared.enums import HousekeepingTaskType
from services import housekeeping_service as hk
from config import BROKER_URL, HOUSEKEEPING_URL, HOUSEKEEPING_PORT

logger = get_logger("housekeeping")
broker: Optional[BrokerClient] = None

_active_by_room = {}
_task_photos = {}


async def on_room_vacated(payload: dict):
    """Checkout: guest left → room Dirty → housekeeping task created."""
    rid = payload.get("room_id")
    if rid is None:
        return
    if rid in _active_by_room:
        return
    task = hk.create_task(
        rid,
        HousekeepingTaskType.CHECKOUT_CLEANING,
        guest_stays_checked_in=False,
    )
    _active_by_room[rid] = task["task_id"]
    logger.info(f"Checkout cleaning task {task['task_id']} for room {rid}")


@asynccontextmanager
async def lifespan(app):
    global broker
    try:
        from shared.database import init_database
        init_database()
    except Exception as e:
        logger.error(f"Database init: {e}")
    broker = BrokerClient(BROKER_URL, "housekeeping", HOUSEKEEPING_URL)
    await asyncio.sleep(0.5)
    await broker.subscribe(ROOM_VACATED, on_room_vacated)
    logger.info("Housekeeping service ready.")
    yield


app = FastAPI(title="Housekeeping Service", lifespan=lifespan)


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
    return {
        "service": "housekeeping",
        "pending": len(hk.get_pending_tasks()),
        "in_progress": len(hk.get_in_progress_tasks()),
    }


@app.get("/tasks")
def list_tasks(status: Optional[str] = None):
    if status:
        tasks = hk.list_tasks_filtered(status=status)
    else:
        tasks = hk.get_all_active_tasks()
    return [t for t in tasks if t.get("task_type") == HousekeepingTaskType.CHECKOUT_CLEANING.value]


@app.get("/tasks/pending")
def pending_tasks():
    return [t for t in hk.get_pending_tasks()
            if t.get("task_type") == HousekeepingTaskType.CHECKOUT_CLEANING.value]


@app.get("/tasks/history")
def task_history(limit: int = 50):
    return hk.get_history(limit=limit)


class AssignReq(BaseModel):
    task_id: str
    staff_name: str


@app.post("/tasks/assign")
async def assign_task(req: AssignReq):
    return hk.assign_task(req.task_id, req.staff_name)


class TaskIdReq(BaseModel):
    task_id: str
    staff_name: Optional[str] = None
    before_photo: Optional[str] = None
    after_photo: Optional[str] = None


@app.post("/tasks/start")
async def start_task(req: TaskIdReq):
    task = hk.get_housekeeping_task(req.task_id)
    if not task:
        raise InvalidInputError(f"Task {req.task_id} not found")
    if not req.before_photo:
        raise InvalidInputError("Before cleaning photo is required")
    rid = task["room_id"]
    hk.start_task(req.task_id, req.staff_name)
    photos = _task_photos.setdefault(req.task_id, {})
    photos["before_photo"] = req.before_photo
    await broker.publish(ROOM_CLEANING_STARTED, {
        "room_id": rid,
        "status": "Cleaning In Progress",
        "task_id": req.task_id,
        "before_photo": photos.get("before_photo", ""),
    })
    return {"task_id": req.task_id, "room_id": rid, "status": "In Progress", **photos}


@app.post("/tasks/complete")
async def complete_task(req: TaskIdReq):
    task = hk.get_housekeeping_task(req.task_id)
    if not task:
        raise InvalidInputError(f"Task {req.task_id} not found")
    if not req.after_photo:
        raise InvalidInputError("After cleaning photo is required")
    rid = validate_room_number(task["room_id"])
    hk.complete_task(req.task_id)
    photos = _task_photos.setdefault(req.task_id, {})
    photos["after_photo"] = req.after_photo
    _active_by_room.pop(rid, None)
    await broker.publish(ROOM_CLEANED, {
        "room_id": rid,
        "status": "Ready",
        "task_id": req.task_id,
        "after_photo": photos.get("after_photo", ""),
    })
    return {"task_id": req.task_id, "room_id": rid, "status": "Completed", "room_status": "Ready", **photos}


class RoomReq(BaseModel):
    room_id: int
    staff_name: Optional[str] = "Staff"
    before_photo: Optional[str] = None
    after_photo: Optional[str] = None


@app.post("/start-cleaning")
async def start_cleaning_legacy(req: RoomReq):
    tid = _active_by_room.get(req.room_id)
    if not tid:
        pending = hk.get_pending_tasks()
        match = next(
            (t for t in pending
             if t["room_id"] == req.room_id
             and t["task_type"] == HousekeepingTaskType.CHECKOUT_CLEANING.value),
            None,
        )
        if not match:
            raise InvalidInputError(f"No pending checkout task for room {req.room_id}")
        tid = match["task_id"]
    return await start_task(TaskIdReq(task_id=tid, staff_name=req.staff_name, before_photo=req.before_photo))


@app.post("/finish-cleaning")
async def finish_cleaning_legacy(req: RoomReq):
    tid = _active_by_room.get(req.room_id)
    if not tid:
        raise InvalidInputError(f"No active task for room {req.room_id}")
    return await complete_task(TaskIdReq(task_id=tid, after_photo=req.after_photo))


@app.get("/queue")
def queue_snapshot():
    checkout_only = lambda lst: [
        t for t in lst if t.get("task_type") == HousekeepingTaskType.CHECKOUT_CLEANING.value
    ]
    return {
        "pending": checkout_only(hk.get_pending_tasks()),
        "in_progress": checkout_only(hk.get_in_progress_tasks()),
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=HOUSEKEEPING_PORT)
