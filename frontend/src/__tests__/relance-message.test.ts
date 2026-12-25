// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { demoApi, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import { DEFAULT_RELANCE_MESSAGE, relanceLinks, relanceMessage } from '@/lib/relanceMessage'
import type { SalesSettings, SalesSettingsInput } from '@/types'

const ADMIN = 'admin@mmcg.tg'
const CAISSE = 'caisse.agbalepedo@mmcg.tg'
const as = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)

const inputOf = (s: SalesSettings): SalesSettingsInput => ({
  supervisor_threshold: s.discount.supervisor_threshold,
  max: s.discount.max,
  cash: s.methods.cash,
  card: s.methods.card,
})

describe('Message de relance — texte', () => {
  it('remplit les variables', () => {
    expect(relanceMessage('Bonjour {nom}, {jours} jours, {boutique}, {points} pts', { name: 'Afi', days: 72, store: 'Agbalépédo', points: 40 }))
      .toBe('Bonjour Afi, 72 jours, Agbalépédo, 40 pts')
  })

  it('sans nom : « Bonjour, »', () => {
    expect(relanceMessage('Bonjour {nom}, revenez', { name: null, days: 1, store: null, points: 0 })).toBe('Bonjour, revenez')
    expect(relanceMessage('Bonjour {nom}, revenez', { name: '  ', days: 1, store: null, points: 0 })).toBe('Bonjour, revenez')
  })

  it('variable inconnue laissée telle quelle', () => {
    expect(relanceMessage('{inconnu} {jours}', { name: 'A', days: 3, store: null, points: 0 })).toBe('{inconnu} 3')
  })

  it('le message par défaut cite le nom, les jours, la boutique et les points', () => {
    const t = relanceMessage(DEFAULT_RELANCE_MESSAGE, { name: 'Afiwa', days: 72, store: 'Agbalépédo', points: 40 })
    expect(t).toBe('Bonjour Afiwa, cela fait 72 jours que nous ne vous avons pas vu chez MM Cosmétiques Agbalépédo. Nos nouveautés vous attendent, et vos 40 points de fidélité aussi. À très bientôt !')
  })

  it('{boutique} sans répéter la marque quand le nom de la boutique la contient déjà', () => {
    const d = { name: 'Afiwa', days: 72, points: 40 }
    expect(relanceMessage(DEFAULT_RELANCE_MESSAGE, { ...d, store: 'MM Cosmétiques Agbalépédo' })).toContain('chez MM Cosmétiques Agbalépédo.')
    expect(relanceMessage('{boutique}', { ...d, store: 'mm cosmetiques Cacaveli' })).toBe('Cacaveli')
    expect(relanceMessage('{boutique}', { ...d, store: 'MM Cosmétiques - Kara' })).toBe('Kara')
    expect(relanceMessage('{boutique}', { ...d, store: 'MM Cosmétiques' })).toBe('MM Cosmétiques')
  })

  it('liens WhatsApp et SMS encodés', () => {
    expect(relanceLinks('22890112233', 'Salut & à bientôt')).toEqual({
      whatsapp: 'https://wa.me/22890112233?text=Salut%20%26%20%C3%A0%20bient%C3%B4t',
      sms: 'sms:+22890112233?body=Salut%20%26%20%C3%A0%20bient%C3%B4t',
    })
  })
})

describe('Message de relance — réglage (démo)', () => {
  beforeEach(() => resetDemoData())

  it('le Super Admin enregistre le message, le caissier le lit', async () => {
    await as(ADMIN)
    const s = await demoApi.getSalesSettings()
    expect(s.relance.message).toBe(DEFAULT_RELANCE_MESSAGE)
    await demoApi.saveSalesSettings({ ...inputOf(s), relance: { inactive_days: 60, message: '  Bonjour {nom} !!  ' } })
    await as(CAISSE)
    expect((await demoApi.getSalesSettings()).relance.message).toBe('Bonjour {nom} !!')
  })

  it('changer le délai seul garde le message', async () => {
    await as(ADMIN)
    const s = await demoApi.getSalesSettings()
    await demoApi.saveSalesSettings({ ...inputOf(s), relance: { inactive_days: 90, message: 'Revenez nous voir {nom}' } })
    await demoApi.saveSalesSettings({ ...inputOf(s), relance: { inactive_days: 30 } })
    expect((await demoApi.getSalesSettings()).relance).toEqual({ inactive_days: 30, message: 'Revenez nous voir {nom}' })
  })

  it('message de moins de 10 ou plus de 500 caractères refusé', async () => {
    await as(ADMIN)
    const s = await demoApi.getSalesSettings()
    const err = 'Le message de relance doit faire entre 10 et 500 caractères.'
    await expect(demoApi.saveSalesSettings({ ...inputOf(s), relance: { inactive_days: 60, message: 'Trop court' .slice(0, 9) } })).rejects.toThrow(err)
    await expect(demoApi.saveSalesSettings({ ...inputOf(s), relance: { inactive_days: 60, message: 'x'.repeat(501) } })).rejects.toThrow(err)
  })
})
