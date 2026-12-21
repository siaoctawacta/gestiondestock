// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { demoApi, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'

describe('WhatsApp en mode démo', () => {
  beforeEach(() => {
    localStorage.clear()
    resetDemoData()
  })

  it('la case « Recevoir sur WhatsApp » est enregistrée sur la fiche', async () => {
    await demoApi.signIn('admin@mmcg.tg', DEMO_PASSWORD)
    const target = (await demoApi.listUsers()).find((u) => u.email === 'caisse.agbalepedo@mmcg.tg')!
    const saved = await demoApi.saveUser({ ...target, whatsapp_notifications: true })
    expect(saved.whatsapp_notifications).toBe(true)
    const again = (await demoApi.listUsers()).find((u) => u.id === target.id)!
    expect(again.whatsapp_notifications).toBe(true)
  })

  it('WhatsApp n’est pas configuré en démo et le test est refusé', async () => {
    await demoApi.signIn('admin@mmcg.tg', DEMO_PASSWORD)
    await expect(demoApi.getWhatsAppStatus()).resolves.toEqual({ enabled: false })
    await expect(demoApi.sendWhatsAppTest()).rejects.toThrow('Non disponible en mode démo')
  })

  it('réservé au Super Admin', async () => {
    await demoApi.signIn('caisse.agbalepedo@mmcg.tg', DEMO_PASSWORD)
    await expect(demoApi.getWhatsAppStatus()).rejects.toThrow()
  })
})

describe('Mobile Money (Togo) en mode démo', () => {
  beforeEach(() => {
    localStorage.clear()
    resetDemoData()
  })

  it('accepte Mixx by Yas et Moov Money, refuse les anciens opérateurs', async () => {
    const me = await demoApi.signIn('caisse.agbalepedo@mmcg.tg', DEMO_PASSWORD)
    // Un produit dont la boutique du caissier a au moins 2 unités : le stock de la démo dépend de la date du jour
    const inv = (await demoApi.listInventory()).find((i) => i.store_id === me.store_id && i.quantity >= 2)!
    const p = (await demoApi.listProducts()).find((x) => x.id === inv.product_id)!
    const pay = (provider: string) =>
      demoApi.createSale({
        store_id: me.store_id!, items: [{ product_id: p.id, quantity: 1 }], discount_amount: 0,
        payments: [{ method: 'mobile_money', provider: provider as never, amount: p.selling_price, amount_received: null, change_given: null }],
      })
    await expect(pay('mixx')).resolves.toBeTruthy()
    await expect(pay('moov')).resolves.toBeTruthy()
    await expect(pay('wave')).rejects.toThrow('Opérateur Mobile Money')
  })
})
