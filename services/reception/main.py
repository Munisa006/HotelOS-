import asyncio
import os
import secrets
import sys
from contextlib import asynccontextmanager
from datetime import datetime, timezone, timedelta
from typing import Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from shared.broker_client import BrokerClient
from shared.logger import get_logger
from shared.models import Room, Guest
from shared.enums import RoomType, RoomStatus
from shared.validators import (validate_guest_name, validate_room_number,
                               validate_room_type, validate_positive_int)
from shared.exceptions import (HotelOSException, RoomNotAvailableError,
                               InvalidInputError)
from shared.events import (ROOM_VACATED, ROOM_OCCUPIED, ROOM_CLEANED,
                           ROOM_CLEANING_STARTED, ROOM_MAINTENANCE,
                           GUEST_CHECKED_IN, GUEST_CHECKED_OUT, ORDER_DELIVERED,
                           CLEANING_REQUEST_COMPLETED, GUEST_STAY_EXTENDED)
from shared.constants import (
    LATE_CHECKOUT_FEE,
    STANDARD_CHECKOUT_HOUR,
    DISCOUNT_TIERS,
)
from shared.database import init_database, save_checkin, save_checkout, get_promotion_dates
from algorithms.room_assignment import assign_room
from algorithms.billing import calculate_bill, is_late_checkout
from services.guest_service import resolve_guest_for_checkin, record_completed_stay
from config import BROKER_URL, RECEPTION_URL, RECEPTION_PORT

logger = get_logger("reception")
broker: Optional[BrokerClient] = None

rooms_db = {}
guests_db = {}
charges_db = {}
guest_portal_db = {}
checkin_lock = asyncio.Lock()


def make_temp_password() -> str:
    return "HOTEL-" + secrets.token_hex(3).upper()


def make_temp_username(room_id: int) -> str:
    return f"guest-{room_id}-{secrets.token_hex(2).upper()}"


def init_rooms():
    layout = [
        (101, RoomType.SINGLE,     1, True,  80,  1),
        (102, RoomType.DOUBLE,     1, True,  120, 2),
        (103, RoomType.DOUBLE,     1, False, 120, 2),
        (104, RoomType.SUITE,      1, False, 250, 4),
        (115, RoomType.ACCESSIBLE, 1, True,  100, 2),
        (201, RoomType.SINGLE,     2, True,  80,  1),
        (202, RoomType.DOUBLE,     2, True,  120, 2),
        (203, RoomType.DOUBLE,     2, False, 120, 2),
        (204, RoomType.SUITE,      2, False, 250, 4),
        (205, RoomType.ACCESSIBLE, 2, True,  100, 2),
        (301, RoomType.DOUBLE,     3, True,  120, 2),
        (302, RoomType.DOUBLE,     3, True,  120, 2),
        (303, RoomType.SINGLE,     3, False, 80,  1),
        (304, RoomType.SUITE,      3, False, 250, 4),
        (305, RoomType.ACCESSIBLE, 3, True,  100, 2),
    ]
    for rid, rtype, floor, near_elev, rate, capacity in layout:
        rooms_db[rid] = Room(rid, rtype, floor, near_elev, rate, capacity)
        charges_db[rid] = []
    for i, (rid, *_rest) in enumerate(layout):
        rooms_db[rid]._cleaned_at = datetime.now(timezone.utc) - timedelta(minutes=i * 10)


def _promotion_window():
    start, end = get_promotion_dates()
    return start, end


def _build_bill(room, guest, charges, checkout_at: datetime, late_fee_override: Optional[float] = None):
    promo_start, promo_end = _promotion_window()
    bill = calculate_bill(
        room_rate=room.rate,
        nights=guest.nights,
        room_service_charges=charges,
        checkout_at=checkout_at,
        late_fee_override=late_fee_override,
        is_vip=guest.is_vip,
        promotion_start=promo_start,
        promotion_end=promo_end,
    )
    bill["checkout_at"] = checkout_at.isoformat()
    return bill


async def on_room_cleaned(payload: dict):
    rid = payload.get("room_id")
    if rid in rooms_db:
        rooms_db[rid].mark_ready()
        logger.info(f"Reception: room {rid} is Ready")


async def on_room_cleaning_started(payload: dict):
    rid = payload.get("room_id")
    if rid in rooms_db:
        rooms_db[rid].mark_cleaning_in_progress()


async def on_room_maintenance(payload: dict):
    rid = payload.get("room_id")
    if rid not in rooms_db:
        return
    if payload.get("status") == RoomStatus.MAINTENANCE.value:
        rooms_db[rid].mark_maintenance()
    elif payload.get("status") == RoomStatus.READY.value:
        rooms_db[rid].mark_ready()


async def on_order_delivered(payload: dict):
    rid = payload.get("room_id")
    total = payload.get("total", 0.0)
    if rid in charges_db:
        charges_db[rid].append(total)


async def on_cleaning_completed(payload: dict):
    rid = payload.get("room_id")
    fee = float(payload.get("fee") or 0)
    if rid in charges_db and fee > 0 and payload.get("charge_room"):
        charges_db[rid].append(fee)
        logger.info(f"Room {rid}: cleaning charge ${fee} added to bill")


@asynccontextmanager
async def lifespan(app):
    global broker
    init_rooms()
    try:
        init_database()
    except Exception as e:
        logger.error(f"Database init failed — rooms still available in memory: {e}")
    broker = BrokerClient(BROKER_URL, "reception", RECEPTION_URL)
    await asyncio.sleep(0.5)
    await broker.subscribe(ROOM_CLEANED, on_room_cleaned)
    await broker.subscribe(ROOM_CLEANING_STARTED, on_room_cleaning_started)
    await broker.subscribe(ROOM_MAINTENANCE, on_room_maintenance)
    await broker.subscribe(ORDER_DELIVERED, on_order_delivered)
    await broker.subscribe(CLEANING_REQUEST_COMPLETED, on_cleaning_completed)
    logger.info(f"Reception ready. {len(rooms_db)} rooms initialized.")
    yield


app = FastAPI(title="Reception Service", lifespan=lifespan)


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
    return {"service": "reception", "status": "ok", "rooms": len(rooms_db)}


@app.get("/rooms")
def list_rooms():
    return [r.to_dict() for r in rooms_db.values()]


@app.get("/guests")
def list_guests():
    now = datetime.now(timezone.utc)
    result = []
    for guest in guests_db.values():
        if not guest.assigned_room:
            continue
        result.append({
            **guest.to_public_dict(),
            "days_in_hotel": (now - guest.checked_in_at).days,
        })
    return result


@app.get("/guest-profile/{guest_id}")
def guest_profile(guest_id: str):
    guest = guests_db.get(guest_id)
    if not guest:
        raise InvalidInputError("Guest not found")
    return guest.to_public_dict()


@app.get("/pricing-info")
def pricing_info():
    promo_start, promo_end = _promotion_window()
    return {
        "late_checkout_fee": LATE_CHECKOUT_FEE,
        "standard_checkout_time": f"{STANDARD_CHECKOUT_HOUR}:00 PM",
        "vip_discount_percent": 10,
        "vip_stays_threshold": 5,
        "seasonal_discount_percent": 5,
        "promotion_start": str(promo_start) if promo_start else None,
        "promotion_end": str(promo_end) if promo_end else None,
        "discount_tiers": DISCOUNT_TIERS,
        "discount_rule": "Length-of-stay, VIP, and seasonal discounts stack in order.",
    }


class CheckInReq(BaseModel):
    name: str
    email: Optional[str] = None
    phone: Optional[str] = None
    passport: Optional[str] = None
    room_type: str
    requested_room_id: Optional[int] = None
    floor_pref: Optional[int] = None
    proximity_pref: Optional[str] = None
    nights: int = 1


@app.post("/check-in")
async def check_in(req: CheckInReq):
    name = validate_guest_name(req.name)
    email = (req.email or "").strip().lower()
    if email and ("@" not in email or "." not in email):
        raise InvalidInputError("Invalid guest email")
    room_type = validate_room_type(req.room_type)
    requested_room_id = (
        validate_room_number(req.requested_room_id)
        if req.requested_room_id is not None else None
    )
    nights = validate_positive_int(req.nights, "nights")
    if nights == 0:
        raise InvalidInputError("nights must be at least 1")

    guest_id, stay_count, is_vip = resolve_guest_for_checkin(name)
    portal_password = make_temp_password()

    async with checkin_lock:
        guest = Guest(
            guest_id=guest_id, name=name, room_type_pref=room_type,
            floor_pref=req.floor_pref, proximity_pref=req.proximity_pref,
            nights=nights, stay_count=stay_count, is_vip=is_vip,
            email=email, phone=req.phone, portal_password=portal_password,
        )
        if requested_room_id is not None:
            room = rooms_db.get(requested_room_id)
            if room is None:
                raise InvalidInputError(f"Room {requested_room_id} does not exist.")
            if room.status != RoomStatus.READY:
                raise RoomNotAvailableError(
                    f"Room {requested_room_id} is currently {room.status.value.lower()}."
                )
            if room.room_type.value != room_type:
                raise InvalidInputError(
                    f"Room {requested_room_id} is a {room.room_type.value} room, not {room_type}."
                )
            if req.floor_pref is not None and room.floor != req.floor_pref:
                raise InvalidInputError(
                    f"Room {requested_room_id} is on floor {room.floor}, not floor {req.floor_pref}."
                )
        else:
            room = assign_room(guest, list(rooms_db.values()))
        if room is None:
            available_types = set(
                r.room_type.value for r in rooms_db.values()
                if r.status == RoomStatus.READY
            )
            available_types.discard(room_type)
            alternatives = sorted(available_types)
            msg = f"No '{room_type}' rooms currently available."
            if alternatives:
                msg += f" Alternative available: {', '.join(alternatives)}."
            else:
                msg += " All rooms are occupied or not ready."
            raise RoomNotAvailableError(msg)
        room.mark_occupied(guest_id)
        guest.assigned_room = room.room_id
        portal_username = make_temp_username(room.room_id)
        guests_db[guest_id] = guest
        guest_portal_db[portal_username] = {
            "username": portal_username,
            "email": email,
            "password": portal_password,
            "guest_id": guest_id,
            "name": name,
            "room_id": room.room_id,
        }
        charges_db.setdefault(room.room_id, [])

    await broker.publish(GUEST_CHECKED_IN, {
        "guest_id": guest_id, "name": name, "room_id": room.room_id,
        "nights": nights, "is_vip": is_vip, "stay_count": stay_count,
        "email": email, "phone": req.phone or "",
    })
    await broker.publish(ROOM_OCCUPIED, {
        "room_id": room.room_id, "guest_id": guest_id, "guest_name": name,
        "status": RoomStatus.OCCUPIED.value, "guest_phone": req.phone or "",
    })
    save_checkin(guest_id, name, room.room_id, room.room_type.value,
                 room.floor, room.rate, nights, room.near_elevator)
    return {
        "guest": guest.to_public_dict(),
        "room": room.to_dict(),
        "portal": {"username": portal_username, "temporary_password": portal_password},
    }


class GuestLoginReq(BaseModel):
    username: str
    password: str


@app.post("/guest-login")
async def guest_login(req: GuestLoginReq):
    username = (req.username or "").strip()
    record = guest_portal_db.get(username)
    if not record or not secrets.compare_digest(req.password, record["password"]):
        raise InvalidInputError("Invalid guest portal login")
    room = rooms_db.get(record["room_id"])
    if not room or room.status != RoomStatus.OCCUPIED:
        raise InvalidInputError("Guest stay is not active")
    return {
        "username": username,
        "role": "guest",
        "role_label": "Guest",
        "display_name": record["name"],
        "initials": (record["name"][:1] or "G").upper(),
        "room_id": record["room_id"],
        "guest_id": record["guest_id"],
    }


class CheckOutReq(BaseModel):
    room_id: int
    checkout_at: Optional[str] = Field(
        None,
        description="ISO datetime; late fee auto-applied after 12:00 PM",
    )
    late_fee_override: Optional[float] = Field(
        None,
        ge=0,
        description="Optional Reception override/waiver for the late checkout fee",
    )


class ExtendStayReq(BaseModel):
    room_id: int
    additional_nights: int = Field(1, ge=1, le=30)


class SyncActiveGuestReq(BaseModel):
    room_id: int
    guest_id: Optional[str] = None
    name: Optional[str] = None
    nights: int = Field(1, ge=1, le=365)
    email: Optional[str] = None
    phone: Optional[str] = None
    stay_count: int = Field(0, ge=0)
    is_vip: bool = False


def _parse_checkout_at(value: Optional[str]) -> datetime:
    if not value:
        return datetime.now(timezone.utc)
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise InvalidInputError("Invalid checkout_at format")


def _occupied_room_and_guest(room_id: int):
    rid = validate_room_number(room_id)
    room = rooms_db.get(rid)
    if not room or room.status != RoomStatus.OCCUPIED:
        raise InvalidInputError(f"Room {rid} is not occupied")
    guest = guests_db.get(room.guest_id)
    if not guest:
        raise InvalidInputError(f"No guest in room {rid}")
    return rid, room, guest


@app.post("/sync-active-guest")
async def sync_active_guest(req: SyncActiveGuestReq):
    """Repair an active room/guest link after dashboard/browser state is restored."""
    rid = validate_room_number(req.room_id)
    room = rooms_db.get(rid)
    if room is None:
        raise InvalidInputError(f"Room {rid} does not exist")

    existing_guest = guests_db.get(room.guest_id) if room.guest_id else None
    if room.status == RoomStatus.OCCUPIED and existing_guest:
        return {
            "guest_id": existing_guest.guest_id,
            "name": existing_guest.name,
            "room_id": rid,
            "nights": existing_guest.nights,
            "is_vip": existing_guest.is_vip,
            "stay_count": existing_guest.stay_count,
            "status": room.status.value,
        }

    guest_id = (req.guest_id or room.guest_id or f"restored-{rid}").strip()
    name = (req.name or "Guest").strip()[:80] or "Guest"
    guest = guests_db.get(guest_id)
    if guest is None:
        guest = Guest(
            guest_id=guest_id,
            name=name,
            room_type_pref=room.room_type.value,
            floor_pref=room.floor,
            nights=req.nights,
            stay_count=req.stay_count,
            is_vip=req.is_vip,
            email=req.email or "",
            phone=req.phone or "",
        )
        guests_db[guest_id] = guest
    else:
        guest.name = name or guest.name
        guest.nights = req.nights or guest.nights
        guest.stay_count = req.stay_count
        guest.is_vip = req.is_vip
        guest.email = (req.email or guest.email or "").strip().lower()
        guest.phone = (req.phone or guest.phone or "").strip()
    guest.assigned_room = rid
    room.mark_occupied(guest_id)
    charges_db.setdefault(rid, [])

    return {
        "guest_id": guest.guest_id,
        "name": guest.name,
        "room_id": rid,
        "nights": guest.nights,
        "is_vip": guest.is_vip,
        "stay_count": guest.stay_count,
        "status": room.status.value,
    }


@app.post("/extend-stay")
async def extend_stay(req: ExtendStayReq):
    rid, room, guest = _occupied_room_and_guest(req.room_id)
    extra_nights = validate_positive_int(req.additional_nights, "additional_nights")
    if extra_nights > 30:
        raise InvalidInputError("additional_nights must be 30 or less")
    guest.nights += extra_nights
    payload = {
        "guest_id": guest.guest_id,
        "name": guest.name,
        "room_id": rid,
        "added_nights": extra_nights,
        "nights": guest.nights,
        "is_vip": guest.is_vip,
        "stay_count": guest.stay_count,
    }
    await broker.publish(GUEST_STAY_EXTENDED, payload)
    logger.info(f"Room {rid}: stay extended by {extra_nights} night(s), now {guest.nights}")
    return payload


@app.post("/bill-preview")
async def bill_preview(req: CheckOutReq):
    rid, room, guest = _occupied_room_and_guest(req.room_id)
    checkout_at = _parse_checkout_at(req.checkout_at)
    return {
        "bill": _build_bill(room, guest, charges_db.get(rid, []), checkout_at, req.late_fee_override),
        "room_id": rid,
        "guest_name": guest.name,
        "checkout_at": checkout_at.isoformat(),
        "late_checkout_auto": is_late_checkout(checkout_at),
    }


@app.post("/check-out")
async def check_out(req: CheckOutReq):
    rid, room, guest = _occupied_room_and_guest(req.room_id)
    checkout_at = _parse_checkout_at(req.checkout_at)

    bill = _build_bill(room, guest, charges_db.get(rid, []), checkout_at, req.late_fee_override)

    room.mark_vacated()
    charges_db[rid] = []

    loyalty = record_completed_stay(guest.guest_id, guest.name)

    await broker.publish(ROOM_VACATED, {
        "room_id": rid,
        "previous_guest": guest.name,
        "guest_email": guest.email,
        "guest_phone": guest.phone,
    })
    await broker.publish(GUEST_CHECKED_OUT, {
        "guest_id": guest.guest_id, "room_id": rid, "bill": bill,
        "loyalty": loyalty,
    })
    for portal_username, record in list(guest_portal_db.items()):
        if record.get("guest_id") == guest.guest_id:
            guest_portal_db.pop(portal_username, None)
    del guests_db[guest.guest_id]

    save_checkout(guest.guest_id, guest.name, rid, bill)
    return {
        "bill": bill,
        "room_id": rid,
        "guest_name": guest.name,
        "loyalty": loyalty,
        "checkout_at": checkout_at.isoformat(),
        "late_checkout_auto": is_late_checkout(checkout_at),
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=RECEPTION_PORT)



