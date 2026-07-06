
class HotelOSException(Exception):
    """Base exception. All custom errors inherit from this."""

class InvalidInputError(HotelOSException):
    """Raised when input validation fails."""

class RoomNotAvailableError(HotelOSException):
    """Raised when no room matches the guest's request."""

class RoomNotFoundError(HotelOSException):
    """Raised when a referenced room does not exist."""

class GuestNotFoundError(HotelOSException):
    """Raised when a referenced guest does not exist."""
