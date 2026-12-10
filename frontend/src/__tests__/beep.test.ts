// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { describeStockEvent, getSoundPrefs, newEventsFor, setSoundPrefs } from '@/lib/beep'
import type { StockEvent } from '@/types'

const ev = (o: Partial<StockEvent>): StockEvent => ({
  id: 'm1', type: 'entry', quantity: 12, product_name: 'Sérum Éclat', store_id: 's1', store_name: 'Agbalépédo',
  user_id: 'u2', user_name: 'Yao Gbédji', reference: null, created_at: '2026-12-10T10:00:00Z', ...o,
})

describe('Bip des opérations', () => {
  beforeEach(() => localStorage.clear())

  it('entrée : son montant, texte avec quantité, produit, boutique et auteur', () => {
    expect(describeStockEvent(ev({}))).toEqual({ kind: 'in', text: 'Entrée : +12 Sérum Éclat — Agbalépédo (par Yao Gbédji)' })
  })

  it('sorties : vente, ajustement négatif, transfert envoyé', () => {
    expect(describeStockEvent(ev({ type: 'sale', quantity: -2, reference: 'TK-AGB-000012' }))).toEqual({
      kind: 'out', text: 'Vente : −2 Sérum Éclat — Agbalépédo (par Yao Gbédji) · TK-AGB-000012',
    })
    expect(describeStockEvent(ev({ type: 'adjustment', quantity: -1 })).kind).toBe('out')
    expect(describeStockEvent(ev({ type: 'transfer_out', quantity: -3 })).text.startsWith('Transfert envoyé : −3')).toBe(true)
    expect(describeStockEvent(ev({ type: 'transfer_in', quantity: 3 })).kind).toBe('in')
  })

  it('pas de bip pour ses propres opérations', () => {
    const list = [ev({ id: 'a', user_id: 'me' }), ev({ id: 'b', user_id: 'u2' })]
    expect(newEventsFor('me', list).map((e) => e.id)).toEqual(['b'])
  })

  it('réglage personnel : activé par défaut, volume gardé', () => {
    expect(getSoundPrefs()).toEqual({ enabled: true, volume: 0.6 })
    setSoundPrefs({ enabled: false, volume: 0.3 })
    expect(getSoundPrefs()).toEqual({ enabled: false, volume: 0.3 })
  })
})
