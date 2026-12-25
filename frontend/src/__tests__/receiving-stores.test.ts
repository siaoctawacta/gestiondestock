import { describe, expect, it } from 'vitest'
import { receivingStores } from '@/lib/utils'

const shop = (id: string) => ({ id, kind: 'shop' as const })
const mag = (id: string) => ({ id, kind: 'warehouse' as const })

describe('receivingStores — lieux proposés pour une livraison ou un stock de départ', () => {
  it('ne propose que le magasin central quand il existe', () => {
    expect(receivingStores([shop('agb'), mag('mag'), shop('cac')]).map((s) => s.id)).toEqual(['mag'])
  })
  it("sans magasin, garde les boutiques (le serveur explique qu'il faut créer le magasin)", () => {
    expect(receivingStores([shop('agb'), shop('cac')]).map((s) => s.id)).toEqual(['agb', 'cac'])
  })
})
