// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addDays, format, subDays } from 'date-fns'
import { demoApi, reloadDemoData, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import { classifyToCall } from '@/lib/customerInsights'
import { can } from '@/lib/permissions'
import type { CustomerContact } from '@/types'

const ADMIN = 'admin@mmcg.tg'
const RESP_AGB = 'resp.agbalepedo@mmcg.tg'
const RESP_CAC = 'resp.cacaveli@mmcg.tg'
const CAISSE_AGB = 'caisse.agbalepedo@mmcg.tg'
const CAISSE_CAC = 'caisse.cacaveli@mmcg.tg'
const POLE = 'pole@mmcg.tg'

/* ------------------------------------------------------------------ Règle partagée */

const NOW = new Date('2026-12-10T12:00:00')
const ago = (d: number) => subDays(NOW, d).toISOString()
const base = { purchases: 3, last_purchase_at: ago(90), contact_consent: true, do_not_call_at: null, erased: false, last_contact: null }
const call = (result: CustomerContact['result'], daysAgo: number, on: string | null = null) =>
  ({ result, created_at: ago(daysAgo), call_back_on: on })

describe('Relance — règle partagée', () => {
  it('à rappeler : 2 achats au moins, dernier achat au-delà du délai (limite 60 / 61 jours)', () => {
    expect(classifyToCall(base, 60, NOW)).toEqual({ state: 'callable', group: 3 })
    expect(classifyToCall({ ...base, last_purchase_at: ago(60) }, 60, NOW).state).toBe('active')
    expect(classifyToCall({ ...base, last_purchase_at: ago(61) }, 60, NOW).state).toBe('callable')
    expect(classifyToCall({ ...base, last_purchase_at: ago(20) }, 15, NOW).state).toBe('callable')
  })

  it('un seul achat, aucun achat ou client effacé : hors liste', () => {
    expect(classifyToCall({ ...base, purchases: 1 }, 60, NOW).state).toBe('ineligible')
    expect(classifyToCall({ ...base, purchases: 0, last_purchase_at: null }, 60, NOW).state).toBe('ineligible')
    expect(classifyToCall({ ...base, erased: true }, 60, NOW).state).toBe('ineligible')
  })

  it('sans accord ou refus d’être appelé : perdu', () => {
    expect(classifyToCall({ ...base, contact_consent: false }, 60, NOW)).toEqual({ state: 'lost' })
    expect(classifyToCall({ ...base, do_not_call_at: ago(3) }, 60, NOW)).toEqual({ state: 'lost' })
  })

  it('joint : en pause 30 jours, puis de retour dans le groupe 3', () => {
    expect(classifyToCall({ ...base, last_contact: call('reached', 29) }, 60, NOW)).toEqual({ state: 'paused' })
    expect(classifyToCall({ ...base, last_contact: call('reached', 31) }, 60, NOW)).toEqual({ state: 'callable', group: 3 })
  })

  it('à rappeler : en pause jusqu’à la date, groupe 1 le jour venu ou sans date', () => {
    const tomorrow = format(addDays(NOW, 1), 'yyyy-MM-dd')
    const today = format(NOW, 'yyyy-MM-dd')
    expect(classifyToCall({ ...base, last_contact: call('call_back', 2, tomorrow) }, 60, NOW)).toEqual({ state: 'paused' })
    expect(classifyToCall({ ...base, last_contact: call('call_back', 2, today) }, 60, NOW)).toEqual({ state: 'callable', group: 1 })
    expect(classifyToCall({ ...base, last_contact: call('call_back', 2) }, 60, NOW)).toEqual({ state: 'callable', group: 1 })
  })

  it('pas de réponse : groupe 2 ; un appel antérieur au dernier achat ne compte plus', () => {
    expect(classifyToCall({ ...base, last_contact: call('no_answer', 5) }, 60, NOW)).toEqual({ state: 'callable', group: 2 })
    expect(classifyToCall({ ...base, last_contact: call('reached', 95) }, 60, NOW)).toEqual({ state: 'callable', group: 3 })
    expect(classifyToCall({ ...base, last_contact: call('call_back', 95, format(addDays(NOW, 3), 'yyyy-MM-dd')) }, 60, NOW))
      .toEqual({ state: 'callable', group: 3 })
  })
})

/* ------------------------------------------------------------------ Mode démo */

async function as(email: string) {
  return demoApi.signIn(email, DEMO_PASSWORD)
}

async function store(code: 'BTQ-AGB' | 'BTQ-CAC') {
  return (await demoApi.listStores()).find((s) => s.code === code)!
}

/** Vente d'un article par le caissier de la boutique, il y a `days` jours. */
async function buy(phone: string, name: string, days: number, code: 'BTQ-AGB' | 'BTQ-CAC' = 'BTQ-AGB', consent = true) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(subDays(new Date(), days))
  try {
    await as(code === 'BTQ-AGB' ? CAISSE_AGB : CAISSE_CAC)
    const st = await store(code)
    const inv = (await demoApi.listInventory()).filter((i) => i.store_id === st.id && i.quantity > 5)
    const p = (await demoApi.listProducts()).find((x) => inv.some((i) => i.product_id === x.id))!
    return await demoApi.createSale({
      store_id: st.id, items: [{ product_id: p.id, quantity: 1 }], discount_amount: 0, supervisor_id: null, points_used: 0,
      customer: { phone, name, contact_consent: consent },
      payments: [{ method: 'cash', provider: null, amount: p.selling_price, amount_received: null, change_given: null }],
    })
  } finally {
    vi.useRealTimers()
  }
}

async function toCall(email: string, storeCode?: 'BTQ-AGB' | 'BTQ-CAC') {
  await as(email)
  const f = storeCode ? { store_id: (await store(storeCode)).id } : {}
  return demoApi.listCustomersToCall(f)
}

const names = (list: { name: string | null }[]) => list.map((c) => c.name)

describe('Relance — mode démo', { timeout: 20000 }, () => {
  beforeEach(() => {
    localStorage.clear()
    resetDemoData()
  })
  afterEach(() => vi.useRealTimers())

  it('meilleurs clients : montant net des retours, rang et panier', async () => {
    const first = await buy('90000001', 'Rangun', 40)
    const sale = await buy('90000001', 'Rangun', 10)
    await buy('90000002', 'Rangdeux', 5)
    await buy('90000002', 'Rangdeux', 4)
    await as(RESP_AGB)
    await demoApi.createReturn(sale.id, { items: [{ product_id: sale.items[0].product_id!, quantity: 1, restock: true }], reason: 'defective' })
    const top = await demoApi.listTopCustomers({ period: '3m' })
    const one = top.find((c) => c.name === 'Rangun')!
    expect(one.period_purchases).toBe(2)
    expect(one.period_amount).toBe(first.total)
    expect(one.basket).toBe(Math.round(first.total / 2))
    expect(top.map((c) => c.rank)).toEqual(top.map((_, i) => i + 1))
    const amounts = top.map((c) => c.period_amount)
    expect([...amounts].sort((a, b) => b - a)).toEqual(amounts)
  })

  it('liste du responsable : clients rattachés à sa boutique ; client passé à Cacaveli', async () => {
    await buy('90000011', 'Partant', 100)
    await buy('90000011', 'Partant', 90)
    expect(names((await toCall(RESP_AGB)).customers)).toContain('Partant')
    await buy('90000011', 'Partant', 80, 'BTQ-CAC')
    expect(names((await toCall(RESP_AGB)).customers)).not.toContain('Partant')
    const cac = (await toCall(RESP_CAC)).customers.find((c) => c.name === 'Partant')!
    expect(cac.store_id).toBe((await store('BTQ-CAC')).id)
    expect(cac.purchases).toBe(3)
    expect(cac.days_since).toBe(80)
  })

  it('appel « joint » : le client sort de la liste ; un achat après l’appel l’en sort aussi', async () => {
    await buy('90000021', 'Joignable', 100)
    await buy('90000021', 'Joignable', 90)
    let row = (await toCall(RESP_AGB)).customers.find((c) => c.name === 'Joignable')!
    expect(row.group).toBe(3)
    const k = await demoApi.addCustomerContact(row.id, { result: 'reached', note: '  promet   de passer ', call_back_on: null })
    expect(k).toMatchObject({ result: 'reached', note: 'promet de passer', user_name: 'Akouvi Amegah' })
    expect(names((await toCall(RESP_AGB)).customers)).not.toContain('Joignable')
    const detail = await demoApi.getCustomer(row.id)
    expect(detail.contacts.map((x) => x.result)).toEqual(['reached'])

    await buy('90000022', 'Revenant', 100)
    await buy('90000022', 'Revenant', 90)
    row = (await toCall(RESP_AGB)).customers.find((c) => c.name === 'Revenant')!
    await demoApi.addCustomerContact(row.id, { result: 'no_answer', note: null, call_back_on: null })
    expect((await toCall(RESP_AGB)).customers.find((c) => c.name === 'Revenant')!.group).toBe(2)
    await buy('90000022', 'Revenant', 0)
    expect(names((await toCall(RESP_AGB)).customers)).not.toContain('Revenant')
  })

  it('résultat et date de rappel contrôlés comme sur le serveur', async () => {
    await buy('90000031', 'Rappel', 100)
    await buy('90000031', 'Rappel', 90)
    const row = (await toCall(RESP_AGB)).customers.find((c) => c.name === 'Rappel')!
    const tomorrow = format(addDays(new Date(), 1), 'yyyy-MM-dd')
    await expect(demoApi.addCustomerContact(row.id, { result: '' as never, note: null, call_back_on: null })).rejects.toThrow('Résultat de l’appel obligatoire')
    await expect(demoApi.addCustomerContact(row.id, { result: 'call_back', note: null, call_back_on: format(new Date(), 'yyyy-MM-dd') })).rejects.toThrow('Date de rappel invalide')
    await expect(demoApi.addCustomerContact(row.id, { result: 'reached', note: null, call_back_on: tomorrow })).rejects.toThrow('Date de rappel invalide')
    await demoApi.addCustomerContact(row.id, { result: 'call_back', note: null, call_back_on: tomorrow })
    expect(names((await toCall(RESP_AGB)).customers)).not.toContain('Rappel')
  })

  it('refus d’être appelé : accord retiré, la caisse ne peut plus le redonner ; levée par l’admin seulement', async () => {
    await buy('90000041', 'Refusant', 100)
    await buy('90000041', 'Refusant', 90)
    const row = (await toCall(RESP_AGB)).customers.find((c) => c.name === 'Refusant')!
    await demoApi.addCustomerContact(row.id, { result: 'do_not_call', note: null, call_back_on: null })
    let list = await toCall(RESP_AGB)
    expect(names(list.customers)).not.toContain('Refusant')
    expect(list.stats.lost_without_consent).toBeGreaterThanOrEqual(1)

    await buy('90000041', 'Refusant', 0, 'BTQ-AGB', true)
    await as(ADMIN)
    let c = await demoApi.getCustomer(row.id)
    expect(c.contact_consent).toBe(false)
    expect(c.do_not_call_at).not.toBeNull()
    expect(c.do_not_call_by_name).toBe('Akouvi Amegah')
    await as(CAISSE_AGB)
    expect(await demoApi.lookupCustomer('90000041')).toMatchObject({ found: true, contact_consent: false, do_not_call: true })
    await as(ADMIN)
    await expect(demoApi.saveCustomer({ id: row.id, phone: '90000041', name: 'Refusant', contact_consent: true })).rejects.toThrow('Ce client a demandé à ne plus être appelé')

    await as(RESP_AGB)
    await expect(demoApi.allowCustomerContact(row.id)).rejects.toThrow('Action non autorisée')
    await as(ADMIN)
    const lifted = await demoApi.allowCustomerContact(row.id)
    expect(lifted).toMatchObject({ contact_consent: true, do_not_call_at: null })
    c = await demoApi.getCustomer(row.id)
    expect(c.do_not_call_by_name).toBeNull()
    list = await toCall(ADMIN)
    expect(list.customers.some((x) => x.id === row.id)).toBe(false) // a racheté aujourd’hui
  })

  it('chiffres : appels des 30 derniers jours et clients revenus acheter', async () => {
    const before = (await toCall(RESP_AGB)).stats
    await buy('90000051', 'Fidele', 100)
    await buy('90000051', 'Fidele', 90)
    const row = (await toCall(RESP_AGB)).customers.find((c) => c.name === 'Fidele')!
    await demoApi.addCustomerContact(row.id, { result: 'reached', note: null, call_back_on: null })
    const back = await buy('90000051', 'Fidele', 0)
    const after = (await toCall(RESP_AGB)).stats
    expect(after.calls).toBe(before.calls + 1)
    expect(after.reached).toBe(before.reached + 1)
    expect(after.returned).toBe(before.returned + 1)
    expect(after.returned_amount).toBe(before.returned_amount + back.total)
  })

  it('caissier et chef de pôle n’appellent pas ; responsable hors de sa boutique refusé', async () => {
    await buy('90000061', 'Lointain', 100, 'BTQ-CAC')
    await buy('90000061', 'Lointain', 90, 'BTQ-CAC')
    const row = (await toCall(ADMIN)).customers.find((c) => c.name === 'Lointain')!
    for (const who of [CAISSE_AGB, POLE]) {
      await as(who)
      await expect(demoApi.addCustomerContact(row.id, { result: 'reached', note: null, call_back_on: null })).rejects.toThrow('Action non autorisée')
    }
    const pole = await as(POLE)
    expect(can(pole, 'customers.contact')).toBe(false)
    await as(RESP_AGB)
    await expect(demoApi.addCustomerContact(row.id, { result: 'reached', note: null, call_back_on: null })).rejects.toThrow('Ce client n’est pas rattaché à vos boutiques')
    await as(RESP_AGB)
    await expect(demoApi.listCustomersToCall({ store_id: (await store('BTQ-CAC')).id })).rejects.toThrow('hors de votre périmètre')
  })

  it('revue : la fiche ne montre que les appels des boutiques du périmètre', async () => {
    await buy('90000071', 'Voyageur', 100)
    await buy('90000071', 'Voyageur', 90, 'BTQ-CAC')
    const row = (await toCall(RESP_CAC)).customers.find((c) => c.name === 'Voyageur')!
    await demoApi.addCustomerContact(row.id, { result: 'no_answer', note: 'note privée', call_back_on: null })
    await as(RESP_AGB)
    expect((await demoApi.getCustomer(row.id)).contacts).toEqual([])
    await as(ADMIN)
    expect((await demoApi.getCustomer(row.id)).contacts).toHaveLength(1)
  })

  it('délai avant relance réglable de 15 à 365 jours', async () => {
    await as(ADMIN)
    const s = await demoApi.getSalesSettings()
    expect(s.relance.inactive_days).toBe(60)
    const input = { supervisor_threshold: s.discount.supervisor_threshold, max: s.discount.max, cash: true, card: true }
    await expect(demoApi.saveSalesSettings({ ...input, relance: { inactive_days: 10 } })).rejects.toThrow('Délai avant relance : entre 15 et 365 jours')
    expect((await demoApi.saveSalesSettings({ ...input, relance: { inactive_days: 30 } })).relance.inactive_days).toBe(30)
  })

  it('graine : au moins 3 clients à rappeler à Agbalépédo et un appel noté', async () => {
    const list = await toCall(RESP_AGB)
    expect(list.customers.length).toBeGreaterThanOrEqual(3)
    expect(list.customers.some((c) => c.last_contact)).toBe(true)
    expect(list.stats.calls).toBeGreaterThanOrEqual(1)
    expect(list.stats.lost_without_consent).toBeGreaterThanOrEqual(1)
  })

  it('migration de la démo 11 → 12 sans perte, droit d’appeler ajouté aux responsables', async () => {
    await as(ADMIN)
    const salesCount = (await demoApi.listSales()).length
    const raw = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    raw.version = 11
    delete raw.customer_contacts
    delete raw.sales_settings.relance
    for (const c of raw.customers) delete c.do_not_call_at
    for (const role of Object.keys(raw.role_permissions)) raw.role_permissions[role] = raw.role_permissions[role].filter((p: string) => p !== 'customers.contact')
    localStorage.setItem('mmcg-demo-db', JSON.stringify(raw))
    reloadDemoData()
    await as(ADMIN)
    expect((await demoApi.listSales()).length).toBe(salesCount)
    expect((await demoApi.getSalesSettings()).relance.inactive_days).toBe(60)
    const list = await toCall(RESP_AGB)
    expect(list.stats.calls).toBe(0)
    const row = list.customers[0]
    await expect(demoApi.addCustomerContact(row.id, { result: 'no_answer', note: null, call_back_on: null })).resolves.toBeTruthy()
  })
})
