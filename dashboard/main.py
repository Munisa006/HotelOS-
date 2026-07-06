"""Operations Dashboard — WebSocket + Basic Auth + state aggregator + proxy."""
import asyncio
import json
import os
import secrets
import sys
from contextlib import asynccontextmanager
from typing import List, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import httpx
from fastapi import (Depends, FastAPI, HTTPException, Request, WebSocket,
                     WebSocketDisconnect, status)
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from pydantic import BaseModel

from shared.broker_client import BrokerClient
from shared.auth import get_user_profile, verify_credentials, verify_token
from shared.logger import get_logger
from shared.constants import DASHBOARD_TOKEN
from shared.events import (
    ROOM_VACATED, ROOM_OCCUPIED, ROOM_CLEANED, ROOM_CLEANING_STARTED, ROOM_MAINTENANCE,
    ORDER_CREATED, ORDER_PREPARING, ORDER_READY_FOR_PICKUP, ORDER_OUT_FOR_DELIVERY, ORDER_DELIVERED,
    CLEANING_REQUEST_CREATED, CLEANING_REQUEST_IN_PROGRESS, CLEANING_REQUEST_COMPLETED,
    MAINTENANCE_REPORTED, MAINTENANCE_ASSIGNED, MAINTENANCE_RESOLVED,
    GUEST_CHECKED_IN, GUEST_STAY_EXTENDED, GUEST_CHECKED_OUT,
    LOST_FOUND_REPORTED,
)
from config import (BROKER_URL, DASHBOARD_URL, DASHBOARD_PORT, RECEPTION_URL,
                    HOUSEKEEPING_URL, ROOM_SERVICE_URL, MAINTENANCE_URL)

logger = get_logger("dashboard")

state = {
    "rooms": {},
    "orders": {},
    "cleaning_requests": {},
    "issues": {},
    "guests": {},
    "guest_details": {},
    "order_history": {},
    "cleaning_history": [],
    "maintenance_history": [],
    "lost_found": {},
    "last_checkout_guests": {},
    "checkout_records": [],
    "pricing": {},
}

DEFAULT_ROOM_LAYOUT = [
    (101, "single", 1, True, 80, 1),
    (102, "double", 1, True, 120, 2),
    (103, "double", 1, False, 120, 2),
    (104, "suite", 1, False, 250, 4),
    (115, "accessible", 1, True, 100, 2),
    (201, "single", 2, True, 80, 1),
    (202, "double", 2, True, 120, 2),
    (203, "double", 2, False, 120, 2),
    (204, "suite", 2, False, 250, 4),
    (205, "accessible", 2, True, 100, 2),
    (301, "double", 3, True, 120, 2),
    (302, "double", 3, True, 120, 2),
    (303, "single", 3, False, 80, 1),
    (304, "suite", 3, False, 250, 4),
    (305, "accessible", 3, True, 100, 2),
]


def ensure_default_rooms():
    """Keep the room board populated even if Reception is still starting."""
    if state.get("rooms"):
        return
    for room_id, room_type, floor, near_elevator, rate, capacity in DEFAULT_ROOM_LAYOUT:
        state["rooms"][room_id] = {
            "room_id": room_id,
            "room_type": room_type,
            "floor": floor,
            "near_elevator": near_elevator,
            "rate": rate,
            "capacity": capacity,
            "status": "Ready",
            "cleaned_at": "",
            "guest_id": None,
        }


def room_state_key(room_id):
    """Return the exact key used by state['rooms'] for int/string room ids."""
    rooms = state.get("rooms", {})
    if room_id in rooms:
        return room_id
    text = str(room_id)
    if text in rooms:
        return text
    try:
        number = int(room_id)
    except (TypeError, ValueError):
        return None
    if number in rooms:
        return number
    return None
ws_clients: List[WebSocket] = []
broker: Optional[BrokerClient] = None
SESSION_USERS: dict[str, dict] = {}

ALL_EVENTS = [
    ROOM_VACATED, ROOM_OCCUPIED, ROOM_CLEANED, ROOM_CLEANING_STARTED,
    ROOM_MAINTENANCE,
    ORDER_CREATED, ORDER_PREPARING, ORDER_READY_FOR_PICKUP, ORDER_OUT_FOR_DELIVERY, ORDER_DELIVERED,
    CLEANING_REQUEST_CREATED, CLEANING_REQUEST_IN_PROGRESS, CLEANING_REQUEST_COMPLETED,
    MAINTENANCE_REPORTED, MAINTENANCE_ASSIGNED, MAINTENANCE_RESOLVED,
    GUEST_CHECKED_IN, GUEST_STAY_EXTENDED, GUEST_CHECKED_OUT,
]

SENSITIVE_FIELDS = {"payment_info", "_payment_info", "passport", "card_number"}

STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")


async def broadcast_state(event_name: str, payload: dict):
    message = json.dumps({"event": event_name, "payload": payload, "state": state})
    for ws in list(ws_clients):
        try:
            await ws.send_text(message)
        except Exception:
            pass


async def fetch_initial_rooms():
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.get(f"{RECEPTION_URL}/rooms")
            if r.status_code != 200:
                logger.error(f"Reception /rooms returned {r.status_code}")
                ensure_default_rooms()
                return
            state["rooms"] = {}
            for room in r.json():
                state["rooms"][room["room_id"]] = room
            logger.info(f"Loaded {len(state['rooms'])} rooms")
            pr = await client.get(f"{RECEPTION_URL}/pricing-info")
            if pr.status_code == 200:
                state["pricing"] = pr.json()
            gr = await client.get(f"{RECEPTION_URL}/guests")
            if gr.status_code == 200:
                for g in gr.json():
                    rid = str(g.get("assigned_room", ""))
                    if rid:
                        state["guests"][rid] = g.get("name")
                        state["guest_details"][rid] = g
    except Exception as e:
        logger.error(f"Could not fetch rooms: {e}")
        ensure_default_rooms()


async def fetch_initial_cleaning_requests():
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.get(f"{ROOM_SERVICE_URL}/cleaning-requests")
            if r.status_code == 200:
                for req in r.json():
                    state["cleaning_requests"][req["request_id"]] = req
    except Exception as e:
        logger.error(f"Could not fetch cleaning requests: {e}")


async def fetch_initial_orders():
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.get(f"{ROOM_SERVICE_URL}/orders")
            if r.status_code == 200:
                for order in r.json():
                    if order.get("state") != "Delivered":
                        state["orders"][order["order_id"]] = order
    except Exception as e:
        logger.error(f"Could not fetch room service orders: {e}")


def make_handler(event_name):
    async def handler(payload):
        safe = {k: v for k, v in payload.items() if k not in SENSITIVE_FIELDS}

        if event_name in (ROOM_OCCUPIED, ROOM_CLEANED,
                          ROOM_CLEANING_STARTED, ROOM_VACATED, ROOM_MAINTENANCE):
            rid = safe.get("room_id")
            room_key = room_state_key(rid)
            if room_key is not None:
                if event_name == ROOM_OCCUPIED:
                    state["rooms"][room_key]["status"] = "Occupied"
                    state["last_checkout_guests"].pop(str(rid), None)
                    state["guests"][str(rid)] = safe.get("guest_name")
                    state["guest_details"][str(rid)] = {
                        "guest_id": safe.get("guest_id"),
                        "name": safe.get("guest_name"),
                        "nights": safe.get("nights"),
                        "is_vip": safe.get("is_vip", False),
                        "stay_count": safe.get("stay_count", 0),
                        "email": safe.get("email", ""),
                        "phone": safe.get("phone") or safe.get("guest_phone", ""),
                    }
                elif event_name == ROOM_VACATED:
                    state["rooms"][room_key]["status"] = "Dirty"
                    state["last_checkout_guests"][str(rid)] = {
                        "name": safe.get("previous_guest") or state["guests"].get(str(rid), ""),
                        "email": safe.get("guest_email", ""),
                        "phone": safe.get("guest_phone", ""),
                    }
                    state["guests"].pop(str(rid), None)
                    state["guest_details"].pop(str(rid), None)
                elif event_name == ROOM_CLEANING_STARTED:
                    state["rooms"][room_key]["status"] = "Cleaning In Progress"
                elif event_name == ROOM_CLEANED:
                    state["rooms"][room_key]["status"] = safe.get("status", "Ready")
                elif event_name == ROOM_MAINTENANCE:
                    state["rooms"][room_key]["status"] = safe.get("status", "Maintenance")

        if event_name == GUEST_CHECKED_IN:
            rid = str(safe.get("room_id", ""))
            if rid:
                room_key = room_state_key(rid)
                if room_key is not None:
                    state["rooms"][room_key]["status"] = "Occupied"
                state["last_checkout_guests"].pop(rid, None)
                state["guests"][rid] = safe.get("name")
                state["guest_details"][rid] = {
                    "guest_id": safe.get("guest_id"),
                    "name": safe.get("name"),
                    "nights": safe.get("nights"),
                    "is_vip": safe.get("is_vip", False),
                    "stay_count": safe.get("stay_count", 0),
                    "email": safe.get("email", ""),
                    "phone": safe.get("phone", ""),
                }

        if event_name == GUEST_STAY_EXTENDED:
            rid = str(safe.get("room_id", ""))
            if rid:
                state["guests"][rid] = safe.get("name") or state["guests"].get(rid)
                details = state["guest_details"].setdefault(rid, {})
                details.update({
                    "guest_id": safe.get("guest_id") or details.get("guest_id"),
                    "name": safe.get("name") or details.get("name"),
                    "nights": safe.get("nights"),
                    "is_vip": safe.get("is_vip", details.get("is_vip", False)),
                    "stay_count": safe.get("stay_count", details.get("stay_count", 0)),
                })

        if event_name == GUEST_CHECKED_OUT:
            rid = str(safe.get("room_id", ""))
            room_key = room_state_key(rid)
            room = state.get("rooms", {}).get(room_key, {}) if room_key is not None else {}
            previous_guest = state.get("last_checkout_guests", {}).get(rid, {})
            bill = safe.get("bill") or {}
            checkout_record = {
                "guest_id": str(safe.get("guest_id") or f"checkout-{rid}-{len(state.get('checkout_records', [])) + 1}"),
                "name": previous_guest.get("name") or safe.get("guest_name") or "Guest",
                "phone": previous_guest.get("phone", ""),
                "email": previous_guest.get("email", ""),
                "room_id": rid,
                "room_type": bill.get("room_type") or room.get("room_type", ""),
                "floor": bill.get("floor") or room.get("floor", ""),
                "rate": bill.get("room_rate") or room.get("rate", ""),
                "nights": bill.get("nights", ""),
                "stay_count": 0,
                "is_vip": bool(bill.get("vip_applied")),
                "status": "Checked-Out",
                "checked_in_at": "",
                "checked_out_at": bill.get("checkout_at", ""),
                "bill": bill,
                "orders": state.get("order_history", {}).get(rid, []),
            }
            state["checkout_records"].append(checkout_record)
            state["checkout_records"] = state["checkout_records"][-25:]
            state["guest_details"].pop(rid, None)
            for oid, order in list(state["orders"].items()):
                if str(order.get("room_id", "")) != rid:
                    continue
                item_names = {str(item.get("name", "")) for item in order.get("items", [])}
                if item_names & {"checkout_request", "extend_stay_request"}:
                    state["orders"].pop(oid, None)

        if event_name == ORDER_CREATED:
            state["orders"][safe.get("order_id")] = safe
        elif event_name in (ORDER_PREPARING, ORDER_READY_FOR_PICKUP, ORDER_OUT_FOR_DELIVERY):
            oid = safe.get("order_id")
            if oid in state["orders"]:
                state["orders"][oid] = safe
        elif event_name == ORDER_DELIVERED:
            delivered = state["orders"].pop(safe.get("order_id"), None)
            if delivered:
                rid = str(delivered.get("room_id", ""))
                if rid not in state["order_history"]:
                    state["order_history"][rid] = []
                state["order_history"][rid].append(delivered)

        if event_name == CLEANING_REQUEST_CREATED:
            state["cleaning_requests"][safe.get("request_id")] = safe
        elif event_name in (CLEANING_REQUEST_IN_PROGRESS,):
            rid_key = safe.get("request_id")
            if rid_key in state["cleaning_requests"]:
                state["cleaning_requests"][rid_key] = safe
        elif event_name == CLEANING_REQUEST_COMPLETED:
            completed = state["cleaning_requests"].pop(safe.get("request_id"), None) or safe
            state["cleaning_history"].append(completed)
            state["cleaning_history"] = state["cleaning_history"][-100:]

        if event_name == MAINTENANCE_REPORTED:
            state["issues"][safe.get("issue_id")] = safe
        elif event_name == MAINTENANCE_ASSIGNED:
            iid = safe.get("issue_id")
            if iid in state["issues"]:
                state["issues"][iid] = safe
        elif event_name == MAINTENANCE_RESOLVED:
            resolved = state["issues"].pop(safe.get("issue_id"), None) or safe
            state["maintenance_history"].append(resolved)
            state["maintenance_history"] = state["maintenance_history"][-100:]

        message = json.dumps({"event": event_name, "payload": safe, "state": state})
        for ws in list(ws_clients):
            try:
                await ws.send_text(message)
            except Exception:
                if ws in ws_clients:
                    ws_clients.remove(ws)

    return handler


# ---------- Lifespan ----------

@asynccontextmanager
async def lifespan(app: FastAPI):
    global broker
    broker = BrokerClient(BROKER_URL, "dashboard", DASHBOARD_URL)
    for event_name in ALL_EVENTS:
        await broker.subscribe(event_name, make_handler(event_name))
    await fetch_initial_rooms()
    await fetch_initial_orders()
    await fetch_initial_cleaning_requests()
    logger.info("Dashboard ready.")
    yield
    logger.info("Dashboard shutting down.")


app = FastAPI(title="HotelOS Dashboard", lifespan=lifespan)
security = HTTPBasic()


# ---------- Auth ----------

def require_auth(credentials: HTTPBasicCredentials = Depends(security)):
    if not verify_credentials(credentials.username, credentials.password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
            headers={"WWW-Authenticate": "Basic"},
        )
    return credentials.username


def request_token(request: Request) -> Optional[str]:
    token = request.cookies.get("hotelOS_token")
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        token = auth_header.split(" ", 1)[1].strip()
    return token


def token_is_valid(token: Optional[str]) -> bool:
    return bool(token and (token in SESSION_USERS or verify_token(token)))


def clear_role_cookies(response: JSONResponse):
    for cookie_name in (
        "hotelOS_token", "hotelOS_user", "hotelOS_role", "hotelOS_role_label",
        "hotelOS_display_name", "hotelOS_initials", "hotelOS_room_id", "hotelOS_guest_id",
    ):
        for path in ("/", "/dashboard", "/api"):
            response.delete_cookie(cookie_name, path=path)


def make_login_response(user: dict) -> JSONResponse:
    token = secrets.token_urlsafe(32)
    SESSION_USERS[token] = dict(user)
    response = JSONResponse({"token": token, "user": user})
    clear_role_cookies(response)
    response.set_cookie(
        "hotelOS_token",
        token,
        httponly=True,
        samesite="lax",
        max_age=60 * 60 * 8,
        path="/",
    )
    for cookie_name, cookie_value in {
        "hotelOS_user": user["username"],
        "hotelOS_role": user["role"],
        "hotelOS_role_label": user["role_label"],
        "hotelOS_display_name": user["display_name"],
        "hotelOS_initials": user["initials"],
        "hotelOS_room_id": str(user.get("room_id", "")),
        "hotelOS_guest_id": str(user.get("guest_id", "")),
    }.items():
        if cookie_value:
            response.set_cookie(cookie_name, cookie_value, samesite="lax", max_age=60 * 60 * 8, path="/")
    return response


def require_dashboard_session(request: Request):
    if not token_is_valid(request_token(request)):
        raise HTTPException(status_code=401, detail="Authentication required")
    return True


def session_user(request: Request) -> dict:
    token = request_token(request)
    if token in SESSION_USERS:
        return SESSION_USERS[token]
    return {
        "username": request.cookies.get("hotelOS_user", "admin"),
        "role": request.cookies.get("hotelOS_role", "admin"),
        "role_label": request.cookies.get("hotelOS_role_label", "Manager"),
        "display_name": request.cookies.get("hotelOS_display_name", "Admin"),
        "initials": request.cookies.get("hotelOS_initials", "A"),
        "room_id": request.cookies.get("hotelOS_room_id"),
        "guest_id": request.cookies.get("hotelOS_guest_id"),
    }


def guest_session_is_active(user: dict) -> bool:
    if user.get("role") != "guest":
        return True
    room_id = str(user.get("room_id") or "")
    guest_id = str(user.get("guest_id") or "")
    if not room_id:
        return False

    guest_name = user.get("display_name") or user.get("username") or "Guest"
    details = state.get("guest_details", {}).get(room_id, {})

    def restore_active_guest():
        room_key = room_state_key(room_id)
        room = state.get("rooms", {}).get(room_key, {}) if room_key is not None else {}
        if room:
            room["status"] = "Occupied"
        state["last_checkout_guests"].pop(room_id, None)
        state["guests"][room_id] = details.get("name") or guest_name
        if guest_id and not details.get("guest_id"):
            details["guest_id"] = guest_id
        if not details.get("name"):
            details["name"] = guest_name
        state["guest_details"][room_id] = details

    if room_id in state.get("guests", {}):
        if guest_id and details.get("guest_id") and str(details.get("guest_id")) != guest_id:
            return False
        restore_active_guest()
        return True

    if details and details.get("status") != "Checked-Out":
        if guest_id and details.get("guest_id") and str(details.get("guest_id")) != guest_id:
            return False
        restore_active_guest()
        return True

    room_key = room_state_key(room_id)
    room = state.get("rooms", {}).get(room_key, {}) if room_key is not None else {}
    if room and room.get("status") == "Occupied":
        details.update({
            "guest_id": guest_id,
            "name": guest_name,
        })
        restore_active_guest()
        return True

    return False


def guest_session_can_open_portal(user: dict) -> bool:
    if user.get("role") != "guest":
        return True
    return guest_session_is_active(user)


async def refresh_guest_session_from_reception(user: dict) -> bool:
    if user.get("role") != "guest":
        return True
    room_id = str(user.get("room_id") or "")
    guest_id = str(user.get("guest_id") or "")
    if not room_id:
        return False
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            response = await client.get(f"{RECEPTION_URL}/guests")
    except Exception:
        return False
    if response.status_code != 200:
        return False
    for guest in response.json():
        assigned_room = str(guest.get("assigned_room") or "")
        if assigned_room != room_id:
            continue
        if guest_id and str(guest.get("guest_id") or "") != guest_id:
            continue
        try:
            room_key = int(room_id)
        except ValueError:
            room_key = room_id
        room = state.get("rooms", {}).get(room_key) or state.get("rooms", {}).get(room_id)
        if room:
            room["status"] = "Occupied"
        state["last_checkout_guests"].pop(room_id, None)
        state["guests"][room_id] = guest.get("name") or user.get("display_name") or "Guest"
        state["guest_details"][room_id] = {
            **state.get("guest_details", {}).get(room_id, {}),
            "guest_id": guest.get("guest_id") or guest_id,
            "name": guest.get("name") or user.get("display_name") or "Guest",
            "email": guest.get("email") or "",
            "phone": guest.get("phone") or "",
            "id_number": guest.get("id_number") or "",
            "nights": guest.get("nights") or state.get("guest_details", {}).get(room_id, {}).get("nights"),
        }
        return True
    return False


async def ensure_guest_session_active(user: dict) -> bool:
    if user.get("role") != "guest":
        return True
    if guest_session_is_active(user):
        return True
    refreshed = await refresh_guest_session_from_reception(user)
    return bool(refreshed and guest_session_is_active(user))


async def ensure_reception_active_room(room_id) -> bool:
    rid = str(room_id or "").strip()
    if not rid:
        return False
    details = state.get("guest_details", {}).get(rid, {}) or {}
    if details.get("status") == "Checked-Out" or details.get("checked_out_at"):
        return False
    guest_name = state.get("guests", {}).get(rid) or details.get("name")
    if not guest_name:
        return False
    room_key = room_state_key(rid)
    room = state.get("rooms", {}).get(room_key, {}) if room_key is not None else {}
    try:
        nights = int(details.get("nights") or 1)
    except (TypeError, ValueError):
        nights = 1
    try:
        stay_count = int(details.get("stay_count") or 0)
    except (TypeError, ValueError):
        stay_count = 0
    payload = {
        "room_id": int(rid),
        "guest_id": details.get("guest_id") or f"active-{rid}",
        "name": guest_name,
        "nights": nights,
        "email": details.get("email") or "",
        "phone": details.get("phone") or "",
        "stay_count": stay_count,
        "is_vip": bool(details.get("is_vip")),
    }
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            response = await client.post(f"{RECEPTION_URL}/sync-active-guest", json=payload)
    except Exception as exc:
        logger.error(f"Could not sync active room {rid}: {exc}")
        return False
    if response.status_code != 200:
        return False
    synced = response.json()
    if room:
        room["status"] = "Occupied"
        room["guest_id"] = synced.get("guest_id") or payload["guest_id"]
    state["last_checkout_guests"].pop(rid, None)
    state["guests"][rid] = synced.get("name") or guest_name
    state["guest_details"][rid] = {
        **details,
        "guest_id": synced.get("guest_id") or payload["guest_id"],
        "name": synced.get("name") or guest_name,
        "nights": synced.get("nights") or payload["nights"],
        "stay_count": synced.get("stay_count", payload["stay_count"]),
        "is_vip": synced.get("is_vip", payload["is_vip"]),
    }
    return True


def sync_guest_login_state(user: dict):
    if user.get("role") != "guest":
        return
    room_id = str(user.get("room_id") or "")
    if not room_id:
        return
    try:
        room_key = int(room_id)
    except ValueError:
        room_key = room_id
    room = state.get("rooms", {}).get(room_key) or state.get("rooms", {}).get(room_id)
    if room:
        room["status"] = "Occupied"
    state["last_checkout_guests"].pop(room_id, None)
    state["guests"][room_id] = user.get("display_name") or user.get("username") or "Guest"
    details = state["guest_details"].setdefault(room_id, {})
    details.update({
        "guest_id": user.get("guest_id") or details.get("guest_id"),
        "name": user.get("display_name") or details.get("name") or user.get("username") or "Guest",
    })


def clear_session_response(status_code: int = 401, message: str = "Guest stay is not active"):
    response = JSONResponse(status_code=status_code, content={"error": message})
    clear_role_cookies(response)
    return response


def role_for_request(request: Request) -> str:
    return session_user(request).get("role", "")


def role_error(message: str = "This staff role cannot perform this action"):
    return JSONResponse(status_code=403, content={"error": message})


# ---------- Broker callback ----------

@app.post("/events")
async def broker_callback(request: Request):
    body = await request.json()
    event_name = body.get("event")
    payload = body.get("payload", {})
    if broker:
        await broker.handle(event_name, payload)
    return {"ok": True}


# ---------- WebSocket ----------

@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    token = ws.query_params.get("token")
    if not token_is_valid(token):
        await ws.close(code=1008)
        return
    await ws.accept()
    ws_clients.append(ws)
    try:
        await ws.send_text(json.dumps({"event": "snapshot", "state": state}))
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        if ws in ws_clients:
            ws_clients.remove(ws)




# ---------- Auth token endpoint ----------

@app.get("/auth-token")
async def auth_token(user: str = Depends(require_auth)):
    return {"token": DASHBOARD_TOKEN}


# ---------- Login API ----------

class LoginReq(BaseModel):
    username: str
    password: str

@app.post("/api/login")
async def api_login(request: Request):
    body = await request.json()
    username = body.get("username", "")
    password = body.get("password", "")
    user = get_user_profile(username, password)
    if user:
        return make_login_response(user)
    raise HTTPException(status_code=401, detail="Invalid credentials")


@app.post("/api/guest-login")
async def api_guest_login(request: Request):
    body = await request.json()
    username = body.get("username", "")
    password = body.get("password", "")
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.post(f"{RECEPTION_URL}/guest-login", json={"username": username, "password": password})
        if r.status_code != 200:
            data = r.json()
            return JSONResponse(status_code=r.status_code,
                                content={"error": data.get("error") or data.get("detail", "Invalid guest login")})
        user = r.json()
    except Exception as e:
        logger.error(f"Guest portal login failed: {e}")
        return JSONResponse(status_code=503, content={"error": "Guest portal is not available"})

    sync_guest_login_state(user)
    return make_login_response(user)


@app.post("/api/logout")
async def api_logout(request: Request):
    token = request_token(request)
    if token:
        SESSION_USERS.pop(token, None)
    response = JSONResponse({"ok": True})
    clear_role_cookies(response)
    return response


@app.get("/api/session")
async def api_session(request: Request, _auth: bool = Depends(require_dashboard_session)):
    user = session_user(request)
    if user.get("role") == "guest" and not await ensure_guest_session_active(user):
        return clear_session_response()
    return {"token": request_token(request), "user": user}


@app.get("/api/guest-management")
async def api_guest_management(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) not in {"admin", "reception"}:
        return role_error("Only Admin or Reception can view the guest directory")

    rows = {}
    rooms_by_id = {str(k): v for k, v in state.get("rooms", {}).items()}

    for rid, name in state.get("guests", {}).items():
        room = rooms_by_id.get(str(rid)) or {}
        details = state.get("guest_details", {}).get(str(rid), {})
        guest_id = str(details.get("guest_id") or f"active-{rid}")
        rows[guest_id] = {
            "guest_id": guest_id,
            "name": details.get("name") or name,
            "phone": details.get("phone", ""),
            "email": details.get("email", ""),
            "room_id": str(rid),
            "room_type": room.get("room_type", ""),
            "floor": room.get("floor", ""),
            "rate": room.get("rate", ""),
            "nights": details.get("nights", ""),
            "stay_count": details.get("stay_count", 0),
            "is_vip": details.get("is_vip", False),
            "status": "Checked-In",
            "checked_in_at": details.get("checked_in_at", ""),
            "checked_out_at": "",
            "bill": None,
            "orders": state.get("order_history", {}).get(str(rid), []),
        }

    for row in state.get("checkout_records", []):
        rows[row["guest_id"]] = row

    return sorted(
        rows.values(),
        key=lambda row: (row.get("status") != "Checked-In", str(row.get("name", "")).lower(), str(row.get("room_id", ""))),
    )


# ---------- API proxy routes (no extra auth - page already requires login) ----------

@app.post("/api/check-in")
async def api_check_in(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) != "reception":
        return role_error("Only Reception can check guests in")
    body = await request.json()
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{RECEPTION_URL}/check-in", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.get("/api/pricing-info")
async def api_pricing_info(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) not in {"reception", "admin"}:
        return role_error("Only Reception or Admin can view pricing rules")
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.get(f"{RECEPTION_URL}/pricing-info")
    if r.status_code != 200:
        return JSONResponse(status_code=r.status_code, content={"error": "Could not load pricing"})
    return r.json()


@app.post("/api/bill-preview")
async def api_bill_preview(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) != "reception":
        return role_error("Only Reception can preview checkout bills")
    body = await request.json()
    await ensure_reception_active_room(body.get("room_id"))
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{RECEPTION_URL}/bill-preview", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.post("/api/check-out")
async def api_check_out(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) != "reception":
        return role_error("Only Reception can check guests out")
    body = await request.json()
    await ensure_reception_active_room(body.get("room_id"))
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{RECEPTION_URL}/check-out", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.post("/api/extend-stay")
async def api_extend_stay(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) != "reception":
        return role_error("Only Reception can extend guest stays")
    body = await request.json()
    await ensure_reception_active_room(body.get("room_id"))
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{RECEPTION_URL}/extend-stay", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.post("/api/order")
async def api_order(request: Request, _auth: bool = Depends(require_dashboard_session)):
    user = session_user(request)
    body = await request.json()
    role = user.get("role")
    if role != "guest" and body.get("actor_role") == "guest" and body.get("guest_room_id"):
        user = {
            **user,
            "role": "guest",
            "room_id": body.get("guest_room_id"),
            "guest_id": body.get("guest_id"),
        }
        role = "guest"
    if role == "guest":
        if not await ensure_guest_session_active(user):
            return clear_session_response()
        room_id = user.get("room_id")
        if not room_id:
            return JSONResponse(status_code=403, content={"error": "Guest room is not linked to this session"})
        body["room_id"] = int(room_id)
    elif role not in {"admin", "room_service"}:
        return JSONResponse(status_code=403, content={"error": "Only guests or room-service staff can place service requests"})
    elif not body.get("room_id"):
        return JSONResponse(status_code=400, content={"error": "Select a room for this service request"})
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{ROOM_SERVICE_URL}/order", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.post("/api/advance")
async def api_advance(request: Request, _auth: bool = Depends(require_dashboard_session)):
    body = await request.json()
    user = session_user(request)
    order = state.get("orders", {}).get(body.get("order_id"))
    if order:
        role = body.get("actor_role") or user.get("role")
        order_route = order.get("route", "kitchen")
        order_state = order.get("state")
        if order_route == "kitchen" and order_state in {"Received", "Preparing"} and role != "kitchen":
            return JSONResponse(status_code=403, content={"error": "Only Kitchen can prepare this order"})
        if order_route == "kitchen" and order_state in {"Ready for pickup", "Out for delivery"} and role != "courier":
            return JSONResponse(status_code=403, content={"error": "Only Courier can deliver this order"})
        front_desk_items = {"checkout_request", "extend_stay_request"}
        order_items = {str(item.get("name", "")) for item in order.get("items", [])}
        is_front_desk_request = bool(front_desk_items & order_items)
        if order_route != "kitchen" and role != "room_service" and not (role == "reception" and is_front_desk_request):
            return JSONResponse(status_code=403, content={"error": "Only Guest Services staff can handle this request"})
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{ROOM_SERVICE_URL}/advance", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.post("/api/frontdesk-request/cancel")
async def api_frontdesk_request_cancel(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) != "reception":
        return role_error("Only Reception can cancel front desk requests")
    body = await request.json()
    order_id = str(body.get("order_id") or "").strip()
    reason = str(body.get("reason") or "").strip()[:240]
    if not order_id:
        return JSONResponse(status_code=400, content={"error": "Request is required"})
    order = state.get("orders", {}).get(order_id)
    if not order:
        return JSONResponse(status_code=404, content={"error": "Request not found"})
    order_items = {str(item.get("name", "")) for item in order.get("items", [])}
    if not ({"checkout_request", "extend_stay_request"} & order_items):
        return JSONResponse(status_code=400, content={"error": "Only front desk requests can be cancelled here"})

    # Close the underlying room-service request so it does not come back after refresh.
    closed = order
    async with httpx.AsyncClient(timeout=10.0) as client:
        for _ in range(2):
            if closed.get("state") == "Delivered":
                break
            r = await client.post(
                f"{ROOM_SERVICE_URL}/advance",
                json={"order_id": order_id, "actor": "Reception - cancelled"},
            )
            if r.status_code != 200:
                data = r.json()
                return JSONResponse(
                    status_code=r.status_code,
                    content={"error": data.get("error") or data.get("detail", "Could not cancel request")},
                )
            closed = r.json()

    cancelled = {
        **closed,
        "state": "Cancelled",
        "cancel_reason": reason or "No reason provided",
        "last_action_by": "Reception",
    }
    state["orders"].pop(order_id, None)
    await broadcast_state("frontdesk.request_cancelled", cancelled)
    return cancelled


@app.post("/api/cleaning-request")
async def api_cleaning_request(request: Request, _auth: bool = Depends(require_dashboard_session)):
    user = session_user(request)
    body = await request.json()
    if user.get("role") == "guest":
        if not await ensure_guest_session_active(user):
            return clear_session_response()
        body["room_id"] = int(user["room_id"])
    elif user.get("role") not in {"room_service"}:
        return role_error("Only guests or Guest Services can request in-room cleaning")
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{ROOM_SERVICE_URL}/cleaning-request", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.post("/api/cleaning-request/advance")
async def api_cleaning_request_advance(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) not in {"housekeeping"}:
        return role_error("Only Housekeeping can advance cleaning requests")
    body = await request.json()
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{ROOM_SERVICE_URL}/cleaning-request/advance", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.get("/api/cleaning-requests")
async def api_cleaning_requests(_auth: bool = Depends(require_dashboard_session)):
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.get(f"{ROOM_SERVICE_URL}/cleaning-requests")
    return r.json() if r.status_code == 200 else []


@app.post("/api/start-cleaning")
async def api_start_cleaning(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) != "housekeeping":
        return role_error("Only Housekeeping can start checkout cleaning")
    body = await request.json()
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{HOUSEKEEPING_URL}/start-cleaning", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.post("/api/finish-cleaning")
async def api_finish_cleaning(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) != "housekeeping":
        return role_error("Only Housekeeping can finish checkout cleaning")
    body = await request.json()
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{HOUSEKEEPING_URL}/finish-cleaning", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.get("/api/housekeeping/tasks")
async def api_hk_tasks(_auth: bool = Depends(require_dashboard_session)):
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.get(f"{HOUSEKEEPING_URL}/tasks")
    if r.status_code != 200:
        return []
    active_rooms = {
        str(room_id)
        for room_id, room in state.get("rooms", {}).items()
        if room.get("status") in {"Dirty", "Cleaning In Progress"}
    }
    seen_rooms = set()
    visible_tasks = []
    for task in r.json():
        rid = str(task.get("room_id"))
        if rid not in active_rooms or rid in seen_rooms:
            continue
        seen_rooms.add(rid)
        visible_tasks.append(task)
    return visible_tasks


@app.get("/api/housekeeping/history")
async def api_hk_history(_auth: bool = Depends(require_dashboard_session)):
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.get(f"{HOUSEKEEPING_URL}/tasks/history")
    return r.json() if r.status_code == 200 else []


@app.post("/api/housekeeping/restock")
async def api_housekeeping_restock(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) != "housekeeping":
        return role_error("Only Housekeeping can request room supply restock")
    body = await request.json()
    room_id = body.get("room_id")
    allowed_supplies = {
        "towel": "Towel",
        "bath_mat": "Bath Mat",
        "toilet_paper": "Toilet Paper",
        "soap": "Soap",
        "shampoo": "Shampoo",
        "conditioner": "Conditioner",
        "body_wash": "Body Wash",
        "toothbrush": "Toothbrush",
        "shower_cap": "Shower Cap",
        "pillow": "Pillow",
        "blanket": "Blanket",
    }
    selected_items = []
    for entry in body.get("items") or []:
        item_id = str(entry.get("id") or entry.get("name") or "").strip().lower()
        if item_id not in allowed_supplies:
            continue
        try:
            qty = max(1, min(20, int(entry.get("qty") or 1)))
        except (TypeError, ValueError):
            qty = 1
        selected_items.append({"name": item_id, "qty": qty, "label": allowed_supplies[item_id]})
    if not selected_items:
        legacy_item = str(body.get("item") or "Room supply").strip()[:80]
        try:
            legacy_qty = max(1, min(20, int(body.get("qty") or 1)))
        except (TypeError, ValueError):
            legacy_qty = 1
        selected_items.append({"name": "restock_supply", "qty": legacy_qty, "label": legacy_item})
    note = str(body.get("notes") or "").strip()[:160]
    photo = body.get("photo") or ""
    summary = ", ".join(f"{item['label']} × {item['qty']}" for item in selected_items)
    if note:
        summary = f"{summary}. Notes: {note}"
    if photo:
        summary = f"{summary}. Photo attached by Housekeeping."
    payload = {
        "room_id": room_id,
        "items": [
            {
                "name": item["name"],
                "qty": item["qty"],
                "note": f"Restock request: {summary}" if idx == 0 else None,
            }
            for idx, item in enumerate(selected_items)
        ],
        "actor": "Housekeeping",
    }
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{ROOM_SERVICE_URL}/order", json=payload)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.post("/api/lost-found")
async def api_lost_found(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) != "housekeeping":
        return role_error("Only Housekeeping can report lost items")
    body = await request.json()
    room_id = str(body.get("room_id") or "").strip()
    location = str(body.get("location") or "").strip()
    location_labels = {
        "guest_room": "Guest room",
        "lobby": "Lobby",
        "reception": "Reception desk",
        "restaurant": "Restaurant / cafe",
        "corridor": "Corridor",
        "elevator": "Elevator area",
        "conference": "Conference room",
        "gym_pool": "Gym / pool",
        "parking": "Parking area",
        "other": "Other place",
    }
    if not location:
        return JSONResponse(status_code=400, content={"error": "Found location is required"})
    location_label = location_labels.get(location, "Hotel area")
    item_id = f"LF-{len(state['lost_found']) + 1:04d}"
    payload = {
        "item_id": item_id,
        "room_id": room_id,
        "location": location,
        "location_label": location_label,
        "location_detail": str(body.get("location_detail") or "").strip()[:120],
        "description": str(body.get("description") or "Item found").strip()[:240],
        "photo": body.get("photo") or "",
        "guest_contact": state.get("last_checkout_guests", {}).get(room_id, {}) if room_id else {},
        "status": "Reception follow-up",
    }
    state["lost_found"][item_id] = payload
    await broadcast_state(LOST_FOUND_REPORTED, payload)
    return payload


@app.post("/api/lost-found/resolve")
async def api_lost_found_resolve(request: Request, _auth: bool = Depends(require_dashboard_session)):
    if role_for_request(request) != "reception":
        return role_error("Only Reception can resolve lost and found items")
    body = await request.json()
    item_id = body.get("item_id")
    item = state["lost_found"].get(item_id)
    if not item:
        return JSONResponse(status_code=404, content={"error": "Lost item not found"})
    item["status"] = "Returned / Closed"
    await broadcast_state("lost_found.resolved", item)
    return item


@app.post("/api/report")
async def api_report(request: Request, _auth: bool = Depends(require_dashboard_session)):
    user = session_user(request)
    body = await request.json()
    if user.get("role") == "guest":
        if not await ensure_guest_session_active(user):
            return clear_session_response()
        body["room_id"] = int(user["room_id"])
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{MAINTENANCE_URL}/report", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.post("/api/resolve")
async def api_resolve(request: Request, _auth: bool = Depends(require_dashboard_session)):
    body = await request.json()
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.post(f"{MAINTENANCE_URL}/resolve", json=body)
    if r.status_code != 200:
        data = r.json()
        return JSONResponse(status_code=r.status_code,
                            content={"error": data.get("error") or data.get("detail", "Error")})
    return r.json()


@app.get("/api/maintenance/issues")
async def api_maintenance_issues(_auth: bool = Depends(require_dashboard_session)):
    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.get(f"{MAINTENANCE_URL}/issues")
    return r.json() if r.status_code == 200 else []


# ---------- Static files ----------

@app.get("/")
async def login_page():
    return FileResponse(os.path.join(STATIC_DIR, "login.html"))


@app.get("/guest")
async def guest_login_page():
    return FileResponse(os.path.join(STATIC_DIR, "guest-login.html"))


@app.get("/dashboard")
async def dashboard_page():
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))


@app.get("/{filename}")
async def static_file(filename: str):
    filepath = os.path.join(STATIC_DIR, filename)
    if os.path.isfile(filepath):
        return FileResponse(filepath)
    raise HTTPException(status_code=404, detail="Not found")


# ---------- Run ----------

if __name__ == "__main__":
    import uvicorn
    from config import DASHBOARD_PORT
    uvicorn.run(app, host="127.0.0.1", port=DASHBOARD_PORT)
