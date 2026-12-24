// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { format, subDays } from 'date-fns'
import { demoApi, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import { buildDailySummary, summaryDateFromTitle, summaryHeadline } from '@/lib/dailySummary'

const login = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)

describe('Alertes de stock, arrivages et bilan du jour', () => {
  beforeEach(() => {
    localStorage.clear()
    resetDemoData()
  })

  it("une rupture prévient toute l'équipe de la boutique, Chef de Pôle et caissier compris", async () => {
    const me = await login('stock@mmcg.tg')
    const inv = (await demoApi.listInventory()).find((i) => i.store_id && i.quantity > 0)!
    const agb = (await demoApi.listStores()).find((s) => s.id === inv.store_id)!
    expect(me.role).toBe('stock_manager')
    await demoApi.adjustStock({ store_id: inv.store_id, product_id: inv.product_id, quantity: -inv.quantity, reason: 'inventory', note: '' })

    const latest = async (email: string) => {
      await login(email)
      return (await demoApi.listNotifications()).filter((n) => n.type === 'out_of_stock' && n.message.includes(agb.name))
    }
    const caissier = agb.code === 'BTQ-AGB' ? 'caisse.agbalepedo@mmcg.tg' : 'caisse.cacaveli@mmcg.tg'
    const autreCaissier = agb.code === 'BTQ-AGB' ? 'caisse.cacaveli@mmcg.tg' : 'caisse.agbalepedo@mmcg.tg'
    const fresh = (list: { created_at: string }[]) => list.filter((n) => Date.now() - Date.parse(n.created_at) < 60_000)
    expect(fresh(await latest(caissier)).length).toBe(1)
    expect(fresh(await latest('pole@mmcg.tg')).length).toBe(1)
    expect(fresh(await latest('admin@mmcg.tg')).length).toBe(1)
    expect(fresh(await latest(autreCaissier)).length).toBe(0)
  })

  it('une entrée de stock et une réception de transfert annoncent un arrivage', async () => {
    await login('stock@mmcg.tg')
    const stores = await demoApi.listStores()
    const [agb, cac, mag] = [stores.find((s) => s.code === 'BTQ-AGB')!, stores.find((s) => s.code === 'BTQ-CAC')!, stores.find((s) => s.code === 'MAG')!]
    const p = (await demoApi.listProducts())[5]
    // Les livraisons arrivent au magasin central
    await demoApi.stockEntry({ store_id: mag.id, product_id: p.id, quantity: 24, lot_number: 'LOT-7', expiry_date: null, reference: 'BR-12' })
    const atMag = (await demoApi.listNotifications()).filter((n) => n.type === 'stock_in' && n.store_id === mag.id)
    expect(atMag.some((n) => n.message.startsWith(`24 × ${p.name} reçu(s) à Magasin central`) && n.message.includes('LOT-7'))).toBe(true)
    const inv = (await demoApi.listInventory()).find((i) => i.store_id === agb.id && i.quantity > 3)!
    const t = await demoApi.createTransfer({ source_store_id: agb.id, dest_store_id: cac.id, notes: null, items: [{ product_id: inv.product_id, quantity: 2 }] })
    await demoApi.receiveTransfer(t.id)

    await login('caisse.cacaveli@mmcg.tg')
    const arrivals = (await demoApi.listNotifications()).filter((n) => n.type === 'stock_in' && n.store_id === cac.id)
    expect(arrivals.some((n) => n.message.startsWith(`24 × ${p.name}`))).toBe(false) // la livraison du magasin ne concerne pas la boutique
    expect(arrivals.some((n) => n.title === 'Transfert réceptionné' && n.message.includes(t.reference))).toBe(true)
  })

  it('le bilan de la veille est disponible pour la direction, pas pour les caissiers', async () => {
    const yesterday = format(subDays(new Date(), 1), 'dd/MM/yyyy')
    await login('admin@mmcg.tg')
    const admin = (await demoApi.listNotifications()).filter((n) => n.type === 'daily_summary')
    expect(admin.map((n) => n.title)).toEqual([`Bilan du ${yesterday} — réseau`])
    expect(admin[0].message).toMatch(/^CA .* XOF.*vente\(s\).*article\(s\) vendu\(s\)/)

    await login('admin.boutique@mmcg.tg')
    expect((await demoApi.listNotifications()).filter((n) => n.type === 'daily_summary')).toHaveLength(2)
    await login('caisse.agbalepedo@mmcg.tg')
    expect((await demoApi.listNotifications()).filter((n) => n.type === 'daily_summary')).toHaveLength(0)
  })

  it('calcule le bilan : ventes du jour, ruptures et produits à réapprovisionner', async () => {
    await login('admin@mmcg.tg')
    const date = format(subDays(new Date(), 1), 'yyyy-MM-dd')
    const products = new Map((await demoApi.listProducts()).map((p) => [p.id, p]))
    const sales = await demoApi.listSales({})
    const s = buildDailySummary({
      date,
      stores: await demoApi.listStores(),
      products,
      sales,
      inventory: await demoApi.listInventory(),
      movements: await demoApi.listMovements(1000),
      transfers: await demoApi.listTransfers(),
      reports: await demoApi.listDailyReports(),
    })
    const ofDay = sales.filter((x) => x.status === 'completed' && format(new Date(x.created_at), 'yyyy-MM-dd') === date)
    expect(s.total.count).toBe(ofDay.length)
    expect(s.total.revenue).toBeCloseTo(ofDay.reduce((a, x) => a + x.total, 0))
    expect(s.stores.reduce((a, r) => a + r.count, 0)).toBe(ofDay.length)
    expect(s.stock.out.every((l) => l.quantity <= 0)).toBe(true)
    expect(s.reorder.every((r) => r.coverDays < 7 && r.suggested >= 0)).toBe(true)
    expect(summaryHeadline(s)).toContain(`${s.total.count} vente(s)`)
    expect(summaryDateFromTitle('Bilan du 09/12/2026 — réseau', '2026-12-10T08:00:00Z')).toBe('2026-12-09')
  })
})
