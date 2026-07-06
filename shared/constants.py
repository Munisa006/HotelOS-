MAX_ROOMS = 14

# Teaching/demo inventory. It stays small, but includes the exact rooms used by
# the assignment scenarios: 115 for maintenance, 204 for checkout, and 301 for
# room-service / floor-3 assignment testing.
ROOM_LAYOUT = [
    101, 102, 103, 104, 115,
    201, 202, 203, 204,
    301, 302, 303, 304, 305,
]
FLOORS = sorted({room_id // 100 for room_id in ROOM_LAYOUT})

# Late checkout: standard time is 12:00 PM; after that, fixed fee applies
STANDARD_CHECKOUT_HOUR = 12  # 12:00 PM (24h: hour >= 12 means afternoon checkout)
LATE_CHECKOUT_FEE = 50.0

# Length-of-stay discounts (applied before VIP / seasonal, all stack)
DISCOUNT_TIERS = {
    7: 10,   # 7+ nights → 10%
    14: 15,  # 14+ nights → 15%
}

# VIP loyalty — auto VIP after this many completed stays
VIP_STAYS_THRESHOLD = 5
VIP_DISCOUNT_PERCENT = 10.0  # 10% on amount after length-of-stay discount

# Seasonal promotion (dates loaded from DB; defaults below)
SEASONAL_DISCOUNT_PERCENT = 5.0
DEFAULT_PROMOTION_START = "2026-01-01"
DEFAULT_PROMOTION_END = "2026-12-31"

# In-room cleaning (Services menu) — charged to room bill when request is completed
CLEANING_SERVICE_FEES = {
    "refresh": 0.0,
}
CLEANING_TYPE_DESCRIPTIONS = {
    "refresh": "Room Cleaning — bathroom, towels, trash",
}

DASHBOARD_USERNAME = "admin"
DASHBOARD_PASSWORD = "admin123"
DASHBOARD_TOKEN = "hotelos-secret-token"

URGENCY_RANK = {
    "Critical": 0,
    "High": 1,
    "Normal": 2,
    "Low": 3,
}
