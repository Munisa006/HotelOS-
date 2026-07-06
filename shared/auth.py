import secrets
from .constants import DASHBOARD_PASSWORD, DASHBOARD_TOKEN, DASHBOARD_USERNAME

USERS = {
    DASHBOARD_USERNAME: {
        "password": DASHBOARD_PASSWORD,
        "role": "admin",
        "role_label": "Manager",
        "display_name": "Admin",
        "initials": "A",
    },
    "reception": {
        "password": "reception123",
        "role": "reception",
        "role_label": "Reception",
        "display_name": "Reception",
        "initials": "RC",
    },
    "service": {
        "password": "service123",
        "role": "room_service",
        "role_label": "Guest Services Desk",
        "display_name": "Guest Services",
        "initials": "GS",
    },
    "kitchen": {
        "password": "kitchen123",
        "role": "kitchen",
        "role_label": "Kitchen Staff",
        "display_name": "Kitchen",
        "initials": "K",
    },
    "courier": {
        "password": "courier123",
        "role": "courier",
        "role_label": "Courier",
        "display_name": "Courier",
        "initials": "C",
    },
    "housekeeping": {
        "password": "housekeeping123",
        "role": "housekeeping",
        "role_label": "Housekeeping",
        "display_name": "Housekeeping",
        "initials": "HK",
    },
    "maintenance": {
        "password": "maintenance123",
        "role": "maintenance",
        "role_label": "Maintenance Technician",
        "display_name": "Maintenance",
        "initials": "MT",
    },
}


def get_user_profile(username: str, password: str) -> dict | None:
    if not username or not password:
        return None
    user = USERS.get(username)
    if not user or not secrets.compare_digest(password, user["password"]):
        return None
    return {
        "username": username,
        "role": user["role"],
        "role_label": user["role_label"],
        "display_name": user["display_name"],
        "initials": user["initials"],
    }


def verify_credentials(username: str, password: str) -> bool:
    return get_user_profile(username, password) is not None

def verify_token(token: str) -> bool:
    if not token:
        return False
    return secrets.compare_digest(token, DASHBOARD_TOKEN)
