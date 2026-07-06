import asyncio
import os
import sys
from collections import deque
from contextlib import asynccontextmanager
from typing import List, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from shared.broker_client import BrokerClient
from shared.logger import get_logger
from shared.models import Order, CleaningRequest
from shared.enums import OrderState, CleaningRequestState
from shared.validators import validate_room_number
from shared.exceptions import HotelOSException, InvalidInputError
from shared.events import (
    ORDER_CREATED, ORDER_PREPARING, ORDER_READY_FOR_PICKUP,
    ORDER_OUT_FOR_DELIVERY, ORDER_DELIVERED,
    CLEANING_REQUEST_CREATED, CLEANING_REQUEST_IN_PROGRESS,
    CLEANING_REQUEST_COMPLETED,
)
from shared.constants import CLEANING_SERVICE_FEES, CLEANING_TYPE_DESCRIPTIONS
from config import BROKER_URL, ROOM_SERVICE_URL, ROOM_SERVICE_PORT

logger = get_logger("room_service")
broker: Optional[BrokerClient] = None

MENU = {
    # Food & Drinks
    "coffee":   4.50,
    "tea":      3.50,
    "sandwich": 8.00,
    "burger":  12.00,
    "pizza":   14.00,
    "salad":    9.00,
    "water":    2.50,
    "juice":    5.00,
    "pasta":   11.00,
    "steak":   22.00,
    "soup":     7.00,
    "fries":    5.50,
    "ice_cream": 6.00,
    "cake":     8.50,
    "omelette": 7.50,
    "sushi":   18.00,
    # Room Amenities
    "towel":    0.00,
    "restock_supply": 0.00,
    "bath_mat": 0.00,
    "toilet_paper": 0.00,
    "shampoo":  0.00,
    "conditioner": 0.00,
    "body_wash": 0.00,
    "soap":     0.00,
    "pillow":   0.00,
    "blanket":  0.00,
    "shower_cap": 0.00,
    "iron":     0.00,
    "hairdryer": 0.00,
    "toothbrush": 0.00,
    "razor":    0.00,
    "comb":     0.00,
    "sewing_kit": 0.00,
    "umbrella": 0.00,
    # Minibar
    "minibar_beer":   6.00,
    "minibar_wine":  12.00,
    "minibar_snack":  4.00,
    "minibar_cola":   3.50,
    "minibar_whiskey": 15.00,
    "minibar_champagne": 25.00,
    "minibar_nuts":   4.50,
    "minibar_chips":  3.50,
    # Services
    "taxi":     40.00,
    "taxi_zone1": 10.00,
    "taxi_zone2": 18.00,
    "taxi_zone3": 28.00,
    "taxi_airport": 40.00,
    "taxi_city": 0.00,
    "wake_up":   0.00,
    "checkout_request": 0.00,
    "extend_stay_request": 0.00,
    "laundry":  10.00,
    "parking":   8.00,
    "dry_cleaning": 18.00,
    "spa":      40.00,
    "spa_massage_30": 40.00,
    "spa_massage_60": 70.00,
    "spa_facial": 50.00,
    "spa_full_body": 120.00,
    "babysitting": 25.00,
}

KITCHEN_ITEMS = {
    "coffee", "tea", "sandwich", "burger", "pizza", "salad", "water", "juice",
    "pasta", "steak", "soup", "fries", "ice_cream", "cake", "omelette", "sushi",
}
MINIBAR_ITEMS = {
    "minibar_beer", "minibar_wine", "minibar_snack", "minibar_cola",
    "minibar_whiskey", "minibar_champagne", "minibar_nuts", "minibar_chips",
}
AMENITY_ITEMS = {
    "towel", "restock_supply", "bath_mat", "toilet_paper", "shampoo", "conditioner",
    "body_wash", "soap", "pillow", "blanket", "shower_cap", "iron", "hairdryer",
    "toothbrush", "razor", "comb", "sewing_kit", "umbrella",
}
LAUNDRY_ITEMS = {"laundry", "dry_cleaning"}
CONCIERGE_ITEMS = {
    "taxi", "taxi_zone1", "taxi_zone2", "taxi_zone3", "taxi_airport",
    "taxi_city", "wake_up", "checkout_request", "extend_stay_request", "parking",
}
SPA_ITEMS = {"spa", "spa_massage_30", "spa_massage_60", "spa_facial", "spa_full_body"}
GUEST_RELATIONS_ITEMS = {"babysitting"}


def route_for_item(name: str) -> str:
    if name in KITCHEN_ITEMS:
        return "kitchen"
    if name in MINIBAR_ITEMS:
        return "minibar"
    if name in AMENITY_ITEMS:
        return "attendant"
    if name in LAUNDRY_ITEMS:
        return "laundry"
    if name in CONCIERGE_ITEMS:
        return "concierge"
    if name in SPA_ITEMS:
        return "spa"
    if name in GUEST_RELATIONS_ITEMS:
        return "guest_relations"
    return "attendant"


def route_for_order(items: List[dict]) -> str:
    routes = {route_for_item(item["name"]) for item in items}
    return routes.pop() if len(routes) == 1 else "guest_services"

orders_db = {}
order_queue = deque()

cleaning_requests_db = {}
cleaning_queue = deque()

@asynccontextmanager
async def lifespan(app):
    global broker
    broker = BrokerClient(BROKER_URL, "room_service", ROOM_SERVICE_URL)
    await asyncio.sleep(0.5)
    logger.info("Room Service ready.")
    yield

app = FastAPI(title="Room Service", lifespan=lifespan)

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
        "service": "room_service",
        "active_orders": len(orders_db),
        "active_cleaning_requests": len(
            [r for r in cleaning_requests_db.values()
             if r.state != CleaningRequestState.COMPLETED]
        ),
    }

@app.get("/menu")
def get_menu():
    return MENU

class OrderItem(BaseModel):
    name: str
    qty: int
    note: Optional[str] = None
    quoted_price: Optional[float] = None

class CreateOrderReq(BaseModel):
    room_id: int
    items: List[OrderItem]
    actor: Optional[str] = None

@app.post("/order")
async def create_order(req: CreateOrderReq):
    rid = validate_room_number(req.room_id)
    if not req.items:
        raise InvalidInputError("Order must have at least one item")

    order_items = []
    for item in req.items:
        name = item.name.lower().strip()
        if name not in MENU:
            raise InvalidInputError(f"Unknown menu item: {item.name}")
        if item.qty <= 0 or item.qty > 20:
            raise InvalidInputError(f"Invalid quantity for {name}: must be 1-20")
        price = MENU[name]
        if name == "taxi_city" and item.quoted_price is not None:
            quote = round(float(item.quoted_price), 2)
            if quote < 8 or quote > 500:
                raise InvalidInputError("Invalid city taxi fare quote")
            price = quote
        order_item = {"name": name, "qty": item.qty, "price": price}
        if item.note:
            order_item["note"] = item.note.strip()[:240]
        order_items.append(order_item)

    route = route_for_order(order_items)
    order = Order(rid, order_items, route=route)
    if req.actor:
        order.last_action_by = req.actor.strip()[:80]
    orders_db[order.order_id] = order
    order_queue.append(order.order_id)

    await broker.publish(ORDER_CREATED, order.to_dict())
    logger.info(f"Order {order.order_id} for room {rid}: total ${order.total}")
    return order.to_dict()

class AdvanceReq(BaseModel):
    order_id: str
    actor: Optional[str] = None

@app.post("/advance")
async def advance_order(req: AdvanceReq):
    order = orders_db.get(req.order_id)
    if not order:
        raise InvalidInputError(f"Order {req.order_id} not found")

    order.advance()
    if req.actor:
        order.last_action_by = req.actor.strip()[:80]
    state = order.state

    event_map = {
        OrderState.PREPARING: ORDER_PREPARING,
        OrderState.READY_FOR_PICKUP: ORDER_READY_FOR_PICKUP,
        OrderState.OUT_FOR_DELIVERY: ORDER_OUT_FOR_DELIVERY,
        OrderState.DELIVERED: ORDER_DELIVERED,
    }
    event_name = event_map.get(state)
    if event_name:
        await broker.publish(event_name, order.to_dict())

    if state == OrderState.DELIVERED and order.order_id in order_queue:
        order_queue.remove(order.order_id)

    logger.info(f"Order {order.order_id} -> {state.value}")
    return order.to_dict()

@app.get("/orders")
def list_orders():
    return [o.to_dict() for o in orders_db.values()]


# ---------- Guest cleaning requests (in-room, while occupied) ----------

class CreateCleaningReq(BaseModel):
    room_id: int
    cleaning_type: str = Field("refresh", description="refresh")
    notes: Optional[str] = Field(None, max_length=300)
    areas: Optional[str] = Field(None, max_length=500, description="Legacy; ignored if cleaning_type set")
    preferred_start: Optional[str] = Field(None, max_length=20)
    preferred_end: Optional[str] = Field(None, max_length=20)
    condition_photo: Optional[str] = None

class CleaningAdvanceReq(BaseModel):
    request_id: str
    before_photo: Optional[str] = None
    completion_photo: Optional[str] = None

@app.post("/cleaning-request")
async def create_cleaning_request(req: CreateCleaningReq):
    rid = validate_room_number(req.room_id)
    ctype = (req.cleaning_type or "refresh").lower().strip()
    if ctype not in CLEANING_SERVICE_FEES:
        raise InvalidInputError("Invalid cleaning type")
    fee = CLEANING_SERVICE_FEES[ctype]
    notes = (req.notes or "").strip()
    areas = (req.areas or "").strip() or CLEANING_TYPE_DESCRIPTIONS.get(ctype, "Room cleaning")
    request = CleaningRequest(
        rid,
        areas,
        cleaning_type=ctype,
        fee=fee,
        notes=notes,
        condition_photo=req.condition_photo or "",
        preferred_start=req.preferred_start or "",
        preferred_end=req.preferred_end or "",
    )
    cleaning_requests_db[request.request_id] = request
    cleaning_queue.append(request.request_id)

    await broker.publish(CLEANING_REQUEST_CREATED, request.to_dict())
    logger.info(f"Cleaning request {request.request_id} for room {rid}")
    return request.to_dict()


@app.post("/cleaning-request/advance")
async def advance_cleaning_request(req: CleaningAdvanceReq):
    request = cleaning_requests_db.get(req.request_id)
    if not request:
        raise InvalidInputError(f"Cleaning request {req.request_id} not found")
    if request.state == CleaningRequestState.COMPLETED:
        raise InvalidInputError("Request already completed")

    if request.state == CleaningRequestState.RECEIVED:
        if not req.before_photo:
            raise InvalidInputError("Before cleaning photo is required")
        request.condition_photo = req.before_photo
    elif request.state == CleaningRequestState.IN_PROGRESS:
        if not req.completion_photo:
            raise InvalidInputError("After cleaning photo is required")
        request.completion_photo = req.completion_photo

    request.advance()
    event_map = {
        CleaningRequestState.IN_PROGRESS: CLEANING_REQUEST_IN_PROGRESS,
        CleaningRequestState.COMPLETED: CLEANING_REQUEST_COMPLETED,
    }
    event_name = event_map.get(request.state)
    if event_name:
        payload = request.to_dict()
        if event_name == CLEANING_REQUEST_COMPLETED and request.fee > 0 and not request.billed:
            request.billed = True
            payload["charge_room"] = True
        await broker.publish(event_name, payload)

    if request.state == CleaningRequestState.COMPLETED and request.request_id in cleaning_queue:
        cleaning_queue.remove(request.request_id)

    logger.info(f"Cleaning {request.request_id} -> {request.state.value}")
    return request.to_dict()


@app.get("/cleaning-requests")
def list_cleaning_requests():
    active = [r.to_dict() for r in cleaning_requests_db.values()
              if r.state != CleaningRequestState.COMPLETED]
    active.sort(key=lambda x: x["created_at"])
    return active


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=ROOM_SERVICE_PORT)
