// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { demoApi, reloadDemoData, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import { allowedModes, DEFAULT_SALES_SETTINGS, providerCode, providerLabel } from '@/lib/salesSettings'
import type { PaymentMethod } from '@/types'

const ADMIN = 'admin@mmcg.tg'
const CAISSE_AGB = 'caisse.agbalepedo@mmcg.tg'
const CAISSE_CAC = 'caisse.cacaveli@mmcg.tg'

async function sell(email: string, method: PaymentMethod, provider: string | null = null, pct = 0, supervisor: string | null = null) {
  const me = await demoApi.signIn(email, DEMO_PASSWORD)
  const p = (await demoApi.listProducts())[0]
  const discount = Math.floor((p.selling_price * pct) / 100)
  return demoApi.createSale({
    store_id: me.store_id ?? (await demoApi.listStores())[0].id, items: [{ product_id: p.id, quantity: 1 }], discount_amount: discount, supervisor_id: supervisor,
    payments: [{ method, provider, amount: p.selling_price - discount, amount_received: null, change_given: null }],
  })
}

describe('Paramètres de la caisse — fonctions partagées', () => {
  it('code d’opérateur tiré du nom', () => {
    expect(providerCode('T-Money')).toBe('t_money')
    expect(providerCode('  Flooz Togo ')).toBe('flooz_togo')
    expect(providerCode('Mobile Épargne')).toBe('mobile_epargne')
  })

  it('libellé lisible, même pour un code inconnu ou archivé', () => {
    expect(providerLabel('mixx', DEFAULT_SALES_SETTINGS)).toBe('Mixx by Yas')
    expect(providerLabel('wave', DEFAULT_SALES_SETTINGS)).toBe('Wave')
    expect(providerLabel('wave', undefined)).toBe('Wave')
    expect(providerLabel('zz_inconnu', DEFAULT_SALES_SETTINGS)).toBe('zz_inconnu')
  })

  it('modes permis dans une boutique', () => {
    const s = { ...DEFAULT_SALES_SETTINGS, methods: { cash: true, card: false }, exclusions: { b1: ['moov'] } }
    expect(allowedModes(s, 'b1')).toEqual(['cash', 'mixx'])
    expect(allowedModes(s, 'b2')).toEqual(['cash', 'mixx', 'moov'])
  })
})

describe('Paramètres de la caisse — mode démo', () => {
  beforeEach(() => {
    localStorage.clear()
    resetDemoData()
  })

  it('valeurs par défaut lisibles par tous', async () => {
    await demoApi.signIn(CAISSE_AGB, DEMO_PASSWORD)
    const s = await demoApi.getSalesSettings()
    expect(s.discount).toEqual({ supervisor_threshold: 15, max: 100 })
    expect(s.methods).toEqual({ cash: true, card: true })
    expect(s.providers.filter((p) => p.is_active).map((p) => p.code)).toEqual(['mixx', 'moov'])
  })

  it('le caissier ne peut rien modifier', async () => {
    await demoApi.signIn(CAISSE_AGB, DEMO_PASSWORD)
    await expect(demoApi.saveSalesSettings({ supervisor_threshold: 10, max: 50, cash: true, card: true })).rejects.toThrow()
    await expect(demoApi.addPaymentProvider({ name: 'Flooz', color: '#22c55e' })).rejects.toThrow()
  })

  it('seuil et plafond appliqués, Super Admin compris', async () => {
    await demoApi.signIn(ADMIN, DEMO_PASSWORD)
    await expect(demoApi.saveSalesSettings({ supervisor_threshold: 40, max: 30, cash: true, card: true })).rejects.toThrow()
    await demoApi.saveSalesSettings({ supervisor_threshold: 10, max: 30, cash: true, card: true })
    await expect(sell(CAISSE_AGB, 'cash', null, 12)).rejects.toThrow('Remise supérieure à 10 % : validation superviseur requise.')
    await expect(sell(ADMIN, 'cash', null, 35)).rejects.toThrow('Remise maximale autorisée : 30 %')
    await expect(sell(ADMIN, 'cash', null, 30)).resolves.toBeTruthy()
  })

  it('Carte retirée à une boutique seulement', async () => {
    await demoApi.signIn(ADMIN, DEMO_PASSWORD)
    const agb = (await demoApi.listStores()).find((s) => s.code === 'BTQ-AGB')!
    await demoApi.saveStoreExclusions(agb.id, ['card'])
    await expect(sell(CAISSE_AGB, 'card')).rejects.toThrow('Mode de paiement non proposé dans cette boutique')
    await expect(sell(CAISSE_CAC, 'card')).resolves.toBeTruthy()
  })

  it('opérateur ajouté, renommé, archivé ; archivé proposé à la réactivation', async () => {
    await demoApi.signIn(ADMIN, DEMO_PASSWORD)
    const added = await demoApi.addPaymentProvider({ name: 'T-Money', color: '#22c55e' })
    expect(added).toMatchObject({ code: 't_money', is_active: true })
    await expect(demoApi.addPaymentProvider({ name: 'Card', color: '#22c55e' })).rejects.toThrow()
    await expect(demoApi.addPaymentProvider({ name: 'Wave', color: '#22c55e' })).rejects.toThrow('archivé')
    await expect(sell(CAISSE_AGB, 'mobile_money', 't_money')).resolves.toBeTruthy()
    await demoApi.signIn(ADMIN, DEMO_PASSWORD)
    await demoApi.updatePaymentProvider('t_money', { name: 'Togocom Money', is_active: false })
    await expect(sell(CAISSE_AGB, 'mobile_money', 't_money')).rejects.toThrow('Opérateur Mobile Money inconnu ou archivé')
    await demoApi.signIn(ADMIN, DEMO_PASSWORD)
    const s = await demoApi.getSalesSettings()
    expect(providerLabel('t_money', s)).toBe('Togocom Money')
  })

  it('une boutique ne reste jamais sans mode de paiement', async () => {
    await demoApi.signIn(ADMIN, DEMO_PASSWORD)
    const agb = (await demoApi.listStores()).find((s) => s.code === 'BTQ-AGB')!
    await demoApi.saveStoreExclusions(agb.id, ['mixx', 'moov', 'card'])
    await expect(demoApi.saveSalesSettings({ supervisor_threshold: 15, max: 100, cash: false, card: true }))
      .rejects.toThrow(`La boutique ${agb.name} n'aurait plus aucun mode de paiement`)
    await expect(demoApi.saveStoreExclusions(agb.id, ['cash', 'card', 'mixx', 'moov'])).rejects.toThrow('plus aucun mode')
    expect((await demoApi.getSalesSettings()).exclusions[agb.id]).toEqual(['mixx', 'moov', 'card'])
  })

  it('une boutique fermée compte aussi : elle doit pouvoir rouvrir avec un mode de paiement', async () => {
    await demoApi.signIn(ADMIN, DEMO_PASSWORD)
    const cac = (await demoApi.listStores()).find((s) => s.code === 'BTQ-CAC')!
    await demoApi.saveStoreExclusions(cac.id, ['card', 'mixx', 'moov'])
    await demoApi.saveStore({ id: cac.id, is_active: false })
    await expect(demoApi.saveSalesSettings({ supervisor_threshold: 15, max: 100, cash: false, card: true }))
      .rejects.toThrow(`La boutique ${cac.name} n'aurait plus aucun mode de paiement`)
  })

  it('les anciennes données de démo (version 8) gardent leurs ventes', async () => {
    await sell(CAISSE_AGB, 'cash')
    const raw = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    const sales = raw.sales.length
    delete raw.sales_settings
    raw.version = 8
    localStorage.setItem('mmcg-demo-db', JSON.stringify(raw))
    reloadDemoData()
    await demoApi.signIn(ADMIN, DEMO_PASSWORD)
    expect((await demoApi.listSales()).length).toBe(sales)
    expect((await demoApi.getSalesSettings()).discount.max).toBe(100)
  })
})

describe('Paramètres de la caisse — caisse ouverte toute la journée', () => {
  it('relit les réglages toutes les 5 minutes et au retour sur l’onglet', async () => {
    const { salesSettingsQuery } = await import('@/hooks/queries')
    expect(salesSettingsQuery.refetchInterval).toBe(5 * 60_000)
    expect(salesSettingsQuery.refetchOnWindowFocus).toBe(true)
    expect(salesSettingsQuery.queryKey).toEqual(['sales_settings'])
  })
})
