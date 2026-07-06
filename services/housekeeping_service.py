"""
Housekeeping task service — queue, assignment, and completion.
"""
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from shared.enums import HousekeepingTaskType, HousekeepingTaskStatus
from shared.database import (
    create_housekeeping_task,
    update_housekeeping_task,
    get_housekeeping_task,
    list_housekeeping_tasks,
    list_housekeeping_history,
)
from shared.exceptions import InvalidInputError
from shared.logger import get_logger

logger = get_logger("housekeeping_service")


def _next_task_id() -> str:
    return f"HK-{uuid.uuid4().hex[:8].upper()}"


def create_task(
    room_id: int,
    task_type: HousekeepingTaskType,
    guest_stays_checked_in: bool = False,
) -> dict:
    """Create a pending housekeeping task (checkout or scheduled long-stay)."""
    task_id = _next_task_id()
    row = create_housekeeping_task(
        task_id=task_id,
        room_id=room_id,
        task_type=task_type.value,
        status=HousekeepingTaskStatus.PENDING.value,
        guest_stays_checked_in=guest_stays_checked_in,
    )
    logger.info(f"Task {task_id} created: {task_type.value} room {room_id}")
    return row


def get_pending_tasks() -> List[dict]:
    return list_housekeeping_tasks(status=HousekeepingTaskStatus.PENDING.value)


def get_in_progress_tasks() -> List[dict]:
    return list_housekeeping_tasks(status=HousekeepingTaskStatus.IN_PROGRESS.value)


def get_all_active_tasks() -> List[dict]:
    pending = list_housekeeping_tasks(status=HousekeepingTaskStatus.PENDING.value)
    in_prog = list_housekeeping_tasks(status=HousekeepingTaskStatus.IN_PROGRESS.value)
    return pending + in_prog


def assign_task(task_id: str, staff_name: str) -> dict:
    task = get_housekeeping_task(task_id)
    if not task:
        raise InvalidInputError(f"Task {task_id} not found")
    if task["status"] != HousekeepingTaskStatus.PENDING.value:
        raise InvalidInputError(f"Task {task_id} is not pending")
    return update_housekeeping_task(
        task_id,
        status=HousekeepingTaskStatus.IN_PROGRESS.value,
        assigned_staff=staff_name,
    )


def start_task(task_id: str, staff_name: Optional[str] = None) -> dict:
    """Mark in progress (optionally assign staff)."""
    task = get_housekeeping_task(task_id)
    if not task:
        raise InvalidInputError(f"Task {task_id} not found")
    kwargs = {"status": HousekeepingTaskStatus.IN_PROGRESS.value}
    if staff_name:
        kwargs["assigned_staff"] = staff_name
    elif not task.get("assigned_staff"):
        kwargs["assigned_staff"] = "Unassigned"
    return update_housekeeping_task(task_id, **kwargs)


def complete_task(task_id: str) -> dict:
    task = get_housekeeping_task(task_id)
    if not task:
        raise InvalidInputError(f"Task {task_id} not found")
    return update_housekeeping_task(
        task_id,
        status=HousekeepingTaskStatus.COMPLETED.value,
        completed_at=datetime.now(timezone.utc),
    )


def get_history(limit: int = 50) -> List[dict]:
    return list_housekeeping_history(limit=limit)


def list_tasks_filtered(status: Optional[str] = None) -> List[dict]:
    return list_housekeeping_tasks(status=status)
