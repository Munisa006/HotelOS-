# HotelOS

Real-time hotel management system using microservices, a message broker, and WebSocket.

## How to run

You need Python 3.13 and pip.

```
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python run_all.py
```

Then open http://127.0.0.1:8000 in your browser for staff login.
Login accounts:

- Admin manager: `admin / admin123`
- Reception: `reception / reception123`
- Guest Services Desk: `service / service123`
- Kitchen staff: `kitchen / kitchen123`
- Courier: `courier / courier123`
- Housekeeping: `housekeeping / housekeeping123`
- Maintenance: `maintenance / maintenance123`

Guests use http://127.0.0.1:8000/guest and log in with the email and temporary password generated at check-in.

Press Ctrl+C to stop everything.

## Services

- Broker — port 9000
- Reception — port 8001
- Housekeeping — port 8002
- Room Service — port 8003
- Maintenance — port 8004
- Dashboard — port 8000

## What it does

- Check guests in and out
- Assign rooms automatically based on type, floor, cleanliness
- Track room service orders
- Report and resolve maintenance issues
- Real-time dashboard updates via WebSocket
- Mid-stay housekeeping when a guest stays 7+ days (room refresh while still occupied)
- Billing: stacked VIP (10% after 5 stays) + seasonal (5%), late checkout fee after 12:00 PM
- Housekeeping tasks (checkout + long-stay cleaning), room status Ready/Dirty/Cleaning In Progress
- Assignment scenario rooms included in the demo inventory: 115, 204, and 301
- Demo inventory: 14 rooms across 3 floors
- PostgreSQL migrations for guests, tasks, promotions
- All services communicate through the message broker

## Assignment technology coverage

- Microservices: Reception, Housekeeping, Room Service, Maintenance, Dashboard, Broker
- Message broker: custom FastAPI broker in `broker_server/main.py`
- Redis: not required for this brief; the custom broker is the simplified genuine broker implementation allowed by the assignment
- WebSocket: dashboard clients receive live state snapshots from `dashboard/main.py`
- Authentication: dashboard login includes admin, reception, guest services, kitchen, courier, housekeeping, and maintenance staff accounts
- Role access: Admin sees analytics and guest overview; Reception handles check-in/check-out; guests create requests; each department gets a separate work queue
- Guest portal: check-in creates an email + temporary password login linked to the assigned room
- Order workflow: Guest creates requests; food goes to Kitchen then Courier, minibar to Minibar Attendant, amenities to Amenities Attendant, taxi/wake-up/parking to Concierge, laundry/dry cleaning to Laundry, spa to Spa Reception, and babysitting to Guest Relations
- Kitchen and Courier receive live dashboard notifications when an order reaches their step
- Input validation: room numbers, guest names, room types, urgency, order items, taxi fare quotes
- Error handling: service exceptions return safe JSON errors instead of raw stack traces

## Data structures

| Requirement | Implementation |
| --- | --- |
| Room inventory list/array | `ROOM_LAYOUT` in `shared/constants.py`; `rooms_db` values sorted for dashboard display |
| Guest records dictionary/map | `guests_db` in Reception and `state["guests"]` in Dashboard |
| Room service queue | `order_queue = deque()` in Room Service |
| Maintenance priority queue | `MaintenancePriorityQueue` uses `heapq` with FIFO tiebreaker |
| Cleaning queue | Housekeeping task tables plus active task filtering by room status |

## Broker events

| Event | Publisher | Subscriber / effect |
| --- | --- | --- |
| `guest_checked_in` | Reception | Dashboard updates guest and occupied room |
| `guest_checked_out` | Reception | Dashboard checkout history |
| `room_occupied` | Reception | Dashboard marks room Occupied |
| `room_vacated` | Reception | Housekeeping creates checkout cleaning task; Dashboard marks Dirty |
| `room_cleaning_started` | Housekeeping | Reception/Dashboard mark Cleaning In Progress |
| `room_cleaned` | Housekeeping | Reception/Dashboard mark Ready |
| `order_created` | Room Service | Dashboard adds active order |
| `order_preparing` | Room Service | Dashboard updates order state |
| `order_ready_for_pickup` | Room Service | Kitchen marks order ready for courier pickup |
| `order_out_for_delivery` | Room Service | Dashboard updates order state |
| `order_delivered` | Room Service | Reception adds charge; Dashboard archives order |
| `maintenance_reported` | Maintenance | Dashboard shows open issue |
| `maintenance_assigned` | Maintenance | Dashboard shows assigned technician |
| `maintenance_resolved` | Maintenance | Dashboard removes/resolves issue |
| `room_maintenance` | Maintenance | Reception/Dashboard mark Maintenance or Ready |

## Assessor test scenarios

| Scenario | Covered by |
| --- | --- |
| TS-01 double room on floor 3 | Room 301 is a floor-3 double room |
| TS-02 checkout room 204 | Reception checkout + billing + `room_vacated` event |
| TS-03 mark room 204 clean | Housekeeping start/finish cleaning endpoints |
| TS-04 room 301 orders 2 coffees and sandwich | Room Service order queue and delivery charge event |
| TS-05 room 115 critical maintenance | Maintenance priority queue and technician assignment |
| TS-06 simultaneous same-type check-ins | `checkin_lock` prevents double booking |
| TS-07 no rooms available | Reception returns clear alternative/no availability error |
| TS-08 invalid room number | `validate_room_number()` rejects invalid rooms |

## Folder structure

- `run_all.py` — starts everything
- `algorithms/` — room assignment, billing, priority queue
- `broker_server/` — the message broker
- `services/` — reception, housekeeping, room service, maintenance
- `dashboard/` — web dashboard (backend + frontend)
- `shared/` — models, validators, constants, etc.
