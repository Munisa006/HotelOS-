from enum import Enum

class RoomStatus(str, Enum):
    """Room lifecycle for housekeeping and reception."""
    READY = "Ready"
    OCCUPIED = "Occupied"
    DIRTY = "Dirty"
    CLEANING_IN_PROGRESS = "Cleaning In Progress"
    MAINTENANCE = "Maintenance"

class RoomType(str, Enum):
    SINGLE = "single"
    DOUBLE = "double"
    SUITE = "suite"
    ACCESSIBLE = "accessible"

class OrderState(str, Enum):
    RECEIVED = "Received"
    PREPARING = "Preparing"
    READY_FOR_PICKUP = "Ready for pickup"
    OUT_FOR_DELIVERY = "Out for delivery"
    DELIVERED = "Delivered"

class CleaningRequestState(str, Enum):
    RECEIVED = "Received"
    IN_PROGRESS = "In Progress"
    COMPLETED = "Completed"

class Urgency(str, Enum):
    CRITICAL = "Critical"
    HIGH = "High"
    NORMAL = "Normal"
    LOW = "Low"

class IssueStatus(str, Enum):
    OPEN = "Open"
    IN_PROGRESS = "In progress"
    RESOLVED = "Resolved"

class HousekeepingTaskType(str, Enum):
    CHECKOUT_CLEANING = "Checkout Cleaning"
    SCHEDULED_CLEANING = "Scheduled Cleaning"

class HousekeepingTaskStatus(str, Enum):
    PENDING = "Pending"
    IN_PROGRESS = "In Progress"
    COMPLETED = "Completed"
