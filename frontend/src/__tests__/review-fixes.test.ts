import { describe, expect, it } from 'vitest'
import { returnedOnce, validateInBatches } from '@/data/logic'

describe('Relecture : corrections', () => {
  it('quantité rendue affichée une seule fois par produit (lignes unité + carton)', () => {
    const items = [
      { product_id: 'coca', quantity: 24, packs: 1, returned_quantity: 5 },
      { product_id: 'coca', quantity: 2, packs: null, returned_quantity: 5 },
      { product_id: 'parfum', quantity: 1, returned_quantity: 0 },
    ]
    expect(returnedOnce(items)).toEqual([5, 0, 0])
  })

  it('validation par lots de 200 : 450 ventes → 3 envois, totaux additionnés', async () => {
    const calls: number[] = []
    const ids = Array.from({ length: 450 }, (_, i) => `s${i}`)
    const res = await validateInBatches(ids, async (batch) => {
      calls.push(batch.length)
      return { validated: batch.length - 1, skipped: 1 }
    })
    expect(calls).toEqual([200, 200, 50])
    expect(res).toEqual({ validated: 447, skipped: 3 })
  })
})
