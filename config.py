"""Central configuration for all HotelOS services."""

# Service URLs (used as broker callback addresses)
BROKER_URL = "http://127.0.0.1:9000"
DASHBOARD_URL = "http://127.0.0.1:8000"
RECEPTION_URL = "http://127.0.0.1:8001"
HOUSEKEEPING_URL = "http://127.0.0.1:8002"
ROOM_SERVICE_URL = "http://127.0.0.1:8003"
MAINTENANCE_URL = "http://127.0.0.1:8004"

# Service ports
BROKER_PORT = 9000
DASHBOARD_PORT = 8000
RECEPTION_PORT = 8001
HOUSEKEEPING_PORT = 8002
ROOM_SERVICE_PORT = 8003
MAINTENANCE_PORT = 8004
