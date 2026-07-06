from datetime import datetime, timezone
from typing import Optional, List, Dict
from .enums import (
    RoomStatus, RoomType, OrderState, CleaningRequestState, Urgency, IssueStatus,
    HousekeepingTaskType, HousekeepingTaskStatus,
)
class Room:
    def __init__(self, room_id: int, room_type: RoomType, floor: int,
                 near_elevator: bool, rate: float, capacity: int = 2):
        self.room_id = room_id
        self.room_type = room_type
        self.floor = floor
        self.near_elevator = near_elevator
        self.rate = rate
        self.capacity = capacity
        self._status: RoomStatus = RoomStatus.READY
        self._cleaned_at: datetime = datetime.now(timezone.utc)
        self._guest_id: Optional[str] = None

    @property
    def status(self) -> RoomStatus:
        return self._status
    @property
    def cleaned_at(self) -> datetime:
        return self._cleaned_at
    @property
    def guest_id(self) -> Optional[str]:
        return self._guest_id
    def mark_occupied(self, guest_id: str):
        self._status = RoomStatus.OCCUPIED
        self._guest_id = guest_id
    def mark_vacated(self):
        self._status = RoomStatus.DIRTY
        self._guest_id = None
    def mark_cleaning_in_progress(self):
        self._status = RoomStatus.CLEANING_IN_PROGRESS
    def mark_ready(self):
        self._status = RoomStatus.READY
        self._cleaned_at = datetime.now(timezone.utc)

    def mark_maintenance(self):
        self._status = RoomStatus.MAINTENANCE

    def to_dict(self) -> dict:
        return {
            "room_id": self.room_id,
            "room_type": self.room_type.value,
            "floor": self.floor,
            "near_elevator": self.near_elevator,
            "rate": self.rate,
            "capacity": self.capacity,
            "status": self._status.value,
            "cleaned_at": self._cleaned_at.isoformat(),
            "guest_id": self._guest_id,
        }


class Guest:
    """In-stay guest; loyalty profile persisted in DB via guest_id."""

    def __init__(self, guest_id: str, name: str, room_type_pref: str,
                 floor_pref: Optional[int] = None,
                 proximity_pref: Optional[str] = None,
                 nights: int = 1,
                 stay_count: int = 0,
                 is_vip: bool = False,
                 email: Optional[str] = None,
                 phone: Optional[str] = None,
                 portal_password: Optional[str] = None,
                 _payment_info: Optional[str] = None):
        self.guest_id = guest_id
        self.name = name
        self.room_type_pref = room_type_pref
        self.floor_pref = floor_pref
        self.proximity_pref = proximity_pref
        self.nights = nights
        self.stay_count = stay_count
        self.is_vip = is_vip
        self.email = (email or "").strip().lower()
        self.phone = (phone or "").strip()
        self.portal_password = portal_password
        self.checked_in_at = datetime.now(timezone.utc)
        self.assigned_room: Optional[int] = None
        self._payment_info = _payment_info or "**** **** **** 0000"

    def to_public_dict(self) -> dict:
        return {
            "guest_id": self.guest_id,
            "name": self.name,
            "room_type_pref": self.room_type_pref,
            "nights": self.nights,
            "assigned_room": self.assigned_room,
            "stay_count": self.stay_count,
            "is_vip": self.is_vip,
            "email": self.email,
            "checked_in_at": self.checked_in_at.isoformat(),
        }


class HousekeepingTask:
    """Housekeeping work item — checkout cleaning after guest leaves."""

    def __init__(
        self,
        task_id: str,
        room_id: int,
        task_type: HousekeepingTaskType,
        guest_stays_checked_in: bool = False,
    ):
        self.task_id = task_id
        self.room_id = room_id
        self.task_type = task_type
        self.status = HousekeepingTaskStatus.PENDING
        self.assigned_staff: Optional[str] = None
        self.guest_stays_checked_in = guest_stays_checked_in
        self.created_at = datetime.now(timezone.utc)
        self.completed_at: Optional[datetime] = None

    def to_dict(self) -> dict:
        return {
            "task_id": self.task_id,
            "room_id": self.room_id,
            "task_type": self.task_type.value,
            "status": self.status.value,
            "assigned_staff": self.assigned_staff,
            "guest_stays_checked_in": self.guest_stays_checked_in,
            "created_at": self.created_at.isoformat(),
            "completed_at": self.completed_at.isoformat() if self.completed_at else None,
        }


class CleaningRequest:
    """Guest-requested in-room cleaning (booked via room service, not housekeeping checkout)."""
    _id_counter = 0

    def __init__(
        self,
        room_id: int,
        areas: str,
        cleaning_type: str = "refresh",
        fee: float = 0.0,
        notes: str = "",
        condition_photo: str = "",
        preferred_start: str = "",
        preferred_end: str = "",
    ):
        CleaningRequest._id_counter += 1
        self.request_id = f"CLN-{CleaningRequest._id_counter:04d}"
        self.room_id = room_id
        self.areas = areas.strip()
        self.cleaning_type = cleaning_type
        self.fee = round(float(fee), 2)
        self.notes = (notes or "").strip()
        self.condition_photo = condition_photo or ""
        self.preferred_start = (preferred_start or "").strip()
        self.preferred_end = (preferred_end or "").strip()
        self.completion_photo = ""
        self.billed = False
        self.state: CleaningRequestState = CleaningRequestState.RECEIVED
        self.created_at = datetime.now(timezone.utc)

    def advance(self):
        lifecycle = [
            CleaningRequestState.RECEIVED,
            CleaningRequestState.IN_PROGRESS,
            CleaningRequestState.COMPLETED,
        ]
        idx = lifecycle.index(self.state)
        if idx < len(lifecycle) - 1:
            self.state = lifecycle[idx + 1]

    def to_dict(self) -> dict:
        return {
            "request_id": self.request_id,
            "room_id": self.room_id,
            "areas": self.areas,
            "cleaning_type": self.cleaning_type,
            "fee": self.fee,
            "notes": self.notes,
            "condition_photo": self.condition_photo,
            "preferred_start": self.preferred_start,
            "preferred_end": self.preferred_end,
            "completion_photo": self.completion_photo,
            "billed": self.billed,
            "state": self.state.value,
            "created_at": self.created_at.isoformat(),
        }


class Order:
    _id_counter = 0

    def __init__(self, room_id: int, items: List[Dict], route: str = "kitchen"):
        Order._id_counter += 1
        self.order_id = f"ORD-{Order._id_counter:04d}"
        self.room_id = room_id
        self.items = items
        self.route = route
        self.state: OrderState = OrderState.RECEIVED
        self.created_at = datetime.now(timezone.utc)
        self.last_action_by = "Room Service"

    @property
    def total(self) -> float:
        return round(sum(i["qty"] * i["price"] for i in self.items), 2)

    def advance(self):
        if self.route == "kitchen":
            lifecycle = [OrderState.RECEIVED, OrderState.PREPARING,
                         OrderState.READY_FOR_PICKUP, OrderState.OUT_FOR_DELIVERY,
                         OrderState.DELIVERED]
        else:
            lifecycle = [OrderState.RECEIVED, OrderState.OUT_FOR_DELIVERY, OrderState.DELIVERED]
        idx = lifecycle.index(self.state)
        if idx < len(lifecycle) - 1:
            self.state = lifecycle[idx + 1]

    def to_dict(self) -> dict:
        return {
            "order_id": self.order_id,
            "room_id": self.room_id,
            "items": self.items,
            "route": self.route,
            "state": self.state.value,
            "total": self.total,
            "created_at": self.created_at.isoformat(),
            "last_action_by": self.last_action_by,
        }


class MaintenanceIssue:
    _id_counter = 0

    def __init__(self, room_id: int, description: str, urgency: Urgency, report_photo: str = "", issue_type: str = "General"):
        MaintenanceIssue._id_counter += 1
        self.issue_id = f"ISS-{MaintenanceIssue._id_counter:04d}"
        self.room_id = room_id
        self.issue_type = issue_type or "General"
        self.description = description
        self.report_photo = report_photo or ""
        self.resolved_photo = ""
        self.urgency = urgency
        self.status: IssueStatus = IssueStatus.OPEN
        self.assigned_to: Optional[str] = None
        self.assigned_specialty: Optional[str] = None
        self.reported_at = datetime.now(timezone.utc)
        self.resolved_at: Optional[datetime] = None

    def assign(self, technician_name: str, specialty: Optional[str] = None):
        self.assigned_to = technician_name
        self.assigned_specialty = specialty
        self.status = IssueStatus.IN_PROGRESS

    def resolve(self):
        self.status = IssueStatus.RESOLVED
        self.resolved_at = datetime.now(timezone.utc)

    def to_dict(self) -> dict:
        return {
            "issue_id": self.issue_id,
            "room_id": self.room_id,
            "issue_type": self.issue_type,
            "description": self.description,
            "report_photo": self.report_photo,
            "resolved_photo": self.resolved_photo,
            "urgency": self.urgency.value,
            "status": self.status.value,
            "assigned_to": self.assigned_to,
            "assigned_specialty": self.assigned_specialty,
            "reported_at": self.reported_at.isoformat(),
        }


class StaffMember:
    def __init__(self, staff_id: str, name: str):
        self.staff_id = staff_id
        self.name = name
        self.busy = False

    def perform_duty(self, *args, **kwargs):
        raise NotImplementedError("Subclasses must implement perform_duty")

    def __repr__(self):
        return f"{self.__class__.__name__}(name='{self.name}')"


class Receptionist(StaffMember):
    def perform_duty(self, action: str = "check_in"):
        return f"{self.name} performed reception duty: {action}"


class Housekeeper(StaffMember):
    def perform_duty(self, room_id: Optional[int] = None):
        return f"{self.name} cleaned room {room_id}"


class Technician(StaffMember):
    def __init__(self, staff_id: str, name: str, specialization: str = "general"):
        super().__init__(staff_id, name)
        self.specialization = specialization


    def perform_duty(self, issue_id: Optional[str] = None):
        return (f"{self.name} (specialization: {self.specialization}) "
                f"is fixing issue {issue_id}")
