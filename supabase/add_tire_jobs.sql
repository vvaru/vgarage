-- Built-in tire jobs, and expected life on the tire model.
-- Run this in Supabase SQL Editor > New Query, BEFORE the app update that uses it goes live.
-- Only adds columns and one catalog row, and flags existing tire categories. Nothing is deleted.
-- Safe to run twice.

-- 1. Tire Rotation becomes a built-in job too: logging it asks how the tires moved.
ALTER TABLE service_categories ADD COLUMN IF NOT EXISTS rotates_tires boolean NOT NULL DEFAULT false;

-- 2. The catalog carries each job's kind, and service vs check, to every new car.
ALTER TABLE global_categories ADD COLUMN IF NOT EXISTS sub_type      text    NOT NULL DEFAULT 'service';
ALTER TABLE global_categories ADD COLUMN IF NOT EXISTS tracks_tires  boolean NOT NULL DEFAULT false;
ALTER TABLE global_categories ADD COLUMN IF NOT EXISTS rotates_tires boolean NOT NULL DEFAULT false;

UPDATE global_categories SET sub_type = 'check'
 WHERE lower(name) LIKE '%check%' OR lower(name) LIKE '%inspection%';
UPDATE global_categories SET rotates_tires = true WHERE lower(name) LIKE '%rotat%';

-- Tire Replacement: no interval. It's due when the tires on the car wear out.
INSERT INTO global_categories (name, category_type, interval_miles, interval_days, tracks_tires, is_active)
SELECT 'Tire Replacement', 'maintenance', NULL, NULL, true, true
 WHERE NOT EXISTS (SELECT 1 FROM global_categories WHERE lower(name) = 'tire replacement');
UPDATE global_categories SET tracks_tires = true, interval_miles = NULL, interval_days = NULL
 WHERE lower(name) = 'tire replacement';

-- 3. Existing cars: flag their rotation categories, and make tire replacement interval-free.
UPDATE service_categories SET rotates_tires = true
 WHERE lower(name) LIKE '%rotat%' AND NOT tracks_tires;
UPDATE service_categories SET interval_miles = NULL, interval_days = NULL
 WHERE tracks_tires;
-- A car's own "Tire Replacement" (made by hand) now counts as the catalog's.
UPDATE service_categories sc SET global_category_id = g.id, tracks_tires = true, interval_miles = NULL, interval_days = NULL
  FROM global_categories g
 WHERE lower(g.name) = 'tire replacement' AND lower(sc.name) = 'tire replacement' AND sc.global_category_id IS NULL;

-- 4. Expected tread life belongs to the tire model (the treadwear warranty).
ALTER TABLE products ADD COLUMN IF NOT EXISTS tire_life_miles integer;

-- Check:
-- SELECT name, sub_type, tracks_tires, rotates_tires, interval_miles FROM global_categories ORDER BY name;
-- SELECT name, tracks_tires, rotates_tires, interval_miles FROM service_categories WHERE tracks_tires OR rotates_tires;
