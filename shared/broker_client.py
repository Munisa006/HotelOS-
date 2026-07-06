import httpx
from typing import Callable, Dict
from .logger import get_logger

logger = get_logger("broker_client")

class BrokerClient:
    """Wraps HTTP communication with the broker server."""

    def __init__(self, broker_url: str, service_name: str, callback_url: str):
        self.broker_url = broker_url.rstrip("/")
        self.service_name = service_name
        self.callback_url = callback_url
        self._handlers: Dict[str, Callable] = {}

    async def subscribe(self, event_name: str, handler: Callable):
        """Register an async handler and tell the broker to forward this event to us."""
        self._handlers[event_name] = handler
        async with httpx.AsyncClient(timeout=5.0) as client:
            try:
                resp = await client.post(
                    f"{self.broker_url}/subscribe",
                    json={
                        "event": event_name,
                        "subscriber": self.service_name,
                        "callback_url": self.callback_url,
                    },
                )
                resp.raise_for_status()
                logger.info(f"[{self.service_name}] subscribed to '{event_name}'")
            except Exception as e:
                logger.error(f"Failed to subscribe to {event_name}: {e}")

    async def publish(self, event_name: str, payload: dict):
        """Send an event to the broker for distribution."""
        async with httpx.AsyncClient(timeout=5.0) as client:
            try:
                await client.post(
                    f"{self.broker_url}/publish",
                    json={
                        "event": event_name,
                        "payload": payload,
                        "publisher": self.service_name,
                    },
                )
                logger.info(f"[{self.service_name}] published '{event_name}'")
            except Exception as e:
                logger.error(f"Failed to publish {event_name}: {e}")

    async def handle(self, event_name: str, payload: dict):
        """Called when the broker delivers an event to this service."""
        handler = self._handlers.get(event_name)
        if handler:
            try:
                await handler(payload)
            except Exception as e:
                logger.error(f"Handler error for {event_name}: {e}")
