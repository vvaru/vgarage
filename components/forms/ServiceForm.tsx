'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { format } from 'date-fns'
import { supabase, ensureFreshSession } from '@/lib/supabase'
import { read, withRetry, write } from '@/lib/recover'
import { useAuth } from '@/components/auth/AuthProvider'
import { useVehicle } from '@/components/vehicle/VehicleContext'
import { pickable, loadGarage, lotSource, productLabel, type GarageContext } from '@/lib/formData'
import { checkOdometer, odometerProblem } from '@/lib/odometer'
import { useOdometerPoints } from '@/lib/useOdometerPoints'
import { planDraw, type LotBalance } from '@/lib/inventory'
import { fmtQty, guessUnit, UNIT_GROUPS } from '@/lib/units'
import { TIRE_POSITIONS, applyRotation, planFitting, rotationOptions, storedSets, type TirePosition } from '@/lib/tires'
import { NEW_TIRE_MODEL, emptyRotationDraft, emptyTireDraft, type RotationDraft, type TireDraft } from '@/lib/recordDraft'
import { receiptPath, uploadReceiptFile } from '@/lib/upload'
import {
  Avatar, Button, Confirm, Dialog, Icon, IconButton, ListItem, ReadoutField, Segmented, SelectField, Skeleton, Tabs, TextArea, TextField,
} from '@/components/ui/md'
import TireFitting from './TireFitting'
import TireRotation from './TireRotation'
import type { ServiceLog } from '@/lib/types'
import { newId } from '@/lib/newId'

const ImageCropModal = dynamic(() => import('@/components/service/ImageCropModal'), { ssr: false })

const num = (s: string): number | null => { const n = parseFloat(s); return s.trim() !== '' && !isNaN(n) ? n : null }
const usd = (n: number) => `$${n.toFixed(2)}`
const today = () => format(new Date(), 'yyyy-MM-dd')

interface Fresh { store: string; date: string; bought: string; price: string; newName: string; newUnit: string }
interface PartRow { key: string; productId: string; qty: string; jobKey: string; fresh?: Fresh }
interface Bill { receiptId: string; label: string; image: string | null }
interface Upload { key: string; file: File }
/** One service done on this visit. A visit can have several, sharing date, odometer, shop and receipts. */
interface Job { key: string; logId?: string; catId: string; customName: string; charged: string; shopEquivalent: string }

const newJob = (catId = ''): Job => ({ key: newId(), catId, customName: '', charged: '', shopEquivalent: '' })
// Parts bought together (same store, same day) are one receipt, however many there are.
const freshReceiptKey = (f: Fresh, date: string) => `rcpt:${f.store.trim().toLowerCase()}|${f.date || date}`

export default function ServiceForm({ logId, productId, categoryId, onClose, onSaved }: {
  logId?: string
  productId?: string
  categoryId?: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const { user } = useAuth()
  const { vehicle, refresh: refreshVehicle } = useVehicle()
  const [ctx, setCtx] = useState<GarageContext | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [original, setOriginal] = useState<ServiceLog | null>(null)

  const [date, setDate] = useState(today())
  const [odo, setOdo] = useState('')
  const [jobs, setJobs] = useState<Job[]>(() => [newJob(categoryId)])
  const [removedLogs, setRemovedLogs] = useState<string[]>([])
  const [who, setWho] = useState<'owner' | 'shop'>('owner')
  const [shopName, setShopName] = useState('')
  const [notes, setNotes] = useState('')
  const [parts, setParts] = useState<PartRow[]>([])
  const [bills, setBills] = useState<Bill[]>([])
  const [linked, setLinked] = useState<Set<string>>(new Set())
  const [removedBills, setRemovedBills] = useState<string[]>([])
  const [uploads, setUploads] = useState<Upload[]>([])
  const [photoForParts, setPhotoForParts] = useState(true)
  // A photo goes through the crop step first; a PDF is attached as it is.
  const [toCrop, setToCrop] = useState<File | null>(null)
  const attach = (f: File) => setUploads(us => [...us, { key: newId(), file: f }])
  const [legacyReceipt, setLegacyReceipt] = useState<string | null>(null)
  const [dropLegacy, setDropLegacy] = useState(false)
  const [tires, setTires] = useState<TireDraft>(emptyTireDraft())
  const [rotation, setRotation] = useState<RotationDraft>(emptyRotationDraft())
  const [picker, setPicker] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  // Ids are fixed for this form session, so a retried save rewrites the same rows.
  const ids = useRef<{ keys: Record<string, string> }>({ keys: {} })
  const key = (k: string) => (ids.current.keys[k] ??= newId())
  const logIdOf = (j: Job) => j.logId ?? key(`log:${j.key}`)
  const odoPoints = useOdometerPoints(vehicle?.id)

  // ── Load what the form needs; when editing, the visit as it was saved ──
  useEffect(() => {
    if (!user || !vehicle) return
    let live = true
    ;(async () => {
      try {
        // Editing: the service, plus any others that share its shop bill (one visit).
        let group: string[] = logId ? [logId] : []
        let linkRows: { log_id: string; receipt_id: string }[] = []
        if (logId) {
          const { data: own } = await read(supabase.from('service_log_receipts').select('*').eq('log_id', logId))
          const rids = ((own ?? []) as typeof linkRows).map(x => x.receipt_id)
          if (rids.length) {
            const { data: all } = await read(supabase.from('service_log_receipts').select('*').in('receipt_id', rids))
            linkRows = (all ?? []) as typeof linkRows
          }
        }
        const garage = await loadGarage(user.id, vehicle.id, vehicle.odometer, logId)
        if (!live) return
        if (!logId) {
          setCtx(garage)
          setOdo(String(vehicle.odometer))
          if (productId) {
            const link = categoryId ? null : garage.links.find(l => l.product_id === productId && garage.categories.some(c => c.id === l.category_id))
            const first = newJob(categoryId ?? link?.category_id ?? '')
            setJobs([first])
            setParts([{ key: newId(), productId, qty: '1', jobKey: first.key }])
          }
          return
        }
        // Only bills join a visit; a parts receipt can serve many unrelated services.
        const billIds = new Set(linkRows.map(x => x.receipt_id).filter(rid => !garage.items.some(i => i.receipt_id === rid)))
        group = [logId, ...new Set(linkRows.filter(x => billIds.has(x.receipt_id) && x.log_id !== logId).map(x => x.log_id))]
        const { data: logs } = await read(supabase.from('service_logs').select('*').in('id', group))
        // Stock must exclude every service in the visit, so editing them can re-plan.
        const full = group.length > 1 ? await loadGarage(user.id, vehicle.id, vehicle.odometer, group) : garage
        if (!live || !logs?.length) return
        setCtx(full)
        const byId = new Map((logs as ServiceLog[]).map(l => [l.id, l]))
        const ordered = group.map(id => byId.get(id)).filter((l): l is ServiceLog => Boolean(l))
        const l = ordered[0]
        setOriginal(l)
        setDate(l.date); setOdo(String(l.odometer || ''))
        setWho(l.performed_by === 'shop' ? 'shop' : 'owner')
        setShopName(ordered.find(x => x.shop_name)?.shop_name ?? '')
        setNotes([...new Set(ordered.map(x => x.notes?.trim()).filter(Boolean))].join('\n'))
        setLegacyReceipt(l.receipt_url)
        const rows: PartRow[] = []
        const loaded: Job[] = ordered.map(x => {
          const job: Job = { key: newId(), logId: x.id, catId: x.category_id ?? '', customName: x.category_id ? '' : x.service_type, charged: '', shopEquivalent: x.shop_equivalent_cost != null ? String(x.shop_equivalent_cost) : '' }
          const used = full.usage.filter(u => u.log_id === x.id)
          const byProduct = new Map<string, number>()
          for (const u of used) byProduct.set(u.product_id, (byProduct.get(u.product_id) ?? 0) + Number(u.qty))
          for (const [pid, q] of byProduct) rows.push({ key: newId(), productId: pid, qty: String(+q.toFixed(3)), jobKey: job.key })
          const partsCost = used.reduce((s, u) => s + Number(u.qty) * Number(u.unit_cost ?? 0), 0)
          if (x.performed_by === 'shop' && x.cost != null) job.charged = String(+(Number(x.cost) - partsCost).toFixed(2))
          return job
        })
        setJobs(loaded)
        setParts(rows)
        setLinked(new Set(linkRows.map(x => `${x.log_id}:${x.receipt_id}`)))
        const ownBills = [...new Set(linkRows.filter(x => billIds.has(x.receipt_id)).map(x => x.receipt_id))].map(rid => full.receipts.get(rid)).filter(Boolean)
        setBills(ownBills.map(r => ({ receiptId: r!.id, label: [r!.store || 'Shop bill', r!.date ? format(new Date(r!.date + 'T00:00:00'), 'MMM d, yyyy') : null].filter(Boolean).join(' · '), image: r!.image_path })))
      } catch (e) {
        if (live) setLoadError(e instanceof Error ? e.message : 'Couldn’t load your parts and categories.')
      }
    })()
    return () => { live = false }
  }, [user, vehicle, logId, productId, categoryId])

  const isShop = who === 'shop'
  const catOf = (j: Job) => ctx?.categories.find(c => c.id === j.catId) ?? null
  const nameOf = (j: Job) => (catOf(j)?.name ?? j.customName).trim()
  const patchJob = (k: string, patch: Partial<Job>) => setJobs(js => js.map(j => (j.key === k ? { ...j, ...patch } : j)))
  function removeJob(j: Job) {
    const rest = jobs.filter(x => x.key !== j.key)
    setJobs(rest)
    setParts(ps => ps.map(p => (p.jobKey === j.key ? { ...p, jobKey: rest[0].key } : p)))
    if (j.logId) setRemovedLogs(r => [...r, j.logId!])
  }

  // ── Plan every stock part oldest-lot-first, in row order, so two rows of the
  //    same product don't both count the same lot. ──
  const planned = useMemo(() => {
    const out = new Map<string, { plan: { lot: LotBalance; qty: number }[]; short: number; cost: number; source: string }>()
    if (!ctx) return out
    const left = new Map<string, number>()
    for (const row of parts) {
      const q = num(row.qty) ?? 0
      if (row.fresh) {
        const bought = num(row.fresh.bought) ?? 0, price = num(row.fresh.price) ?? 0
        out.set(row.key, { plan: [], short: 0, cost: bought > 0 ? (price / bought) * q : 0, source: `New receipt · ${row.fresh.store || 'store'}` })
        continue
      }
      const lots = (ctx.stock.get(row.productId)?.lots ?? [])
        .map(b => ({ ...b, remaining: left.get(b.lot.id) ?? b.remaining }))
        .filter(b => b.remaining > 0)
      const { plan, short } = planDraw(lots, q)
      for (const p of plan) left.set(p.lot.lot.id, (left.get(p.lot.lot.id) ?? p.lot.remaining) - p.qty)
      const sources = [...new Set(plan.map(p => lotSource(ctx, p.lot.lot.id)))]
      out.set(row.key, {
        plan, short,
        cost: plan.reduce((s, p) => s + p.qty * (p.lot.lot.unitCost ?? 0), 0),
        source: sources.length === 0 ? 'Not in stock' : sources.length === 1 ? sources[0] : `${sources[0]} and ${sources.length - 1} more`,
      })
    }
    return out
  }, [ctx, parts])

  const partsCostOf = (jobKey: string) => parts.filter(p => p.jobKey === jobKey).reduce((s, p) => s + (planned.get(p.key)?.cost ?? 0), 0)
  const partsCost = [...planned.values()].reduce((s, p) => s + p.cost, 0)
  const chargedTotal = jobs.reduce((s, j) => s + (num(j.charged) ?? 0), 0)
  const anyCharged = jobs.some(j => num(j.charged) != null)
  const costOf = (j: Job): number | null => {
    const pc = partsCostOf(j.key), hasParts = parts.some(p => p.jobKey === j.key)
    if (isShop) return num(j.charged) != null ? num(j.charged)! + pc : (pc || null)
    return hasParts ? pc : null
  }
  const shopEqTotal = jobs.reduce((s, j) => s + (num(j.shopEquivalent) ?? 0), 0)
  const saving$ = !isShop && jobs.some(j => num(j.shopEquivalent) != null) && parts.length ? shopEqTotal - partsCost : null
  const odoN = num(odo)
  const allLogIds = jobs.map(logIdOf)
  const odoWarning = odoPoints && odoN ? odometerProblem(odoPoints, date, odoN, allLogIds) : null
  const named = jobs.every(j => nameOf(j))
  const tireJob = jobs.find(j => catOf(j)?.tracks_tires)
  const tiresOn = Boolean(tireJob && !tireJob.logId)
  // A rotation moves the tires on the car; new tires going on the same visit settle the corners instead.
  const rotateJob = jobs.find(j => catOf(j)?.rotates_tires)
  const rotateOn = Boolean(rotateJob && !rotateJob.logId && !tiresOn && ctx?.tireLives.some(l => l.mounted))
  const tracking = vehicle?.track_tire_positions !== false
  const rotOptions = useMemo(() => ctx ? rotationOptions(ctx.tireLives, id => (id ? ctx.products.find(p => p.id === id)?.tire_directional ?? null : null)) : null, [ctx])
  const rotPattern = rotOptions ? rotOptions.patterns.find(p => p.key === (rotation.patternKey || rotOptions.recommended?.key)) ?? null : null
  const rotMoves = rotateOn && tracking && !rotation.untrack && rotPattern && ctx ? applyRotation(ctx.tireLives, rotPattern) : []
  // A tire can't move before its last recorded move, or its mileage would scramble.
  const rotFloor = ctx ? Math.max(0, ...ctx.tireLives.filter(l => l.mounted).map(l => l.fittedOdometer ?? 0)) : 0
  const rotProblem = !rotateOn || !tracking || rotation.untrack ? null
    : !rotPattern ? 'Pick the rotation pattern that was used.'
    : odoN != null && odoN < rotFloor ? `A tire last moved at ${rotFloor.toLocaleString()} mi; a rotation before that would scramble its mileage.`
    : null
  const canSave = Boolean(ctx && date && odoN && named && !odoWarning && !rotProblem && !saving)
  const hasFresh = parts.some(p => p.fresh)
  const multi = jobs.length > 1

  function addPart(row: Omit<PartRow, 'key' | 'jobKey'>) { setParts(p => [...p, { ...row, key: newId(), jobKey: jobs[jobs.length - 1].key }]) }

  // ── Save ──────────────────────────────────────────────────────────────
  async function save() {
    if (!user || !vehicle || !ctx || !odoN || !named) return
    setSaving(true); setError(null)
    try {
      await ensureFreshSession()
      const problem = await checkOdometer(vehicle.id, date, odoN, [...allLogIds, ...removedLogs])
      if (problem) throw new Error(problem)
      const w = async (q: PromiseLike<{ error: { message: string } | null }>, what: string) => {
        const { error: e } = await withRetry(() => write(q), 2, 2500)
        if (e) throw new Error(`${what}: ${e.message}`)
      }

      // The photo goes up first: it may also be the receipt for the parts bought on this visit.
      const paths = new Map<string, string>()
      for (const u of uploads) {
        const path = (ids.current.keys[`path:${u.key}`] ??= receiptPath(user.id, u.file))
        await uploadReceiptFile(path, u.file)
        paths.set(u.key, path)
      }
      const partsPhoto = hasFresh && photoForParts && uploads.length ? paths.get(uploads[0].key)! : null

      // Parts bought for this job: product (if new), one receipt per store and day, a line each → lots to draw from.
      const freshLots = new Map<string, { itemId: string; productId: string; unitCost: number }>()
      const savedReceipts = new Set<string>()
      for (const row of parts) {
        if (!row.fresh) continue
        const f = row.fresh
        let pid = row.productId
        if (!pid) {
          pid = key(`prod:${row.key}`)
          await w(supabase.from('products').upsert({ id: pid, user_id: user.id, vehicle_id: null, name: f.newName.trim(), brand: null, unit: f.newUnit || guessUnit(f.newName) }), 'Adding the product')
        }
        const rid = key(freshReceiptKey(f, date)), iid = key(`item:${row.key}`)
        const bought = num(f.bought) ?? 0, price = num(f.price) ?? 0
        if (!savedReceipts.has(rid)) {
          await w(supabase.from('receipts').upsert({ id: rid, user_id: user.id, date: f.date || date, store: f.store.trim() || null, no_products: false, image_path: partsPhoto }), 'Saving the receipt')
          savedReceipts.add(rid)
        }
        await w(supabase.from('receipt_items').upsert({ id: iid, receipt_id: rid, product_id: pid, qty: bought, unit_cost: bought > 0 ? price / bought : null }), 'Saving the receipt line')
        freshLots.set(row.key, { itemId: iid, productId: pid, unitCost: bought > 0 ? price / bought : 0 })
      }

      for (const j of jobs) {
        const id = logIdOf(j), cat = catOf(j), cost = costOf(j)
        const fields = {
          service_type: nameOf(j), category_id: cat?.id ?? null, record_type: cat?.category_type ?? 'maintenance',
          performed_by: who, shop_name: isShop ? (shopName.trim() || null) : null,
          date, odometer: odoN, cost: cost != null ? Math.round(cost * 100) / 100 : null,
          shop_equivalent_cost: isShop ? null : num(j.shopEquivalent), notes: notes.trim() || null,
          ...(dropLegacy && j.logId === logId ? { receipt_url: null } : {}),
        }
        if (j.logId) await w(supabase.from('service_logs').update(fields).eq('id', id), 'Saving the service')
        else await w(supabase.from('service_logs').upsert({ id, user_id: user.id, vehicle_id: vehicle.id, ...fields }), 'Saving the service')

        // Parts used: replace this service's usage with the plan above.
        if (j.logId) await w(supabase.from('service_product_usage').delete().eq('log_id', id), 'Updating parts')
        for (const row of parts.filter(p => p.jobKey === j.key)) {
          const q = num(row.qty)
          if (!q || q <= 0) continue
          const fresh = freshLots.get(row.key)
          if (fresh) {
            await w(supabase.from('service_product_usage').upsert({ id: key(`use:${row.key}:fresh:${id}`), log_id: id, product_id: fresh.productId, receipt_item_id: fresh.itemId, qty: q, unit_cost: fresh.unitCost }), 'Saving a part')
            continue
          }
          const p = planned.get(row.key)!
          for (const step of p.plan) {
            const lot = step.lot.lot
            await w(supabase.from('service_product_usage').upsert({
              id: key(`use:${row.key}:${lot.id}:${id}`), log_id: id, product_id: row.productId,
              receipt_item_id: lot.kind === 'receipt' ? lot.id : null, qty: step.qty, unit_cost: lot.unitCost,
            }), 'Saving a part')
          }
          if (p.short > 0) {
            await w(supabase.from('service_product_usage').upsert({ id: key(`use:${row.key}:short:${id}`), log_id: id, product_id: row.productId, receipt_item_id: null, qty: p.short, unit_cost: null }), 'Saving a part')
          }
          // Using a product for a categorised service says what it's for.
          if (cat && !ctx.links.some(l => l.product_id === row.productId && l.category_id === cat.id)) {
            await write(supabase.from('product_category_links').upsert({ product_id: row.productId, category_id: cat.id })).catch(() => {})
          }
        }
        for (const row of parts.filter(p => p.jobKey === j.key && freshLots.has(p.key))) {
          const pid = freshLots.get(row.key)!.productId
          if (cat && !ctx.links.some(l => l.product_id === pid && l.category_id === cat.id)) {
            await write(supabase.from('product_category_links').upsert({ product_id: pid, category_id: cat.id })).catch(() => {})
          }
        }
      }

      // Services taken off this visit.
      for (const id of removedLogs) await w(supabase.from('service_logs').delete().eq('id', id), 'Removing a service')

      // Shop bills belong to every service on the visit.
      for (const rid of removedBills) {
        for (const id of [...allLogIds, ...removedLogs]) await w(supabase.from('service_log_receipts').delete().eq('log_id', id).eq('receipt_id', rid), 'Removing a receipt')
        const r = ctx.receipts.get(rid)
        if (r && !ctx.items.some(i => i.receipt_id === rid)) {
          await w(supabase.from('receipts').delete().eq('id', rid), 'Removing a receipt')
          if (r.image_path) await write(supabase.storage.from('receipts').remove([r.image_path])).catch(() => {})
        }
      }
      const keptBills = bills.filter(b => !removedBills.includes(b.receiptId)).map(b => b.receiptId)
      for (const u of uploads) {
        const rid = key(`bill:${u.key}`)
        await w(supabase.from('receipts').upsert({ id: rid, user_id: user.id, date, store: shopName.trim() || null, image_path: paths.get(u.key)!, total_cost: isShop && anyCharged ? chargedTotal : null, no_products: true }), 'Saving the bill')
        keptBills.push(rid)
      }
      for (const rid of keptBills) {
        for (const id of allLogIds) {
          if (linked.has(`${id}:${rid}`)) continue
          await w(supabase.from('service_log_receipts').upsert({ log_id: id, receipt_id: rid }), 'Attaching the bill')
        }
      }
      if (dropLegacy && legacyReceipt) await write(supabase.storage.from('receipts').remove([legacyReceipt])).catch(() => {})

      if (tiresOn && tireJob) await saveTires(logIdOf(tireJob), odoN, catOf(tireJob)?.id ?? null)
      if (rotateOn && rotateJob) await saveRotation(logIdOf(rotateJob), odoN)
      if (odoN > vehicle.odometer) await write(supabase.from('vehicles').update({ odometer: odoN }).eq('id', vehicle.id)).catch(() => {})
      const names = jobs.map(nameOf)
      onSaved(logId ? (multi ? 'Services updated' : 'Service updated') : `${names.join(', ')} saved`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }
  async function saveTires(logIdNow: string, odometer: number, categoryIdNow: string | null) {
    if (!user || !vehicle || !ctx) return
    const td = tires
    const newModel = td.source === 'new' && (td.productId === NEW_TIRE_MODEL || ctx.tireProducts.length === 0)
    const wants = td.source === 'new' ? (newModel ? Boolean(td.newName.trim()) : Boolean(td.productId)) : td.scope === 'all' ? Boolean(td.storedSetKey) : Object.keys(td.storedPicks).length > 0
    if (!wants) return
    const corners = (td.scope === 'all' ? [...TIRE_POSITIONS] : td.corners).filter((c): c is TirePosition => (TIRE_POSITIONS as readonly string[]).includes(c))
    const incoming: Partial<Record<TirePosition, string>> = {}
    if (td.source === 'new') for (const c of corners) incoming[c] = 'new'
    else if (td.scope === 'all') storedSets(ctx.tireLives).find(x => x.key === td.storedSetKey)?.tires.slice(0, 4).forEach((l, i) => { incoming[TIRE_POSITIONS[i]] = l.tire.id })
    else for (const c of corners) if (td.storedPicks[c]) incoming[c] = td.storedPicks[c]
    const plan = planFitting(ctx.tireLives, incoming, td.oldFate)
    const life = num(td.expectedLife)
    const w = async (q: PromiseLike<{ error: { message: string } | null }>) => { const { error: e } = await withRetry(() => write(q), 2, 2500); if (e) throw new Error(`Saving the tires: ${e.message}`) }
    // The tire model: typed in here, or picked. Expected life lives on the model.
    let productIdNow = td.productId
    if (td.source === 'new' && newModel) {
      productIdNow = key('tire:product')
      const { data: types } = await read(supabase.from('product_types').select('id,name').eq('user_id', user.id))
      let typeId = ((types ?? []) as { id: string; name: string }[]).find(t => /^\s*(tires?|tyres?)\s*$/i.test(t.name))?.id ?? null
      if (!typeId) {
        typeId = key('tire:type')
        await w(supabase.from('product_types').upsert({ id: typeId, user_id: user.id, name: 'Tires' }))
      }
      await w(supabase.from('products').upsert({ id: productIdNow, user_id: user.id, vehicle_id: null, name: td.newName.trim(), brand: td.newBrand.trim() || null, unit: 'each', product_type_id: typeId, tire_life_miles: life }))
    } else if (td.source === 'new' && life != null && ctx.products.find(p => p.id === productIdNow)?.tire_life_miles == null) {
      await w(supabase.from('products').update({ tire_life_miles: life }).eq('id', productIdNow))
    }
    if (td.source === 'new' && categoryIdNow && !ctx.links.some(l => l.product_id === productIdNow && l.category_id === categoryIdNow)) {
      await write(supabase.from('product_category_links').upsert({ product_id: productIdNow, category_id: categoryIdNow })).catch(() => {})
    }
    for (const m of plan.mounts) {
      let tireId = m.tireId
      if (!tireId) {
        tireId = key(`tire:new:${m.position}`)
        await w(supabase.from('tires').upsert({ id: tireId, user_id: user.id, product_id: productIdNow, expected_life_miles: life, purchased_date: date }))
      }
      await w(supabase.from('tire_events').upsert({ id: key(`tire:on:${m.position}`), user_id: user.id, vehicle_id: vehicle.id, tire_id: tireId, log_id: logIdNow, position: m.position, odometer, date }))
    }
    for (const o of plan.offs) {
      await w(supabase.from('tire_events').upsert({ id: key(`tire:off:${o.tireId}`), user_id: user.id, vehicle_id: vehicle.id, tire_id: o.tireId, log_id: logIdNow, position: null, odometer, date }))
      if (o.fate === 'scrapped') await w(supabase.from('tires').update({ retired_date: date, retired_reason: 'Replaced' }).eq('id', o.tireId))
    }
  }

  async function saveRotation(logIdNow: string, odometer: number) {
    if (!user || !vehicle) return
    const w = async (q: PromiseLike<{ error: { message: string } | null }>) => { const { error: e } = await withRetry(() => write(q), 2, 2500); if (e) throw new Error(`Saving the rotation: ${e.message}`) }
    if (tracking && rotation.untrack) {
      // Mileage never depended on corners, so stopping loses nothing it counts.
      await w(supabase.from('vehicles').update({ track_tire_positions: false }).eq('id', vehicle.id))
      await refreshVehicle()
      return
    }
    for (const m of rotMoves) {
      await w(supabase.from('tire_events').upsert({ id: key(`tire:rot:${m.tireId}`), user_id: user.id, vehicle_id: vehicle.id, tire_id: m.tireId, log_id: logIdNow, position: m.to, odometer, date }))
    }
  }

  async function remove() {
    if (!logId || !ctx) return
    setSaving(true)
    try {
      await ensureFreshSession()
      for (const b of bills) {
        await write(supabase.from('receipts').delete().eq('id', b.receiptId))
        if (b.image) await write(supabase.storage.from('receipts').remove([b.image])).catch(() => {})
      }
      for (const id of [...jobs.filter(j => j.logId).map(j => j.logId!), ...removedLogs]) {
        const { error: e } = await withRetry(() => write(supabase.from('service_logs').delete().eq('id', id)), 2, 2500)
        if (e) throw new Error(e.message)
      }
      if (legacyReceipt) await write(supabase.storage.from('receipts').remove([legacyReceipt])).catch(() => {})
      onSaved(multi ? 'Services deleted. Their parts went back into stock.' : 'Service deleted. Its parts went back into stock.')
    } catch (e) {
      setError(`Couldn’t delete: ${e instanceof Error ? e.message : String(e)}`)
      setSaving(false)
      setConfirmDelete(false)
    }
  }

  const unitOf = (pid: string) => ctx?.products.find(p => p.id === pid)?.unit ?? 'each'
  const visible = ctx?.categories.filter(c => c.is_visible !== false) ?? []

  return (
    <>
      <Dialog open onClose={onClose} title={logId ? (multi ? 'Edit visit' : 'Edit service') : 'Log service'} size="lg"
        subtitle={logId && original ? `${jobs.map(nameOf).filter(Boolean).join(', ')} · ${format(new Date(original.date + 'T00:00:00'), 'MMM d, yyyy')}` : undefined}
        primary={{ label: 'Save', onClick: save, disabled: !canSave, loading: saving }}>
        {!ctx ? (
          loadError ? <p className="type-body text-error">{loadError}</p> : <div className="space-y-4">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-14" />)}</div>
        ) : (
          <div className="flex flex-col gap-5">
            <div className="grid grid-cols-2 gap-3">
              <TextField label="Date" type="date" value={date} onChange={e => setDate(e.target.value)} />
              <TextField label="Odometer" suffix="mi" type="number" inputMode="numeric" value={odo} onChange={e => setOdo(e.target.value)}
                error={odoWarning ?? undefined} helper={!odoWarning ? (odoN ? 'Fits the readings around this date' : 'Every service needs one') : undefined} />
            </div>

            <Segmented label="Who did the work" className="w-full" value={who} onChange={setWho}
              options={[{ value: 'shop', label: 'Shop', icon: 'storefront' }, { value: 'owner', label: 'DIY', icon: 'handyman' }]} />
            {isShop && <TextField label="Shop" placeholder="e.g. Honda of Bay Ridge" value={shopName} onChange={e => setShopName(e.target.value)} />}

            {/* What was done: one or more services on this visit */}
            <section className="flex flex-col gap-3">
              <h3 className="type-title-sm text-on-surface-variant flex items-center gap-2"><Icon name="build" size={18} />What was done</h3>
              {jobs.map((j, i) => (
                <div key={j.key} className={multi ? 'rounded-2xl bg-surface-container-highest [--field-bg:var(--md-surface-container-highest)] p-3 flex flex-col gap-3' : 'flex flex-col gap-3'}>
                  <div className="flex items-start gap-2">
                    <div className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <SelectField label={multi ? `Service ${i + 1}` : 'Service'} value={j.catId} onChange={e => patchJob(j.key, { catId: e.target.value })}>
                        <option value="">Something else…</option>
                        {visible.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </SelectField>
                      {!j.catId && <TextField label="Name it" placeholder="e.g. Battery replacement" value={j.customName} onChange={e => patchJob(j.key, { customName: e.target.value })} />}
                      {isShop && (
                        <TextField label={multi ? 'Charged for this' : 'Charged'} prefix="$" type="number" inputMode="decimal" value={j.charged} onChange={e => patchJob(j.key, { charged: e.target.value })} />
                      )}
                      {!isShop && (
                        <TextField label="Shop would charge" prefix="$" type="number" inputMode="decimal" placeholder="optional" value={j.shopEquivalent} onChange={e => patchJob(j.key, { shopEquivalent: e.target.value })} />
                      )}
                    </div>
                    {multi && <IconButton icon="close" label={`Remove ${nameOf(j) || 'this service'}`} className="mt-2" onClick={() => removeJob(j)} />}
                  </div>
                </div>
              ))}
              <Button variant="text" icon="add" className="self-start -ml-2" onClick={() => setJobs(js => [...js, newJob()])}>Add another service</Button>
              {isShop && multi && anyCharged && <p className="type-body text-on-surface-variant">Bill total {usd(chargedTotal)} across {jobs.length} services.</p>}
              {removedLogs.length > 0 && <p className="type-body-sm text-on-surface-variant">{removedLogs.length} service{removedLogs.length === 1 ? '' : 's'} will be deleted when you save.</p>}
            </section>

            {/* Parts */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <h3 className="type-title-sm text-on-surface-variant flex items-center gap-2"><Icon name="inventory_2" size={18} />{isShop ? 'Your parts the shop used' : 'Parts used'}</h3>
                {!isShop && partsCost > 0 && <span className="type-label-lg text-on-surface tabular-nums">{usd(partsCost)}</span>}
              </div>
              {parts.length === 0 && <p className="type-body text-on-surface-variant">{isShop ? 'Only if you brought your own parts.' : 'Add the parts from your stock, or ones you just bought.'}</p>}
              {parts.map((row, i) => {
                const prod = ctx.products.find(p => p.id === row.productId)
                const p = planned.get(row.key)
                const unit = row.fresh && !row.productId ? (row.fresh.newUnit || 'each') : unitOf(row.productId)
                return (
                  <div key={row.key} className="rounded-xl bg-surface-container-highest/70 pl-4 pr-1 py-2 flex flex-col gap-2">
                    <div className="flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="type-body-lg text-on-surface truncate">{prod ? productLabel(prod) : row.fresh?.newName || 'Product'}</p>
                        <p className={`type-body-sm flex items-center gap-1 truncate ${p?.short ? 'text-error' : 'text-primary'}`}>
                          <Icon name={p?.short ? 'warning' : row.fresh || p?.plan.some(x => x.lot.lot.kind === 'receipt') ? 'receipt_long' : 'inventory_2'} size={14} />
                          {p?.short ? `Only ${fmtQty(+(num(row.qty)! - p.short).toFixed(3), unit)} in stock` : p?.source}
                          {p && p.cost > 0 && <span className="text-on-surface-variant"> · {usd(p.cost)}</span>}
                        </p>
                      </div>
                      <input aria-label="Amount used" type="number" inputMode="decimal" value={row.qty}
                        onChange={e => setParts(ps => ps.map((x, j) => j === i ? { ...x, qty: e.target.value } : x))}
                        className="w-16 h-10 rounded-lg bg-surface border border-outline px-2 text-right tabular-nums type-body-lg outline-none focus:border-primary focus:border-2" />
                      <span className="type-body text-on-surface-variant w-8">{unit === 'each' ? '' : unit}</span>
                      <IconButton icon="close" label="Remove part" size="sm" onClick={() => setParts(ps => ps.filter((_, j) => j !== i))} />
                    </div>
                    {multi && (
                      <label className="flex items-center gap-2 type-body-sm text-on-surface-variant pr-3">
                        For
                        <select aria-label="Which service this part was for" value={row.jobKey}
                          onChange={e => setParts(ps => ps.map((x, j) => j === i ? { ...x, jobKey: e.target.value } : x))}
                          className="flex-1 min-w-0 h-8 rounded-lg bg-surface border border-outline-variant px-2 type-body text-on-surface outline-none focus:border-primary">
                          {jobs.map((jb, n) => <option key={jb.key} value={jb.key}>{nameOf(jb) || `Service ${n + 1}`}</option>)}
                        </select>
                      </label>
                    )}
                  </div>
                )
              })}
              <Button variant="tonal" icon="add" className="self-start" onClick={() => setPicker(true)}>Add part</Button>
            </section>

            {!isShop && parts.length > 0 && (
              <div className="flex flex-col gap-1">
                <ReadoutField label="Parts cost" value={usd(partsCost)} />
                {saving$ != null && <p className={`type-body px-1 mt-1 ${saving$ >= 0 ? 'text-[var(--md-success)]' : 'text-on-surface-variant'}`}>{saving$ >= 0 ? `Saved ${usd(saving$)} doing it yourself.` : `${usd(-saving$)} more than a shop would charge.`}</p>}
              </div>
            )}
            {isShop && partsCost > 0 && anyCharged && <p className="type-body text-on-surface-variant">Total {usd(chargedTotal + partsCost)}: {usd(chargedTotal)} to the shop and {usd(partsCost)} in your parts.</p>}

            {/* Receipts */}
            <section className="flex flex-col gap-2">
              <h3 className="type-title-sm text-on-surface-variant flex items-center gap-2"><Icon name="request_quote" size={18} />Receipts</h3>
              {(() => {
                const partReceipts = [...new Set(parts.flatMap(r => (planned.get(r.key)?.plan ?? []).filter(x => x.lot.lot.kind === 'receipt').map(x => x.lot.lot.sourceId)))]
                return partReceipts.length > 2 ? [...partReceipts.slice(0, 2), `more:${partReceipts.length - 2}`] : partReceipts
              })().map(rid => {
                if (rid.startsWith('more:')) return <p key={rid} className="type-body-sm text-on-surface-variant px-1">and {rid.slice(5)} more receipt{rid.slice(5) === '1' ? '' : 's'} for these parts</p>
                const r = ctx.receipts.get(rid)
                return r && (
                  <div key={rid} className="flex items-center gap-3 rounded-xl border border-outline-variant px-3 py-2">
                    <Avatar icon="receipt_long" tone="secondary" size={32} />
                    <span className="flex-1 min-w-0 type-body text-on-surface truncate">{r.store || 'Receipt'}{r.date ? ` · bought ${format(new Date(r.date + 'T00:00:00'), 'MMM d, yyyy')}` : ''}</span>
                    <span className="type-label text-on-surface-variant">For parts</span>
                  </div>
                )
              })}
              {bills.filter(b => !removedBills.includes(b.receiptId)).map(b => (
                <div key={b.receiptId} className="flex items-center gap-3 rounded-xl border border-outline-variant pl-3 pr-1 py-1.5">
                  <Avatar icon="request_quote" tone="tertiary" size={32} />
                  <span className="flex-1 min-w-0 type-body text-on-surface truncate">{b.label}</span>
                  <IconButton icon="close" size="sm" label="Remove this receipt" onClick={() => setRemovedBills(r => [...r, b.receiptId])} />
                </div>
              ))}
              {legacyReceipt && !dropLegacy && (
                <div className="flex items-center gap-3 rounded-xl border border-outline-variant pl-3 pr-1 py-1.5">
                  <Avatar icon="image" tone="tertiary" size={32} />
                  <span className="flex-1 min-w-0 type-body text-on-surface truncate">Receipt photo</span>
                  <IconButton icon="close" size="sm" label="Remove this receipt" onClick={() => setDropLegacy(true)} />
                </div>
              )}
              {uploads.map(u => (
                <div key={u.key} className="flex items-center gap-3 rounded-xl border border-outline-variant pl-3 pr-1 py-1.5">
                  <Avatar icon="attach_file" tone="tertiary" size={32} />
                  <span className="flex-1 min-w-0 type-body text-on-surface truncate">{u.file.name}</span>
                  <IconButton icon="close" size="sm" label="Remove" onClick={() => setUploads(us => us.filter(x => x.key !== u.key))} />
                </div>
              ))}
              {uploads.length > 0 && hasFresh && (
                <label className="flex items-start gap-3 cursor-pointer">
                  <input type="checkbox" checked={photoForParts} onChange={e => setPhotoForParts(e.target.checked)} className="mt-1 w-[18px] h-[18px] accent-[var(--md-primary)]" />
                  <span className="type-body text-on-surface">The photo is also the receipt for the parts I just bought<span className="block type-body-sm text-on-surface-variant">One paper receipt with services and products on it.</span></span>
                </label>
              )}
              <input ref={fileRef} type="file" accept="image/*,application/pdf" hidden
                onChange={e => { const f = e.target.files?.[0]; if (f?.type.startsWith('image/')) setToCrop(f); else if (f) attach(f); e.target.value = '' }} />
              <Button variant="outlined" icon="add_a_photo" className="self-start" onClick={() => fileRef.current?.click()}>{isShop ? 'Add the shop’s bill' : 'Add a receipt'}</Button>
              <p className="type-body-sm text-on-surface-variant">Receipts for the parts above attach themselves, whenever you bought them. A photo added here belongs to {multi ? 'every service on this visit' : 'this service'}.</p>
            </section>

            {tiresOn && (
              <TireFitting draft={tires} onChange={p => setTires(t => ({ ...t, ...p }))} lives={ctx.tireLives} products={ctx.tireProducts}
                lifeOf={id => ctx.products.find(p => p.id === id)?.tire_life_miles ?? null} />
            )}
            {rotateOn && rotOptions && (
              <TireRotation draft={rotation} onChange={p => setRotation(r => ({ ...r, ...p }))} options={rotOptions} pattern={rotPattern} moves={rotMoves}
                lives={ctx.tireLives} tracking={tracking} productName={id => { const p = ctx.products.find(x => x.id === id); return p ? productLabel(p) : 'Tire' }} />
            )}
            {rotProblem && odoN != null && <p className="type-body text-error">{rotProblem}</p>}
            {rotateJob && !rotateJob.logId && !rotateOn && !tiresOn && <p className="type-body text-on-surface-variant">No tires are recorded on the car, so there’s nothing to move. Log a Tire Replacement to start tracking them.</p>}
            {(tireJob?.logId || rotateJob?.logId) && <p className="type-body text-on-surface-variant">Tire moves saved with this service stay as they were.</p>}

            <TextArea label="Notes" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />

            {error && (
              <div role="alert" className="flex gap-3 items-start rounded-xl bg-error-container text-on-error-container p-3">
                <Icon name="error" size={20} fill />
                <p className="type-body min-w-0">{error}{!error.startsWith('Odometer') && ' Nothing you typed was lost; try Save again.'}</p>
              </div>
            )}

            {logId && (
              <Button variant="danger" icon="delete" className="self-start -ml-2" onClick={() => setConfirmDelete(true)}>{multi ? 'Delete this visit' : 'Delete this service'}</Button>
            )}
          </div>
        )}
      </Dialog>

      {picker && ctx && (
        <PartPicker ctx={ctx} categoryIds={jobs.map(j => j.catId).filter(Boolean)} date={date} taken={parts}
          onClose={() => setPicker(false)}
          onPick={row => { addPart(row); setPicker(false) }} />
      )}
      {toCrop && <ImageCropModal file={toCrop} onConfirm={f => { attach(f); setToCrop(null) }} onCancel={() => setToCrop(null)} />}

      <Confirm open={confirmDelete} title={multi ? 'Delete this visit?' : 'Delete this service?'} confirmLabel="Delete" danger busy={saving}
        onCancel={() => setConfirmDelete(false)} onConfirm={remove}
        body={<>{multi ? `All ${jobs.length} services are removed` : 'The service is removed'}{parts.length ? `, and the ${parts.length} part${parts.length === 1 ? '' : 's'} used go back into stock` : ''}{bills.length ? '. Its shop bill is deleted too' : ''}. Product receipts are kept: they belong to the products.</>} />
    </>
  )
}

/* ── Add part: from stock, or from a receipt for something just bought ───── */
function PartPicker({ ctx, categoryIds, date, taken, onClose, onPick }: {
  ctx: GarageContext
  categoryIds: string[]
  date: string
  taken: PartRow[]
  onClose: () => void
  onPick: (row: Omit<PartRow, 'key' | 'jobKey'>) => void
}) {
  const [tab, setTab] = useState<'stock' | 'new'>('stock')
  const [query, setQuery] = useState('')
  const [fresh, setFresh] = useState<Fresh & { productId: string; used: string }>({ store: '', date, bought: '', price: '', newName: '', newUnit: 'qt', productId: '', used: '' })
  const takenQty = (pid: string) => taken.filter(t => t.productId === pid && !t.fresh).reduce((s, t) => s + (num(t.qty) ?? 0), 0)
  const inStock = [...ctx.stock.values()].map(s => ({ s, left: +(s.onHand - takenQty(s.product.id)).toFixed(3) })).filter(x => x.left > 0)
  const matches = (x: { s: { product: { name: string; brand: string | null } } }) => !query || productLabel(x.s.product).toLowerCase().includes(query.toLowerCase())
  const suggested = inStock.filter(x => ctx.links.some(l => l.product_id === x.s.product.id && categoryIds.includes(l.category_id))).filter(matches)
  const rest = inStock.filter(x => !suggested.includes(x)).filter(matches)
  const freshProduct = ctx.products.find(p => p.id === fresh.productId)
  const freshUnit = freshProduct?.unit ?? fresh.newUnit
  const freshOk = (fresh.productId || fresh.newName.trim()) && num(fresh.bought) && num(fresh.price) != null && num(fresh.used || fresh.bought)

  const row = (x: (typeof inStock)[number]) => {
    const nextLot = x.s.lots.find(b => b.remaining > 0)
    return (
      <ListItem key={x.s.product.id} dense
        onClick={() => onPick({ productId: x.s.product.id, qty: x.s.unit === 'each' ? '1' : String(Math.min(x.left, 1)) })}
        leading={<Avatar icon="inventory_2" tone="secondary" size={36} />}
        headline={productLabel(x.s.product)}
        supporting={`${fmtQty(x.left, x.s.unit)} left${nextLot ? ` · ${lotSource(ctx, nextLot.lot.id)}` : ''}`}
        trailing={<Icon name="add" size={22} className="text-primary" />} />
    )
  }

  return (
    <Dialog open onClose={onClose} title="Add part" size="md"
      primary={tab === 'new' ? {
        label: 'Add', disabled: !freshOk,
        onClick: () => onPick({
          productId: fresh.productId, qty: fresh.used || fresh.bought,
          fresh: { store: fresh.store, date: fresh.date, bought: fresh.bought, price: fresh.price, newName: fresh.newName, newUnit: fresh.newUnit },
        }),
      } : undefined}>
      <div className="-mx-4 sm:-mx-6 -mt-3">
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'stock', label: 'From stock', icon: 'inventory_2' }, { value: 'new', label: 'Just bought', icon: 'receipt_long' }]} />
      </div>
      {tab === 'stock' ? (
        <div className="pt-4">
          <TextField label="Search your stock" value={query} onChange={e => setQuery(e.target.value)} />
          <div className="-mx-4 sm:-mx-6 mt-2">
            {suggested.length > 0 && <p className="px-4 sm:px-6 pt-3 pb-1 type-title-sm text-primary">Used for {categoryIds.length > 1 ? "these services" : "this service"}</p>}
            {suggested.map(row)}
            {rest.length > 0 && <p className="px-4 sm:px-6 pt-3 pb-1 type-title-sm text-on-surface-variant">{suggested.length ? 'Everything else in stock' : 'In stock'}</p>}
            {rest.map(row)}
            {inStock.length === 0 && <p className="px-6 py-8 type-body text-on-surface-variant text-center">Nothing in stock. Use “Just bought” for parts you bought for this job.</p>}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4 pt-5">
          <p className="type-body text-on-surface-variant">For parts you bought for this job. The receipt is saved as a product receipt, its parts go into stock, and what you used comes straight back out for this service.</p>
          <SelectField label="Product" value={fresh.productId} onChange={e => setFresh(f => ({ ...f, productId: e.target.value }))}>
            <option value="">New product…</option>
            {pickable(ctx.products, fresh.productId).map(p => <option key={p.id} value={p.id}>{productLabel(p)}</option>)}
          </SelectField>
          {!fresh.productId && (
            <div className="grid grid-cols-[1fr_7rem] gap-3">
              <TextField label="Product name" value={fresh.newName} onChange={e => setFresh(f => ({ ...f, newName: e.target.value, newUnit: guessUnit(e.target.value) || f.newUnit }))} />
              <SelectField label="Counted in" value={fresh.newUnit} onChange={e => setFresh(f => ({ ...f, newUnit: e.target.value }))}>
                {UNIT_GROUPS.map(g => <optgroup key={g.label} label={g.label}>{g.units.map(u => <option key={u} value={u}>{u}</option>)}</optgroup>)}
              </SelectField>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <TextField label="Store" placeholder="e.g. AutoZone" value={fresh.store} onChange={e => setFresh(f => ({ ...f, store: e.target.value }))} />
            <TextField label="Bought on" type="date" value={fresh.date} onChange={e => setFresh(f => ({ ...f, date: e.target.value }))} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <TextField label="Bought" suffix={freshUnit === 'each' ? '' : freshUnit} type="number" inputMode="decimal" value={fresh.bought} onChange={e => setFresh(f => ({ ...f, bought: e.target.value }))} />
            <TextField label="Paid" prefix="$" type="number" inputMode="decimal" value={fresh.price} onChange={e => setFresh(f => ({ ...f, price: e.target.value }))} />
            <TextField label="Used here" suffix={freshUnit === 'each' ? '' : freshUnit} type="number" inputMode="decimal" placeholder={fresh.bought || 'all'} value={fresh.used} onChange={e => setFresh(f => ({ ...f, used: e.target.value }))} />
          </div>
          {num(fresh.bought) != null && num(fresh.used || fresh.bought)! < num(fresh.bought)! && (
            <p className="type-body text-on-surface-variant">{fmtQty(+(num(fresh.bought)! - num(fresh.used || fresh.bought)!).toFixed(3), freshUnit)} stays in stock.</p>
          )}
        </div>
      )}
    </Dialog>
  )
}
