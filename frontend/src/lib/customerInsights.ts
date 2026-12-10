import { format, subDays } from 'date-fns'
import type { CustomerContact } from '@/types'

/** Un appel « Joint » met le client en pause ce nombre de jours. */
export const PAUSE_DAYS = 30
/** Un client est « revenu » s'il achète dans ce délai après l'appel. */
export const RETURN_WINDOW_DAYS = 30
export const MIN_PURCHASES = 2

export interface ToCallInput {
  purchases: number
  last_purchase_at: string | null
  contact_consent: boolean
  do_not_call_at: string | null | undefined
  erased: boolean
  last_contact: Pick<CustomerContact, 'result' | 'created_at' | 'call_back_on'> | null
}

export type ToCallState =
  | { state: 'callable'; group: 1 | 2 | 3 }
  | { state: 'lost' | 'paused' | 'active' | 'ineligible'; group?: undefined }

/**
 * Même règle que le serveur (CustomerInsights) : à rappeler si 2 achats au moins et le dernier
 * date de plus de `inactiveDays` jours ; sans accord ou refus d'être appelé → perdu ;
 * seul un appel postérieur au dernier achat compte (joint → pause 30 jours, à rappeler → pause jusqu'à la date).
 */
export function classifyToCall(c: ToCallInput, inactiveDays: number, now: Date): ToCallState {
  if (c.erased || c.purchases < MIN_PURCHASES || !c.last_purchase_at) return { state: 'ineligible' }
  const last = new Date(c.last_purchase_at)
  if (!(last < subDays(now, inactiveDays))) return { state: 'active' }
  if (!c.contact_consent || c.do_not_call_at) return { state: 'lost' }
  const k = c.last_contact
  if (!k || new Date(k.created_at) <= last) return { state: 'callable', group: 3 }
  switch (k.result) {
    case 'reached':
      return new Date(k.created_at) > subDays(now, PAUSE_DAYS) ? { state: 'paused' } : { state: 'callable', group: 3 }
    case 'call_back':
      return k.call_back_on && k.call_back_on > format(now, 'yyyy-MM-dd') ? { state: 'paused' } : { state: 'callable', group: 1 }
    case 'no_answer':
      return { state: 'callable', group: 2 }
    default:
      return { state: 'callable', group: 3 }
  }
}
