import { DEFAULT_RELANCE_MESSAGE } from './relanceMessage'
import type { CashierFields, FieldLevel, LoyaltySettings, PaymentMethod, SalesSettings } from '@/types'

/** Valeurs d'origine (identiques à la migration Laravel). Utilisées hors API Laravel et avant chargement. */
export const DEFAULT_SALES_SETTINGS: SalesSettings = {
  discount: { supervisor_threshold: 15, max: 100 },
  methods: { cash: true, card: true },
  providers: [
    { code: 'mixx', name: 'Mixx by Yas', color: '#facc15', is_active: true, sort: 0 },
    { code: 'moov', name: 'Moov Money', color: '#2563eb', is_active: true, sort: 1 },
    { code: 'wave', name: 'Wave', color: '#0ea5e9', is_active: false, sort: 2 },
    { code: 'orange_money', name: 'Orange Money', color: '#f97316', is_active: false, sort: 3 },
    { code: 'mtn', name: 'MTN MoMo', color: '#eab308', is_active: false, sort: 4 },
  ],
  exclusions: {},
  fields: { customer_phone: 'optional', customer_name: 'optional', mobile_money_reference: 'optional' },
  loyalty: { enabled: false, xof_per_point: 1000, point_value: 10, min_redeem: 100, supervisor_points: 500 },
  relance: { inactive_days: 60, message: DEFAULT_RELANCE_MESSAGE },
}

/** Mode Supabase : rien de nouveau à la caisse (champs masqués, fidélité inactive). */
export const HIDDEN_FIELDS: CashierFields = { customer_phone: 'hidden', customer_name: 'hidden', mobile_money_reference: 'hidden' }

export const FIELD_LEVEL_LABEL: Record<FieldLevel, string> = { hidden: 'Masqué', optional: 'Facultatif', required: 'Obligatoire' }

/** Complète des réglages reçus d'une ancienne API (sans champs ni fidélité). */
export function withCustomerDefaults(s: SalesSettings): SalesSettings {
  return {
    ...s,
    fields: { ...DEFAULT_SALES_SETTINGS.fields, ...(s.fields ?? {}) },
    loyalty: { ...DEFAULT_SALES_SETTINGS.loyalty, ...(s.loyalty ?? {}) },
    relance: { ...DEFAULT_SALES_SETTINGS.relance, ...(s.relance ?? {}) },
  }
}

/** Règles de cohérence des réglages (identiques au serveur) ; message d'erreur ou null. */
export function customerSettingsError(fields: CashierFields, loyalty: LoyaltySettings): string | null {
  if (fields.customer_name === 'required' && fields.customer_phone !== 'required')
    return 'Le nom du client ne peut être obligatoire que si le téléphone l’est aussi'
  if (fields.customer_phone === 'hidden' && fields.customer_name !== 'hidden') return 'Le nom du client doit être masqué si le téléphone l’est'
  if (loyalty.enabled && fields.customer_phone === 'hidden') return 'La fidélité demande le téléphone du client : il ne peut pas être masqué'
  const int = (v: number, min: number) => Number.isInteger(v) && v >= min && v <= 10_000_000
  if (!int(loyalty.xof_per_point, 1)) return 'Montant pour gagner 1 point : un entier d’au moins 1 XOF'
  if (!int(loyalty.point_value, 1)) return 'Valeur d’un point : un entier d’au moins 1 XOF'
  if (!int(loyalty.min_redeem, 0)) return 'Minimum de points : un entier positif'
  if (loyalty.supervisor_points !== null && !int(loyalty.supervisor_points, 0)) return 'Seuil de validation des points : un entier positif, ou vide'
  return null
}

/** Numéro au format international en chiffres (même règle que Phone::normalize côté Laravel), ou null. */
export function normalizePhone(phone: string | null | undefined, country = '228'): string | null {
  let digits = String(phone ?? '').replace(/\D+/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (digits.length === 8) digits = country + digits
  return digits.length >= 9 && digits.length <= 15 ? digits : null
}

/** Numéro masqué : 22890112233 → « 90 •• •• 33 » ; un numéro déjà masqué est rendu tel quel. */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return ''
  if (!/^\d+$/.test(phone)) return phone
  const local = phone.slice(-8)
  return `${local.slice(0, 2)} •• •• ${local.slice(-2)}`
}

/** Affichage lisible d'un numéro complet : 22890112233 → « +228 90 11 22 33 ». */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return ''
  if (!/^\d+$/.test(phone)) return phone
  const local = phone.slice(-8)
  const cc = phone.slice(0, -8)
  return `${cc ? `+${cc} ` : ''}${local.replace(/(\d{2})(?=\d)/g, '$1 ')}`
}

export const REFERENCE_RE = /^[A-Z0-9.-]{4,40}$/

/** Référence Mobile Money sans espaces, en majuscules ; '' si vide ; null si invalide. */
export function normalizeReference(ref: string | null | undefined): string | null {
  const r = String(ref ?? '').replace(/\s+/g, '').toUpperCase()
  if (r === '') return ''
  return REFERENCE_RE.test(r) ? r : null
}

/** Points gagnés pour un montant payé. */
export function pointsFor(amount: number, loyalty: LoyaltySettings) {
  return loyalty.enabled ? Math.floor(Math.max(0, amount) / loyalty.xof_per_point) : 0
}

/** Faut-il la validation d'un responsable pour utiliser ces points ? */
export function pointsNeedApproval(points: number, loyalty: LoyaltySettings) {
  return points > 0 && loyalty.supervisor_points !== null && points > loyalty.supervisor_points
}

export const pointsSupervisorMessage = (loyalty: LoyaltySettings) =>
  `Plus de ${loyalty.supervisor_points} points : validation d'un responsable requise`

/** Codes réservés aux modes : jamais utilisés comme code d'opérateur. */
export const RESERVED_MODE_CODES = ['cash', 'card', 'mobile_money']

/** Code tiré du nom (même règle que Str::slug côté Laravel) : « T-Money » → t_money. */
export function providerCode(name: string) {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 30)
}

/** Nom lisible d'un opérateur ; le code lui-même si l'opérateur est inconnu. */
export function providerLabel(code: string | null | undefined, settings: SalesSettings | undefined) {
  if (!code) return ''
  const list = settings?.providers ?? DEFAULT_SALES_SETTINGS.providers
  return (list.find((p) => p.code === code) ?? DEFAULT_SALES_SETTINGS.providers.find((p) => p.code === code))?.name ?? code
}

/** Opérateurs actifs, dans l'ordre de la caisse. */
export function activeProviders(settings: SalesSettings) {
  return settings.providers.filter((p) => p.is_active).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name))
}

/** Modes utilisables dans la boutique : 'cash', 'card' et codes d'opérateurs actifs non retirés. */
export function allowedModes(settings: SalesSettings, storeId: string) {
  const excluded = settings.exclusions[storeId] ?? []
  const modes: string[] = []
  if (settings.methods.cash) modes.push('cash')
  if (settings.methods.card) modes.push('card')
  activeProviders(settings).forEach((p) => modes.push(p.code))
  return modes.filter((m) => !excluded.includes(m))
}

/** Pourcentage à la française, sans décimale inutile : 15, 12,5. */
export function pctLabel(value: number) {
  return String(Math.round(value * 100) / 100).replace('.', ',')
}

/** Contrôle d'un paiement (même règle que SalesSettings::assertPayment côté Laravel). */
export function assertPayment(settings: SalesSettings, storeId: string, p: { method: PaymentMethod; provider: string | null }) {
  let mode: string = p.method
  if (p.method === 'mobile_money') {
    if (!p.provider || !activeProviders(settings).some((x) => x.code === p.provider))
      throw new Error('Opérateur Mobile Money inconnu ou archivé')
    mode = p.provider
  }
  if (!allowedModes(settings, storeId).includes(mode)) throw new Error('Mode de paiement non proposé dans cette boutique')
}

/** Contrôle de la remise : plafond pour tous, seuil au-delà duquel un superviseur valide. */
export function discountCheck(settings: SalesSettings, pct: number) {
  const { supervisor_threshold, max } = settings.discount
  return {
    overMax: pct > max + 1e-9,
    overThreshold: pct > supervisor_threshold + 1e-9,
    maxMessage: `Remise maximale autorisée : ${pctLabel(max)} %`,
    supervisorMessage: `Remise supérieure à ${pctLabel(supervisor_threshold)} % : validation superviseur requise.`,
  }
}

/** Points réellement envoyés à la vente : aucun si la fidélité est coupée ou le téléphone masqué. */
export function effectivePointsUsed(points: number, loyalty: LoyaltySettings, phoneLevel: FieldLevel) {
  return loyalty.enabled && phoneLevel !== 'hidden' ? points : 0
}

/** Ce qu'un responsable a validé : une autorisation ne vaut que pour ces montants exacts. */
export type Approval = { discount: number; points: number }

export function approvalCovers(approved: Approval | null, current: Approval) {
  return !!approved && approved.discount === current.discount && approved.points === current.points
}
