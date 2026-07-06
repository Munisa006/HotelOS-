"""
Guest loyalty service — stay_count and automatic VIP promotion.
"""
import uuid
from typing import Optional, Tuple

from shared.constants import VIP_STAYS_THRESHOLD
from shared.database import (
    get_guest_profile_by_name,
    upsert_guest_profile,
    increment_guest_stay_count,
)
from shared.logger import get_logger

logger = get_logger("guest_service")


def resolve_guest_for_checkin(name: str) -> Tuple[str, int, bool]:
    """
    Load or create guest profile. Returns (guest_id, stay_count, is_vip).
    VIP is earned after VIP_STAYS_THRESHOLD completed stays (before this check-in).
    """
    profile = get_guest_profile_by_name(name)
    if profile:
        stay_count = int(profile.get("stay_count") or 0)
        is_vip = stay_count >= VIP_STAYS_THRESHOLD
        return (
            profile["guest_id"],
            stay_count,
            is_vip,
        )
    guest_id = f"G-{uuid.uuid4().hex[:8].upper()}"
    upsert_guest_profile(guest_id, name, stay_count=0, is_vip=False)
    return guest_id, 0, False


def record_completed_stay(guest_id: str, name: str) -> dict:
    """
    Call on successful checkout. Increments stay_count; sets is_vip at threshold.
    """
    new_count = increment_guest_stay_count(guest_id, name)
    is_vip = new_count >= VIP_STAYS_THRESHOLD
    if is_vip:
        logger.info(f"Guest {name} promoted to VIP (stays={new_count})")
    return {"stay_count": new_count, "is_vip": is_vip, "guest_id": guest_id}
