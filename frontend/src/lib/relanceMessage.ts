/** Message de relance d'un client inactif, prérempli dans WhatsApp ou SMS (jamais envoyé automatiquement). */

export const DEFAULT_RELANCE_MESSAGE =
  'Bonjour {nom}, cela fait {jours} jours que nous ne vous avons pas vu chez MM Cosmétiques {boutique}. Nos nouveautés vous attendent, et vos {points} points de fidélité aussi. À très bientôt !'

/** Variables reconnues, dans l'ordre où l'écran de réglage les présente. */
export const RELANCE_VARIABLES = [
  ['{nom}', 'nom du client'],
  ['{jours}', 'jours depuis son dernier achat'],
  ['{boutique}', 'sa boutique, sans « MM Cosmétiques »'],
  ['{points}', 'ses points de fidélité'],
] as const

export const RELANCE_MIN = 10
export const RELANCE_MAX = 500

export interface RelanceData {
  name: string | null
  days: number
  store: string | null
  points: number
}

/** Nom de boutique sans la marque en tête (« MM Cosmétiques Agbalépédo » → « Agbalépédo ») : le modèle la cite déjà. */
export function shortStoreName(store: string | null): string {
  const name = store?.trim() ?? ''
  const short = name.replace(/^mm\s+cosm[eé]tiques\s*[-–—:·]?\s*/i, '')
  return short || name
}

/** Remplit le modèle ; sans nom, « Bonjour {nom}, » devient « Bonjour, ». Une variable inconnue reste telle quelle. */
export function relanceMessage(template: string, d: RelanceData): string {
  const name = d.name?.trim() ?? ''
  const values: Record<string, string> = {
    '{nom}': name,
    '{jours}': String(Math.max(0, Math.round(d.days))),
    '{boutique}': shortStoreName(d.store),
    '{points}': String(Math.max(0, Math.round(d.points))),
  }
  let text = name ? template : template.replace(/ \{nom\}/g, '')
  for (const [k, v] of Object.entries(values)) text = text.split(k).join(v)
  return text.replace(/ {2,}/g, ' ').replace(/ ([.,])/g, '$1').trim()
}

/** Liens qui ouvrent WhatsApp ou l'application SMS avec le message déjà écrit (téléphone au format international, sans « + »). */
export function relanceLinks(phone: string, text: string) {
  const body = encodeURIComponent(text)
  return { whatsapp: `https://wa.me/${phone}?text=${body}`, sms: `sms:+${phone}?body=${body}` }
}
