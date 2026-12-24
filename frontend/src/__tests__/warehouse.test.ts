// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { format } from 'date-fns'
import { demoApi, reloadDemoData, resetDemoData } from '@/data/demoApi'
import { DB_VERSION, DEMO_PASSWORD } from '@/data/seed'
import { buildDailySummary } from '@/lib/dailySummary'
import { isWarehouse, shopsOnly } from '@/lib/utils'
import type { Store } from '@/types'

const ADMIN = 'admin@mmcg.tg'
const STOCK = 'stock@mmcg.tg'
const as = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)

let MAG: Store, AGB: Store

async function qty(s: Store, productId: string) {
  return (await demoApi.listInventory()).find((i) => i.store_id === s.id && i.product_id === productId)?.quantity ?? 0
}

describe('Magasin central — démo', () => {
  beforeEach(async () => {
    resetDemoData()
    await as(ADMIN)
    const stores = await demoApi.listStores()
    MAG = stores.find((s) => s.kind === 'warehouse')!
    AGB = stores.find((s) => s.code === 'BTQ-AGB')!
  })

  it('le jeu de données a un magasin central avec du stock', async () => {
    expect(MAG).toMatchObject({ code: 'MAG', name: 'Magasin central', kind: 'warehouse', is_active: true })
    const inv = (await demoApi.listInventory()).filter((i) => i.store_id === MAG.id)
    expect(inv.length).toBeGreaterThan(0)
    expect(inv.every((i) => i.quantity > 0)).toBe(true)
    expect(isWarehouse(MAG)).toBe(true)
    expect(shopsOnly(await demoApi.listStores()).map((s) => s.code)).toEqual(['BTQ-AGB', 'BTQ-CAC'])
  })

  it('livraison refusée en boutique, acceptée au magasin', async () => {
    const p = (await demoApi.listProducts())[0]
    const entry = (store_id: string) => demoApi.stockEntry({ store_id, product_id: p.id, quantity: 5, lot_number: 'LOT-1', expiry_date: null, reference: 'BL-1' })
    await expect(entry(AGB.id)).rejects.toThrow('Les livraisons se réceptionnent au magasin central.')
    const before = await qty(MAG, p.id)
    await as(STOCK)
    await entry(MAG.id)
    expect(await qty(MAG, p.id)).toBe(before + 5)
  })

  it('sans magasin actif : « Créez d’abord le magasin central »', async () => {
    await demoApi.saveStore({ ...MAG, is_active: false })
    const p = (await demoApi.listProducts())[0]
    await expect(demoApi.stockEntry({ store_id: AGB.id, product_id: p.id, quantity: 1, lot_number: 'L', expiry_date: null, reference: null }))
      .rejects.toThrow("Créez d'abord le magasin central (Administration → Boutiques).")
  })

  it('aucune vente ni déclaration au magasin', async () => {
    const p = (await demoApi.listProducts())[0]
    await expect(demoApi.createSale({
      store_id: MAG.id, items: [{ product_id: p.id, quantity: 1 }], discount_amount: 0,
      payments: [{ method: 'cash', provider: null, amount: p.selling_price, amount_received: null, change_given: null }],
    })).rejects.toThrow('Le magasin central ne fait pas de ventes.')
    await expect(demoApi.saveDailyReport({ store_id: MAG.id, report_date: format(new Date(), 'yyyy-MM-dd'), declared_amount: 0, notes: null, expenses: [] }))
      .rejects.toThrow('Le magasin central ne fait pas de ventes.')
  })

  it('transfert du magasin vers une boutique', async () => {
    const p = (await demoApi.listProducts())[0]
    const [m, a] = [await qty(MAG, p.id), await qty(AGB, p.id)]
    const t = await demoApi.createTransfer({ source_store_id: MAG.id, dest_store_id: AGB.id, notes: null, items: [{ product_id: p.id, quantity: 4 }] })
    await demoApi.receiveTransfer(t.id)
    expect([await qty(MAG, p.id), await qty(AGB, p.id)]).toEqual([m - 4, a + 4])
  })

  it('le Super Admin change le type d’un lieu', async () => {
    const s = await demoApi.saveStore({ code: 'BTQ-NEW', name: 'Nouvelle boutique' })
    expect(s.kind).toBe('shop')
    expect((await demoApi.saveStore({ ...s, kind: 'warehouse' })).kind).toBe('warehouse')
  })

  it('une base démo v15 reçoit le magasin sans toucher au stock des boutiques', async () => {
    const raw = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    raw.version = 15
    raw.stores = raw.stores.filter((s: Store) => s.kind !== 'warehouse').map(({ kind: _k, ...s }: Store) => s)
    raw.inventory = raw.inventory.filter((i: { store_id: string }) => i.store_id !== MAG.id)
    raw.movements = raw.movements.filter((m: { store_id: string }) => m.store_id !== MAG.id)
    const shopStock = JSON.stringify(raw.inventory)
    localStorage.setItem('mmcg-demo-db', JSON.stringify(raw))
    reloadDemoData()
    await as(ADMIN)
    const stores = await demoApi.listStores()
    expect(stores.filter((s) => s.kind === 'warehouse').map((s) => s.code)).toEqual(['MAG'])
    expect(stores.filter((s) => s.code.startsWith('BTQ-')).every((s) => s.kind === 'shop')).toBe(true)
    const inv = await demoApi.listInventory()
    expect(JSON.stringify(inv.filter((i) => i.store_id !== MAG.id).map(({ id, store_id, product_id, quantity }) => ({ id, store_id, product_id, quantity }))))
      .toBe(JSON.stringify(JSON.parse(shopStock).map(({ id, store_id, product_id, quantity }: Record<string, unknown>) => ({ id, store_id, product_id, quantity }))))
    expect(JSON.parse(localStorage.getItem('mmcg-demo-db')!).version).toBe(DB_VERSION)
  })

  it('bilan : magasin hors ventes et boutiques, rubrique à part', async () => {
    const p = (await demoApi.listProducts())[0]
    await demoApi.stockEntry({ store_id: MAG.id, product_id: p.id, quantity: 6, lot_number: 'L', expiry_date: null, reference: null })
    const products = await demoApi.listProducts()
    const input = {
      date: format(new Date(), 'yyyy-MM-dd'), stores: await demoApi.listStores(), products: new Map(products.map((x) => [x.id, x])),
      sales: [], inventory: await demoApi.listInventory(), movements: await demoApi.listMovements(), transfers: [], reports: [],
    }
    const s = buildDailySummary(input)
    expect(s.stores.map((x) => x.store.name)).not.toContain('Magasin central')
    expect(s.warehouse?.arrivals_units).toBe(6)
    expect(s.arrivals.units).toBe(0)
    const magValue = input.inventory.filter((i) => i.store_id === MAG.id)
      .reduce((t, i) => t + Math.max(0, i.quantity) * (input.products.get(i.product_id)?.purchase_price ?? 0), 0)
    expect(s.warehouse?.value).toBe(Math.round(magValue))
    expect(buildDailySummary({ ...input, storeIds: [AGB.id] }).warehouse).toBeNull()
  })
})
