// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { demoApi, recordHistoricalEntry, reloadDemoData, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import { DEFAULT_MATRIX, PERMISSION_CATALOG } from '@/lib/permissions'
import type { InventoryItem, Product, Store } from '@/types'
import { productStock } from '@/lib/analytics'

const ADMIN = 'admin@mmcg.tg'
const STORE_ADMIN = 'admin.boutique@mmcg.tg'
const CAISSE_AGB = 'caisse.agbalepedo@mmcg.tg'
const as = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)
let A: Store, C: Store

async function entry(s: Store, qty: number) {
  const p = (await demoApi.listProducts()).find((x) => x.is_active)!
  await recordHistoricalEntry({ store_id: s.id, product_id: p.id, quantity: qty, lot_number: 'L', expiry_date: null, reference: 'BL' })
  return p
}

describe('Bip des opérations et Repartir à zéro — mode démo', () => {
  beforeEach(async () => {
    localStorage.clear()
    resetDemoData()
    await as(ADMIN)
    const stores = await demoApi.listStores()
    A = stores.find((s) => s.code === 'BTQ-AGB')!
    C = stores.find((s) => s.code === 'BTQ-CAC')!
  })

  it('droit system.reset : Super Admin seul, réservé', async () => {
    expect(DEFAULT_MATRIX['system.reset']).toEqual(['super_admin'])
    expect(PERMISSION_CATALOG.find((p) => p.key === 'system.reset')).toMatchObject({ label: 'Système : repartir à zéro', group: 'Administration' })
    const id = (await demoApi.listUsers()).find((u) => u.email === STORE_ADMIN)!.id
    await expect(demoApi.saveUserPermissions(id, { 'system.reset': true })).rejects.toThrow()
  })

  it('événements : premier appel = curseur seul, puis nouveaux mouvements dans l’ordre, sans doublon', async () => {
    const first = await demoApi.listStockEvents()
    expect(first.events).toEqual([])
    const p = await entry(A, 7)
    await entry(A, 2)
    const r = await demoApi.listStockEvents(first.cursor)
    expect(r.events.map((e) => e.quantity)).toEqual([7, 2])
    expect(r.events[0]).toMatchObject({ type: 'entry', product_name: p.name, store_name: A.name, user_name: 'Afi Mensah' })
    expect((await demoApi.listStockEvents(r.cursor)).events).toEqual([])
  })

  it('événements : périmètre de la personne (caissier : sa boutique)', async () => {
    await as(CAISSE_AGB)
    const first = await demoApi.listStockEvents()
    await as(ADMIN)
    await entry(C, 3)
    await entry(A, 4)
    await as(CAISSE_AGB)
    expect((await demoApi.listStockEvents(first.cursor)).events.map((e) => e.quantity)).toEqual([4])
  })

  it('repartir à zéro : refusé sans droit, mauvais mot de passe ou phrase', async () => {
    await expect(demoApi.resetSystem('mauvais', 'REPARTIR A ZERO')).rejects.toThrow('Mot de passe incorrect')
    await expect(demoApi.resetSystem(DEMO_PASSWORD, 'oui')).rejects.toThrow('REPARTIR A ZERO')
    await as(STORE_ADMIN)
    await expect(demoApi.resetSystem(DEMO_PASSWORD, 'REPARTIR A ZERO')).rejects.toThrow()
    await as(ADMIN)
    expect((await demoApi.listProducts()).length).toBeGreaterThan(0)
  })

  it('repartir à zéro : efface catalogue, stock, ventes ; garde boutiques, utilisateurs, catégories, fournisseurs', async () => {
    const cats = (await demoApi.listCategories()).length
    const sups = (await demoApi.listSuppliers()).length
    const users = (await demoApi.listUsers()).length
    const stores = (await demoApi.listStores()).length
    await demoApi.resetSystem(DEMO_PASSWORD, 'REPARTIR A ZERO')
    expect(await demoApi.listProducts()).toEqual([])
    expect(await demoApi.listInventory()).toEqual([])
    expect(await demoApi.listMovements()).toEqual([])
    expect(await demoApi.listSales()).toEqual([])
    expect(await demoApi.listTransfers()).toEqual([])
    expect((await demoApi.listCategories()).length).toBe(cats)
    expect((await demoApi.listSuppliers()).length).toBe(sups)
    expect((await demoApi.listUsers()).length).toBe(users)
    expect((await demoApi.listStores()).length).toBe(stores)
    expect((await demoApi.listAuditLogs()).some((a) => a.action === 'RESET')).toBe(true)
    reloadDemoData()
    await as(ADMIN)
    expect(await demoApi.listProducts()).toEqual([])
  })
})

describe('État du stock d’un produit (écran Produits)', () => {
  const p = { id: 'p1', min_stock_level: 5 } as Product
  const row = (store: string, quantity: number): InventoryItem => ({
    id: store, store_id: store, product_id: 'p1', quantity, min_stock_level: null, updated_at: '',
  })
  it('un produit sans ligne de stock dans la boutique n’est pas compté en rupture (comme la carte Ruptures)', () => {
    const st = productStock(p, [])
    expect(st.out).toBe(false)
    expect(st.low).toBe(false)
    expect(st.quantity).toBe(0)
  })
  it('vue réseau : rupture dans une seule boutique sur deux → nombre de boutiques en rupture', () => {
    const st = productStock(p, [row('A', 50), row('B', 0)])
    expect(st.out).toBe(true)
    expect(st.outStores).toBe(1)
    expect(st.stores).toBe(2)
    expect(st.quantity).toBe(50)
  })
})

describe('Ancienne adresse /inventory', () => {
  it('n’exige aucun droit propre : elle renvoie vers Produits, qui décide', async () => {
    const { GUARDED_ROUTES } = await import('@/App')
    expect(GUARDED_ROUTES.find(([path]) => path === '/inventory')).toBeUndefined()
    expect(GUARDED_ROUTES.find(([path]) => path === '/products')?.[1]).toBe('products.view')
  })
})
