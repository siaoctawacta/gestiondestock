// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { demoApi, resetDemoData } from '@/data/demoApi'
import { DB_VERSION, DEMO_PASSWORD } from '@/data/seed'
import type { Sale } from '@/types'

const login = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)
const CAISSE = 'caisse.agbalepedo@mmcg.tg'
const RESP = 'resp.agbalepedo@mmcg.tg'

/** Vente de 2 unités d'un produit en stock dans la boutique de l'utilisateur. */
async function sell(email: string) {
  const me = await login(email)
  const inv = (await demoApi.listInventory()).find((i) => i.store_id === me.store_id && i.quantity >= 5)!
  const p = (await demoApi.listProducts()).find((x) => x.id === inv.product_id)!
  const sale = await demoApi.createSale({
    store_id: me.store_id!, items: [{ product_id: p.id, quantity: 2 }], discount_amount: 0,
    payments: [{ method: 'cash', provider: null, amount: p.selling_price * 2, amount_received: null, change_given: null }],
  })
  return { sale, product: p, store_id: me.store_id! }
}
const stockOf = async (storeId: string, productId: string) =>
  (await demoApi.listInventory()).find((i) => i.store_id === storeId && i.product_id === productId)?.quantity ?? 0

describe('Chargé(e) de vente : ventes et retours validés par le responsable', () => {
  beforeEach(() => {
    localStorage.clear()
    resetDemoData()
  })

  it('version des données de démo', () => {
    expect(DB_VERSION).toBeGreaterThanOrEqual(17)
  })

  it('la vente du chargé de vente est à valider et le responsable est prévenu', async () => {
    const { sale } = await sell(CAISSE)
    expect(sale.review_status).toBe('pending')
    await login(RESP)
    const n = (await demoApi.listNotifications()).find((x) => x.type === 'sale_pending' && x.message.includes(sale.reference))
    expect(n).toBeTruthy()
    const { sale: own } = await sell(RESP)
    expect(own.review_status ?? null).toBeNull()
  })

  it('le responsable valide, signale ; le chargé de vente ne peut pas', async () => {
    const a = (await sell(CAISSE)).sale
    const b = (await sell(CAISSE)).sale
    await expect(demoApi.validateSales([a.id])).rejects.toThrow()
    await login(RESP)
    const before = (await demoApi.salesReviewCount()).pending
    expect(before).toBeGreaterThanOrEqual(2)
    expect(await demoApi.validateSales([a.id, a.id])).toEqual({ validated: 1, skipped: 0 })
    expect(await demoApi.validateSales([a.id])).toEqual({ validated: 0, skipped: 1 })
    await expect(demoApi.flagSale(b.id, 'ok')).rejects.toThrow('Précisez le problème (3 caractères au moins).')
    const flagged = await demoApi.flagSale(b.id, 'Montant douteux')
    expect(flagged.review_status).toBe('flagged')
    expect(flagged.review_note).toBe('Montant douteux')
    await expect(demoApi.flagSale(b.id, 'Encore')).rejects.toThrow("Cette vente n'est plus à valider.")
    expect((await demoApi.salesReviewCount()).pending).toBe(before - 2)
    const pending = await demoApi.listSales({ review: 'pending' })
    expect(pending.every((s: Sale) => s.review_status === 'pending')).toBe(true)
  })

  it('la demande de retour ne bouge rien avant validation', async () => {
    const { sale, product, store_id } = await sell(CAISSE)
    const before = await stockOf(store_id, product.id)
    const res = await demoApi.createReturn(sale.id, { items: [{ product_id: product.id, quantity: 1, restock: true }], reason: 'defective' })
    expect('request' in res).toBe(true)
    const req = 'request' in res ? res.request : null
    expect(req!.status).toBe('pending')
    expect(req!.items[0].product_name).toBe(product.name)
    expect(await stockOf(store_id, product.id)).toBe(before)
    expect((await demoApi.listReturns({ sale_id: sale.id })).length).toBe(0)
    await expect(demoApi.createReturn(sale.id, { items: [{ product_id: product.id, quantity: 1, restock: true }], reason: 'defective' }))
      .rejects.toThrow('Une demande de retour est déjà en attente pour ce ticket.')

    await login(RESP)
    expect((await demoApi.listSales()).find((s) => s.id === sale.id)!.return_request_pending).toBe(true)
    const list = await demoApi.listReturnRequests('pending')
    expect(list.map((r) => r.id)).toContain(req!.id)
    const ret = await demoApi.approveReturnRequest(req!.id)
    expect(ret.refund_amount).toBe(product.selling_price)
    expect(await stockOf(store_id, product.id)).toBe(before + 1)
    await expect(demoApi.approveReturnRequest(req!.id)).rejects.toThrow("Cette demande n'est plus en attente.")
    await login(CAISSE)
    expect((await demoApi.listNotifications()).some((n) => n.type === 'return_decided')).toBe(true)
  })

  it('refus et annulation', async () => {
    const { sale, product } = await sell(CAISSE)
    const input = { items: [{ product_id: product.id, quantity: 1, restock: true }], reason: 'defective' as const }
    const r1 = await demoApi.createReturn(sale.id, input)
    const id1 = 'request' in r1 ? r1.request.id : ''
    await login(RESP)
    await expect(demoApi.rejectReturnRequest(id1, 'no')).rejects.toThrow('Précisez le motif du refus (3 caractères au moins).')
    expect((await demoApi.rejectReturnRequest(id1, 'Produit ouvert')).status).toBe('rejected')
    await login(CAISSE)
    const r2 = await demoApi.createReturn(sale.id, input)
    const id2 = 'request' in r2 ? r2.request.id : ''
    expect((await demoApi.cancelReturnRequest(id2)).status).toBe('cancelled')
  })

  it("le chargé de vente retrouve le ticket d'un(e) collègue sans le voir dans son historique", async () => {
    const { sale, product } = await sell(RESP)
    await login(CAISSE)
    expect((await demoApi.lookupSale(sale.reference.toLowerCase())).id).toBe(sale.id)
    expect((await demoApi.listSales()).some((s) => s.id === sale.id)).toBe(false)
    await expect(demoApi.lookupSale('TK-XXX-999999')).rejects.toThrow('Ticket introuvable')
    const res = await demoApi.createReturn(sale.id, { items: [{ product_id: product.id, quantity: 1, restock: true }], reason: 'defective' })
    expect('request' in res).toBe(true)
    await login('caisse.cacaveli@mmcg.tg')
    await expect(demoApi.lookupSale(sale.reference)).rejects.toThrow()
  })

  it('la démo contient des ventes à valider et une demande de retour', async () => {
    await login(RESP)
    expect((await demoApi.salesReviewCount()).pending).toBeGreaterThanOrEqual(2)
    expect((await demoApi.listReturnRequests('pending')).length).toBeGreaterThanOrEqual(1)
  })
})
