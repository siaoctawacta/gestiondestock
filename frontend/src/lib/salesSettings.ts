import type { PaymentMethod, SalesSettings } from '@/types'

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
}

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
