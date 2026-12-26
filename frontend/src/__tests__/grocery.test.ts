// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { computeReturn, computeSaleTotals } from '@/data/logic'
import { formatPackStock } from '@/lib/utils'
import { demoApi, reloadDemoData, resetDemoData } from '@/data/demoApi'
import { DB_VERSION, DEMO_PASSWORD } from '@/data/seed'
import type { Category, Product } from '@/types'

const coca = {
  id: 'coca', name: 'Coca-Cola 33 cl', selling_price: 300, purchase_price: 200, vat_rate: 18, pack_size: 24, pack_price: 7000,
} as Product
const login = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)

describe('Alimentation générale : cartons', () => {
  it('un carton et deux unités', () => {
    const t = computeSaleTotals([{ product_id: 'coca', quantity: 1, unit: 'pack' }, { product_id: 'coca', quantity: 2 }], { coca }, 0)
    expect(t.subtotal).toBe(7600)
    expect(t.items[0]).toMatchObject({ quantity: 24, packs: 1, pack_size: 24, line_total: 7000, unit_price: 291.67 })
    expect(t.items[1]).toMatchObject({ quantity: 2, packs: null, pack_size: 1, line_total: 600, unit_price: 300 })
  })

  it('carton refusé sur un produit sans carton', () => {
    expect(() => computeSaleTotals([{ product_id: 'p', quantity: 1, unit: 'pack' }], { p: { ...coca, id: 'p', pack_size: null, pack_price: null } }, 0))
      .toThrow('Ce produit ne se vend pas au carton.')
  })

  it('stock affiché en cartons', () => {
    expect(formatPackStock(50, 24)).toBe('50 (2 cartons + 2)')
    expect(formatPackStock(48, 24)).toBe('48 (2 cartons)')
    expect(formatPackStock(24, 24)).toBe('24 (1 carton)')
    expect(formatPackStock(7, 24)).toBe('7')
    expect(formatPackStock(7, null)).toBe('7')
  })

  it('retour au prix moyen par unité ; le dernier retour rend le reste exact', () => {
    const t = computeSaleTotals([{ product_id: 'coca', quantity: 1, unit: 'pack' }, { product_id: 'coca', quantity: 2 }], { coca }, 601)
    const sale = { subtotal: t.subtotal, total: t.total, items: t.items, points_used: 0, points_earned: 0 }
    const r1 = computeReturn(sale, 0, [{ product_id: 'coca', quantity: 10 }])
    const r2 = computeReturn(sale, r1.gross, [{ product_id: 'coca', quantity: 16 }], true)
    expect(r1.refund + r2.refund).toBe(6999)
  })
})

describe('Alimentation générale : mode démo', () => {
  beforeEach(() => {
    localStorage.clear()
    resetDemoData()
  })

  it('version et produits d’alimentation de démonstration', async () => {
    expect(DB_VERSION).toBe(18)
    await login('admin@mmcg.tg')
    const products = await demoApi.listProducts()
    const by = (name: string) => products.find((p) => p.name === name)!
    expect(by('Coca-Cola 33 cl')).toMatchObject({ family: 'grocery', pack_size: 24 })
    expect(by('Sprite 33 cl')).toMatchObject({ family: 'grocery', pack_size: 24 })
    expect(by('Biscuits Bingo')).toMatchObject({ family: 'grocery', pack_size: 30 })
    expect(products.find((p) => p.family === 'cosmetic')).toBeTruthy()
    expect((await demoApi.listCategories()).filter((c) => c.family === 'grocery').length).toBeGreaterThanOrEqual(2)
  })

  it('vendre un carton sort 24 unités', async () => {
    const me = await login('resp.agbalepedo@mmcg.tg')
    const p = (await demoApi.listProducts()).find((x) => x.name === 'Coca-Cola 33 cl')!
    const stock = async () => (await demoApi.listInventory()).find((i) => i.store_id === me.store_id && i.product_id === p.id)!.quantity
    const before = await stock()
    const sale = await demoApi.createSale({
      store_id: me.store_id!, items: [{ product_id: p.id, quantity: 1, unit: 'pack' }, { product_id: p.id, quantity: 2 }], discount_amount: 0,
      payments: [{ method: 'cash', provider: null, amount: p.pack_price! + 2 * p.selling_price, amount_received: null, change_given: null }],
    })
    expect(sale.items.find((i) => i.packs === 1)!.quantity).toBe(24)
    expect(await stock()).toBe(before - 26)
  })

  it('livraison d’alimentation : péremption obligatoire, lot facultatif', async () => {
    await login('stock@mmcg.tg')
    const mag = (await demoApi.listStores()).find((s) => s.kind === 'warehouse')!
    const p = (await demoApi.listProducts()).find((x) => x.name === 'Sprite 33 cl')!
    await expect(demoApi.stockEntry({ store_id: mag.id, product_id: p.id, quantity: 48, lot_number: 'L1', expiry_date: null, reference: null }))
      .rejects.toThrow('Date de péremption obligatoire pour l’alimentation générale.')
    await demoApi.stockEntry({ store_id: mag.id, product_id: p.id, quantity: 48, lot_number: '', expiry_date: '2028-01-01', reference: null })
    const cosm = (await demoApi.listProducts()).find((x) => x.family === 'cosmetic')!
    await expect(demoApi.stockEntry({ store_id: mag.id, product_id: cosm.id, quantity: 5, lot_number: '', expiry_date: '2028-01-01', reference: null }))
      .rejects.toThrow('Le numéro de lot est obligatoire.')
  })

  it('code-barres du carton : déjà pris refusé ; le scanner trouve le produit', async () => {
    await login('admin@mmcg.tg')
    const products = await demoApi.listProducts()
    const coke = products.find((x) => x.name === 'Coca-Cola 33 cl')!
    const other = products.find((x) => x.barcode && x.id !== coke.id)!
    await expect(demoApi.saveProduct({ ...coke, pack_barcode: other.barcode })).rejects.toThrow('Ce code-barres est déjà attribué.')
    await expect(demoApi.saveProduct({ ...coke, pack_size: 1 })).rejects.toThrow('Un carton contient au moins 2 unités.')
    await expect(demoApi.saveProduct({ ...coke, pack_price: null })).rejects.toThrow('Prix du carton obligatoire.')
    expect(coke.pack_barcode).toBeTruthy()
  })

  it('une base démo v17 reçoit les familles et l’alimentation sans toucher au reste', async () => {
    const raw = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    const grocery = new Set(raw.categories.filter((c: Category) => c.family === 'grocery').map((c: Category) => c.id))
    const groceryProducts = new Set(raw.products.filter((p: Product) => grocery.has(p.category_id)).map((p: Product) => p.id))
    raw.version = 17
    raw.categories = raw.categories.filter((c: Category) => !grocery.has(c.id)).map(({ family: _f, ...c }: Category) => c)
    raw.products = raw.products.filter((p: Product) => !groceryProducts.has(p.id))
    raw.inventory = raw.inventory.filter((i: { product_id: string }) => !groceryProducts.has(i.product_id))
    raw.movements = raw.movements.filter((m: { product_id: string }) => !groceryProducts.has(m.product_id))
    const before = raw.products.length
    localStorage.setItem('mmcg-demo-db', JSON.stringify(raw))
    reloadDemoData()
    await login('admin@mmcg.tg')
    const cats = await demoApi.listCategories()
    expect(cats.every((c) => c.family)).toBe(true)
    const products = await demoApi.listProducts()
    expect(products.length).toBe(before + 3)
    expect(products.find((p) => p.name === 'Coca-Cola 33 cl')?.pack_size).toBe(24)
    expect(JSON.parse(localStorage.getItem('mmcg-demo-db')!).version).toBe(DB_VERSION)
  })
})
