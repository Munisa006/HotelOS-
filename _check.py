"""Quick billing + loyalty sanity check."""
import sys
sys.path.insert(0, ".")

from datetime import datetime, date
from algorithms.billing import calculate_bill

# Example from spec
late_afternoon = datetime(2026, 6, 1, 14, 0)
bill2 = calculate_bill(
    room_rate=250, nights=2,
    room_service_charges=[100],
    checkout_at=late_afternoon,
    is_vip=True,
    promotion_start=date(2026, 1, 1),
    promotion_end=date(2026, 12, 31),
)
# room 500, food 100, late 50 -> subtotal 650
assert bill2["subtotal"] == 650.0
assert bill2["vip_discount"] == 65.0
assert bill2["after_vip"] == 585.0
assert bill2["seasonal_discount"] == 29.25
assert bill2["total"] == 555.75
print("Billing example OK:", bill2["total"])
