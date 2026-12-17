export interface Vehicle {
  id: string
  user_id: string
  make: string
  model: string
  year: number
  trim: string | null
  odometer: number
  vin: string | null
  license_plate: string | null
  details_confirmed?: boolean
  track_tire_positions?: boolean   // false = count tire miles, but don't track corners
  created_at: string
}

export interface ServiceCategory {
  id: string
  user_id: string
  vehicle_id: string
  name: string
  category_type: 'maintenance' | 'repair'
  sub_type: 'service' | 'check' | null
  interval_miles: number | null
  interval_days: number | null
  global_category_id?: string | null
  is_visible?: boolean
  tracks_tires?: boolean   // built-in tire job: logging it asks which tires were fitted; due from tire life
  rotates_tires?: boolean  // built-in tire job: logging it asks how the tires moved
  component?: string | null // major component of the car, see lib/carZones.ts
  created_at: string
}

export interface UserProfile {
  id: string
  email: string | null
  full_name: string | null
  role: 'admin' | 'user'
  created_at: string
}

export interface GlobalCategory {
  id: string
  name: string
  category_type: 'maintenance' | 'repair'
  interval_miles: number | null
  interval_days: number | null
  sub_type?: 'service' | 'check' | null
  tracks_tires?: boolean
  rotates_tires?: boolean
  is_active: boolean
  created_by: string | null
  created_at: string
}

export interface CategoryRequest {
  id: string
  user_id: string
  vehicle_id: string | null
  name: string
  description: string | null
  interval_miles: number | null
  interval_days: number | null
  status: 'pending' | 'approved' | 'rejected'
  admin_notes: string | null
  created_at: string
}

export interface ServiceCategoryProduct {
  id: string
  user_id: string
  category_id: string
  vehicle_id: string
  name: string
  product_url: string | null
  last_price: number | null
  created_at: string
}

export interface ServiceLog {
  id: string
  user_id: string
  vehicle_id: string
  service_type: string
  category_id: string | null
  record_type: string | null       // 'maintenance' | 'repair'
  performed_by: string             // 'owner' | 'shop'
  shop_name: string | null
  shop_location: string | null
  receipt_url: string | null
  session_id: string | null
  date: string
  odometer: number
  cost: number | null
  labor_cost?: number | null
  shop_equivalent_cost?: number | null   // what a shop would have charged; DIY saving = this − cost
  notes: string | null
  created_at: string
}

export interface FuelLog {
  id: string
  user_id: string
  vehicle_id: string
  date: string
  odometer: number
  gallons: number | null
  price_per_gallon: number | null
  total_cost: number | null
  mpg: number | null
  created_at: string
}

export interface Product {
  id: string
  user_id: string
  vehicle_id: string | null
  name: string             // the MODEL, e.g. "HCF2" — the type sits above it
  brand: string | null
  notes: string | null
  unit?: string            // inventory unit (gal, qt, each…); added with the inventory feature
  product_type_id?: string | null   // what it IS, e.g. "Transmission Fluid"
  tire_directional?: boolean | null // tires only: true / false / null = never said
  tire_life_miles?: number | null   // tires only: expected tread life (the treadwear warranty)
  archived_at?: string | null       // hidden from lists and pickers, history kept
  created_at: string
}

export interface ProductLink {
  id: string
  product_id: string
  label: string
  url: string
}

export interface ProductCategoryLink {
  product_id: string
  category_id: string
}

// ── Inventory & receipts ────────────────────────────────────────────────────
export interface Receipt {
  id: string
  user_id: string
  date: string | null
  store: string | null
  image_path: string | null
  total_cost: number | null
  note: string | null
  no_products?: boolean    // confirmed labour/services only — nothing to stock
  created_at: string
}

// A receipt line item == an inventory lot. Remaining balance is derived from usage.
export interface ReceiptItem {
  id: string
  receipt_id: string
  product_id: string
  qty: number
  unit_cost: number | null
  created_at: string
}

export interface InventoryAdjustment {
  id: string
  user_id: string
  product_id: string
  qty_delta: number        // + adds stock (opening/lot), − removes (used before tracking, spillage)
  unit_cost: number | null
  note: string | null
  date: string | null
  created_at: string
}

export interface ServiceProductUsage {
  id: string
  log_id: string
  product_id: string
  receipt_item_id: string | null   // which lot it drew from (null = un-lotted/manual)
  qty: number
  unit_cost: number | null
  created_at: string
}

