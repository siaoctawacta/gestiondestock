import { describe, expect, it } from 'vitest'
import { ROLE_LABELS } from '@/lib/permissions'
import { notificationLink } from '@/components/layout/Topbar'

const n = (type: string) => ({ type, title: '', message: '', created_at: '2026-12-26T10:00:00Z' }) as Parameters<typeof notificationLink>[0]

describe('Chargé(e) de vente : libellés et liens', () => {
  it('le rôle cashier s’appelle Chargé(e) de vente', () => {
    expect(ROLE_LABELS.cashier).toBe('Chargé(e) de vente')
  })

  it('les notifications de validation ouvrent le bon onglet de l’historique', () => {
    expect(notificationLink(n('sale_pending'))).toBe('/sales?review=pending')
    expect(notificationLink(n('sale_flagged'))).toBe('/sales?review=flagged')
    expect(notificationLink(n('return_request'))).toBe('/sales?returns=pending')
    expect(notificationLink(n('return_decided'))).toBe('/sales?returns=mine')
  })
})
