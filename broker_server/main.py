import asyncio
import os
import sys
from collections import defaultdict
from typing import Dict, Set

import httpx
from fastapi import FastAPI
from pydantic import BaseModel

# Make project root importable
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from shared.logger import get_logger
from config import BROKER_PORT

logger = get_logger("broker")
app = FastAPI(title="HotelOS Broker")

# In-memory subscription registry
SUBSCRIPTIONS: Dict[str, Set[tuple]] = defaultdict(set)
EVENT_LOG: list = []

class SubscribeReq(BaseModel):
    event: str
    subscriber: str
    callback_url: str

class PublishReq(BaseModel):
    event: str
    payload: dict
    publisher: str = "unknown"

@app.get("/")
def root():
    return {
        "service": "broker",
        "status": "ok",
        "subscriptions": {k: list(v) for k, v in SUBSCRIPTIONS.items()},
        "events_seen": len(EVENT_LOG),
    }

@app.post("/subscribe")
def subscribe(req: SubscribeReq):
    SUBSCRIPTIONS[req.event].add((req.subscriber, req.callback_url))
    logger.info(f"{req.subscriber} subscribed to '{req.event}'")
    return {"ok": True}

@app.post("/publish")
async def publish(req: PublishReq):
    logger.info(f"[{req.publisher}] -> '{req.event}'")
    EVENT_LOG.append({"event": req.event, "publisher": req.publisher,
                      "payload": req.payload})
    if len(EVENT_LOG) > 200:
        del EVENT_LOG[:100]

    subs = list(SUBSCRIPTIONS.get(req.event, set()))
    if not subs:
        return {"delivered": 0}

    async def deliver(name: str, url: str):
        async with httpx.AsyncClient(timeout=5.0) as client:
            try:
                await client.post(
                    f"{url}/events",
                    json={"event": req.event, "payload": req.payload},
                )
                logger.info(f"  -> delivered to {name}")
            except Exception as e:
                logger.error(f"  -> failed to deliver to {name}: {e}")

    await asyncio.gather(*(deliver(n, u) for n, u in subs))
    return {"delivered": len(subs)}

@app.get("/events/log")
def get_log():
    return EVENT_LOG[-50:]

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=BROKER_PORT)
