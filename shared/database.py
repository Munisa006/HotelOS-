"""PostgreSQL persistence, migrations, and repository helpers."""
import json
import os
from datetime import date, datetime
from typing import Any, Dict, List, Optional

from dotenv import load_dotenv
load_dotenv()

import psycopg2
from psycopg2.extras import RealDictCursor, Json

from .constants import (
    DEFAULT_PROMOTION_END,
    DEFAULT_PROMOTION_START,
    SEASONAL_DISCOUNT_PERCENT,
)
from .logger import get_logger

logger = get_logger("database")

DB_CONFIG = {
    "dbname": os.environ.get("PGDATABASE", "hotelos"),
    "user": os.environ.get("PGUSER", "postgres"),
    "password": os.environ.get("PGPASSWORD", "postgres"),
    "host": os.environ.get("PGHOST", "localhost"),
    "port": int(os.environ.get("PGPORT", 5432)),
}

MIGRATIONS_DIR = os.path.join(os.path.dirname(__file__), "migrations")


def create_database_if_not_exists():
    import psycopg2.errorcodes
    try:
        # Try to connect to postgres default DB to create hotelos
        pg_config = DB_CONFIG.copy()
        pg_config["dbname"] = "postgres"
        conn = psycopg2.connect(**pg_config)
        conn.autocommit = True
        cur = conn.cursor()
        try:
            cur.execute(f"CREATE DATABASE {DB_CONFIG['dbname']}")
            logger.info(f"Database {DB_CONFIG['dbname']} created successfully.")
        except psycopg2.errors.DuplicateDatabase:
            pass
        cur.close()
        conn.close()
    except Exception as e:
        logger.warning(f"Could not auto-create database (might already exist or permission denied): {e}")

def get_connection():
    return psycopg2.connect(**DB_CONFIG)


def _run_sql_file(cur, path: str):
    """Execute each SQL statement separately (psycopg2 runs one statement per execute)."""
    with open(path, "r", encoding="utf-8") as f:
        sql = f.read()
    cleaned_lines = [
        line for line in sql.splitlines()
        if not line.strip().startswith("--")
    ]
    statements = [s.strip() for s in "\n".join(cleaned_lines).split(";") if s.strip()]
    for stmt in statements:
        cur.execute(stmt)


def run_migrations():
    """Apply SQL migrations idempotently."""
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version VARCHAR(32) PRIMARY KEY,
            applied_at TIMESTAMP DEFAULT NOW()
        );
    """)
    conn.commit()

    migration_file = os.path.join(MIGRATIONS_DIR, "001_production_features.sql")
    version = "001_production_features"
    cur.execute("SELECT 1 FROM schema_migrations WHERE version = %s", (version,))
    marked_applied = cur.fetchone() is not None
    cur.execute("SELECT to_regclass('public.housekeeping_tasks')")
    hk_exists = cur.fetchone()[0] is not None
    if os.path.isfile(migration_file) and (not marked_applied or not hk_exists):
        _run_sql_file(cur, migration_file)
        cur.execute(
            "INSERT INTO schema_migrations (version) VALUES (%s) ON CONFLICT DO NOTHING",
            (version,),
        )
        conn.commit()
        logger.info(f"Applied migration {version}")

    cur.execute("ALTER TABLE checkout_history ADD COLUMN IF NOT EXISTS vip_discount NUMERIC(10,2) DEFAULT 0")
    cur.execute("ALTER TABLE checkout_history ADD COLUMN IF NOT EXISTS seasonal_discount NUMERIC(10,2) DEFAULT 0")
    cur.execute("ALTER TABLE checkout_history ADD COLUMN IF NOT EXISTS late_checkout_fee NUMERIC(10,2) DEFAULT 0")
    cur.execute("ALTER TABLE checkout_history ADD COLUMN IF NOT EXISTS bill_json JSONB")
    conn.commit()

    cur.close()
    conn.close()


def init_database():
    """Create legacy tables, run migrations, seed promotion defaults."""
    create_database_if_not_exists()
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE IF NOT EXISTS checkin_history (
            id SERIAL PRIMARY KEY,
            guest_id VARCHAR(20),
            guest_name VARCHAR(100) NOT NULL,
            room_id INTEGER NOT NULL,
            room_type VARCHAR(20),
            floor INTEGER,
            rate NUMERIC(10,2),
            nights INTEGER,
            near_elevator BOOLEAN,
            checked_in_at TIMESTAMP DEFAULT NOW()
        );
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS checkout_history (
            id SERIAL PRIMARY KEY,
            guest_id VARCHAR(20),
            guest_name VARCHAR(100) NOT NULL,
            room_id INTEGER NOT NULL,
            nights INTEGER,
            room_total NUMERIC(10,2),
            room_service_total NUMERIC(10,2),
            extras_total NUMERIC(10,2),
            discount NUMERIC(10,2),
            total NUMERIC(10,2),
            checked_out_at TIMESTAMP DEFAULT NOW()
        );
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS orders_history (
            id SERIAL PRIMARY KEY,
            order_id VARCHAR(20) NOT NULL,
            room_id INTEGER NOT NULL,
            items TEXT,
            total NUMERIC(10,2),
            state VARCHAR(30),
            created_at TIMESTAMP DEFAULT NOW(),
            completed_at TIMESTAMP
        );
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS maintenance_history (
            id SERIAL PRIMARY KEY,
            issue_id VARCHAR(20) NOT NULL,
            room_id INTEGER NOT NULL,
            description TEXT,
            urgency VARCHAR(20),
            assigned_to VARCHAR(50),
            status VARCHAR(20),
            reported_at TIMESTAMP DEFAULT NOW(),
            resolved_at TIMESTAMP
        );
    """)
    conn.commit()
    cur.close()
    conn.close()

    try:
        run_migrations()
        _seed_promotion_if_empty()
    except Exception as e:
        logger.error(f"Migration/seed failed (services still start): {e}")
    logger.info("Database tables initialized.")


def _seed_promotion_if_empty():
    try:
        conn = get_connection()
        cur = conn.cursor()
        cur.execute("SELECT COUNT(*) FROM promotion_settings")
        if cur.fetchone()[0] == 0:
            cur.execute(
                """INSERT INTO promotion_settings
                   (promotion_start_date, promotion_end_date, discount_percent, active)
                   VALUES (%s, %s, %s, TRUE)""",
                (DEFAULT_PROMOTION_START, DEFAULT_PROMOTION_END, SEASONAL_DISCOUNT_PERCENT),
            )
            conn.commit()
        cur.close()
        conn.close()
    except Exception as e:
        logger.warning(f"Promotion seed skipped: {e}")


def get_promotion_dates() -> tuple:
    """Returns (start_date, end_date) or (None, None)."""
    try:
        conn = get_connection()
        cur = conn.cursor()
        cur.execute(
            """SELECT promotion_start_date, promotion_end_date
               FROM promotion_settings WHERE active = TRUE
               ORDER BY id DESC LIMIT 1"""
        )
        row = cur.fetchone()
        cur.close()
        conn.close()
        if row:
            return row[0], row[1]
    except Exception as e:
        logger.error(f"get_promotion_dates: {e}")
    return None, None


def get_guest_profile_by_name(name: str) -> Optional[dict]:
    try:
        conn = get_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT * FROM guest_profiles WHERE LOWER(name) = LOWER(%s)",
            (name.strip(),),
        )
        row = cur.fetchone()
        cur.close()
        conn.close()
        return dict(row) if row else None
    except Exception as e:
        logger.error(f"get_guest_profile_by_name: {e}")
        return None


def upsert_guest_profile(guest_id: str, name: str, stay_count: int = 0, is_vip: bool = False):
    try:
        conn = get_connection()
        cur = conn.cursor()
        cur.execute(
            """INSERT INTO guest_profiles (guest_id, name, stay_count, is_vip)
               VALUES (%s, %s, %s, %s)
               ON CONFLICT (name) DO NOTHING""",
            (guest_id, name.strip(), stay_count, is_vip),
        )
        conn.commit()
        cur.close()
        conn.close()
    except Exception as e:
        logger.error(f"upsert_guest_profile: {e}")


def increment_guest_stay_count(guest_id: str, name: str) -> int:
    """Increment stays after checkout; auto-VIP at threshold."""
    from .constants import VIP_STAYS_THRESHOLD

    try:
        conn = get_connection()
        cur = conn.cursor()
        cur.execute(
            """UPDATE guest_profiles
               SET stay_count = stay_count + 1,
                   is_vip = (stay_count + 1 >= %s),
                   updated_at = NOW()
               WHERE guest_id = %s
               RETURNING stay_count""",
            (VIP_STAYS_THRESHOLD, guest_id),
        )
        row = cur.fetchone()
        if not row:
            cur.execute(
                """INSERT INTO guest_profiles (guest_id, name, stay_count, is_vip)
                   VALUES (%s, %s, 1, %s) RETURNING stay_count""",
                (guest_id, name.strip(), 1 >= VIP_STAYS_THRESHOLD),
            )
            row = cur.fetchone()
        conn.commit()
        cur.close()
        conn.close()
        return row[0] if row else 1
    except Exception as e:
        logger.error(f"increment_guest_stay_count: {e}")
        return 0


def create_housekeeping_task(
    task_id: str,
    room_id: int,
    task_type: str,
    status: str,
    guest_stays_checked_in: bool = False,
) -> dict:
    conn = get_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    cur.execute(
        """INSERT INTO housekeeping_tasks
           (task_id, room_id, task_type, status, guest_stays_checked_in)
           VALUES (%s, %s, %s, %s, %s)
           RETURNING *""",
        (task_id, room_id, task_type, status, guest_stays_checked_in),
    )
    row = dict(cur.fetchone())
    conn.commit()
    cur.close()
    conn.close()
    return _serialize_task(row)


def get_housekeeping_task(task_id: str) -> Optional[dict]:
    try:
        conn = get_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT * FROM housekeeping_tasks WHERE task_id = %s", (task_id,))
        row = cur.fetchone()
        cur.close()
        conn.close()
        return _serialize_task(dict(row)) if row else None
    except Exception as e:
        logger.error(f"get_housekeeping_task: {e}")
        return None


def update_housekeeping_task(task_id: str, **fields) -> dict:
    allowed = {"status", "assigned_staff", "completed_at"}
    sets = []
    vals = []
    for k, v in fields.items():
        if k in allowed:
            sets.append(f"{k} = %s")
            vals.append(v)
    if not sets:
        return get_housekeeping_task(task_id) or {}
    vals.append(task_id)
    conn = get_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    cur.execute(
        f"UPDATE housekeeping_tasks SET {', '.join(sets)} WHERE task_id = %s RETURNING *",
        vals,
    )
    row = dict(cur.fetchone())
    conn.commit()
    cur.close()
    conn.close()
    return _serialize_task(row)


def list_housekeeping_tasks(status: Optional[str] = None) -> List[dict]:
    try:
        conn = get_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        if status:
            cur.execute(
                "SELECT * FROM housekeeping_tasks WHERE status = %s ORDER BY created_at",
                (status,),
            )
        else:
            cur.execute("SELECT * FROM housekeeping_tasks ORDER BY created_at DESC")
        rows = [_serialize_task(dict(r)) for r in cur.fetchall()]
        cur.close()
        conn.close()
        return rows
    except Exception as e:
        logger.error(f"list_housekeeping_tasks: {e}")
        return []


def list_housekeeping_history(limit: int = 50) -> List[dict]:
    try:
        conn = get_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """SELECT * FROM housekeeping_tasks
               WHERE status = 'Completed'
               ORDER BY completed_at DESC NULLS LAST LIMIT %s""",
            (limit,),
        )
        rows = [_serialize_task(dict(r)) for r in cur.fetchall()]
        cur.close()
        conn.close()
        return rows
    except Exception as e:
        logger.error(f"list_housekeeping_history: {e}")
        return []


def _serialize_task(row: dict) -> dict:
    for k in ("created_at", "completed_at"):
        if row.get(k) and hasattr(row[k], "isoformat"):
            row[k] = row[k].isoformat()
    return row


def save_checkin(guest_id, guest_name, room_id, room_type, floor, rate, nights, near_elevator):
    try:
        conn = get_connection()
        cur = conn.cursor()
        cur.execute(
            """INSERT INTO checkin_history
               (guest_id, guest_name, room_id, room_type, floor, rate, nights, near_elevator)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
            (guest_id, guest_name, room_id, room_type, floor, rate, nights, near_elevator),
        )
        conn.commit()
        cur.close()
        conn.close()
    except Exception as e:
        logger.error(f"DB save_checkin error: {e}")


def save_checkout(guest_id, guest_name, room_id, bill: dict):
    try:
        conn = get_connection()
        cur = conn.cursor()
        cur.execute(
            """INSERT INTO checkout_history
               (guest_id, guest_name, room_id, nights, room_total, room_service_total,
                extras_total, discount, total, vip_discount, seasonal_discount,
                late_checkout_fee, bill_json)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
            (
                guest_id, guest_name, room_id, bill.get("nights", 0),
                bill.get("room_total", 0), bill.get("room_service_total", 0),
                bill.get("extras_total", 0), bill.get("discount", 0), bill.get("total", 0),
                bill.get("vip_discount", 0), bill.get("seasonal_discount", 0),
                bill.get("late_checkout_fee", 0), Json(bill),
            ),
        )
        conn.commit()
        cur.close()
        conn.close()
    except Exception as e:
        logger.error(f"DB save_checkout error: {e}")


def save_order(order_id, room_id, items_str, total, state):
    try:
        conn = get_connection()
        cur = conn.cursor()
        cur.execute(
            "INSERT INTO orders_history (order_id, room_id, items, total, state) VALUES (%s,%s,%s,%s,%s)",
            (order_id, room_id, items_str, total, state),
        )
        conn.commit()
        cur.close()
        conn.close()
    except Exception as e:
        logger.error(f"DB save_order error: {e}")


def save_maintenance(issue_id, room_id, description, urgency, assigned_to, status):
    try:
        conn = get_connection()
        cur = conn.cursor()
        cur.execute(
            """INSERT INTO maintenance_history
               (issue_id, room_id, description, urgency, assigned_to, status)
               VALUES (%s,%s,%s,%s,%s,%s)""",
            (issue_id, room_id, description, urgency, assigned_to, status),
        )
        conn.commit()
        cur.close()
        conn.close()
    except Exception as e:
        logger.error(f"DB save_maintenance error: {e}")


def get_checkin_history(limit=50):
    try:
        conn = get_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT * FROM checkin_history ORDER BY checked_in_at DESC LIMIT %s", (limit,))
        rows = cur.fetchall()
        cur.close()
        conn.close()
        return rows
    except Exception as e:
        logger.error(f"DB get_checkin_history error: {e}")
        return []


def get_checkout_history(limit=50):
    try:
        conn = get_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """SELECT co.*, ci.room_type, ci.floor, ci.rate, ci.checked_in_at
               FROM checkout_history co
               LEFT JOIN LATERAL (
                   SELECT room_type, floor, rate, checked_in_at
                   FROM checkin_history ci
                   WHERE ci.guest_id = co.guest_id AND ci.room_id = co.room_id
                   ORDER BY ci.checked_in_at DESC
                   LIMIT 1
               ) ci ON TRUE
               ORDER BY co.checked_out_at DESC LIMIT %s""",
            (limit,),
        )
        rows = [dict(row) for row in cur.fetchall()]
        for row in rows:
            for key in ("checked_in_at", "checked_out_at"):
                if row.get(key) and hasattr(row[key], "isoformat"):
                    row[key] = row[key].isoformat()
        cur.close()
        conn.close()
        return rows
    except Exception as e:
        logger.error(f"DB get_checkout_history error: {e}")
        return []
