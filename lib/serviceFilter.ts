import type { ServiceLog } from '@/lib/types'

// A DIY record where we know what a shop would have charged.
export const diySaving = (log: ServiceLog): number | null => {
  if (log.performed_by !== 'owner' || log.shop_equivalent_cost == null) return null
  return Number(log.shop_equivalent_cost) - Number(log.cost ?? 0)
}
