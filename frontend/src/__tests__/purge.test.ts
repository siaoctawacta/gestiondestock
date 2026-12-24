// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { demoApi, recordHistoricalEntry, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import type { Product, Profile, Store } from '@/types'

const as = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)
let A: Store, C: Store, p: Product, other: Product

describe('Suppression définitive d’un produit archivé — mode démo', () => {
  beforeEach(async () => {
    localStorage.clear()
    resetDemoData()
    await as('admin@mmcg.tg')
    const stores = await demoApi.listStores()
    A = stores.find((s) => s.code === 'BTQ-AGB')!
    C = stores.find((s) => s.code === 'BTQ-CAC')!
    const products = (await demoApi.listProducts()).filter((x) => x.is_active)
    ;[p, other] = products
  })

  async function history() {
    await recordHistoricalEntry({ store_id: A.id, product_id: p.id, quantity: 30, lot_number: 'L', expiry_date: null, reference: 'BL' })
    const sale = await demoApi.createSale({
      store_id: A.id, items: [{ product_id: p.id, quantity: 2 }], discount_amount: 0,
      payments: [{ method: 'card', provider: null, amount: p.selling_price * 2, amount_received: null, change_given: null }],
    })
    await demoApi.createReturn(sale.id, { items: [{ product_id: p.id, quantity: 1, restock: true }], reason: 'defective' })
    const alone = await demoApi.createTransfer({ source_store_id: A.id, dest_store_id: C.id, items: [{ product_id: p.id, quantity: 3 }], notes: null })
    const shared = await demoApi.createTransfer({
      source_store_id: A.id, dest_store_id: C.id, notes: null,
      items: [{ product_id: p.id, quantity: 1 }, { product_id: other.id, quantity: 1 }],
    })
    expect(await demoApi.deleteProduct(p.id)).toBe('archived')
    return { sale, alone, shared }
  }

  it('refusé si le produit est actif, sans droit, ou si le nom tapé est faux', async () => {
    await expect(demoApi.purgeProduct(p.id, p.name)).rejects.toThrow('Retirez d’abord le produit du catalogue')
    await history()
    await expect(demoApi.purgeProduct(p.id, 'autre')).rejects.toThrow(`Tapez exactement le nom du produit « ${p.name} »`)
    await as('admin.boutique@mmcg.tg')
    await expect(demoApi.purgeProduct(p.id, p.name)).rejects.toThrow()
    await as('admin@mmcg.tg')
    expect((await demoApi.listProducts()).some((x) => x.id === p.id)).toBe(true)
  })

  it('efface produit, stock, mouvements et transferts ; garde la vente avec le nom du produit', async () => {
    const { sale, alone, shared } = await history()
    await demoApi.purgeProduct(p.id, `  ${p.name.toUpperCase()} `)
    expect((await demoApi.listProducts()).some((x) => x.id === p.id)).toBe(false)
    expect((await demoApi.listInventory()).some((i) => i.product_id === p.id)).toBe(false)
    expect((await demoApi.listMovements()).some((m) => m.product_id === p.id)).toBe(false)
    const transfers = await demoApi.listTransfers()
    expect(transfers.some((t) => t.id === alone.id)).toBe(false)
    expect(transfers.find((t) => t.id === shared.id)!.items.map((i) => i.product_id)).toEqual([other.id])
    const kept = (await demoApi.listSales()).find((s) => s.id === sale.id)!
    expect(kept.total).toBe(sale.total)
    expect(kept.items[0]).toMatchObject({ product_id: null, product_name: p.name })
    expect((await demoApi.listAuditLogs()).some((a) => a.action === 'PURGE')).toBe(true)
  })
})

describe('Icône de suppression sur la ligne', () => {
  it('produit archivé : « Supprimer définitivement » pour qui a le droit', async () => {
    const { canRemoveProduct, removeLabel } = await import('@/components/common/ProductRemoveDialog')
    const admin = { role: 'super_admin', permissions: ['products.delete'] } as unknown as Profile
    const archived = { id: 'x', is_active: false, deletable: false } as Product
    expect(canRemoveProduct(admin, archived)).toBe(true)
    expect(removeLabel(archived)).toBe('Supprimer définitivement')
    expect(removeLabel({ ...archived, is_active: true })).toBe('Supprimer')
    const cashier = { role: 'cashier', permissions: ['pos'] } as unknown as Profile
    expect(canRemoveProduct(cashier, archived)).toBe(false)
  })
})
