// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { format, subDays } from 'date-fns'
import { demoApi, reloadDemoData, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import { computeReturn } from '@/data/logic'
import { isCounted, returnedByProduct, summarizeReturns } from '@/lib/analytics'
import { buildDailySummary } from '@/lib/dailySummary'
import type { CreateReturnInput, Sale, SaleReturn } from '@/types'

/** Retour appliqué tout de suite (utilisateur qui a le droit de valider). */
const applied = async (saleId: string, input: CreateReturnInput) => {
  const r = await demoApi.createReturn(saleId, input)
  if ('request' in r) throw new Error('Demande de retour au lieu d’un retour appliqué')
  return r
}

const ADMIN = 'admin@mmcg.tg'
const RESP_AGB = 'resp.agbalepedo@mmcg.tg'
const CAISSE_AGB = 'caisse.agbalepedo@mmcg.tg'

/** Ticket 2 × 5 000 (TVA 18 %, achat 3 000) + 1 × 3 000 (TVA 0, achat 1 000), remise 1 300 → 11 700. */
const SALE = {
  id: 's1', reference: 'TK-AGB-000001', store_id: 'st', cashier_id: 'u', subtotal: 13000, discount_amount: 1300,
  tax_amount: 0, total: 11700, status: 'completed', created_at: '2026-12-10T10:00:00.000Z', payments: [],
  points_used: 0, points_discount: 0, points_earned: 11,
  items: [
    { product_id: 'a', product_name: 'A', quantity: 2, unit_price: 5000, purchase_price: 3000, vat_rate: 18, line_total: 10000 },
    { product_id: 'b', product_name: 'B', quantity: 1, unit_price: 3000, purchase_price: 1000, vat_rate: 0, line_total: 3000 },
  ],
} as Sale

describe('Retours — calcul partagé', () => {
  it('quantités rendues par produit (colonne « Rendus » des rapports)', () => {
    const it1 = { product_id: 'a', quantity: 1 } as SaleReturn['items'][number]
    const it2 = { product_id: 'a', quantity: 2 } as SaleReturn['items'][number]
    const it3 = { product_id: 'b', quantity: 1 } as SaleReturn['items'][number]
    const m = returnedByProduct([{ items: [it1, it3] }, { items: [it2] }] as SaleReturn[])
    expect(m.get('a')).toBe(3)
    expect(m.get('b')).toBe(1)
    expect(m.get('c')).toBeUndefined()
  })

  it('montant rendu et points calculés en cumul : un ticket rendu en entier rend exactement le total', () => {
    const r1 = computeReturn(SALE, 0, [{ product_id: 'a', quantity: 1 }])
    expect(r1).toMatchObject({ gross: 5000, refund: 4500, shares: [4500], credited: 0, debitTarget: 4 })
    const r2 = computeReturn(SALE, 5000, [{ product_id: 'a', quantity: 1 }, { product_id: 'b', quantity: 1 }])
    expect(r2).toMatchObject({ gross: 8000, refund: 7200, shares: [4500, 2700], debitTarget: 7 })
    expect(r1.refund + r2.refund).toBe(11700)
  })

  it('points utilisés rendus au prorata ; ticket sans montant : tout à 0, sans division par zéro', () => {
    const paidByPoints = { ...SALE, total: 0, points_used: 1170, points_earned: 0 }
    expect(computeReturn(paidByPoints, 0, [{ product_id: 'b', quantity: 1 }])).toMatchObject({ refund: 0, credited: 270, debitTarget: 0 })
    expect(computeReturn({ ...SALE, subtotal: 0 }, 0, [{ product_id: 'a', quantity: 1 }])).toMatchObject({ refund: 0, credited: 0, debitTarget: 0 })
  })

  it('une vente remboursée reste une vente de son jour', () => {
    expect(isCounted(SALE)).toBe(true)
    expect(isCounted({ ...SALE, status: 'refunded' })).toBe(true)
  })

  it('retours du jour : montant rendu, perte au prix d’achat, effet HT sur la marge', () => {
    const ret = {
      refund_amount: 7200,
      items: [
        { product_id: 'a', quantity: 1, unit_price: 5000, purchase_price: 3000, vat_rate: 18, restock: true, refund_share: 4500 },
        { product_id: 'b', quantity: 1, unit_price: 3000, purchase_price: 1000, vat_rate: 0, restock: false, refund_share: 2700 },
      ],
    } as SaleReturn
    const s = summarizeReturns([ret])
    expect(s.count).toBe(1)
    expect(s.refunded).toBe(7200)
    expect(s.losses).toBe(1000)
    expect(s.marginImpact).toBeCloseTo(4500 * 100 / 118 - 3000 + 2700)
  })
})

/* ------------------------------------------------------------------ Mode démo */

async function as(email: string) {
  return demoApi.signIn(email, DEMO_PASSWORD)
}

async function twoProducts() {
  return (await demoApi.listProducts()).sort((a, b) => a.sku.localeCompare(b.sku)).slice(0, 2)
}

async function agb() {
  return (await demoApi.listStores()).find((s) => s.code === 'BTQ-AGB')!
}

/** Vente 2 × produit A + 1 × produit B par le caissier d'Agbalépédo, en espèces. */
async function ticket(customer: { phone: string; name?: string } | null = null) {
  await as(CAISSE_AGB)
  const [a, b] = await twoProducts()
  const store = await agb()
  const total = a.selling_price * 2 + b.selling_price
  return demoApi.createSale({
    store_id: store.id, items: [{ product_id: a.id, quantity: 2 }, { product_id: b.id, quantity: 1 }], discount_amount: 0,
    supervisor_id: null, customer, points_used: 0,
    payments: [{ method: 'cash', provider: null, amount: total, amount_received: null, change_given: null }],
  })
}

async function stockOf(productId: string) {
  const store = await agb()
  return (await demoApi.listInventory()).find((i) => i.store_id === store.id && i.product_id === productId)?.quantity ?? 0
}

async function saleById(id: string) {
  return (await demoApi.listSales()).find((s) => s.id === id)!
}

describe('Retours — mode démo', () => {
  beforeEach(() => {
    localStorage.clear()
    resetDemoData()
  })
  afterEach(() => vi.useRealTimers())

  it('retour partiel puis le reste : montants cumulés, vente remboursée, troisième retour refusé', async () => {
    const sale = await ticket()
    const [a, b] = await twoProducts()
    await as(RESP_AGB)
    const r1 = await applied(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: 'defective' })
    expect(r1.reference).toMatch(/^RT-AGB-\d{6}$/)
    expect(r1.sale_reference).toBe(sale.reference)
    expect(r1.refund_amount).toBe(computeReturn(sale, 0, [{ product_id: a.id, quantity: 1 }]).refund)
    expect((await saleById(sale.id)).status).toBe('completed')
    const r2 = await applied(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }, { product_id: b.id, quantity: 1, restock: true }], reason: 'wrong_product' })
    expect(r1.refund_amount + r2.refund_amount).toBe(sale.total)
    const after = await saleById(sale.id)
    expect(after.status).toBe('refunded')
    expect(after.returned_amount).toBe(sale.total)
    expect(after.items.map((i) => i.returned_quantity)).toEqual([2, 1])
    expect(after.returns?.map((r) => r.reference)).toEqual([r1.reference, r2.reference])
    await expect(demoApi.createReturn(sale.id, { items: [{ product_id: b.id, quantity: 1, restock: true }], reason: 'defective' }))
      .rejects.toThrow('Vente déjà entièrement remboursée')
  })

  it('limites de quantité et motifs : mêmes messages que le serveur', async () => {
    const sale = await ticket()
    const [a] = await twoProducts()
    const other = (await demoApi.listProducts()).sort((x, y) => x.sku.localeCompare(y.sku))[5]
    await as(RESP_AGB)
    await expect(demoApi.createReturn(sale.id, { items: [{ product_id: a.id, quantity: 3, restock: true }], reason: 'defective' }))
      .rejects.toThrow(`Quantité rendue trop élevée pour ${a.name} : 2 au plus`)
    await expect(demoApi.createReturn(sale.id, { items: [{ product_id: a.id, quantity: 0, restock: true }], reason: 'defective' }))
      .rejects.toThrow('Choisissez au moins un produit à rendre')
    await expect(demoApi.createReturn(sale.id, { items: [{ product_id: other.id, quantity: 1, restock: true }], reason: 'defective' }))
      .rejects.toThrow('Produit absent de ce ticket')
    await expect(demoApi.createReturn(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: '' as never }))
      .rejects.toThrow('Motif du retour obligatoire')
    await expect(demoApi.createReturn(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: 'other', reason_note: ' x ' }))
      .rejects.toThrow('Précisez le motif du retour')
  })

  it('remis en vente : le stock remonte ; non revendable : il ne bouge pas', async () => {
    const sale = await ticket()
    const [a, b] = await twoProducts()
    const qa = await stockOf(a.id)
    const qb = await stockOf(b.id)
    await as(RESP_AGB)
    const r = await applied(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }, { product_id: b.id, quantity: 1, restock: false }], reason: 'defective' })
    expect(await stockOf(a.id)).toBe(qa + 1)
    expect(await stockOf(b.id)).toBe(qb)
    const moves = (await demoApi.listMovements()).filter((m) => m.reference === r.reference)
    expect(moves.map((m) => [m.type, m.quantity])).toEqual([['return', 1]])
  })

  it('points : repris sans descendre sous 0, écart noté', async () => {
    const sale = await ticket({ phone: '97112233', name: 'Kossi' })
    expect(sale.points_earned).toBeGreaterThan(2)
    await as(ADMIN)
    const c = (await demoApi.listCustomers({ q: '97112233' }))[0]
    await demoApi.adjustCustomerPoints(c.id, -(c.points - 2), 'Préparation du test')
    await as(RESP_AGB)
    const [a, b] = await twoProducts()
    const r = await applied(sale.id, { items: [{ product_id: a.id, quantity: 2, restock: true }, { product_id: b.id, quantity: 1, restock: true }], reason: 'reaction' })
    expect([r.points_credited, r.points_debited, r.points_not_debited]).toEqual([0, 2, sale.points_earned! - 2])
    await as(ADMIN)
    const detail = await demoApi.getCustomer(c.id)
    expect(detail.points).toBe(0)
    expect(detail.points_history[0]).toMatchObject({ reason: 'return_debit', delta: -2, note: `${r.reference} · ${sale.points_earned! - 2} points non repris, déjà utilisés` })
  })

  it('le chargé de vente ne fait qu’une demande de retour ; la liste des retours se lit par date', async () => {
    const sale = await ticket()
    const [a] = await twoProducts()
    const asked = await demoApi.createReturn(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: 'defective' })
    expect('request' in asked).toBe(true)
    expect((await demoApi.listReturns({ sale_id: sale.id })).length).toBe(0)
    if ('request' in asked) await demoApi.cancelReturnRequest(asked.request.id)
    await as(RESP_AGB)
    const r = await applied(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: 'defective' })
    const today = format(new Date(), 'yyyy-MM-dd')
    expect((await demoApi.listReturns({ from: today, to: today })).map((x) => x.id)).toContain(r.id)
    expect((await demoApi.listReturns({ sale_id: sale.id })).map((x) => x.id)).toEqual([r.id])
  })

  it('bilan : la vente d’hier ne change pas, le retour compte aujourd’hui', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(subDays(new Date(), 1))
    const sale = await ticket()
    vi.useRealTimers()
    const [a, b] = await twoProducts()
    const yesterday = format(subDays(new Date(), 1), 'yyyy-MM-dd')
    const today = format(new Date(), 'yyyy-MM-dd')
    await as(RESP_AGB)
    const input = async () => ({
      stores: await demoApi.listStores(), products: new Map((await demoApi.listProducts()).map((p) => [p.id, p])),
      sales: await demoApi.listSales(), inventory: await demoApi.listInventory(), movements: await demoApi.listMovements(),
      transfers: await demoApi.listTransfers(), reports: await demoApi.listDailyReports(), returns: await demoApi.listReturns({}),
    })
    const before = buildDailySummary({ ...(await input()), date: yesterday }).total
    const r = await applied(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }, { product_id: b.id, quantity: 1, restock: false }], reason: 'defective' })
    const data = await input()
    expect(buildDailySummary({ ...data, date: yesterday }).total).toEqual(before)
    const s = buildDailySummary({ ...data, date: today })
    expect(s.returns.count).toBeGreaterThanOrEqual(1)
    expect(s.returns.refunded).toBeGreaterThanOrEqual(r.refund_amount)
    expect(s.returns.losses).toBeGreaterThanOrEqual(b.purchase_price)
    expect(s.returns.netRevenue).toBe(s.total.revenue - s.returns.refunded)
    expect(s.returns.cashNet).toBe((s.payments.find((p) => p.key === 'cash')?.value ?? 0) - s.returns.refunded)
  })

  it('rapport de caisse envoyé : le retour fait après y est signalé, le montant attendu ne bouge pas', async () => {
    const sale = await ticket()
    const [a] = await twoProducts()
    const store = await agb()
    const today = format(new Date(), 'yyyy-MM-dd')
    await as('pole@mmcg.tg')
    const theo = await demoApi.theoreticalAmount(store.id, today)
    const rep = await demoApi.saveDailyReport({ store_id: store.id, report_date: today, declared_amount: theo, notes: null, expenses: [] })
    await demoApi.submitDailyReport(rep.id)
    await as(RESP_AGB)
    const r = await applied(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: 'defective' })
    await as(ADMIN)
    const after = (await demoApi.listDailyReports()).find((x) => x.id === rep.id)!
    expect(after.theoretical_amount).toBe(theo)
    expect(after.late_returns).toEqual({ amount: r.refund_amount, references: [r.reference] })
    expect(await demoApi.theoreticalAmount(store.id, today)).toBe(theo - r.refund_amount)
  })

  it('graine : un retour partiel de démonstration', async () => {
    await as(ADMIN)
    const returns = await demoApi.listReturns({})
    expect(returns.length).toBeGreaterThanOrEqual(1)
    const sale = (await demoApi.listSales()).find((s) => s.id === returns[0].sale_id)!
    expect(sale.status).toBe('completed')
    expect(sale.returned_amount).toBe(returns[0].refund_amount)
  })

  it('migration de la démo 10 → 11 sans perte, droit ajouté aux responsables', async () => {
    await as(ADMIN)
    const salesCount = (await demoApi.listSales()).length
    const raw = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    raw.version = 10
    delete raw.sale_returns
    for (const role of Object.keys(raw.role_permissions)) raw.role_permissions[role] = raw.role_permissions[role].filter((p: string) => p !== 'returns.create')
    localStorage.setItem('mmcg-demo-db', JSON.stringify(raw))
    reloadDemoData()
    await as(ADMIN)
    expect((await demoApi.listSales()).length).toBe(salesCount)
    expect(await demoApi.listReturns({})).toEqual([])
    const sale = await ticket()
    const [a] = await twoProducts()
    await as(RESP_AGB)
    await expect(demoApi.createReturn(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: 'defective' })).resolves.toBeTruthy()
  })

  it('revue : les mouvements de points portent le numéro du retour, y compris dans la graine', async () => {
    const sale = await ticket({ phone: '97112233', name: 'Kossi' })
    const [a, b] = await twoProducts()
    await as(RESP_AGB)
    const r1 = await applied(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: 'defective' })
    const r2 = await applied(sale.id, { items: [{ product_id: b.id, quantity: 1, restock: true }], reason: 'defective' })
    await as(ADMIN)
    const c = (await demoApi.listCustomers({ q: '97112233' }))[0]
    const notes = (await demoApi.getCustomer(c.id)).points_history.filter((h) => h.reason === 'return_debit').map((h) => h.note)
    expect(notes).toEqual([r2.reference, r1.reference])
    const seeded = (await demoApi.listReturns({})).find((x) => x.reference === 'RT-AGB-000001')!
    const owner = (await demoApi.listCustomers({})).find((x) => x.id === seeded.customer?.id)!
    const hist = (await demoApi.getCustomer(owner.id)).points_history.filter((h) => h.reason.startsWith('return'))
    expect(hist.length).toBeGreaterThan(0)
    hist.forEach((h) => expect(h.note).toMatch(/^RT-AGB-000001/))
  })

  it('revue : un caissier ne liste que les retours de ses propres tickets', async () => {
    const own = await ticket()
    const [a] = await twoProducts()
    const store = await agb()
    await as(ADMIN)
    const other = await demoApi.createSale({
      store_id: store.id, items: [{ product_id: a.id, quantity: 1 }], discount_amount: 0, supervisor_id: null, customer: null, points_used: 0,
      payments: [{ method: 'cash', provider: null, amount: a.selling_price, amount_received: null, change_given: null }],
    })
    await as(RESP_AGB)
    await demoApi.createReturn(own.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: 'defective' })
    await demoApi.createReturn(other.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: 'defective' })
    await as(CAISSE_AGB)
    const mine = await demoApi.listReturns({})
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.every((x) => x.sale_id !== other.id)).toBe(true)
    expect(mine.map((x) => x.sale_id)).toContain(own.id)
    expect(await demoApi.listReturns({ sale_id: other.id })).toEqual([])
  })

  it('revue : la réponse du retour dit si le rapport de caisse du jour est déjà envoyé', async () => {
    const sale = await ticket()
    const [a, b] = await twoProducts()
    const store = await agb()
    const today = format(new Date(), 'yyyy-MM-dd')
    await as(RESP_AGB)
    expect((await applied(sale.id, { items: [{ product_id: a.id, quantity: 1, restock: true }], reason: 'defective' })).report_sent).toBe(false)
    await as('pole@mmcg.tg')
    const rep = await demoApi.saveDailyReport({ store_id: store.id, report_date: today, declared_amount: 0, notes: null, expenses: [] })
    await demoApi.submitDailyReport(rep.id)
    await as(RESP_AGB)
    expect((await applied(sale.id, { items: [{ product_id: b.id, quantity: 1, restock: true }], reason: 'defective' })).report_sent).toBe(true)
  })
})
