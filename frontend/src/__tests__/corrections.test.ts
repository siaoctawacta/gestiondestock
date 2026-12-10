// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { format } from 'date-fns'
import { demoApi, reloadDemoData, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import { buildDailySummary } from '@/lib/dailySummary'
import { DEFAULT_MATRIX, PERMISSION_CATALOG } from '@/lib/permissions'
import type { Product, StockMovement, Store } from '@/types'

const ADMIN = 'admin@mmcg.tg'
const RESP_AGB = 'resp.agbalepedo@mmcg.tg'

const as = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)

let A: Store, C: Store, X: Store

/** Article neuf, sans stock nulle part : point de départ connu. */
async function fresh(name = 'Article test'): Promise<Product> {
  const cat = (await demoApi.listCategories())[0]
  return demoApi.saveProduct({ name, category_id: cat.id, purchase_price: 100, selling_price: 200 })
}

async function stock(s: Store, p: Product) {
  return (await demoApi.listInventory()).find((i) => i.store_id === s.id && i.product_id === p.id)?.quantity ?? 0
}

async function entry(s: Store, p: Product, qty: number): Promise<StockMovement> {
  await demoApi.stockEntry({ store_id: s.id, product_id: p.id, quantity: qty, lot_number: 'LOT-1', expiry_date: null, reference: 'BL-1' })
  return (await demoApi.listMovements()).find((m) => m.type === 'entry' && m.product_id === p.id)!
}

function correct(m: StockMovement, over: Partial<Parameters<typeof demoApi.correctEntry>[1]> = {}) {
  return demoApi.correctEntry(m.id, {
    product_id: m.product_id, store_id: m.store_id, quantity: m.quantity, lot_number: 'LOT-1', expiry_date: null, reference: 'BL-1',
    reason: 'Erreur de saisie', ...over,
  })
}

async function ship(from: Store, to: Store, items: [Product, number][]) {
  return demoApi.createTransfer({
    source_store_id: from.id, dest_store_id: to.id, notes: null, items: items.map(([p, q]) => ({ product_id: p.id, quantity: q })),
  })
}

const fix = (dest: Store, items: [Product, number][], reason = 'Erreur de saisie') => ({
  dest_store_id: dest.id, reason, items: items.map(([p, q]) => ({ product_id: p.id, quantity: q })),
})

describe('Corrections de stock — mode démo', () => {
  beforeEach(async () => {
    localStorage.clear()
    resetDemoData()
    await as(ADMIN)
    const stores = await demoApi.listStores()
    A = stores.find((s) => s.code === 'BTQ-AGB')!
    C = stores.find((s) => s.code === 'BTQ-CAC')!
    X = await demoApi.saveStore({ code: 'BTQ-EXT', name: 'Boutique Extérieure', address: 'Lomé', region: 'Grand Lomé', is_active: true })
  })

  it('droit « stock.correct » : Super Admin seul par défaut, groupe Stock', () => {
    expect(DEFAULT_MATRIX['stock.correct']).toEqual(['super_admin'])
    expect(PERMISSION_CATALOG.find((p) => p.key === 'stock.correct')).toMatchObject({ label: 'Stock : corriger les entrées et transferts', group: 'Stock' })
  })

  it('entrée corrigée : seul l’écart est appliqué, la saisie d’origine reste, la version en vigueur est donnée', async () => {
    const p = await fresh()
    const m = await entry(A, p, 12)
    const r = await correct(m, { quantity: 21 })
    expect(await stock(A, p)).toBe(21)
    expect(r.quantity).toBe(12)
    expect(r.current?.quantity).toBe(21)
    expect(r.corrected_at).toBeTruthy()
    const moves = (await demoApi.listMovements()).filter((x) => x.product_id === p.id)
    expect(moves.filter((x) => x.type === 'correction').map((x) => x.quantity)).toEqual([9])
  })

  it('changement d’article et de boutique : retiré de l’ancien, ajouté au nouveau', async () => {
    const p1 = await fresh('P1')
    const p2 = await fresh('P2')
    const m = await entry(A, p1, 5)
    await correct(m, { product_id: p2.id, store_id: C.id })
    expect(await stock(A, p1)).toBe(0)
    expect(await stock(C, p2)).toBe(5)
  })

  it('refus sous le restant, avec le message exact, sans rien changer', async () => {
    const p = await fresh()
    const m = await entry(A, p, 10)
    await demoApi.adjustStock({ store_id: A.id, product_id: p.id, quantity: -7, reason: 'breakage', note: '' })
    await expect(correct(m, { quantity: 2 })).rejects.toThrow(`Stock insuffisant pour corriger « ${p.name} » : 3 disponible(s) dans ${A.name}`)
    expect(await stock(A, p)).toBe(3)
    await correct(m, { quantity: 7 })
    expect(await stock(A, p)).toBe(0)
  })

  it('le stock réservé par un transfert en route n’est pas disponible', async () => {
    const p = await fresh()
    const m = await entry(A, p, 10)
    await ship(A, C, [[p, 6]])
    await expect(correct(m, { quantity: 2 })).rejects.toThrow(': 4 disponible(s)')
    await correct(m, { quantity: 6 })
  })

  it('une deuxième correction part de la dernière version', async () => {
    const p = await fresh()
    const m = await entry(A, p, 12)
    await correct(m, { quantity: 21 })
    const r = await correct(m, { quantity: 15 })
    expect(r.current?.quantity).toBe(15)
    expect(await stock(A, p)).toBe(15)
  })

  it('une correction ne prévient pas d’un arrivage ; raison obligatoire ; seules les entrées', async () => {
    const p = await fresh()
    const m = await entry(A, p, 5)
    const before = (await demoApi.listNotifications()).filter((n) => n.type === 'stock_in').length
    await correct(m, { quantity: 9 })
    expect((await demoApi.listNotifications()).filter((n) => n.type === 'stock_in').length).toBe(before)
    await expect(correct(m, { reason: 'ab' })).rejects.toThrow('La raison doit faire au moins 3 caractères.')
    await demoApi.adjustStock({ store_id: A.id, product_id: p.id, quantity: -1, reason: 'breakage', note: '' })
    const adj = (await demoApi.listMovements()).find((x) => x.type === 'adjustment' && x.product_id === p.id)!
    await expect(correct(adj, { quantity: 1 })).rejects.toThrow('Seules les entrées de marchandise se corrigent ici.')
  })

  it('transfert en route modifié : articles, quantités, arrivée ; aucun mouvement', async () => {
    const p1 = await fresh('P1')
    const p2 = await fresh('P2')
    await entry(A, p1, 9)
    await entry(A, p2, 2)
    const t = await ship(A, C, [[p1, 5]])
    const moves = (await demoApi.listMovements()).length
    const r = await demoApi.editTransfer(t.id, fix(X, [[p1, 3], [p2, 1]]))
    expect(r).toMatchObject({ dest_store_id: X.id, status: 'in_transit' })
    expect(r.edited_at).toBeTruthy()
    expect(r.items).toHaveLength(2)
    expect((await demoApi.listMovements()).length).toBe(moves)
    await demoApi.editTransfer(t.id, fix(X, [[p1, 9]]))
    await expect(demoApi.editTransfer(t.id, fix(X, [[p1, 10]]))).rejects.toThrow('Stock disponible insuffisant')
  })

  it('transfert reçu corrigé : départ et arrivée bougent, puis changement d’arrivée sur 3 boutiques', async () => {
    const p = await fresh()
    await entry(A, p, 10)
    const t = await ship(A, C, [[p, 10]])
    await demoApi.receiveTransfer(t.id)
    await demoApi.correctTransfer(t.id, fix(C, [[p, 8]]))
    expect([await stock(A, p), await stock(C, p)]).toEqual([2, 8])
    await demoApi.correctTransfer(t.id, fix(X, [[p, 8]]))
    expect([await stock(A, p), await stock(C, p), await stock(X, p)]).toEqual([2, 0, 8])
  })

  it('changement d’arrivée refusé si l’ancienne boutique a déjà vendu', async () => {
    const p = await fresh()
    await entry(A, p, 10)
    const t = await ship(A, C, [[p, 10]])
    await demoApi.receiveTransfer(t.id)
    await demoApi.adjustStock({ store_id: C.id, product_id: p.id, quantity: -4, reason: 'breakage', note: '' })
    await expect(demoApi.correctTransfer(t.id, fix(X, [[p, 10]]))).rejects.toThrow(
      `Stock insuffisant pour corriger « ${p.name} » : 6 disponible(s) dans ${C.name}`,
    )
    expect([await stock(C, p), await stock(X, p)]).toEqual([6, 0])
  })

  it('transfert reçu ramené à 0 ; statut gardé ; statuts refusés', async () => {
    const p = await fresh()
    await entry(A, p, 10)
    const t = await ship(A, C, [[p, 10]])
    await expect(demoApi.correctTransfer(t.id, fix(C, [[p, 1]]))).rejects.toThrow('Seuls les transferts reçus se corrigent.')
    await demoApi.receiveTransfer(t.id)
    const r = await demoApi.correctTransfer(t.id, fix(C, [[p, 0]]))
    expect(r).toMatchObject({ status: 'received', corrected_by: expect.any(String) })
    expect(r.items[0].quantity).toBe(0)
    expect([await stock(A, p), await stock(C, p)]).toEqual([10, 0])
    await expect(demoApi.editTransfer(t.id, fix(C, [[p, 1]]))).rejects.toThrow('Seuls les transferts en transit se modifient.')
  })

  it('produit supprimable seulement sans historique ; droit absent pour un responsable', async () => {
    const neuf = await fresh('Créé par erreur')
    const used = await fresh('Utilisé')
    await entry(A, used, 1)
    const list = await demoApi.listProducts()
    expect(list.find((x) => x.id === neuf.id)?.deletable).toBe(true)
    expect(list.find((x) => x.id === used.id)?.deletable).toBe(false)
    await expect(demoApi.deleteProduct(used.id)).rejects.toThrow('Ce produit a déjà un historique : archivez-le')
    await demoApi.deleteProduct(neuf.id)
    expect((await demoApi.listProducts()).some((x) => x.id === neuf.id)).toBe(false)
    expect((await demoApi.listInventory()).some((i) => i.product_id === neuf.id)).toBe(false)

    const m = (await demoApi.listMovements()).find((x) => x.type === 'entry' && x.product_id === used.id)!
    await as(RESP_AGB)
    await expect(correct(m, { quantity: 3 })).rejects.toThrow()
    await expect(demoApi.deleteProduct(used.id)).rejects.toThrow()
  })

  it('bilan du jour : ligne corrections, arrivages inchangés', async () => {
    const p = await fresh()
    const q = await fresh('Q')
    const m = await entry(A, p, 12)
    await correct(m, { quantity: 21 })
    await entry(A, q, 10)
    const t = await ship(A, C, [[q, 10]])
    await demoApi.receiveTransfer(t.id)
    await demoApi.correctTransfer(t.id, fix(C, [[q, 8]]))
    const products = await demoApi.listProducts()
    const s = buildDailySummary({
      date: format(new Date(), 'yyyy-MM-dd'), stores: await demoApi.listStores(), products: new Map(products.map((x) => [x.id, x])),
      sales: [], inventory: await demoApi.listInventory(), movements: (await demoApi.listMovements()).filter((x) => [p.id, q.id].includes(x.product_id)),
      transfers: [], reports: [],
    })
    expect(s.corrections).toEqual({ count: 2, plus: 11, minus: 2 })
    expect(s.arrivals.units).toBe(22)
  })

  it('migration de la démo 12 → 13 sans perte', async () => {
    const count = (await demoApi.listMovements()).length
    const raw = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    raw.version = 12
    delete raw.stock_corrections
    for (const role of Object.keys(raw.role_permissions)) raw.role_permissions[role] = raw.role_permissions[role].filter((x: string) => x !== 'stock.correct')
    localStorage.setItem('mmcg-demo-db', JSON.stringify(raw))
    reloadDemoData()
    await as(ADMIN)
    expect((await demoApi.listMovements()).length).toBe(count)
    const p = await fresh()
    const m = await entry(A, p, 4)
    await expect(correct(m, { quantity: 5 })).resolves.toBeTruthy()
  })
})
