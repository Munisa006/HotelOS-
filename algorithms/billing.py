"""
Billing engine — calculation order (each step stacks on the previous balance):

1. Room cost + food + late checkout fee → subtotal
2. Length-of-stay discount (7+ → 10%, 14+ → 15%)
3. VIP discount (10%) if guest is VIP
4. Seasonal discount (5%) if promotion dates are active
"""
from datetime import datetime, date
from typing import List, Dict, Optional

from shared.constants import (
    LATE_CHECKOUT_FEE,
    STANDARD_CHECKOUT_HOUR,
    DISCOUNT_TIERS,
    VIP_DISCOUNT_PERCENT,
    SEASONAL_DISCOUNT_PERCENT,
)


def is_late_checkout(checkout_at: Optional[datetime] = None) -> bool:
    """Business rule: fee applies if checkout is after 12:00 PM."""
    when = checkout_at or datetime.now()
    return when.hour > STANDARD_CHECKOUT_HOUR or (
        when.hour == STANDARD_CHECKOUT_HOUR and (when.minute > 0 or when.second > 0)
    )


def is_seasonal_active(
    check_date: Optional[date] = None,
    promotion_start: Optional[date] = None,
    promotion_end: Optional[date] = None,
) -> bool:
    if not promotion_start or not promotion_end:
        return False
    d = check_date or date.today()
    return promotion_start <= d <= promotion_end


def _length_of_stay_percent(nights: int) -> tuple:
    """Return (percent, label) for the best applicable nights tier."""
    percent = 0.0
    label = ""
    for threshold in sorted(DISCOUNT_TIERS.keys(), reverse=True):
        if nights >= threshold:
            percent = float(DISCOUNT_TIERS[threshold])
            label = f"{threshold}+ nights ({percent}%)"
            break
    return percent, label


def calculate_bill(
    room_rate: float,
    nights: int,
    room_service_charges: List[float] = None,
    *,
    checkout_at: Optional[datetime] = None,
    late_fee_override: Optional[float] = None,
    is_vip: bool = False,
    promotion_start: Optional[date] = None,
    promotion_end: Optional[date] = None,
) -> dict:
    room_service_charges = room_service_charges or []
    extras: Dict[str, float] = {}

    room_total = round(room_rate * nights, 2) if nights > 0 else 0.0
    food_total = round(sum(room_service_charges), 2)

    if late_fee_override is not None:
        late_fee_override = max(0.0, round(float(late_fee_override), 2))
        late_applied = late_fee_override > 0
        if late_applied:
            extras["Late checkout fee"] = late_fee_override
    else:
        late_applied = is_late_checkout(checkout_at)
        if late_applied:
            extras["Late checkout fee"] = LATE_CHECKOUT_FEE

    late_fee = extras.get("Late checkout fee", 0.0)
    subtotal = round(room_total + food_total + late_fee, 2)

    # Step 2: length-of-stay
    nights_percent, nights_label = _length_of_stay_percent(nights)
    nights_discount = round(subtotal * (nights_percent / 100), 2) if nights_percent else 0.0
    after_nights = round(subtotal - nights_discount, 2)

    # Step 3: VIP
    vip_percent = VIP_DISCOUNT_PERCENT if is_vip else 0.0
    vip_discount = round(after_nights * (vip_percent / 100), 2) if vip_percent else 0.0
    after_vip = round(after_nights - vip_discount, 2)

    # Step 4: Seasonal
    seasonal_active = is_seasonal_active(
        checkout_at.date() if checkout_at else None,
        promotion_start,
        promotion_end,
    )
    seasonal_percent = SEASONAL_DISCOUNT_PERCENT if seasonal_active else 0.0
    seasonal_discount = round(after_vip * (seasonal_percent / 100), 2) if seasonal_percent else 0.0

    total = round(after_vip - seasonal_discount, 2)
    total_discount = round(nights_discount + vip_discount + seasonal_discount, 2)

    return {
        "room_total": room_total,
        "room_service_total": food_total,
        "extras_total": round(late_fee, 2),
        "extras_breakdown": extras,
        "subtotal": subtotal,
        "nights_discount": nights_discount,
        "nights_discount_percent": nights_percent,
        "nights_discount_label": nights_label,
        "nights_applied": nights_discount > 0,
        "after_nights": after_nights,
        "vip_discount": vip_discount,
        "vip_discount_percent": vip_percent,
        "vip_applied": is_vip and vip_discount > 0,
        "after_vip": after_vip,
        "seasonal_discount": seasonal_discount,
        "seasonal_discount_percent": seasonal_percent,
        "seasonal_applied": seasonal_active and seasonal_discount > 0,
        "discount": total_discount,
        "discount_reason": _discount_summary(nights_label, is_vip, seasonal_active),
        "late_checkout_applied": late_applied,
        "late_checkout_fee": late_fee,
        "total": total,
        "nights": nights,
    }


def _discount_summary(nights_label: str, is_vip: bool, seasonal: bool) -> str:
    parts = []
    if nights_label:
        parts.append(nights_label)
    if is_vip:
        parts.append("VIP 10%")
    if seasonal:
        parts.append("Seasonal 5%")
    return " + ".join(parts) if parts else ""
