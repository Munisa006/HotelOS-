-- HotelOS migration 001: guests, housekeeping tasks, promotions, checkout line items

CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(32) PRIMARY KEY,
    applied_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS guest_profiles (
    guest_id VARCHAR(20) PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE,
    stay_count INTEGER NOT NULL DEFAULT 0,
    is_vip BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS promotion_settings (
    id SERIAL PRIMARY KEY,
    promotion_start_date DATE NOT NULL,
    promotion_end_date DATE NOT NULL,
    discount_percent NUMERIC(5,2) NOT NULL DEFAULT 5.00,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS housekeeping_tasks (
    task_id VARCHAR(24) PRIMARY KEY,
    room_id INTEGER NOT NULL,
    task_type VARCHAR(32) NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'Pending',
    assigned_staff VARCHAR(80),
    guest_stays_checked_in BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT NOW(),
    completed_at TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_hk_tasks_status ON housekeeping_tasks(status);
CREATE INDEX IF NOT EXISTS idx_hk_tasks_room ON housekeeping_tasks(room_id);

-- Extend checkout history for itemised discounts
ALTER TABLE checkout_history ADD COLUMN IF NOT EXISTS vip_discount NUMERIC(10,2) DEFAULT 0;
ALTER TABLE checkout_history ADD COLUMN IF NOT EXISTS seasonal_discount NUMERIC(10,2) DEFAULT 0;
ALTER TABLE checkout_history ADD COLUMN IF NOT EXISTS late_checkout_fee NUMERIC(10,2) DEFAULT 0;
ALTER TABLE checkout_history ADD COLUMN IF NOT EXISTS bill_json JSONB;
