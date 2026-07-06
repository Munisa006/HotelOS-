import re
from .constants import ROOM_LAYOUT
from .exceptions import InvalidInputError

def _valid_room_numbers():
    return list(ROOM_LAYOUT)

def validate_room_number(room_id):
    """Ensure room_id is one of the valid hotel rooms."""
    try:
        room_id = int(room_id)
    except (ValueError, TypeError):
        raise InvalidInputError(
            f"Room number must be an integer, got {type(room_id).__name__}"
        )
    valid = _valid_room_numbers()
    if room_id not in valid:
        raise InvalidInputError(
            f"Room {room_id} does not exist. Valid rooms: {valid}"
        )
    return room_id

def validate_guest_name(name):
    """Ensure name is a clean, reasonable string."""
    if not isinstance(name, str):
        raise InvalidInputError("Guest name must be a string")
    name = name.strip()
    if not name:
        raise InvalidInputError("Guest name cannot be empty")
    if len(name) > 100:
        raise InvalidInputError("Guest name too long (max 100 characters)")
    if not re.match(r"^[a-zA-Z\s\-']+$", name):
        raise InvalidInputError("Guest name contains invalid characters")
    return name

def validate_room_type(room_type):
    valid = {"single", "double", "suite", "accessible"}
    if room_type not in valid:
        raise InvalidInputError(
            f"Invalid room type. Must be one of: {sorted(valid)}"
        )
    return room_type

def validate_urgency(urgency):
    valid = {"Critical", "High", "Normal", "Low"}
    if urgency not in valid:
        raise InvalidInputError(
            f"Invalid urgency. Must be one of: {sorted(valid)}"
        )
    return urgency

def validate_positive_int(value, field_name):
    try:
        v = int(value)
        if v < 0:
            raise ValueError
    except (ValueError, TypeError):
        raise InvalidInputError(f"{field_name} must be a non-negative integer")
    return v
