// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { demoApi, reloadDemoData, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import { computeSaleTotals, saleMargin } from '@/data/logic'
import { summarize } from '@/lib/analytics'
import { approvalCovers, DEFAULT_SALES_SETTINGS, effectivePointsUsed, maskPhone, normalizePhone, normalizeReference, pointsFor } from '@/lib/salesSettings'
import type { CreateSaleInput, LoyaltySettings, Product, SalesSettingsInput } from '@/types'

const ADMIN = 'admin@mmcg.tg'
const STORE_ADMIN = 'admin.boutique@mmcg.tg'
const RESP_AGB = 'resp.agbalepedo@mmcg.tg'
const CAISSE_AGB = 'caisse.agbalepedo@mmcg.tg'
const CAISSE_CAC = 'caisse.cacaveli@mmcg.tg'

const LOYALTY: LoyaltySettings = { enabled: true, xof_per_point: 1000, point_value: 10, min_redeem: 100, supervisor_points: 500 }

const product = (price: number, vat = 18): Product =>
  ({ id: 'p1', name: 'Crème', selling_price: price, purchase_price: 1000, vat_rate: vat }) as Product

describe('Clients — fonctions partagées', () => {
  it('téléphone normalisé comme côté serveur', () => {
    expect(normalizePhone('90 11 22 33')).toBe('22890112233')
    expect(normalizePhone('+228 90112233')).toBe('22890112233')
    expect(normalizePhone('0022890112233')).toBe('22890112233')
    expect(normalizePhone('90 11')).toBeNull()
  })

  it('téléphone masqué', () => {
    expect(maskPhone('22890112233')).toBe('90 •• •• 33')
    expect(maskPhone('90 •• •• 33')).toBe('90 •• •• 33')
  })

  it('référence Mobile Money : sans espaces, en majuscules, contrôlée', () => {
    expect(normalizeReference(' mp 2611-ab ')).toBe('MP2611-AB')
    expect(normalizeReference('x!')).toBeNull()
    expect(normalizeReference('abc')).toBeNull()
    expect(normalizeReference('')).toBe('')
  })

  it('points gagnés : partie entière du montant payé', () => {
    expect(pointsFor(15500, LOYALTY)).toBe(15)
    expect(pointsFor(999, LOYALTY)).toBe(0)
    expect(pointsFor(15500, { ...LOYALTY, enabled: false })).toBe(0)
  })

  it('réduction par points : TVA et marge sur le net', () => {
    const map = new Map([['p1', product(10000)]])
    const t = computeSaleTotals([{ product_id: 'p1', quantity: 2 }], map, 2000, 3000)
    expect(t.subtotal).toBe(20000)
    expect(t.discount_amount).toBe(2000)
    expect(t.points_discount).toBe(3000)
    expect(t.total).toBe(15000)
    expect(t.tax_amount).toBe(Math.round((15000 * 18) / 118))
    expect(saleMargin(t.items, 5000)).toBeCloseTo(15000 / 1.18 - 2000)
  })

  it('caisse : les points ne sont plus envoyés si la fidélité est coupée ou le téléphone masqué', () => {
    expect(effectivePointsUsed(600, LOYALTY, 'optional')).toBe(600)
    expect(effectivePointsUsed(600, { ...LOYALTY, enabled: false }, 'optional')).toBe(0)
    expect(effectivePointsUsed(600, LOYALTY, 'hidden')).toBe(0)
  })

  it('caisse : une autorisation ne vaut que pour la remise et les points validés', () => {
    const ok = { discount: 1500, points: 600 }
    expect(approvalCovers(ok, { discount: 1500, points: 600 })).toBe(true)
    expect(approvalCovers(null, { discount: 1500, points: 600 })).toBe(false)
    expect(approvalCovers(ok, { discount: 1500, points: 5000 })).toBe(false)
    expect(approvalCovers({ discount: 1500, points: 0 }, { discount: 1500, points: 5000 })).toBe(false)
    expect(approvalCovers(ok, { discount: 2000, points: 600 })).toBe(false)
  })

  it('réglages par défaut : champs facultatifs, fidélité inactive', () => {
    expect(DEFAULT_SALES_SETTINGS.fields).toEqual({ customer_phone: 'optional', customer_name: 'optional', mobile_money_reference: 'optional' })
    expect(DEFAULT_SALES_SETTINGS.loyalty).toEqual({ ...LOYALTY, enabled: false })
  })
})

/* ------------------------------------------------------------------ Mode démo */

async function as(email: string) {
  return demoApi.signIn(email, DEMO_PASSWORD)
}

async function firstProduct() {
  return (await demoApi.listProducts()).sort((a, b) => a.sku.localeCompare(b.sku))[0]
}

async function storeOf(email: string) {
  const stores = await demoApi.listStores()
  return email === CAISSE_CAC ? stores.find((s) => s.code === 'BTQ-CAC')! : stores.find((s) => s.code === 'BTQ-AGB')!
}

interface SellOpts {
  q?: number
  customer?: CreateSaleInput['customer']
  points_used?: number
  method?: 'cash' | 'mobile_money'
  provider?: string
  reference?: string
  supervisor_id?: string
}

async function sell(email: string, o: SellOpts = {}) {
  await as(email)
  const p = await firstProduct()
  const store = await storeOf(email)
  const settings = await demoApi.getSalesSettings()
  const q = o.q ?? 1
  const total = p.selling_price * q - (o.points_used ?? 0) * settings.loyalty.point_value
  const method = o.method ?? 'cash'
  return demoApi.createSale({
    store_id: store.id, items: [{ product_id: p.id, quantity: q }], discount_amount: 0, supervisor_id: o.supervisor_id ?? null,
    customer: o.customer ?? null, points_used: o.points_used ?? 0,
    payments: total > 0 ? [{ method, provider: method === 'mobile_money' ? o.provider ?? 'mixx' : null, reference: o.reference ?? null, amount: total, amount_received: null, change_given: null }] : [],
  })
}

async function settings(fields: Partial<SalesSettingsInput['fields'] & object> = {}, loyalty: Partial<LoyaltySettings> = {}) {
  await as(ADMIN)
  const s = await demoApi.getSalesSettings()
  return demoApi.saveSalesSettings({
    supervisor_threshold: s.discount.supervisor_threshold, max: s.discount.max, cash: s.methods.cash, card: s.methods.card,
    fields: { ...s.fields, ...fields }, loyalty: { ...s.loyalty, ...loyalty },
  })
}

async function customerByPhone(phone: string) {
  await as(ADMIN)
  return (await demoApi.listCustomers({ q: phone })).find((c) => c.phone === phone)
}

async function setBalance(phone: string, points: number) {
  const c = await customerByPhone(phone)
  await as(ADMIN)
  if (c!.points !== points) await demoApi.adjustCustomerPoints(c!.id, points - c!.points, 'Test')
}

describe('Clients — mode démo', () => {
  beforeEach(() => {
    localStorage.clear()
    resetDemoData()
  })

  it('graine : des clients fictifs avec achats et points, fidélité active pour la démonstration', async () => {
    await as(ADMIN)
    expect((await demoApi.getSalesSettings()).loyalty.enabled).toBe(true)
    const list = await demoApi.listCustomers({})
    expect(list.length).toBeGreaterThanOrEqual(6)
    expect(list.some((c) => c.purchases > 0 && c.points > 0)).toBe(true)
    expect(list.some((c) => c.contact_consent)).toBe(true)
  })

  it('cohérence des réglages', async () => {
    await expect(settings({ customer_name: 'required' })).rejects.toThrow('Le nom du client ne peut être obligatoire que si le téléphone l’est aussi')
    await expect(settings({ customer_phone: 'hidden' })).rejects.toThrow('Le nom du client doit être masqué si le téléphone l’est')
    await expect(settings({ customer_phone: 'hidden', customer_name: 'hidden' }, { enabled: true })).rejects.toThrow('La fidélité demande le téléphone du client')
    const s = await settings({ customer_phone: 'required' }, { enabled: true, supervisor_points: null })
    expect(s.fields.customer_phone).toBe('required')
    expect(s.loyalty.supervisor_points).toBeNull()
  })

  it('champs obligatoires appliqués à la vente', async () => {
    await settings({ customer_phone: 'required', mobile_money_reference: 'required' })
    await expect(sell(CAISSE_AGB)).rejects.toThrow('Téléphone du client obligatoire')
    await expect(sell(CAISSE_AGB, { customer: { phone: '90 11' } })).rejects.toThrow('Numéro de téléphone invalide')
    await expect(sell(CAISSE_AGB, { customer: { phone: '97112233' }, method: 'mobile_money' })).rejects.toThrow('Référence Mobile Money obligatoire')
    const s = await sell(CAISSE_AGB, { customer: { phone: '97112233', name: 'Kossi' } })
    expect(s.customer?.name).toBe('Kossi')
    expect(s.customer?.phone).toBe('97 •• •• 33')
  })

  it('client retrouvé sans écraser son nom ; l’accord ne peut qu’être donné', async () => {
    await sell(CAISSE_AGB, { customer: { phone: '97 11 22 33', name: 'Kossi' } })
    await sell(CAISSE_AGB, { customer: { phone: '+228 97112233', name: 'Autre', contact_consent: false } })
    let c = await customerByPhone('22897112233')
    expect(c?.name).toBe('Kossi')
    expect(c?.contact_consent).toBe(false)
    await sell(CAISSE_AGB, { customer: { phone: '97112233', contact_consent: true } })
    c = await customerByPhone('22897112233')
    expect(c?.contact_consent).toBe(true)
    expect(c?.purchases).toBe(3)
  })

  it('référence enregistrée, doublon refusé chez le même opérateur', async () => {
    const s = await sell(CAISSE_AGB, { method: 'mobile_money', provider: 'mixx', reference: ' mp 2611-ab ' })
    expect(s.payments[0].reference).toBe('MP2611-AB')
    await expect(sell(CAISSE_CAC, { method: 'mobile_money', provider: 'mixx', reference: 'MP2611-ab' })).rejects.toThrow(`Référence déjà utilisée sur le ticket ${s.reference}`)
    await expect(sell(CAISSE_CAC, { method: 'mobile_money', provider: 'moov', reference: 'MP2611-AB' })).resolves.toBeTruthy()
  })

  it('points gagnés et utilisés', async () => {
    await settings({}, LOYALTY)
    const p = await firstProduct()
    const q = Math.ceil(15500 / p.selling_price)
    const first = await sell(CAISSE_AGB, { q, customer: { phone: '97112233' } })
    expect(first.points_earned).toBe(Math.floor((p.selling_price * q) / 1000))
    await setBalance('22897112233', 300)
    await expect(sell(CAISSE_AGB, { q, customer: { phone: '97112233' }, points_used: 50 })).rejects.toThrow('Minimum 100 points pour les utiliser')
    await expect(sell(CAISSE_AGB, { q, customer: { phone: '97112233' }, points_used: 400 })).rejects.toThrow('Solde de points insuffisant')
    const s = await sell(CAISSE_AGB, { q, customer: { phone: '97112233' }, points_used: 200 })
    expect(s.points_discount).toBe(2000)
    expect(s.discount_amount).toBe(0)
    expect(s.total).toBe(p.selling_price * q - 2000)
    const gain = Math.floor(s.total / 1000)
    expect(s.points_earned).toBe(gain)
    expect(s.customer?.points).toBe(300 - 200 + gain)
    await as(ADMIN)
    const detail = await demoApi.getCustomer((await customerByPhone('22897112233'))!.id)
    expect(detail.points_history.slice(0, 2).map((h) => h.reason)).toEqual(['earn', 'redeem'])
  })

  it('au-delà du seuil de points : validation d’un responsable', async () => {
    await settings({}, LOYALTY)
    const p = await firstProduct()
    const q = Math.ceil(10000 / p.selling_price)
    await sell(CAISSE_AGB, { customer: { phone: '97112233' } })
    await setBalance('22897112233', 1000)
    await expect(sell(CAISSE_AGB, { q, customer: { phone: '97112233' }, points_used: 600 })).rejects.toThrow("Plus de 500 points : validation d'un responsable requise")
    const resp = await as(RESP_AGB)
    const s = await sell(CAISSE_AGB, { q, customer: { phone: '97112233' }, points_used: 600, supervisor_id: resp.id })
    expect(s.points_used).toBe(600)
    await as(ADMIN)
    expect((await demoApi.listAuditLogs()).some((a) => a.action === 'POINTS' && a.entity_id === s.id)).toBe(true)
  })

  it('points sans programme actif refusés ; total ramené à 0 sans paiement', async () => {
    await settings({}, { enabled: false })
    await sell(CAISSE_AGB, { customer: { phone: '97112233' } })
    await setBalance('22897112233', 100000)
    await expect(sell(CAISSE_AGB, { customer: { phone: '97112233' }, points_used: 100 })).rejects.toThrow('Programme de fidélité inactif')
    await settings({}, { enabled: true, point_value: 1, min_redeem: 0, supervisor_points: null })
    const p = await firstProduct()
    const s = await sell(CAISSE_AGB, { customer: { phone: '97112233' }, points_used: p.selling_price })
    expect(s.total).toBe(0)
    expect(s.payments).toEqual([])
    await expect(sell(CAISSE_AGB, { customer: { phone: '97112233' }, points_used: p.selling_price + 1 })).rejects.toThrow('La réduction par points dépasse le montant à payer')
  })

  it('périmètre et droits de la page Clients', async () => {
    await sell(CAISSE_CAC, { customer: { phone: '96000000', name: 'Seulement Cacaveli' } })
    await as(RESP_AGB)
    expect((await demoApi.listCustomers({})).some((c) => c.name === 'Seulement Cacaveli')).toBe(false)
    await as(STORE_ADMIN)
    expect((await demoApi.listCustomers({})).some((c) => c.name === 'Seulement Cacaveli')).toBe(true)
    await as(CAISSE_AGB)
    await expect(demoApi.listCustomers({})).rejects.toThrow()
    expect(await demoApi.lookupCustomer('96000000')).toEqual({ found: true, name: 'Seulement Cacaveli', points: expect.any(Number), contact_consent: false, do_not_call: false })
    expect(await demoApi.lookupCustomer('98989898')).toEqual({ found: false })
    await as(RESP_AGB)
    await expect(demoApi.saveCustomer({ phone: '95000000', name: 'X', contact_consent: false })).rejects.toThrow()
  })

  it('modification, doublon, ajustement et effacement', async () => {
    const kossiSale = await sell(CAISSE_AGB, { customer: { phone: '97112233', name: 'Kossi' } })
    await as(STORE_ADMIN)
    const yao = await demoApi.saveCustomer({ phone: '95 00 00 00', name: 'Yao', contact_consent: true })
    await expect(demoApi.saveCustomer({ phone: '97112233', name: 'Z', contact_consent: false })).rejects.toThrow('Ce numéro appartient déjà à un client')
    await expect(demoApi.saveCustomer({ id: yao.id, phone: '97112233', name: 'Yao', contact_consent: true })).rejects.toThrow('Ce numéro appartient déjà à un client')
    await expect(demoApi.adjustCustomerPoints(yao.id, 10, 'Geste')).rejects.toThrow()
    await as(ADMIN)
    await expect(demoApi.adjustCustomerPoints(yao.id, -10, 'Correction')).rejects.toThrow('Le solde de points ne peut pas devenir négatif')
    await expect(demoApi.adjustCustomerPoints(yao.id, 10, '')).rejects.toThrow()
    expect((await demoApi.adjustCustomerPoints(yao.id, 10, 'Geste commercial')).points).toBe(10)
    const kossi = (await customerByPhone('22897112233'))!
    await as(ADMIN)
    await demoApi.eraseCustomer(kossi.id)
    expect((await demoApi.listCustomers({})).some((c) => c.id === kossi.id)).toBe(false)
    expect(await demoApi.lookupCustomer('97112233')).toEqual({ found: false })
    const s = await sell(CAISSE_AGB, { customer: { phone: '97112233' } })
    expect(s.customer?.id).not.toBe(kossi.id)
    expect((await demoApi.listSales()).find((x) => x.id === kossiSale.id)?.customer).toBeNull()
  })

  it('historique : téléphone masqué pour le caissier, en clair pour le responsable', async () => {
    const s = await sell(CAISSE_AGB, { customer: { phone: '97112233', name: 'Kossi' } })
    await as(CAISSE_AGB)
    expect((await demoApi.listSales()).find((x) => x.id === s.id)?.customer?.phone).toBe('97 •• •• 33')
    await as(RESP_AGB)
    expect((await demoApi.listSales()).find((x) => x.id === s.id)?.customer?.phone).toBe('22897112233')
  })

  it('rapports : réduction par points comptée à part', async () => {
    await settings({}, { enabled: true, point_value: 10, min_redeem: 0, supervisor_points: null })
    await sell(CAISSE_AGB, { customer: { phone: '97112233' } })
    await setBalance('22897112233', 100)
    const s = await sell(CAISSE_AGB, { customer: { phone: '97112233' }, points_used: 100 })
    const k = summarize([s])
    expect(k.discounts).toBe(0)
    expect(k.pointsDiscounts).toBe(1000)
    expect(k.margin).toBeCloseTo(saleMargin(s.items, 1000))
  })

  it('migration de la démo 9 → 10 sans perte', () => {
    const raw = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    const salesCount = raw.sales.length
    raw.version = 9
    delete raw.customers
    delete raw.customer_points
    delete raw.sales_settings.fields
    delete raw.sales_settings.loyalty
    localStorage.setItem('mmcg-demo-db', JSON.stringify(raw))
    reloadDemoData()
    return as(ADMIN).then(async () => {
      expect((await demoApi.listSales()).length).toBe(salesCount)
      expect(await demoApi.listCustomers({})).toEqual([])
      const st = await demoApi.getSalesSettings()
      expect(st.fields.customer_phone).toBe('optional')
      expect(st.loyalty.enabled).toBe(false)
    })
  })
})
