from typing import List, Optional
from shared.enums import RoomStatus
from shared.models import Room, Guest

def _type_str(rt) -> str:
    return rt.value if hasattr(rt, "value") else str(rt)

def assign_room(guest: Guest, rooms: List[Room]) -> Optional[Room]:
    """Return the best Room for the guest, or None if no match."""
    # Step 1: type match (mandatory)
    type_match = [r for r in rooms
                  if _type_str(r.room_type) == _type_str(guest.room_type_pref)]
    if not type_match:
        return None
    # Step 2: only Ready rooms (available after housekeeping)
    clean_rooms = [r for r in type_match if r.status == RoomStatus.READY]
    if not clean_rooms:
        return None
    # Step 3: floor preference (with fallback)
    if guest.floor_pref is not None:
        floor_match = [r for r in clean_rooms if r.floor == guest.floor_pref]
        candidates = floor_match if floor_match else clean_rooms
    else:
        candidates = clean_rooms
    # Step 4: longest clean (oldest cleaned_at first)
    candidates.sort(key=lambda r: r.cleaned_at)
    # Step 5: proximity preference as tiebreaker
    if guest.proximity_pref:
        oldest_time = candidates[0].cleaned_at
        tied = [r for r in candidates if r.cleaned_at == oldest_time]
        if guest.proximity_pref == "elevator":
            preferred = [r for r in tied if r.near_elevator]
        else:  # 'stairs'
            preferred = [r for r in tied if not r.near_elevator]
        if preferred:
            return preferred[0]

    return candidates[0]




