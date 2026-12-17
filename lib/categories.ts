// The admin catalog is a template, not a one-time copy. A car starts with a copy of
// it; later catalog entries and interval changes are offered, never pushed.
import { supabase } from '@/lib/supabase'
import { read, step } from '@/lib/recover'
import { componentOf } from '@/lib/carZones'
import { newId } from '@/lib/newId'
import type { GlobalCategory, ServiceCategory } from '@/lib/types'

type Template = Pick<GlobalCategory, 'name' | 'interval_miles' | 'interval_days' | 'sub_type' | 'tracks_tires' | 'rotates_tires'>

// Used only when the catalog itself is empty, so a new car still has a schedule.
const DEFAULTS: Template[] = [
  { name: 'Oil Change', interval_miles: 5000, interval_days: 180 },
  { name: 'CVT Fluid', interval_miles: 30000, interval_days: 1095 },
  { name: 'Spark Plugs', interval_miles: 60000, interval_days: 2190 },
  { name: 'Tire Rotation', interval_miles: 5000, interval_days: 180, rotates_tires: true },
  { name: 'Tire Replacement', interval_miles: null, interval_days: null, tracks_tires: true },
  { name: 'Brake Inspection', interval_miles: 20000, interval_days: 730, sub_type: 'check' },
  { name: 'Air Filter', interval_miles: 20000, interval_days: 730 },
  { name: 'Cabin Filter', interval_miles: 15000, interval_days: 540 },
]

/**
 * A car's copy of a catalog entry. Tire jobs are built in: their behaviour comes
 * with the entry, and tire replacement has no interval (the tires decide).
 */
const fromTemplate = (g: Template, userId: string, vehicleId: string) => ({
  user_id: userId,
  vehicle_id: vehicleId,
  name: g.name,
  category_type: 'maintenance' as const,
  sub_type: g.sub_type ?? (/check|inspection/i.test(g.name) ? 'check' : 'service'),
  interval_miles: g.tracks_tires ? null : g.interval_miles,
  interval_days: g.tracks_tires ? null : g.interval_days,
  tracks_tires: Boolean(g.tracks_tires),
  rotates_tires: Boolean(g.rotates_tires),
  component: componentOf({ name: g.name }),
  is_visible: true,
})

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

type Mine = Pick<ServiceCategory, 'name' | 'global_category_id'>

/** Active catalog entries this car doesn't have yet (matched by link, then by name). */
export function missingFromCatalog(catalog: GlobalCategory[], mine: Mine[]): GlobalCategory[] {
  return catalog.filter(g => g.is_active && !mine.some(c => c.global_category_id === g.id || sameName(c.name, g.name)))
}

export interface IntervalOffer { cat: ServiceCategory; entry: GlobalCategory }

/** The car's catalog categories whose intervals no longer match the catalog. */
export function intervalOffers(catalog: GlobalCategory[], mine: ServiceCategory[]): IntervalOffer[] {
  const offers: IntervalOffer[] = []
  for (const cat of mine) {
    const entry = catalog.find(g => g.id === cat.global_category_id)
    if (!entry || !entry.is_active) continue
    if (entry.interval_miles !== cat.interval_miles || entry.interval_days !== cat.interval_days) offers.push({ cat, entry })
  }
  return offers
}

/** "Every 5,000 mi or 180 days", or null without a schedule. */
export function intervalText(c: { interval_miles: number | null; interval_days: number | null }): string | null {
  const parts = [
    c.interval_miles ? `${c.interval_miles.toLocaleString()} mi` : null,
    c.interval_days ? `${c.interval_days.toLocaleString()} days` : null,
  ].filter(Boolean)
  return parts.length ? `Every ${parts.join(' or ')}` : null
}

export async function addFromCatalog(entries: GlobalCategory[], userId: string, vehicleId: string): Promise<void> {
  if (!entries.length) return
  await step(() => supabase.from('service_categories').insert(entries.map(g => ({
    ...fromTemplate(g, userId, vehicleId),
    category_type: g.category_type,
    global_category_id: g.id,
  }))))
}

/**
 * Give a car every catalog category it doesn't have. Safe to repeat: a retry after a
 * failure only adds what's still missing. Returns how many categories the car now has.
 */
export async function seedCar(userId: string, vehicleId: string): Promise<number> {
  const [{ data: catalog, error: catalogError }, { data: existing, error: existingError }] = await Promise.all([
    read(supabase.from('global_categories').select('*').order('name')),
    read(supabase.from('service_categories').select('name,global_category_id').eq('vehicle_id', vehicleId)),
  ])
  if (catalogError || existingError) throw new Error((catalogError ?? existingError)!.message)
  const mine = (existing ?? []) as Mine[]
  const entries = (catalog ?? []) as GlobalCategory[]
  if (entries.length) {
    const missing = missingFromCatalog(entries, mine)
    await addFromCatalog(missing, userId, vehicleId)
    return mine.length + missing.length
  }
  const missing = DEFAULTS.filter(d => !mine.some(c => sameName(c.name, d.name)))
  if (missing.length) {
    await step(() => supabase.from('service_categories').insert(missing.map(d => fromTemplate(d, userId, vehicleId))))
  }
  return mine.length + missing.length
}

/** Put two same-named categories together: history moves to `primary` before `dup` goes. */
export async function mergeCategory(dup: ServiceCategory, primary: ServiceCategory): Promise<void> {
  await step(() => supabase.from('service_logs').update({ category_id: primary.id }).eq('category_id', dup.id))
  await step(() => supabase.from('service_category_products').update({ category_id: primary.id }).eq('category_id', dup.id))
  const [{ data: dupLinks }, { data: primaryLinks }] = await Promise.all([
    read(supabase.from('product_category_links').select('product_id').eq('category_id', dup.id)),
    read(supabase.from('product_category_links').select('product_id').eq('category_id', primary.id)),
  ])
  const have = new Set((primaryLinks ?? []).map(l => l.product_id as string))
  const move = (dupLinks ?? []).filter(l => !have.has(l.product_id as string))
  if (move.length) await step(() => supabase.from('product_category_links').insert(move.map(l => ({ product_id: l.product_id, category_id: primary.id }))))
  await step(() => supabase.from('service_categories').delete().eq('id', dup.id))
}

/**
 * The car's built-in tire job ('fit' = Tire Replacement, 'rotate' = Tire Rotation),
 * added from the catalog first if the car doesn't have it yet. Returns its id.
 */
export async function ensureTireCategory(kind: 'fit' | 'rotate', userId: string, vehicleId: string): Promise<string> {
  const flag = kind === 'fit' ? 'tracks_tires' : 'rotates_tires'
  const find = async () => {
    const { data, error } = await read(supabase.from('service_categories').select('id').eq('vehicle_id', vehicleId).eq(flag, true).limit(1))
    if (error) throw new Error(error.message)
    return (data?.[0] as { id: string } | undefined)?.id ?? null
  }
  const have = await find()
  if (have) return have
  const { data: catalog } = await read(supabase.from('global_categories').select('*').eq(flag, true).eq('is_active', true).limit(1))
  const entry = (catalog?.[0] as GlobalCategory | undefined) ?? null
  const template = entry ?? DEFAULTS.find(d => d[flag])!
  const id = newId()
  await step(() => supabase.from('service_categories').upsert({ id, ...fromTemplate(template, userId, vehicleId), global_category_id: entry?.id ?? null }))
  return id
}
