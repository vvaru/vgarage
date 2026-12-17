import { newId } from '@/lib/newId'

// Draft shapes for the forms: a receipt line as it's typed in, and the tire
// steps of the service form (a fitting, a rotation).

export interface LineDraft {
  key: string
  itemId: string | null      // existing receipt_item being edited
  productId: string          // '' = a new product named below
  newName: string
  newBrand: string
  unit: string
  unitTouched: boolean
  qty: string                // total amount in `unit` — what gets saved (derived, see withDerivedQty)
  unitPrice: string          // cost per one `unit` — what gets saved (derived)
  // How the line is typed in: `count` items of `size` <unit> each, priced per
  // item or in total. 2 × 5 qt at $45.99 each → qty 10, unitPrice 9.198.
  count: string
  size: string
  price: string
  priceMode: 'each' | 'total'
  // Catalogue detail for a product being created here. All optional — a receipt
  // shouldn't demand them, and the service it's used in fills the category in.
  newNotes: string
  newBuyUrl: string
  newCategoryIds: string[]
}

export const emptyLine = (): LineDraft => ({
  key: newId(), itemId: null, productId: '', newName: '', newBrand: '',
  unit: 'each', unitTouched: false, qty: '', unitPrice: '',
  count: '1', size: '', price: '', priceMode: 'each',
  newNotes: '', newBuyUrl: '', newCategoryIds: [],
})

/** Recompute the saved amount and cost per unit from count × size and the price as typed. */
export function withDerivedQty(l: LineDraft): LineDraft {
  const count = parseFloat(l.count), price = parseFloat(l.price)
  // Things counted one by one ("each") are size 1 unless told otherwise.
  const size = l.size.trim() === '' && l.unit === 'each' ? 1 : parseFloat(l.size)
  const total = count > 0 && size > 0 ? count * size : NaN
  if (isNaN(total)) return { ...l, qty: '', unitPrice: '' }
  const perUnit = isNaN(price) ? NaN : l.priceMode === 'each' ? price / size : price / total
  return { ...l, qty: String(+total.toFixed(4)), unitPrice: isNaN(perUnit) ? '' : String(+perUnit.toFixed(6)) }
}

export const emptyTireDraft = (): TireDraft => ({ scope: 'all', corners: [], source: 'new', productId: '', newName: '', newBrand: '', storedSetKey: '', storedPicks: {}, expectedLife: '', oldFate: 'scrapped' })

/** `productId` value for a tire model typed in during the fitting. */
export const NEW_TIRE_MODEL = 'new'

/** A rotation logged as a service: the pattern used ('' = the recommended one), or stop tracking corners. */
export interface RotationDraft { patternKey: string; untrack: boolean }
export const emptyRotationDraft = (): RotationDraft => ({ patternKey: '', untrack: false })

/**
 * A tire fitting, described the way it happens: a whole set by default, a few
 * corners when one got damaged, new rubber or a set out of storage — and what
 * became of whatever came off.
 */
export interface TireDraft {
  scope: 'all' | 'some'
  corners: string[]                    // when scope is 'some'
  source: 'new' | 'storage'
  productId: string                    // source 'new'; NEW_TIRE_MODEL = typed in below
  newName: string                      // a new tire model: name (with size), and brand
  newBrand: string
  storedSetKey: string                 // source 'storage', scope 'all'
  storedPicks: Record<string, string>  // source 'storage', scope 'some': corner -> tire id
  expectedLife: string
  oldFate: 'scrapped' | 'kept'
}
