import type { MovementType, StockEvent } from '@/types'

/** Bip des opérations de stock : textes, réglage personnel et sons (Web Audio, sans fichier). */

const LABELS: Record<MovementType, string> = {
  entry: 'Entrée',
  sale: 'Vente',
  adjustment: 'Ajustement',
  transfer_out: 'Transfert envoyé',
  transfer_in: 'Transfert reçu',
  return: 'Retour',
  correction: 'Correction',
  consign_out: 'Sortie distributeur',
  consign_return: 'Retour distributeur',
}

export function describeStockEvent(e: StockEvent): { kind: 'in' | 'out'; text: string } {
  const kind = e.quantity >= 0 ? 'in' : 'out'
  const qty = `${kind === 'in' ? '+' : '−'}${Math.abs(e.quantity)}`
  const who = e.user_name ? ` (par ${e.user_name})` : ''
  const ref = e.reference ? ` · ${e.reference}` : ''
  return { kind, text: `${LABELS[e.type] ?? 'Mouvement'} : ${qty} ${e.product_name} — ${e.store_name}${who}${ref}` }
}

/** On ne bipe pas pour sa propre opération : on vient de la faire. */
export function newEventsFor(userId: string | undefined, events: StockEvent[]): StockEvent[] {
  return events.filter((e) => !userId || e.user_id !== userId)
}

export interface SoundPrefs {
  enabled: boolean
  volume: number
}

const KEY = 'mmcg-sound'
const DEFAULT: SoundPrefs = { enabled: true, volume: 0.6 }

export function getSoundPrefs(): SoundPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<SoundPrefs> | null
    return { enabled: v?.enabled ?? DEFAULT.enabled, volume: typeof v?.volume === 'number' ? Math.min(1, Math.max(0, v.volume)) : DEFAULT.volume }
  } catch {
    return { ...DEFAULT }
  }
}

export function setSoundPrefs(p: SoundPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p))
  } catch {
    /* stockage indisponible : réglage gardé pour la session seulement */
  }
}

let ctx: AudioContext | null = null

function audio(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  ctx ??= new Ctor()
  return ctx
}

/** Les navigateurs n'autorisent le son qu'après une action : on débloque au premier clic ou à la première touche. */
export function unlockAudioOnFirstGesture() {
  if (typeof window === 'undefined') return
  const unlock = () => {
    void audio()?.resume()
    window.removeEventListener('pointerdown', unlock)
    window.removeEventListener('keydown', unlock)
  }
  window.addEventListener('pointerdown', unlock)
  window.addEventListener('keydown', unlock)
}

/** Entrée : deux notes montantes ; sortie : une note descendante. */
export function playBeep(kind: 'in' | 'out', volume = getSoundPrefs().volume) {
  const ac = audio()
  if (!ac || ac.state !== 'running' || volume <= 0) return
  const notes: [number, number, number][] =
    kind === 'in'
      ? [
          [660, 0, 0.12],
          [990, 0.14, 0.16],
        ]
      : [[740, 0, 0.28]]
  notes.forEach(([freq, at, dur]) => {
    const t = ac.currentTime + at
    const osc = ac.createOscillator()
    const gain = ac.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(freq, t)
    if (kind === 'out') osc.frequency.exponentialRampToValueAtTime(freq / 2, t + dur)
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(0.4 * volume, t + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    osc.connect(gain).connect(ac.destination)
    osc.start(t)
    osc.stop(t + dur + 0.02)
  })
}
