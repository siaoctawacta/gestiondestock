import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { api } from '@/data'
import { useAuth } from '@/store/auth'
import { describeStockEvent, getSoundPrefs, newEventsFor, playBeep, unlockAudioOnFirstGesture } from '@/lib/beep'
import { TABLE_KEYS } from '@/hooks/queries'
import type { StockEventCursor } from '@/types'

const EVERY_MS = 15_000

/**
 * Bip des opérations : toutes les 15 s, lit les nouveaux mouvements de stock du périmètre de la personne.
 * S'il y en a (hors ses propres opérations) : bip (entrée / sortie), petit message, écrans de stock rafraîchis.
 */
export function useStockBeep() {
  const userId = useAuth((s) => s.user?.id)
  const qc = useQueryClient()
  const cursor = useRef<StockEventCursor | null>(null)

  useEffect(() => {
    unlockAudioOnFirstGesture()
  }, [])

  useEffect(() => {
    if (!userId) return
    cursor.current = null
    let stopped = false
    const tick = async () => {
      try {
        const r = await api.listStockEvents(cursor.current ?? undefined)
        if (stopped) return
        const first = cursor.current === null
        cursor.current = r.cursor
        if (first || !r.events.length) return
        ;['inventory', 'movements', 'products', 'transfers', 'sales'].forEach((t) =>
          (TABLE_KEYS[t] ?? [[t]]).forEach((k) => qc.invalidateQueries({ queryKey: k })),
        )
        const others = newEventsFor(userId, r.events).map(describeStockEvent)
        if (!others.length) return
        const prefs = getSoundPrefs()
        if (prefs.enabled) {
          const hasIn = others.some((e) => e.kind === 'in')
          const hasOut = others.some((e) => e.kind === 'out')
          if (hasIn) playBeep('in', prefs.volume)
          if (hasOut) setTimeout(() => playBeep('out', prefs.volume), hasIn ? 450 : 0)
        }
        others.slice(0, 3).forEach((e) => (e.kind === 'in' ? toast.success(e.text) : toast.info(e.text)))
        if (others.length > 3) toast.info(`… et ${others.length - 3} autre(s) opération(s) de stock`)
      } catch {
        /* réseau coupé ou session expirée : on réessaiera au prochain tour */
      }
    }
    void tick()
    const id = setInterval(tick, EVERY_MS)
    return () => {
      stopped = true
      clearInterval(id)
    }
  }, [userId, qc])
}
