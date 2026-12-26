import type { DataApi } from './api'
import { DEFAULT_RELANCE_MESSAGE, RELANCE_MAX, RELANCE_MIN } from '@/lib/relanceMessage'
import { buildSeed, DB_VERSION, grocerySeed, warehouseSeed, type DemoDistributor, type DemoDistributorOperation, type DemoDistributorStock, type DemoContact, type DemoCustomer, type DemoCorrection, type DemoDb, type DemoReturn } from './seed'
import { computeReturn, computeSaleTotals, computeVariance, discountPercent, generateSku, mergeSaleItems } from './logic'
import {
  ALWAYS,
  can,
  CASH_VARIANCE_TOLERANCE,
  defaultRoleMatrix,
  effectivePermissions,
  inScope,
  delegateMayTouch,
  normalizeOverrides,
  PERMISSION_CATALOG,
  PERMISSION_LABEL,
  ROLE_LABELS,
  ROLES,
  storeScope,
  type Overrides,
  type Permission,
} from '@/lib/permissions'
import type {
  StockEvent,
  AppNotification,
  Customer,
  Distributor,
  DistributorOperation,
  CustomerDetail,
  CustomerContact,
  CustomerToCall,
  TopCustomer,
  DailyReport,
  Product,
  ProductFamily,
  Profile,
  Role,
  Sale,
  SaleReturn,
  ReturnRequest,
  ReturnReason,
  CreateReturnInput,
  StockMovement,
  Transfer,
  EntryVersion,
  TransferCorrectionInput,
  StockEntryInput,
} from '@/types'
import { CONTACT_RESULT_LABEL, RETURN_REASON_LABEL } from '@/types'
import { classifyToCall, RETURN_WINDOW_DAYS } from '@/lib/customerInsights'
import { isWarehouse, uid } from '@/lib/utils'
import { differenceInCalendarDays, format, subDays, subMonths } from 'date-fns'
import {
  activeProviders,
  allowedModes,
  assertPayment,
  DEFAULT_SALES_SETTINGS,
  discountCheck,
  customerSettingsError,
  maskPhone,
  normalizePhone,
  normalizeReference,
  pctLabel,
  pointsFor,
  pointsNeedApproval,
  pointsSupervisorMessage,
  providerCode,
  RESERVED_MODE_CODES,
  withCustomerDefaults,
} from '@/lib/salesSettings'
import { buildDailySummary, summaryHeadline } from '@/lib/dailySummary'
import { isCounted } from '@/lib/analytics'

const DB_KEY = 'mmcg-demo-db'
const NO_SALES = 'Le magasin central ne fait pas de ventes.'
const SESSION_KEY = 'mmcg-demo-session'
const listeners = new Set<(t: string) => void>()
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('mmcg-demo') : null
channel?.addEventListener('message', (e) => listeners.forEach((l) => l(String(e.data))))

let cache: DemoDb | null = null

function load(): DemoDb {
  if (cache) return cache
  try {
    const raw = localStorage.getItem(DB_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as DemoDb
      // Versions précédentes : mêmes données ; on ajoute ce qui manque sans rien perdre.
      if (parsed.version === 8 || parsed.version === 9 || parsed.version === 10 || parsed.version === 11 || parsed.version === 12 || parsed.version === 13 || parsed.version === 14 || parsed.version === 15 || parsed.version === 16 || parsed.version === 17) {
        const from = parsed.version
        // 8 → 9 : paramètres de la caisse
        if (from === 8) parsed.sales_settings = structuredClone(DEFAULT_SALES_SETTINGS)
        // 9 → 10 : clients, fidélité et informations saisies à la caisse
        parsed.sales_settings = withCustomerDefaults(parsed.sales_settings)
        parsed.customers = parsed.customers ?? []
        parsed.customer_points = parsed.customer_points ?? []
        // 10 → 11 : retours ; les droits apparus depuis la version d'origine sont donnés aux rôles par défaut
        parsed.sale_returns = parsed.sale_returns ?? []
        // 11 → 12 : relance des clients (appels, refus d'être appelé, délai)
        parsed.customer_contacts = parsed.customer_contacts ?? []
        parsed.customers.forEach((c) => Object.assign(c, { do_not_call_at: c.do_not_call_at ?? null, do_not_call_by: c.do_not_call_by ?? null }))
        // 12 → 13 : corrections de stock
        parsed.stock_corrections = parsed.stock_corrections ?? []
        const added: Permission[] = [
          ...(from < 10 ? (['customers.view', 'customers.edit'] as Permission[]) : []),
          ...(from < 11 ? (['returns.create'] as Permission[]) : []),
          ...(from < 12 ? (['customers.contact'] as Permission[]) : []),
          ...(from < 13 ? (['stock.correct'] as Permission[]) : []),
          ...(from < 16 ? (['distributors.view', 'distributors.manage'] as Permission[]) : []),
          ...(from < 17 ? (['sales.validate', 'returns.request'] as Permission[]) : []),
        ]
        const defaults = defaultRoleMatrix()
        for (const role of Object.keys(parsed.role_permissions) as Role[]) {
          const extra = added.filter((p) => defaults[role]?.includes(p) && !parsed.role_permissions[role].includes(p))
          parsed.role_permissions[role] = [...parsed.role_permissions[role], ...extra]
        }
        // 13 → 14 : produits ; 14 → 15 : catégories et fournisseurs — réservés au Super Admin (droits individuels gardés)
        const reserved: Permission[] = [...(from < 14 ? (['products.edit'] as Permission[]) : []), 'catalog.settings']
        for (const role of ['store_admin', 'stock_manager'] as Role[])
          parsed.role_permissions[role] = (parsed.role_permissions[role] ?? []).filter((p) => !reserved.includes(p))
        // 15 → 16 : magasin central (toutes les livraisons y arrivent) ; le stock des boutiques ne bouge pas
        parsed.stores.forEach((s) => (s.kind = s.kind ?? 'shop'))
        if (!parsed.stores.some((s) => s.kind === 'warehouse')) {
          const wh = warehouseSeed(parsed.products, (parsed.users.find((u) => u.role === 'stock_manager') ?? parsed.users.find((u) => u.role === 'super_admin') ?? parsed.users[0]).id)
          parsed.stores.push(wh.store)
          parsed.inventory.push(...wh.inventory)
          parsed.movements.push(...wh.movements)
          parsed.movements.sort((a, b) => b.created_at.localeCompare(a.created_at))
        }
        // 16 : distributeurs (dépôt-vente)
        parsed.distributors = parsed.distributors ?? []
        parsed.distributor_stock = parsed.distributor_stock ?? []
        parsed.distributor_operations = parsed.distributor_operations ?? []
        // 17 : ventes à valider et demandes de retour (les ventes déjà faites n'ont pas à être validées)
        parsed.return_requests = parsed.return_requests ?? []
        // 18 : alimentation générale (famille des catégories, cartons) ; produits de démonstration ajoutés s'ils manquent
        parsed.categories.forEach((c) => (c.family = c.family ?? 'cosmetic'))
        if (!parsed.categories.some((c) => c.family === 'grocery')) {
          const g = grocerySeed(parsed.stores, (parsed.users.find((u) => u.role === 'stock_manager') ?? parsed.users[0]).id)
          const codes = new Set(parsed.categories.map((c) => c.code))
          const sku = new Set(parsed.products.map((p) => p.sku))
          const codesBar = new Set(parsed.products.flatMap((p) => [p.barcode, p.pack_barcode]).filter(Boolean))
          if (!g.categories.some((c) => codes.has(c.code)) && !g.products.some((p) => sku.has(p.sku) || codesBar.has(p.barcode) || codesBar.has(p.pack_barcode))) {
            parsed.categories.push(...g.categories)
            parsed.products.push(...g.products)
            parsed.inventory.push(...g.inventory)
            parsed.movements.push(...g.movements)
            parsed.movements.sort((a, b) => b.created_at.localeCompare(a.created_at))
          }
        }
        parsed.version = DB_VERSION
        cache = parsed
        persist()
        return cache
      }
      if (parsed.version === DB_VERSION) return (cache = parsed)
    }
  } catch {
    /* stockage indisponible : on repart de la graine */
  }
  cache = buildSeed()
  persist()
  return cache
}

function persist() {
  try {
    localStorage.setItem(DB_KEY, JSON.stringify(cache))
  } catch {
    /* quota dépassé ou navigation privée : on reste en mémoire */
  }
}

function commit(...tables: string[]) {
  persist()
  tables.forEach((t) => {
    listeners.forEach((l) => l(t))
    channel?.postMessage(t)
  })
}

/** Relit les données enregistrées (tests). */
/**
 * Entrée de marchandise en boutique comme il en existe dans l'historique d'avant le magasin central
 * (l'application les refuse désormais). Sert aux tests des corrections et du bip sur ces entrées.
 */
export function recordHistoricalEntry(input: StockEntryInput) {
  const user = me()
  applyMovement({
    product_id: input.product_id, store_id: input.store_id, user_id: user.id, type: 'entry', quantity: input.quantity,
    reason: 'Réception marchandise', lot_number: input.lot_number, expiry_date: input.expiry_date, reference: input.reference,
  })
  commit('inventory', 'movements', 'notifications')
}

export function reloadDemoData() {
  cache = null
}

export function resetDemoData() {
  cache = buildSeed()
  persist()
  ;['*'].forEach((t) => {
    listeners.forEach((l) => l(t))
    channel?.postMessage(t)
  })
}

const delay = <T,>(v: T, ms = 120) => new Promise<T>((res) => setTimeout(() => res(v), ms))
const clone = <T,>(v: T): T => structuredClone(v)
const nowIso = () => new Date().toISOString()

function sessionUser(): Profile | null {
  let userId: string | null = null
  try {
    userId = localStorage.getItem(SESSION_KEY)
  } catch {
    userId = null
  }
  if (!userId) return null
  const u = load().users.find((x) => x.id === userId && x.is_active)
  return u ? strip(u) : null
}

function me(): Profile {
  const u = sessionUser()
  if (!u) throw new Error('Session expirée, veuillez vous reconnecter.')
  return u
}

function strip(u: DemoDb['users'][number]): Profile {
  const { password: _pw, ...rest } = u
  void _pw
  const db = load()
  const overrides = u.role === 'super_admin' ? {} : { ...(db.user_permissions[u.id] ?? {}) }
  return { ...rest, permissions: effectivePermissions(u.role, db.role_permissions, overrides), permission_overrides: overrides }
}

/** Droits individuels d'une personne : seulement les différences avec son rôle. */
function storeOverrides(db: DemoDb, userId: string, overrides: Overrides) {
  if (Object.keys(overrides).length) db.user_permissions[userId] = overrides
  else delete db.user_permissions[userId]
}

function describeOverrides(before: Overrides, after: Overrides) {
  const parts = PERMISSION_CATALOG.flatMap(({ key, label }) => {
    if (before[key] === after[key]) return []
    return [after[key] === true ? `+ ${label}` : after[key] === false ? `− ${label}` : `${label} : comme le rôle`]
  })
  return parts.length ? parts.join(', ') : 'aucun changement'
}

function checkRole(role: Role) {
  if (!ROLES.includes(role)) throw new Error('Rôle inconnu.')
  if (role === 'super_admin') throw new Error('Le Super Admin a toujours tous les droits : ils ne se modifient pas.')
}

function checkPerm(p: string, granted: boolean) {
  const info = PERMISSION_CATALOG.find((x) => x.key === p)
  if (!info) throw new Error(`Droit inconnu : ${p}.`)
  if (info.reserved && granted) throw new Error(`« ${info.label} » est réservé au Super Admin.`)
  if (info.always && !granted) throw new Error(`« ${info.label} » est accordé à tous et ne peut pas être retiré.`)
}

function writeRole(role: Role, perms: Permission[], suffix = '') {
  checkRole(role)
  perms.forEach((p) => checkPerm(p, true))
  ALWAYS.forEach((p) => {
    if (!perms.includes(p)) checkPerm(p, false)
  })
  const db = load()
  const before = db.role_permissions[role]
  db.role_permissions[role] = PERMISSION_CATALOG.map((p) => p.key).filter((k) => perms.includes(k))
  db.users.filter((u) => u.role === role && db.user_permissions[u.id]).forEach((u) =>
    storeOverrides(db, u.id, normalizeOverrides(role, db.role_permissions, db.user_permissions[u.id])),
  )
  const changes = [
    ...perms.filter((p) => !before.includes(p)).map((p) => `+ ${PERMISSION_LABEL[p]}`),
    ...before.filter((p) => !perms.includes(p)).map((p) => `− ${PERMISSION_LABEL[p]}`),
  ]
  audit('UPDATE', 'role_permissions', role, `Droits du rôle ${ROLE_LABELS[role]}${suffix} : ${changes.join(', ') || 'aucun changement'}`)
  commit('users', 'audit_logs')
}

function guard(user: Profile, perm: Parameters<typeof can>[1]) {
  if (!can(user, perm)) throw new Error('Action non autorisée pour votre rôle (RLS).')
}

function activeSuperAdmins(db: DemoDb) {
  return db.users.filter((u) => !u.deleted_at && u.is_active && u.role === 'super_admin').length
}

/** Délégué (non Super Admin) : jamais un compte Super Admin, seulement les comptes et boutiques de son périmètre. */
function assertDelegateMayTouch(user: Profile, target: DemoDb['users'][number], newStoreId?: string | null) {
  const v = delegateMayTouch(user, strip(target))
  if (v === 'super_admin') throw new Error('Seul le Super Admin modifie un compte Super Admin')
  if (v === 'scope' || (newStoreId && !inScope(user, newStoreId))) throw new Error('Cet utilisateur est hors de votre périmètre')
  if (v === 'rights') throw new Error('Ce compte a des droits que vous n’avez pas : seul le Super Admin peut le modifier')
}

function requireStore(user: Profile, storeId: string) {
  if (!inScope(user, storeId)) throw new Error('Cette boutique est hors de votre périmètre (RLS).')
}

/** Applique un changement de paramètres de caisse ; annulé si une boutique (ouverte ou fermée) n'a plus aucun mode de paiement. */
/** Paramètres de la caisse ; bases démo d'avant le message de relance : message par défaut. */
function salesSettingsOut() {
  const s = clone(load().sales_settings)
  s.relance = { ...s.relance, message: s.relance.message ?? DEFAULT_RELANCE_MESSAGE }
  return s
}

function writeSalesSettings(change: (db: DemoDb) => void) {
  const db = load()
  const before = structuredClone(db.sales_settings)
  change(db)
  const orphan = db.stores.filter((s) => !s.deleted_at).sort((a, b) => a.name.localeCompare(b.name))
    .find((s) => !allowedModes(db.sales_settings, s.id).length)
  if (orphan) {
    db.sales_settings = before
    throw new Error(`La boutique ${orphan.name} n'aurait plus aucun mode de paiement`)
  }
}

const HEX = /^#[0-9a-fA-F]{6}$/

/* ---------------- Clients : fonctions internes ---------------- */

function cleanName(raw: string | null | undefined) {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (name && name.length < 2) throw new Error('Nom du client : 2 caractères au moins')
  return name ? name.slice(0, 100) : null
}

/** Ce que la caisse envoie sur le client, contrôlé selon les niveaux réglés. */
function customerInput(db: DemoDb, input: { phone: string; name?: string | null; contact_consent?: boolean } | null) {
  const f = db.sales_settings.fields
  if (f.customer_phone === 'hidden') return null
  const raw = (input?.phone ?? '').trim()
  if (!raw) {
    if (f.customer_phone === 'required') throw new Error('Téléphone du client obligatoire')
    return null
  }
  const phone = normalizePhone(raw)
  if (!phone) throw new Error('Numéro de téléphone invalide')
  const name = f.customer_name === 'hidden' ? null : cleanName(input?.name)
  if (f.customer_name === 'required' && !name && !db.customers.find((c) => c.phone === phone && !c.erased_at)?.name)
    throw new Error('Nom du client obligatoire')
  return { phone, name, consent: !!input?.contact_consent }
}

/** Retrouve ou crée le client ; la caisse complète un nom vide et peut donner l'accord, jamais le retirer. */
function resolveCustomer(db: DemoDb, client: { phone: string; name: string | null; consent: boolean }, user: Profile, storeId: string) {
  let c = db.customers.find((x) => x.phone === client.phone && !x.erased_at)
  if (!c) {
    c = {
      id: uid(), phone: client.phone, name: client.name, contact_consent: client.consent, consent_at: client.consent ? nowIso() : null,
      points: 0, created_store_id: storeId, created_by: user.id, created_at: nowIso(), erased_at: null, do_not_call_at: null, do_not_call_by: null,
    }
    db.customers.push(c)
    return c
  }
  if (!c.name && client.name) c.name = client.name
  // Un client qui a demandé à ne plus être appelé ne redonne pas son accord à la caisse.
  if (client.consent && !c.contact_consent && !c.do_not_call_at) Object.assign(c, { contact_consent: true, consent_at: nowIso() })
  return c
}

function movePoints(db: DemoDb, c: DemoCustomer, delta: number, reason: 'earn' | 'redeem' | 'adjust' | 'return_credit' | 'return_debit', saleId: string | null, userId: string, note: string | null = null) {
  if (!delta) return
  if (c.points + delta < 0) throw new Error('Solde de points insuffisant')
  c.points += delta
  db.customer_points.push({
    id: db.customer_points.reduce((m, h) => Math.max(m, h.id), 0) + 1, customer_id: c.id, sale_id: saleId, delta,
    balance_after: c.points, reason, note, user_id: userId, created_at: nowIso(),
  })
}

/** Clients visibles : achat ou création dans une boutique du périmètre ; effacés exclus. */
function visibleCustomers(db: DemoDb, user: Profile) {
  const scope = storeScope(user)
  return db.customers.filter((c) => !c.erased_at && (scope === null
    || (c.created_store_id !== null && scope.includes(c.created_store_id))
    || db.sales.some((s) => s.customer_id === c.id && scope.includes(s.store_id))))
}

function presentCustomer(db: DemoDb, c: DemoCustomer, scope: string[] | null): Customer {
  const sales = db.sales.filter((s) => s.customer_id === c.id && isCounted(s) && (scope === null || scope.includes(s.store_id)))
  const refunded = (saleId: string) => db.sale_returns.filter((r) => r.sale_id === saleId).reduce((a, r) => a + r.refund_amount, 0)
  return {
    id: c.id, name: c.name, phone: c.phone, contact_consent: c.contact_consent, consent_at: c.consent_at,
    do_not_call_at: c.do_not_call_at ?? null, points: c.points,
    created_store_id: c.created_store_id, created_at: c.created_at,
    purchases: sales.length,
    total_spent: sales.reduce((a, s) => a + s.total - refunded(s.id), 0),
    last_purchase_at: sales.reduce<string | null>((m, s) => (!m || s.created_at > m ? s.created_at : m), null),
  }
}

/* ---------------- Relance : mêmes règles que CustomerInsights du serveur ---------------- */

const userName = (db: DemoDb, id: string | null) => {
  const u = id ? db.users.find((x) => x.id === id) : undefined
  return u ? `${u.first_name} ${u.last_name}` : null
}

function presentContact(db: DemoDb, k: DemoContact): CustomerContact {
  return { ...k, user_name: userName(db, k.user_id) }
}

/** Dernière vente comptée de chaque client, toutes boutiques : boutique de rattachement, date et nombre d'achats. */
function attachments(db: DemoDb) {
  const out = new Map<string, { store_id: string; last_at: string; purchases: number }>()
  for (const s of db.sales) {
    if (!s.customer_id || !isCounted(s)) continue
    const a = out.get(s.customer_id)
    if (!a) out.set(s.customer_id, { store_id: s.store_id, last_at: s.created_at, purchases: 1 })
    else {
      a.purchases++
      if (s.created_at > a.last_at || (s.created_at === a.last_at && s.store_id < a.store_id)) Object.assign(a, { store_id: s.store_id, last_at: s.created_at })
    }
  }
  return out
}

/** Achats et montants nets des retours, ventes du périmètre (toute la période et depuis `since`). */
function amounts(db: DemoDb, customerId: string, scope: string[] | null, since: string | null = null) {
  const refunded = (saleId: string) => db.sale_returns.filter((r) => r.sale_id === saleId).reduce((a, r) => a + r.refund_amount, 0)
  const out = { purchases: 0, amount: 0, period_purchases: 0, period_amount: 0 }
  for (const s of db.sales) {
    if (s.customer_id !== customerId || !isCounted(s) || (scope !== null && !scope.includes(s.store_id))) continue
    const net = s.total - refunded(s.id)
    out.purchases++
    out.amount += net
    if (!since || s.created_at >= since) {
      out.period_purchases++
      out.period_amount += net
    }
  }
  return out
}

/** Clients non effacés rattachés au périmètre (ou à la boutique filtrée). */
function attachedCustomers(db: DemoDb, user: Profile, storeId?: string) {
  const scope = storeScope(user)
  const att = attachments(db)
  const list = db.customers.filter((c) => {
    const a = att.get(c.id)
    return !c.erased_at && a && (scope === null || scope.includes(a.store_id)) && (!storeId || a.store_id === storeId)
  })
  return { list, att, scope }
}

function lastContact(db: DemoDb, customerId: string) {
  return db.customer_contacts.filter((k) => k.customer_id === customerId)
    .reduce<DemoContact | null>((m, k) => (!m || k.created_at > m.created_at || (k.created_at === m.created_at && k.id > m.id) ? k : m), null)
}

function toCallStats(db: DemoDb, user: Profile, storeId: string | undefined, now: Date) {
  const scope = storeScope(user)
  const from = subDays(now, RETURN_WINDOW_DAYS).toISOString()
  const calls = db.customer_contacts
    .filter((k) => k.created_at >= from && (scope === null || scope.includes(k.store_id)) && (!storeId || k.store_id === storeId))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
  const refunded = (saleId: string) => db.sale_returns.filter((r) => r.sale_id === saleId).reduce((a, r) => a + r.refund_amount, 0)
  let returned = 0
  let returnedAmount = 0
  const done = new Set<string>()
  for (const k of calls) {
    if ((k.result !== 'reached' && k.result !== 'call_back') || done.has(k.customer_id)) continue
    const end = new Date(Date.parse(k.created_at) + RETURN_WINDOW_DAYS * 86400000).toISOString()
    const after = db.sales.filter((s) => s.customer_id === k.customer_id && isCounted(s) && s.created_at > k.created_at && s.created_at <= end)
    if (!after.length) continue
    done.add(k.customer_id)
    returned++
    returnedAmount += after.reduce((a, s) => a + s.total - refunded(s.id), 0)
  }
  return {
    calls: calls.length,
    reached: new Set(calls.filter((k) => k.result === 'reached').map((k) => k.customer_id)).size,
    returned,
    returned_amount: returnedAmount,
  }
}

/** Vente telle que l'API la renvoie : client joint, téléphone masqué sans « Clients : consulter ». */
function presentSale(s: Sale, user: Profile): Sale {
  const out = clone(s)
  const c = s.customer_id ? load().customers.find((x) => x.id === s.customer_id) : undefined
  // Client effacé : la vente redevient anonyme
  out.customer = c && !c.erased_at ? { id: c.id, name: c.name, phone: can(user, 'customers.view') ? c.phone : maskPhone(c.phone), points: c.points } : null
  out.points_used = s.points_used ?? 0
  out.points_discount = s.points_discount ?? 0
  out.points_earned = s.points_earned ?? 0
  const returns = load().sale_returns.filter((r) => r.sale_id === s.id).sort((a, b) => a.created_at.localeCompare(b.created_at))
  out.returned_amount = returns.reduce((a, r) => a + r.refund_amount, 0)
  out.returns = returns.map((r) => ({ id: r.id, reference: r.reference, created_at: r.created_at, refund_amount: r.refund_amount, user_name: r.user_name }))
  out.review_status = s.review_status ?? null
  out.return_request_pending = load().return_requests.some((r) => r.sale_id === s.id && r.status === 'pending')
  out.items = out.items.map((i) => ({
    ...i,
    returned_quantity: returns.flatMap((r) => r.items).filter((x) => x.product_id === i.product_id).reduce((a, x) => a + x.quantity, 0),
  }))
  delete out.customer_id
  return out
}

function audit(action: string, entity: string, entity_id: string | null, details: string) {
  const db = load()
  db.audit_logs.unshift({
    id: uid(),
    user_id: sessionUser()?.id ?? null,
    action,
    entity,
    entity_id,
    details,
    created_at: nowIso(),
  })
}

function notify(n: Omit<AppNotification, 'id' | 'created_at' | 'read' | 'user_id'> & { user_id?: string | null }) {
  load().notifications.unshift({ id: uid(), created_at: nowIso(), read: false, user_id: null, ...n })
}

function nextRef(prefix: string, existing: string[]) {
  const max = existing
    .map((r) => parseInt(r.replace(/\D/g, ''), 10) || 0)
    .reduce((a, b) => Math.max(a, b), 0)
  return `${prefix}-${String(max + 1).padStart(6, '0')}`
}

/** Applique un mouvement de stock (équivalent de la fonction SQL `apply_stock_movement`). */
function applyMovement(m: Omit<StockMovement, 'id' | 'created_at'>) {
  const db = load()
  let inv = db.inventory.find((i) => i.store_id === m.store_id && i.product_id === m.product_id)
  if (!inv) {
    inv = { id: uid(), store_id: m.store_id, product_id: m.product_id, quantity: 0, min_stock_level: null, updated_at: nowIso() }
    db.inventory.push(inv)
  }
  const next = inv.quantity + m.quantity
  if (next < 0) {
    const p = db.products.find((x) => x.id === m.product_id)
    throw new Error(`Stock insuffisant pour « ${p?.name ?? 'produit'} » (disponible : ${inv.quantity}).`)
  }
  const before = inv.quantity
  inv.quantity = next
  inv.updated_at = nowIso()
  db.movements.unshift({ ...m, id: uid(), created_at: nowIso() })
  stockAlertTrigger(m.store_id, m.product_id, before, next, inv.min_stock_level)
  if (m.type === 'entry') arrivalNotice(m.store_id, m.product_id, m.quantity, before, next, m.lot_number, m.reference)
}

/** Équivalent du trigger `trg_inventory_alerts`. */
function stockAlertTrigger(storeId: string, productId: string, before: number, after: number, storeMin: number | null) {
  const db = load()
  const p = db.products.find((x) => x.id === productId)
  const s = db.stores.find((x) => x.id === storeId)
  if (!p || !s) return
  const min = storeMin ?? p.min_stock_level
  // Toute l'équipe de la boutique est prévenue (target_roles null), comme dans l'API
  if (after === 0 && before > 0) {
    notify({ type: 'out_of_stock', severity: 'critical', title: 'Rupture de stock', message: `${p.name} est épuisé à ${s.name}.`, store_id: storeId, target_roles: null })
  } else if (after <= min && before > min) {
    notify({ type: 'low_stock', severity: 'warning', title: 'Stock faible', message: `${p.name} : ${after} unité(s) restante(s) à ${s.name} (seuil : ${min}).`, store_id: storeId, target_roles: null })
  }
}

/** Arrivage de marchandise (équivalent de StockService::arrival() de l'API). */
function arrivalNotice(storeId: string, productId: string, quantity: number, before: number, after: number, lot: string | null, reference: string | null) {
  const db = load()
  const p = db.products.find((x) => x.id === productId)
  const s = db.stores.find((x) => x.id === storeId)
  if (!p || !s) return
  const details = [lot ? `lot ${lot}` : null, reference ? `bon ${reference}` : null].filter(Boolean)
  notify({
    type: 'stock_in',
    severity: 'info',
    title: before <= 0 ? 'Retour en stock' : 'Nouvel arrivage',
    message: `${quantity} × ${p.name} reçu(s) à ${s.name}${details.length ? ` (${details.join(', ')})` : ''}. Stock : ${after} unité(s)${before <= 0 ? ', le produit était en rupture' : ''}.`,
    store_id: storeId,
    target_roles: null,
  })
}

/**
 * Bilan de la veille : en production, la commande mm:daily-summary l'envoie chaque soir.
 * En démo, il est créé à la première lecture des notifications par un administrateur.
 */
function ensureDemoDailySummary(user: Profile) {
  if (user.role !== 'super_admin' && user.role !== 'store_admin') return
  const db = load()
  const d = new Date(Date.now() - 86400000)
  const date = toLocalDate(d.toISOString())
  const title = `Bilan du ${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`
  if (db.notifications.some((n) => n.type === 'daily_summary' && n.title.startsWith(title))) return
  const products = new Map(db.products.map((p) => [p.id, p]))
  const input = { date, stores: db.stores, products, sales: db.sales, inventory: db.inventory, movements: db.movements, transfers: db.transfers, reports: db.daily_reports }
  const at = new Date(`${date}T21:00:00`).toISOString()
  const add = (n: Omit<AppNotification, 'id' | 'created_at' | 'read' | 'user_id'>) =>
    db.notifications.push({ id: uid(), created_at: at, read: false, user_id: null, ...n })
  add({ type: 'daily_summary', severity: 'info', title: `${title} — réseau`, message: summaryHeadline(buildDailySummary(input)), store_id: null, target_roles: ['super_admin'] })
  db.stores
    .filter((s) => !s.deleted_at)
    .forEach((s) =>
      add({ type: 'daily_summary', severity: 'info', title: `${title} — ${s.name}`, message: summaryHeadline(buildDailySummary({ ...input, storeIds: [s.id] })), store_id: s.id, target_roles: ['store_admin'] }),
    )
  db.notifications.sort((a, b) => b.created_at.localeCompare(a.created_at))
  persist()
}


/* ---------------- Retours et demandes de retour (mêmes règles que ReturnService et ReturnRequestService du serveur) ---------------- */
function returnNote(reason: ReturnReason, reasonNote?: string | null) {
  if (!(reason in RETURN_REASON_LABEL)) throw new Error('Motif du retour obligatoire')
  const note = (reasonNote ?? '').replace(/\s+/g, ' ').trim()
  if (reason === 'other' && note.length < 3) throw new Error('Précisez le motif du retour')
  return note
}

/** Famille d'un produit : celle de sa catégorie, cosmétique par défaut. */
function familyOf(db: DemoDb, p: Product): ProductFamily {
  return db.categories.find((c) => c.id === p.category_id)?.family ?? 'cosmetic'
}

/** Cosmétique : numéro de lot obligatoire. Alimentation générale : péremption obligatoire, lot facultatif. */
function lotRule(db: DemoDb, productId: string, lot: string | null | undefined, expiry: string | null | undefined) {
  const p = db.products.find((x) => x.id === productId)
  if (p && familyOf(db, p) === 'grocery') {
    if (!expiry) throw new Error('Date de péremption obligatoire pour l’alimentation générale.')
  } else if (!(lot ?? '').trim()) throw new Error('Le numéro de lot est obligatoire.')
}

/** Lignes rendues, contrôlées contre ce qui a été vendu et déjà rendu sur le ticket. */
function returnLines(sale: Sale, items: CreateReturnInput['items']) {
  const db = load()
  if (sale.status === 'refunded') throw new Error('Vente déjà entièrement remboursée')
  const previous = db.sale_returns.filter((r) => r.sale_id === sale.id)
  const prevQty = (pid: string) => previous.flatMap((r) => r.items).filter((i) => i.product_id === pid).reduce((a, i) => a + i.quantity, 0)
  const prevGross = previous.flatMap((r) => r.items).reduce((a, i) => a + i.unit_price * i.quantity, 0)
  const asked = new Map<string, number>()
  const lines: { line: Sale['items'][number]; quantity: number; restock: boolean }[] = []
  for (const it of items) {
    const q = Math.floor(it.quantity || 0)
    if (q <= 0) continue
    const line = mergeSaleItems(sale.items).find((i) => i.product_id === it.product_id)
    if (!line) throw new Error('Produit absent de ce ticket')
    asked.set(line.product_id!, (asked.get(line.product_id!) ?? 0) + q)
    const rest = line.quantity - prevQty(line.product_id!)
    if (asked.get(line.product_id!)! > rest) throw new Error(`Quantité rendue trop élevée pour ${line.product_name} : ${rest} au plus`)
    lines.push({ line, quantity: q, restock: it.restock !== false })
  }
  if (!lines.length) throw new Error('Choisissez au moins un produit à rendre')
  return { lines, previous, prevGross }
}

/** Applique un retour (stock, points, remboursement) ; rien n'est gardé en cas d'erreur. */
function applyReturn(user: Profile, sale: Sale, items: CreateReturnInput['items'], reason: ReturnReason, note: string,
  requester: { first_name: string; last_name: string } | null): DemoReturn {
  const db = load()
  const { lines, previous, prevGross } = returnLines(sale, items)
    const sold = sale.items.reduce((a, i) => a + i.quantity, 0)
    const before = previous.flatMap((r) => r.items).reduce((a, i) => a + i.quantity, 0)
    const final = before + lines.reduce((a, l) => a + l.quantity, 0) >= sold
    const calc = computeReturn(sale, prevGross, lines.map((l) => ({ product_id: l.line.product_id!, quantity: l.quantity })), final)
    const snapshot = structuredClone(db)
    const store = db.stores.find((s) => s.id === sale.store_id)!
    const reference = nextRef('RT', db.sale_returns.map((r) => r.reference)).replace('RT-', `RT-${store.code.slice(4)}-`)
    let credited = 0
    let debited = 0
    let notDebited = 0
    try {
      // Points : client non effacé seulement ; d'abord rendus, puis repris sans descendre sous 0
      const c = sale.customer_id ? db.customers.find((x) => x.id === sale.customer_id) : undefined
      if (c && !c.erased_at) {
        credited = Math.max(0, calc.credited)
        movePoints(db, c, credited, 'return_credit', sale.id, user.id, reference)
        debited = Math.min(Math.max(0, calc.debitTarget), c.points)
        notDebited = Math.max(0, calc.debitTarget) - debited
        movePoints(db, c, -debited, 'return_debit', sale.id, user.id, notDebited > 0 ? `${reference} · ${notDebited} points non repris, déjà utilisés` : reference)
      }
      lines.forEach((l) => {
        if (l.restock)
          applyMovement({ product_id: l.line.product_id!, store_id: sale.store_id, user_id: user.id, type: 'return', quantity: l.quantity, reason: 'Retour client', lot_number: null, expiry_date: null, reference })
      })
    } catch (e) {
      cache = snapshot
      throw e
    }
    const ret: DemoReturn = {
      id: uid(), reference, sale_id: sale.id, sale_reference: sale.reference, store_id: sale.store_id, user_id: user.id,
      user_name: `${user.first_name} ${user.last_name}`, reason, reason_note: note || null, refund_amount: calc.refund,
      points_credited: credited, points_debited: debited, points_not_debited: notDebited, created_at: nowIso(),
      items: lines.map((l, i) => ({
        product_id: l.line.product_id, product_name: l.line.product_name, quantity: l.quantity, unit_price: l.line.unit_price,
        purchase_price: l.line.purchase_price, vat_rate: l.line.vat_rate, restock: l.restock, refund_share: calc.shares[i],
      })),
    }
    db.sale_returns.push(ret)
    const returned = previous.concat(ret).flatMap((r) => r.items).reduce((a, i) => a + i.quantity, 0)
    if (returned >= sale.items.reduce((a, i) => a + i.quantity, 0)) sale.status = 'refunded'
    audit('RETURN', 'sales', sale.id,
      `Retour ${reference} sur ${sale.reference} : ${calc.refund} XOF rendus en espèces, ${credited} points rendus, ${debited} repris${notDebited ? ` (${notDebited} non repris)` : ''}${requester ? `, demandé par ${requester.first_name} ${requester.last_name}` : ''}`)
    return ret
}

/** 5 000 : espaces simples, comme les messages du serveur. */
function thousands(n: number) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
}

function shortName(u: { first_name: string; last_name: string }) {
  return `${u.first_name} ${u.last_name.slice(0, 1)}.`
}

function requestReturn(user: Profile, saleId: string, input: CreateReturnInput): ReturnRequest {
  const note = returnNote(input.reason, input.reason_note)
  const db = load()
  const sale = db.sales.find((s) => s.id === saleId)
  if (!sale) throw new Error('Vente introuvable.')
  requireStore(user, sale.store_id)
  if (db.return_requests.some((r) => r.sale_id === sale.id && r.status === 'pending'))
    throw new Error('Une demande de retour est déjà en attente pour ce ticket.')
  const { lines } = returnLines(sale, input.items)
  const req: ReturnRequest = {
    id: uid(), sale_id: sale.id, sale_reference: sale.reference, store_id: sale.store_id, requested_by: user.id,
    requester_name: `${user.first_name} ${user.last_name}`,
    items: lines.map((l) => ({ product_id: l.line.product_id!, product_name: l.line.product_name, quantity: l.quantity, restock: l.restock })),
    reason: input.reason, reason_note: note || null, status: 'pending', decided_by: null, decider_name: null, decided_at: null,
    decision_note: null, sale_return_id: null, created_at: nowIso(),
  }
  db.return_requests.unshift(req)
  const count = lines.reduce((a, l) => a + l.quantity, 0)
  notify({ type: 'return_request', severity: 'info', title: 'Demande de retour', message: `${sale.reference} · ${count} article(s) · par ${shortName(user)}`,
    store_id: sale.store_id, target_roles: ['store_manager', 'store_admin'] })
  audit('RETURN_REQUEST', 'sales', sale.id, `Demande de retour sur ${sale.reference} : ${count} article(s)`)
  commit('return_requests', 'notifications', 'audit_logs')
  return clone(req)
}

function pendingRequest(user: Profile, id: string) {
  const req = load().return_requests.find((r) => r.id === id)
  if (!req) throw new Error('Demande introuvable.')
  requireStore(user, req.store_id)
  if (req.status !== 'pending') throw new Error("Cette demande n'est plus en attente.")
  return req
}

function tellRequester(req: ReturnRequest, title: string, message: string) {
  if (req.requested_by)
    notify({ type: 'return_decided', severity: req.status === 'approved' ? 'info' : 'warning', title, message, store_id: req.store_id, target_roles: null, user_id: req.requested_by })
}

function visibleNotification(n: AppNotification, user: Profile) {
  if (n.user_id) return n.user_id === user.id
  if (n.target_roles && !n.target_roles.includes(user.role)) return false
  return n.store_id ? inScope(user, n.store_id) : true
}

/** Montant attendu en caisse : ventes du jour moins les retours du jour (remboursés en espèces). */
function theoretical(db: DemoDb, storeId: string, date: string) {
  const sales = db.sales
    .filter((s) => s.store_id === storeId && isCounted(s) && toLocalDate(s.created_at) === date)
    .reduce((a, s) => a + s.total, 0)
  const refunds = db.sale_returns
    .filter((r) => r.store_id === storeId && toLocalDate(r.created_at) === date)
    .reduce((a, r) => a + r.refund_amount, 0)
  return sales - refunds
}

/** Rapport tel que l'API le renvoie : retours faits après son envoi signalés à part. */
function presentReport(db: DemoDb, r: DailyReport): DailyReport {
  const late = r.submitted_at && ['submitted', 'validated'].includes(r.status)
    ? db.sale_returns.filter((x) => x.store_id === r.store_id && toLocalDate(x.created_at) === r.report_date && x.created_at > r.submitted_at!)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
    : []
  return { ...clone(r), late_returns: { amount: late.reduce((a, x) => a + x.refund_amount, 0), references: late.map((x) => x.reference) } }
}

/** Retour tel que l'API le renvoie : client de la vente joint (téléphone masqué sans « Clients : consulter »). */
/* ---------------- Corrections de stock (mêmes règles que CorrectionService de l'API) ---------------- */

/** Stock d'un article dans une boutique, moins ce que les transferts en route y réservent. */
function available(db: DemoDb, storeId: string, productId: string, ignoreTransferId: string | null = null) {
  const stock = db.inventory.find((i) => i.store_id === storeId && i.product_id === productId)?.quantity ?? 0
  const reserved = db.transfers
    .filter((t) => t.status === 'in_transit' && t.source_store_id === storeId && t.id !== ignoreTransferId)
    .flatMap((t) => t.items)
    .filter((x) => x.product_id === productId)
    .reduce((a, x) => a + x.quantity, 0)
  return stock - reserved
}

/** Applique l'écart (« boutique|article » → quantité) : retraits contrôlés d'abord, puis ajouts. */
function applyDeltas(db: DemoDb, old: Record<string, number>, next: Record<string, number>, c: DemoCorrection, ref: { lot: string | null; expiry: string | null; reference: string | null }, ignoreTransferId: string | null = null) {
  const deltas = [...new Set([...Object.keys(old), ...Object.keys(next)])]
    .map((k) => [k, (next[k] ?? 0) - (old[k] ?? 0)] as const)
    .filter(([, d]) => d !== 0)
    .sort((a, b) => a[1] - b[1])
  for (const [key, d] of deltas) {
    const [storeId, productId] = key.split('|')
    if (d < 0) {
      const avail = available(db, storeId, productId, ignoreTransferId)
      if (avail + d < 0) {
        const name = db.products.find((p) => p.id === productId)?.name ?? 'produit'
        const store = db.stores.find((s) => s.id === storeId)?.name ?? 'la boutique'
        throw new Error(`Stock insuffisant pour corriger « ${name} » : ${Math.max(0, avail)} disponible(s) dans ${store}`)
      }
    }
    applyMovement({
      product_id: productId, store_id: storeId, user_id: c.user_id, type: 'correction', quantity: d, reason: c.reason,
      lot_number: ref.lot, expiry_date: ref.expiry, reference: ref.reference, correction_id: c.id,
    })
  }
}

function lastCorrection(db: DemoDb, key: 'movement_id' | 'transfer_id', id: string) {
  return db.stock_corrections.find((c) => c[key] === id) ?? null
}

function entryVersion(db: DemoDb, m: StockMovement): EntryVersion {
  const last = lastCorrection(db, 'movement_id', m.id)
  return last ? (last.after as EntryVersion) : {
    product_id: m.product_id, store_id: m.store_id, quantity: m.quantity, lot_number: m.lot_number ?? '',
    expiry_date: m.expiry_date, reference: m.reference,
  }
}

function presentMovement(db: DemoDb, m: StockMovement): StockMovement {
  const last = m.type === 'entry' ? lastCorrection(db, 'movement_id', m.id) : null
  return {
    ...m, correction_id: m.correction_id ?? null, corrected_at: last?.created_at ?? null, corrected_by: last?.user_id ?? null,
    current: last ? (last.after as EntryVersion) : null,
  }
}

function checkReason(reason: string) {
  const r = reason.trim()
  if (!r) throw new Error('Indiquez la raison de la correction.')
  if (r.length < 3) throw new Error('La raison doit faire au moins 3 caractères.')
  return r.slice(0, 255)
}

function hasHistory(db: DemoDb, productId: string) {
  return db.movements.some((m) => m.product_id === productId)
    || db.sales.some((s) => s.items.some((i) => i.product_id === productId))
    || db.transfers.some((t) => t.items.some((i) => i.product_id === productId))
    || db.sale_returns.some((r) => r.items.some((i) => i.product_id === productId))
    || db.inventory.some((i) => i.product_id === productId && i.quantity !== 0)
}

/** Exécute une correction : tout ou rien. */
function atomically<T>(run: (db: DemoDb) => T): T {
  const snapshot = structuredClone(load())
  try {
    return run(load())
  } catch (e) {
    cache = snapshot
    throw e
  }
}

function transferCheck(user: Profile, db: DemoDb, t: Transfer, input: TransferCorrectionInput) {
  if (input.dest_store_id === t.source_store_id) throw new Error('Boutiques source et destination identiques.')
  if (!db.stores.some((s) => s.id === input.dest_store_id && !s.deleted_at)) throw new Error('Boutique introuvable ou supprimée.')
  if (!input.items.length) throw new Error('Ajoutez au moins un article.')
  if (new Set(input.items.map((i) => i.product_id)).size !== input.items.length) throw new Error('Un article apparaît deux fois.')
  ;[t.source_store_id, t.dest_store_id, input.dest_store_id].forEach((s) => requireStore(user, s))
  return { dest_store_id: t.dest_store_id, items: t.items.map((i) => ({ ...i })) }
}

function describeTransfer(db: DemoDb, v: { dest_store_id: string; items: { product_id: string; quantity: number }[] }) {
  const lines = v.items.map((i) => `${i.quantity} × ${db.products.find((p) => p.id === i.product_id)?.name ?? '?'}`)
  return `${lines.join(', ')} vers ${db.stores.find((s) => s.id === v.dest_store_id)?.name ?? '?'}`
}

function presentReturn(db: DemoDb, r: DemoReturn, user: Profile): SaleReturn {
  const sale = db.sales.find((s) => s.id === r.sale_id)
  const c = sale?.customer_id ? db.customers.find((x) => x.id === sale.customer_id) : undefined
  return {
    ...clone(r),
    customer: c && !c.erased_at ? { id: c.id, name: c.name, phone: can(user, 'customers.view') ? c.phone : maskPhone(c.phone), points: c.points } : null,
  }
}

function toLocalDate(iso: string) {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/* ---------------- Distributeurs (mêmes règles que DistributorService de l'API) ---------------- */

/** Magasins centraux du périmètre (null = tous). */
function warehouseScope(db: DemoDb, user: Profile): string[] | null {
  const scope = storeScope(user)
  return scope === null ? null : db.stores.filter((s) => isWarehouse(s) && scope.includes(s.id)).map((s) => s.id)
}

const round2 = (n: number) => Math.round(n * 100) / 100

function distributorTables(db: DemoDb) {
  db.distributors ??= []
  db.distributor_stock ??= []
  db.distributor_operations ??= []
  return db
}

function presentDistributor(db: DemoDb, d: DemoDistributor, scope: string[] | null): Distributor {
  const inScopeW = (w: string) => scope === null || scope.includes(w)
  const ops = db.distributor_operations.filter((o) => o.distributor_id === d.id && !o.cancelled_at && inScopeW(o.warehouse_id))
  const stock = db.distributor_stock.filter((s) => s.distributor_id === d.id && s.quantity > 0 && inScopeW(s.warehouse_id))
  const cost = (pid: string) => db.products.find((p) => p.id === pid)?.purchase_price ?? 0
  return {
    ...d,
    balance: Math.round(ops.reduce((a, o) => a + o.amount_due - o.amount_paid, 0)),
    held_units: stock.reduce((a, s) => a + s.quantity, 0),
    held_value: Math.round(stock.reduce((a, s) => a + s.quantity * s.unit_net_price, 0)),
    held_cost: Math.round(stock.reduce((a, s) => a + s.quantity * cost(s.product_id), 0)),
  }
}

function presentDistributorOp(db: DemoDb, o: DemoDistributorOperation): DistributorOperation {
  const { created_by, cancelled_by, ...rest } = o
  const name = (pid: string) => db.products.find((p) => p.id === pid)?.name ?? ''
  return {
    ...rest, created_by_name: userName(db, created_by), cancelled_by_name: cancelled_by ? userName(db, cancelled_by) : null,
    items: o.items.map((i) => ({ ...i, product_name: name(i.product_id) })),
  }
}

/** Contrôles communs ; lignes fusionnées par produit. */
function distributorGuard(db: DemoDb, user: Profile, id: string, warehouseId: string, items: { product_id: string; quantity: number }[], required: boolean) {
  guard(user, 'distributors.manage')
  if (warehouseScope(db, user)?.length === 0) throw new Error('Le magasin central est hors de votre périmètre.')
  requireStore(user, warehouseId)
  const d = db.distributors.find((x) => x.id === id)
  if (!d) throw new Error('Distributeur introuvable.')
  if (!d.is_active) throw new Error('Distributeur archivé.')
  if (!db.stores.some((s) => s.id === warehouseId && isWarehouse(s) && !s.deleted_at)) throw new Error('Choisissez un magasin central.')
  const merged = new Map<string, number>()
  for (const it of items) {
    if (it.quantity < 0) throw new Error('Les quantités doivent être positives.')
    if (it.quantity > 0) merged.set(it.product_id, (merged.get(it.product_id) ?? 0) + Math.floor(it.quantity))
  }
  if (required && !merged.size) throw new Error('Ajoutez au moins un article.')
  return { d, lines: [...merged].map(([product_id, quantity]) => ({ product_id, quantity })) }
}

function heldRow(db: DemoDb, d: DemoDistributor, warehouseId: string, productId: string, need: number) {
  const row = db.distributor_stock.find((s) => s.distributor_id === d.id && s.warehouse_id === warehouseId && s.product_id === productId)
  const have = row?.quantity ?? 0
  if (have < need) {
    const name = db.products.find((p) => p.id === productId)?.name ?? 'produit'
    throw new Error(`Le distributeur n'a que ${have} unité(s) de « ${name} ».`)
  }
  return row!
}

/** Ajoute en main : moyenne pondérée du prix net, arrondie au centime. */
function holdStock(db: DemoDb, d: DemoDistributor, warehouseId: string, productId: string, q: number, net: number) {
  let row = db.distributor_stock.find((s) => s.distributor_id === d.id && s.warehouse_id === warehouseId && s.product_id === productId)
  if (!row) db.distributor_stock.push((row = { id: uid(), distributor_id: d.id, warehouse_id: warehouseId, product_id: productId, quantity: 0, unit_net_price: 0 }))
  row.unit_net_price = row.quantity > 0 ? round2((row.quantity * row.unit_net_price + q * net) / (row.quantity + q)) : round2(net)
  row.quantity += q
}

function releaseStock(row: DemoDistributorStock, q: number, net: number | null = null) {
  const left = row.quantity - q
  if (net !== null && left > 0) row.unit_net_price = Math.max(0, round2((row.quantity * row.unit_net_price - q * net) / left))
  row.quantity = left
  if (left === 0) row.unit_net_price = 0
}

function openOperation(db: DemoDb, user: Profile, d: DemoDistributor, warehouseId: string, type: DemoDistributorOperation['type'], notes?: string | null) {
  const op: DemoDistributorOperation = {
    id: uid(), reference: nextRef('DST', db.distributor_operations.map((o) => o.reference)), distributor_id: d.id, warehouse_id: warehouseId, type,
    amount_due: 0, amount_paid: 0, payment_method: null, payment_provider: null, notes: notes?.trim() || null, created_by: user.id,
    created_at: nowIso(), cancelled_at: null, cancelled_by: null, items: [],
  }
  db.distributor_operations.unshift(op)
  return op
}

function closeOperation(db: DemoDb, op: DemoDistributorOperation, d: DemoDistributor, title: string, message: string) {
  audit('INSERT', 'distributor_operations', op.id, `${title} ${op.reference} (${d.name})`)
  notify({ type: 'distributor', severity: 'info', title, message, store_id: op.warehouse_id, target_roles: ['super_admin', 'store_admin', 'store_manager', 'stock_manager'] })
  commit('distributors', 'inventory', 'movements', 'notifications', 'audit_logs')
  return delay(presentDistributorOp(db, op))
}

const WAREHOUSE_IN_USE = "Des distributeurs ont encore de la marchandise ou un solde sur ce magasin : faites les retours et versements d'abord."

/** Vrai si des distributeurs ont encore de la marchandise ou un solde non nul sur ce magasin. */
function warehouseInUse(db: DemoDb, warehouseId: string) {
  distributorTables(db)
  if (db.distributor_stock.some((s) => s.warehouse_id === warehouseId && s.quantity > 0)) return true
  const ops = db.distributor_operations.filter((o) => o.warehouse_id === warehouseId && !o.cancelled_at)
  return Math.round(ops.reduce((a, o) => a + o.amount_due - o.amount_paid, 0)) !== 0
}

const unitsOf = (lines: { quantity: number }[]) => lines.reduce((a, l) => a + l.quantity, 0)
const fcfa = (n: number) => `${Math.round(n).toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' ')} FCFA`

export const demoApi: DataApi = {
  mode: 'demo',

  /* ---------------- Auth ---------------- */
  async signIn(email, password) {
    const u = load().users.find((x) => !x.deleted_at && x.email.toLowerCase() === email.trim().toLowerCase())
    if (!u || u.password !== password) throw new Error('Email ou mot de passe incorrect.')
    if (!u.is_active) throw new Error('Ce compte est désactivé. Contactez votre administrateur.')
    u.last_login_at = nowIso()
    localStorage.setItem(SESSION_KEY, u.id)
    load().audit_logs.unshift({ id: uid(), user_id: u.id, action: 'LOGIN', entity: 'auth', entity_id: u.id, details: 'Connexion', created_at: nowIso() })
    commit('users')
    return delay(strip(u), 300)
  },
  async signOut() {
    localStorage.removeItem(SESSION_KEY)
  },
  async currentUser() {
    return sessionUser()
  },
  async requestPasswordReset(email) {
    const exists = load().users.some((u) => u.email.toLowerCase() === email.toLowerCase())
    void exists // ne révèle jamais si l'email existe
    return delay(undefined, 400)
  },
  async updatePassword(password) {
    const user = me()
    if (password.length < 8) throw new Error('Le mot de passe doit contenir au moins 8 caractères.')
    const u = load().users.find((x) => x.id === user.id)!
    u.password = password
    commit('users')
  },
  async resetPasswordWithToken() {
    throw new Error('La réinitialisation par email n’est pas disponible en mode démo.')
  },
  async verifySupervisor(email, password) {
    const u = load().users.find((x) => !x.deleted_at && x.email.toLowerCase() === email.trim().toLowerCase())
    if (!u || u.password !== password || !u.is_active) throw new Error('Identifiants superviseur invalides.')
    if (!can(u, 'discount.approve')) throw new Error('Ce compte ne peut pas autoriser une remise.')
    return delay(strip(u), 250)
  },
  async updateOwnProfile(input) {
    const user = me()
    const u = load().users.find((x) => x.id === user.id)!
    Object.assign(u, input)
    commit('users')
    return strip(u)
  },

  /* ---------------- Boutiques & utilisateurs ---------------- */
  async listStores() {
    return delay(clone(load().stores))
  },
  async saveStore(input) {
    const user = me()
    guard(user, 'stores.edit')
    const db = load()
    if (db.stores.some((s) => !s.deleted_at && s.code === input.code && s.id !== input.id)) throw new Error('Ce code boutique existe déjà.')
    if (input.id) {
      const s = db.stores.find((x) => x.id === input.id && !x.deleted_at)
      if (!s) throw new Error('Boutique introuvable ou supprimée.')
      if (isWarehouse(s) && (input.kind ?? 'warehouse') !== 'warehouse' && warehouseInUse(db, s.id)) throw new Error(WAREHOUSE_IN_USE)
      Object.assign(s, input)
      audit('UPDATE', 'stores', s.id, `Modification de ${s.name}`)
      commit('stores', 'audit_logs')
      return clone(s)
    }
    const s = {
      id: uid(), code: '', name: '', address: '', phone: '', email: '', region: '', manager_id: null, is_active: true, kind: 'shop',
      created_at: nowIso(), ...input,
    } as DemoDb['stores'][number]
    db.stores.push(s)
    db.products.forEach((p) =>
      db.inventory.push({ id: uid(), store_id: s.id, product_id: p.id, quantity: 0, min_stock_level: null, updated_at: nowIso() }),
    )
    audit('INSERT', 'stores', s.id, `Création de ${s.name}`)
    commit('stores', 'inventory', 'audit_logs')
    return clone(s)
  },
  async deleteStore(id) {
    const user = me()
    guard(user, 'stores.edit')
    const db = load()
    const s = db.stores.find((x) => x.id === id && !x.deleted_at)
    if (!s) throw new Error('Boutique introuvable ou déjà supprimée.')
    if (isWarehouse(s) && warehouseInUse(db, id)) throw new Error(WAREHOUSE_IN_USE)
    if (db.transfers.some((t) => t.status === 'in_transit' && (t.source_store_id === id || t.dest_store_id === id)))
      throw new Error('Des transferts sont en transit avec cette boutique : réceptionnez-les ou annulez-les d’abord.')
    const assigned = db.users.filter((u) => !u.deleted_at && u.store_id === id)
    if (assigned.length)
      throw new Error(`${assigned.length} utilisateur(s) ont cette boutique comme boutique principale : réaffectez-les ou supprimez-les d’abord.`)
    s.deleted_at = nowIso()
    s.is_active = false
    s.manager_id = null
    db.users.forEach((u) => (u.store_ids = u.store_ids.filter((x) => x !== id)))
    audit('DELETE', 'stores', id, `Suppression de ${s.name} (historique conservé)`)
    commit('stores', 'users', 'inventory', 'audit_logs')
  },
  async listUsers() {
    const user = me()
    if (!can(user, 'users.manage')) guard(user, 'users.view')
    const scope = storeScope(user)
    // Les comptes supprimés restent renvoyés (noms dans l'historique) ; l'écran Utilisateurs les masque.
    const list = load().users.filter(
      (u) => scope === null || (u.store_id && scope.includes(u.store_id)) || u.id === user.id,
    )
    return delay(list.map(strip))
  },
  async saveUser(input) {
    const user = me()
    guard(user, 'users.manage')
    if (!input.id && user.role !== 'super_admin') throw new Error('Seul le Super Admin crée des comptes')
    const db = load()
    const email = input.email?.trim().toLowerCase()
    if (email && db.users.some((u) => !u.deleted_at && u.email === email && u.id !== input.id)) throw new Error('Cet email est déjà utilisé.')
    if (input.store_id && db.stores.find((s) => s.id === input.store_id)?.deleted_at) throw new Error('Cette boutique a été supprimée.')
    const { password, permissions: _p, permission_overrides: _o, keep_permissions, ...rest } = input
    void _p
    void _o
    if (input.id) {
      const u = db.users.find((x) => x.id === input.id && !x.deleted_at)
      if (!u) throw new Error('Utilisateur introuvable ou supprimé.')
      assertDelegateMayTouch(user, u, rest.store_id)
      if (user.role !== 'super_admin') {
        if (rest.role && rest.role !== u.role) throw new Error('Seul le Super Admin attribue les rôles')
        delete rest.store_ids // le délégué ne règle pas les boutiques supplémentaires
      }
      if (u.role === 'super_admin' && rest.role && rest.role !== 'super_admin' && activeSuperAdmins(db) <= 1)
        throw new Error('Impossible de retirer le rôle du dernier Super Admin.')
      const oldRole = u.role
      Object.assign(u, rest, email ? { email } : {})
      if (password) u.password = password
      audit('UPDATE', 'users', u.id, `Modification du compte ${u.email}`)
      const before = db.user_permissions[u.id]
      if (u.role !== oldRole && before) {
        const after = keep_permissions && u.role !== 'super_admin' ? normalizeOverrides(u.role, db.role_permissions, before) : {}
        storeOverrides(db, u.id, after)
        audit('UPDATE', 'user_permissions', u.id, `Droits de ${u.first_name} ${u.last_name} après changement de rôle : ${Object.keys(after).length ? `conservés (${describeOverrides({}, after)})` : 'effacés'}`)
      }
      commit('users', 'audit_logs')
      return strip(u)
    }
    if (!password || password.length < 8) throw new Error('Mot de passe initial : 8 caractères minimum.')
    const u = {
      id: uid(), first_name: '', last_name: '', email: email ?? '', phone: null, role: 'cashier' as Role, store_id: null,
      store_ids: [], is_active: true, last_login_at: null, created_at: nowIso(), ...rest, password,
    }
    u.email = email ?? ''
    db.users.push(u)
    audit('INSERT', 'users', u.id, `Création du compte ${u.email} (${u.role})`)
    commit('users', 'audit_logs')
    return strip(u)
  },
  async setUserActive(id, active) {
    const user = me()
    guard(user, 'users.manage')
    if (id === user.id) throw new Error('Vous ne pouvez pas désactiver votre propre compte.')
    const u = load().users.find((x) => x.id === id && !x.deleted_at)
    if (!u) throw new Error('Utilisateur introuvable ou supprimé.')
    assertDelegateMayTouch(user, u)
    u.is_active = active
    audit(active ? 'ENABLE' : 'DISABLE', 'users', id, `${active ? 'Réactivation' : 'Désactivation'} de ${u.email}`)
    commit('users', 'audit_logs')
  },
  async deleteUser(id) {
    const user = me()
    guard(user, 'users.manage')
    if (id === user.id) throw new Error('Vous ne pouvez pas supprimer votre propre compte.')
    const db = load()
    const u = db.users.find((x) => x.id === id && !x.deleted_at)
    if (!u) throw new Error('Utilisateur introuvable ou déjà supprimé.')
    assertDelegateMayTouch(user, u)
    if (u.role === 'super_admin' && u.is_active && activeSuperAdmins(db) <= 1)
      throw new Error('Impossible de supprimer le dernier Super Admin.')
    const email = u.email
    u.deleted_at = nowIso()
    u.is_active = false
    u.email = `supprime-${u.id.slice(-8)}@supprime.local` // libère l'email pour un nouveau compte
    db.stores.forEach((s) => s.manager_id === id && (s.manager_id = null))
    audit('DELETE', 'users', id, `Suppression du compte ${email} (historique conservé)`)
    commit('users', 'stores', 'audit_logs')
  },

  /* ---------------- Rôles et droits ---------------- */
  async getPermissions() {
    guard(me(), 'roles.manage')
    const db = load()
    return delay({
      catalog: clone(PERMISSION_CATALOG),
      matrix: { ...clone(db.role_permissions), super_admin: PERMISSION_CATALOG.map((p) => p.key) },
      defaults: defaultRoleMatrix(),
    })
  },
  async saveRolePermissions(role, permissions) {
    guard(me(), 'roles.manage')
    writeRole(role, [...new Set(permissions)])
    return delay(undefined)
  },
  async resetRolePermissions(role) {
    guard(me(), 'roles.manage')
    checkRole(role)
    writeRole(role, defaultRoleMatrix()[role], ' (valeurs par défaut)')
    return delay(undefined)
  },
  async saveUserPermissions(id, overrides) {
    guard(me(), 'roles.manage')
    const db = load()
    const u = db.users.find((x) => x.id === id && !x.deleted_at)
    if (!u) throw new Error('Utilisateur introuvable ou supprimé.')
    if (u.role === 'super_admin') throw new Error('Le Super Admin a toujours tous les droits : ils ne se modifient pas.')
    Object.entries(overrides).forEach(([p, g]) => g !== undefined && checkPerm(p, g))
    const before = db.user_permissions[id] ?? {}
    const after = normalizeOverrides(u.role, db.role_permissions, overrides)
    storeOverrides(db, id, after)
    if (describeOverrides(before, after) !== 'aucun changement')
      audit('UPDATE', 'user_permissions', id, `Droits de ${u.first_name} ${u.last_name} : ${describeOverrides(before, after)}`)
    commit('users', 'audit_logs')
    return delay(strip(u))
  },
  async getWhatsAppStatus() {
    guard(me(), 'users.manage')
    return { enabled: false }
  },
  async sendWhatsAppTest(): Promise<{ sent_to: string }> {
    guard(me(), 'users.manage')
    throw new Error('Non disponible en mode démo : WhatsApp fonctionne avec le serveur Laravel une fois Meta configuré.')
  },

  /* ---------------- Paramètres de la caisse ---------------- */
  async getSalesSettings() {
    me()
    return delay(salesSettingsOut(), 40)
  },
  async saveSalesSettings(input) {
    guard(me(), 'settings.manage')
    const { supervisor_threshold: t, max } = input
    if (!(max >= 0 && max <= 100)) throw new Error('La remise maximale doit être comprise entre 0 et 100 %.')
    if (!(t >= 0 && t <= max)) throw new Error('Le seuil de validation doit être compris entre 0 et la remise maximale.')
    const current = load().sales_settings
    const fields = input.fields ?? current.fields
    const loyalty = input.loyalty ?? current.loyalty
    const err = customerSettingsError(fields, loyalty)
    if (err) throw new Error(err)
    const changedCustomer = JSON.stringify([current.fields, current.loyalty]) !== JSON.stringify([fields, loyalty])
    const days = input.relance?.inactive_days
    if (days !== undefined && !(Number.isInteger(days) && days >= 15 && days <= 365)) throw new Error('Délai avant relance : entre 15 et 365 jours')
    const changedDays = days !== undefined && days !== current.relance.inactive_days
    const message = input.relance?.message?.trim()
    if (message !== undefined && (message.length < RELANCE_MIN || message.length > RELANCE_MAX)) throw new Error('Le message de relance doit faire entre 10 et 500 caractères.')
    const currentMessage = current.relance.message ?? DEFAULT_RELANCE_MESSAGE
    const changedMessage = message !== undefined && message !== currentMessage
    writeSalesSettings((db) => {
      if (days !== undefined) db.sales_settings.relance = { inactive_days: days, message: message ?? currentMessage }
      db.sales_settings.discount = { supervisor_threshold: t, max }
      db.sales_settings.methods = { cash: input.cash, card: input.card }
      db.sales_settings.fields = { ...fields }
      db.sales_settings.loyalty = { ...loyalty }
    })
    audit('UPDATE', 'settings', null,
      `Caisse : validation superviseur au-delà de ${pctLabel(t)} %, remise maximale ${pctLabel(max)} %, Espèces ${input.cash ? 'oui' : 'non'}, Carte ${input.card ? 'oui' : 'non'}`)
    if (changedCustomer) {
      const lv = { hidden: 'masqué', optional: 'facultatif', required: 'obligatoire' }
      audit('UPDATE', 'settings', null,
        `Caisse : téléphone client ${lv[fields.customer_phone]}, nom client ${lv[fields.customer_name]}, référence Mobile Money ${lv[fields.mobile_money_reference]} ; fidélité ${loyalty.enabled ? 'active' : 'inactive'} (1 point pour ${loyalty.xof_per_point} XOF, point à ${loyalty.point_value} XOF, minimum ${loyalty.min_redeem}, validation au-delà de ${loyalty.supervisor_points === null ? 'jamais' : `${loyalty.supervisor_points} points`})`)
    }
    if (changedDays) audit('UPDATE', 'settings', null, `Relance des clients : à rappeler après ${days} jours sans achat`)
    if (changedMessage) audit('UPDATE', 'settings', null, 'Relance des clients : message modifié')
    commit('sales_settings', 'audit_logs')
    return delay(salesSettingsOut())
  },
  async addPaymentProvider(input) {
    guard(me(), 'settings.manage')
    const name = input.name.trim()
    if (name.length < 2 || name.length > 50) throw new Error('Le nom doit compter de 2 à 50 caractères.')
    if (!HEX.test(input.color)) throw new Error('Couleur invalide (format #rrggbb).')
    const code = providerCode(name)
    if (!code || RESERVED_MODE_CODES.includes(code)) throw new Error('Ce nom est réservé : choisissez-en un autre.')
    const db = load()
    const existing = db.sales_settings.providers.find((p) => p.code === code || providerCode(p.name) === code)
    if (existing && !existing.is_active) throw new Error(`L'opérateur ${existing.name} existe déjà, archivé : réactivez-le.`)
    if (existing) throw new Error(`L'opérateur ${existing.name} existe déjà.`)
    const provider = { code, name, color: input.color.toLowerCase(), is_active: true, sort: Math.max(-1, ...db.sales_settings.providers.map((p) => p.sort)) + 1 }
    db.sales_settings.providers.push(provider)
    audit('INSERT', 'payment_providers', code, `Opérateur Mobile Money ajouté : ${name}`)
    commit('sales_settings', 'audit_logs')
    return delay(clone(provider))
  },
  async updatePaymentProvider(code, patch) {
    guard(me(), 'settings.manage')
    if (patch.name !== undefined && (patch.name.trim().length < 2 || patch.name.trim().length > 50))
      throw new Error('Le nom doit compter de 2 à 50 caractères.')
    if (patch.color !== undefined && !HEX.test(patch.color)) throw new Error('Couleur invalide (format #rrggbb).')
    const db = load()
    if (!db.sales_settings.providers.some((p) => p.code === code)) throw new Error('Opérateur introuvable.')
    writeSalesSettings((d) => {
      const p = d.sales_settings.providers.find((x) => x.code === code)!
      Object.assign(p, patch, patch.name !== undefined ? { name: patch.name.trim() } : {}, patch.color ? { color: patch.color.toLowerCase() } : {})
    })
    const p = load().sales_settings.providers.find((x) => x.code === code)!
    const what = patch.is_active === false ? 'archivé' : patch.is_active === true ? 'réactivé' : 'modifié'
    audit('UPDATE', 'payment_providers', code, `Opérateur Mobile Money ${what} : ${p.name}`)
    commit('sales_settings', 'audit_logs')
    return delay(clone(p))
  },
  async saveStoreExclusions(storeId, modes) {
    guard(me(), 'settings.manage')
    const db = load()
    const store = db.stores.find((s) => s.id === storeId)
    if (!store) throw new Error('Boutique introuvable.')
    const known = ['cash', 'card', ...db.sales_settings.providers.map((p) => p.code)]
    const list = [...new Set(modes)]
    if (list.some((m) => !known.includes(m))) throw new Error('Mode de paiement inconnu.')
    const rank = [...activeProviders(db.sales_settings), ...db.sales_settings.providers.filter((p) => !p.is_active)].map((p) => p.code).concat('cash', 'card')
    list.sort((a, b) => rank.indexOf(a) - rank.indexOf(b))
    writeSalesSettings((d) => {
      if (list.length) d.sales_settings.exclusions[storeId] = list
      else delete d.sales_settings.exclusions[storeId]
    })
    audit('UPDATE', 'store_payment_exclusions', storeId,
      list.length ? `Modes retirés à ${store.name} : ${list.join(', ')}` : `Tous les modes de paiement proposés à ${store.name}`)
    commit('sales_settings', 'audit_logs')
    return delay(salesSettingsOut())
  },

  /* ---------------- Référentiels ---------------- */
  async listCategories() {
    return delay(clone(load().categories))
  },
  async saveCategory(input) {
    guard(me(), 'catalog.settings')
    const db = load()
    if (input.id) {
      const c = db.categories.find((x) => x.id === input.id)!
      Object.assign(c, input)
      commit('categories')
      return clone(c)
    }
    const c = { id: uid(), name: '', code: '', parent_id: null, family: 'cosmetic' as ProductFamily, ...input }
    c.code = c.code.toUpperCase().slice(0, 3)
    db.categories.push(c)
    commit('categories')
    return clone(c)
  },
  async deleteCategory(id) {
    guard(me(), 'catalog.settings')
    const db = load()
    if (db.products.some((p) => p.category_id === id)) throw new Error('Catégorie utilisée par des produits.')
    db.categories = db.categories.filter((c) => c.id !== id)
    commit('categories')
  },
  async listSuppliers() {
    return delay(clone(load().suppliers))
  },
  async saveSupplier(input) {
    guard(me(), 'catalog.settings')
    const db = load()
    if (input.id) {
      const s = db.suppliers.find((x) => x.id === input.id)!
      Object.assign(s, input)
      commit('suppliers')
      return clone(s)
    }
    const s = { id: uid(), name: '', contact_name: '', phone: '', email: '', address: '', ...input }
    db.suppliers.push(s)
    commit('suppliers')
    return clone(s)
  },
  async deleteSupplier(id) {
    guard(me(), 'catalog.settings')
    const db = load()
    if (db.products.some((p) => p.supplier_id === id)) throw new Error('Fournisseur associé à des produits.')
    db.suppliers = db.suppliers.filter((c) => c.id !== id)
    commit('suppliers')
  },

  /* ---------------- Produits ---------------- */
  async listProducts() {
    const db = load()
    return delay(clone(db.products.map((p) => ({ ...p, family: familyOf(db, p), deletable: !hasHistory(db, p.id) }))))
  },
  async deleteProduct(id) {
    guard(me(), 'products.delete')
    const db = load()
    const p = db.products.find((x) => x.id === id)
    if (!p) throw new Error('Produit introuvable.')
    if (!hasHistory(db, id)) {
      db.inventory = db.inventory.filter((i) => i.product_id !== id)
      db.products = db.products.filter((x) => x.id !== id)
      audit('DELETE', 'products', id, `Suppression de ${p.name} (${p.sku}), jamais utilisé`)
      commit('products', 'inventory', 'audit_logs')
      return delay('deleted' as const)
    }
    if (!p.is_active) throw new Error('Ce produit est déjà retiré du catalogue.')
    p.is_active = false
    audit('ARCHIVE', 'products', id, `Retrait du catalogue de ${p.name} (${p.sku}) : historique conservé`)
    commit('products', 'audit_logs')
    return delay('archived' as const)
  },
  async purgeProduct(id, confirm) {
    guard(me(), 'products.delete')
    const db = load()
    const p = db.products.find((x) => x.id === id)
    if (!p) throw new Error('Produit introuvable.')
    if (p.is_active) throw new Error('Retirez d’abord le produit du catalogue (Supprimer), puis supprimez-le définitivement.')
    const norm = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase()
    if (norm(confirm ?? '') !== norm(p.name))
      throw new Error(`Tapez exactement le nom du produit « ${p.name} » pour confirmer : rien n’a été effacé.`)
    const moves = new Set(db.movements.filter((m) => m.product_id === id).map((m) => m.id))
    const touched = new Set(db.transfers.filter((t) => t.items.some((i) => i.product_id === id)).map((t) => t.id))
    db.transfers.forEach((t) => { if (touched.has(t.id)) t.items = t.items.filter((i) => i.product_id !== id) })
    const empty = new Set(db.transfers.filter((t) => touched.has(t.id) && t.items.length === 0).map((t) => t.id))
    const before = db.stock_corrections.length
    db.stock_corrections = db.stock_corrections.filter((c) => !(c.movement_id && moves.has(c.movement_id)) && !(c.transfer_id && empty.has(c.transfer_id)))
    db.transfers = db.transfers.filter((t) => !empty.has(t.id))
    db.movements = db.movements.filter((m) => !moves.has(m.id))
    let lines = 0
    db.sales.forEach((s) => s.items.forEach((i) => { if (i.product_id === id) { i.product_id = null; lines++ } }))
    db.sale_returns.forEach((r) => r.items.forEach((i) => { if (i.product_id === id) i.product_id = null }))
    db.inventory = db.inventory.filter((i) => i.product_id !== id)
    db.products = db.products.filter((x) => x.id !== id)
    audit('PURGE', 'products', id, `Suppression définitive de ${p.name} (${p.sku}) : ${moves.size} mouvement(s), ${empty.size} transfert(s) vidé(s), ${before - db.stock_corrections.length} correction(s) effacés ; ${lines} ligne(s) de vente conservée(s) sans lien`)
    commit('*')
    return delay(undefined)
  },
  async saveProduct(input) {
    const user = me()
    guard(user, 'products.edit')
    const db = load()
    if ((input.purchase_price ?? 0) < 0) throw new Error('Prix d’achat invalide.')
    const current = input.id ? db.products.find((x) => x.id === input.id) : undefined
    const taken = (code: string) => db.products.some((p) => p.id !== input.id && (p.barcode === code || p.pack_barcode === code))
    if (input.barcode && taken(input.barcode)) throw new Error('Ce code-barres est déjà attribué.')
    // Vente au carton : au moins 2 unités et un prix ; sans carton, prix et code-barres du carton effacés
    const packSize = 'pack_size' in input ? input.pack_size ?? null : current?.pack_size ?? null
    if (packSize === null) Object.assign(input, { pack_size: null, pack_price: null, pack_barcode: null })
    else {
      if (packSize < 2 || packSize > 1000 || !Number.isInteger(packSize)) throw new Error('Un carton contient au moins 2 unités.')
      const packPrice = 'pack_price' in input ? input.pack_price : current?.pack_price
      if (!packPrice || packPrice <= 0) throw new Error('Prix du carton obligatoire.')
      const packCode = input.pack_barcode || null
      if (packCode) {
        if (taken(packCode)) throw new Error('Ce code-barres est déjà attribué.')
        if (packCode === ('barcode' in input ? input.barcode : current?.barcode)) throw new Error('Le code-barres du carton doit différer de celui de l’unité.')
      }
    }
    if (input.id) {
      const p = db.products.find((x) => x.id === input.id)!
      const changes: string[] = []
      if (input.selling_price !== undefined && input.selling_price !== p.selling_price)
        changes.push(`Prix de vente : ${p.selling_price} → ${input.selling_price}`)
      if (input.purchase_price !== undefined && input.purchase_price !== p.purchase_price)
        changes.push(`Prix d’achat : ${p.purchase_price} → ${input.purchase_price}`)
      const { family: _f, deletable: _d, ...rest } = input
      Object.assign(p, rest)
      audit('UPDATE', 'products', p.id, changes.join(' · ') || `Modification de ${p.name}`)
      commit('products', 'audit_logs')
      return clone({ ...p, family: familyOf(db, p) })
    }
    const cat = db.categories.find((c) => c.id === input.category_id)
    const p: Product = {
      id: uid(), sku: generateSku(cat?.code ?? 'GEN', db.products.map((x) => x.sku)), barcode: null, name: '', brand: '',
      description: '', packaging: '', category_id: null, supplier_id: null, purchase_price: 0, selling_price: 0, vat_rate: 18,
      min_stock_level: 5, image_url: null, is_active: true, created_at: nowIso(), ...input,
    } as Product
    if (!input.sku) p.sku = generateSku(cat?.code ?? 'GEN', db.products.map((x) => x.sku))
    db.products.push(p)
    db.stores.forEach((s) =>
      db.inventory.push({ id: uid(), store_id: s.id, product_id: p.id, quantity: 0, min_stock_level: null, updated_at: nowIso() }),
    )
    audit('INSERT', 'products', p.id, `Création de ${p.name} (${p.sku})`)
    commit('products', 'inventory', 'audit_logs')
    return clone({ ...p, family: familyOf(db, p) })
  },
  async uploadProductImage(file) {
    if (file.size > 1_500_000) throw new Error('Image trop lourde pour le mode démo (1,5 Mo max).')
    return new Promise((res, rej) => {
      const reader = new FileReader()
      reader.onload = () => res(String(reader.result))
      reader.onerror = () => rej(new Error('Lecture du fichier impossible.'))
      reader.readAsDataURL(file)
    })
  },

  /* ---------------- Stock ---------------- */
  async listInventory() {
    const user = me()
    // La caisse lit les quantités même sans « Stock : consulter ».
    if (!can(user, 'inventory.view')) guard(user, 'pos')
    const scope = storeScope(user)
    return delay(clone(load().inventory.filter((i) => scope === null || scope.includes(i.store_id))))
  },
  async setStoreMinLevel(storeId, productId, min) {
    const user = me()
    guard(user, 'inventory.adjust')
    requireStore(user, storeId)
    const inv = load().inventory.find((i) => i.store_id === storeId && i.product_id === productId)
    if (inv) inv.min_stock_level = min
    commit('inventory')
  },
  async listMovements(limit = 500) {
    const user = me()
    guard(user, 'inventory.view')
    const scope = storeScope(user)
    const db = load()
    return delay(clone(db.movements.filter((m) => scope === null || scope.includes(m.store_id)).slice(0, limit).map((m) => presentMovement(db, m))))
  },
  async listStockEvents(cursor) {
    const scope = storeScope(me())
    const db = load()
    const mine = db.movements.filter((m) => scope === null || scope.includes(m.store_id)) // du plus récent au plus ancien
    const cursorOf = (m?: StockMovement) => ({ since: m?.created_at ?? '', id: m?.id ?? '' })
    if (!cursor) return delay({ cursor: cursorOf(mine[0]), events: [] })
    const idx = mine.findIndex((m) => m.id === cursor.id)
    const fresh = (idx >= 0 ? mine.slice(0, idx) : mine.filter((m) => m.created_at > cursor.since)).slice(0, 50).reverse()
    const events: StockEvent[] = fresh.map((m) => {
      const u = db.users.find((x) => x.id === m.user_id)
      return {
        id: m.id, type: m.type, quantity: m.quantity,
        product_name: db.products.find((p) => p.id === m.product_id)?.name ?? '',
        store_id: m.store_id, store_name: db.stores.find((s) => s.id === m.store_id)?.name ?? '',
        user_id: m.user_id ?? null, user_name: u ? `${u.first_name} ${u.last_name}` : '',
        reference: m.reference ?? null, created_at: m.created_at,
      }
    })
    return delay({ cursor: fresh.length ? cursorOf(fresh[fresh.length - 1]) : cursor, events })
  },
  async resetSystem(password, confirm) {
    const user = me()
    guard(user, 'system.reset')
    const db = load()
    if (db.users.find((u) => u.id === user.id)?.password !== password) throw new Error('Mot de passe incorrect : rien n’a été effacé.')
    if (confirm.trim() !== 'REPARTIR A ZERO') throw new Error('Tapez exactement « REPARTIR A ZERO » pour confirmer : rien n’a été effacé.')
    const counts = `${db.products.length} produit(s), ${db.sales.length} vente(s), ${db.movements.length} mouvement(s), ${db.transfers.length} transfert(s) effacés`
    Object.assign(db, {
      products: [], inventory: [], movements: [], transfers: [], sales: [], daily_reports: [], notifications: [],
      customer_points: [], sale_returns: [], return_requests: [], stock_corrections: [], distributor_stock: [], distributor_operations: [],
    })
    db.customers.forEach((c) => (c.points = 0))
    audit('RESET', 'system', null, `Remise à zéro par ${user.first_name} ${user.last_name} : ${counts} ; boutiques, utilisateurs, catégories, fournisseurs et clients conservés`)
    commit('*')
    return delay(undefined)
  },
  async listDistributors() {
    const user = me()
    if (!can(user, 'distributors.view') && !can(user, 'catalog.settings')) throw new Error('Action non autorisée pour votre rôle (RLS).')
    const db = distributorTables(load())
    const scope = warehouseScope(db, user)
    return delay(
      db.distributors
        .filter((d) => {
          if (scope === null) return true
          const ops = db.distributor_operations.filter((o) => o.distributor_id === d.id)
          return !ops.length || ops.some((o) => scope.includes(o.warehouse_id))
        })
        .sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name))
        .map((d) => presentDistributor(db, d, scope)),
    )
  },
  async saveDistributor(input) {
    const user = me()
    guard(user, 'catalog.settings')
    const db = distributorTables(load())
    const name = (input.name ?? '').trim()
    if (!name) throw new Error('Le nom est obligatoire.')
    const rate = Number(input.discount_rate ?? 0)
    if (!(rate >= 0 && rate <= 90)) throw new Error('La remise doit être comprise entre 0 et 90 %.')
    const fields = {
      name, contact_name: input.contact_name?.trim() ?? '', phone: input.phone?.trim() ?? '', address: input.address?.trim() ?? '',
      discount_rate: rate, ...(input.is_active !== undefined ? { is_active: input.is_active } : {}),
    }
    let d = input.id ? db.distributors.find((x) => x.id === input.id) : undefined
    if (input.id && !d) throw new Error('Distributeur introuvable.')
    if (d) Object.assign(d, fields)
    else db.distributors.push((d = { id: uid(), is_active: true, created_at: nowIso(), ...fields }))
    audit(input.id ? 'UPDATE' : 'INSERT', 'distributors', d.id, `${input.id ? 'Modification' : 'Création'} du distributeur ${d.name} (remise ${d.discount_rate} %)`)
    commit('distributors', 'audit_logs')
    return delay(presentDistributor(db, d, null))
  },
  async deleteDistributor(id) {
    const user = me()
    guard(user, 'catalog.settings')
    const db = distributorTables(load())
    const d = db.distributors.find((x) => x.id === id)
    if (!d) throw new Error('Distributeur introuvable.')
    if (db.distributor_operations.some((o) => o.distributor_id === id)) {
      d.is_active = false
      audit('UPDATE', 'distributors', id, `Distributeur archivé : ${d.name}`)
      commit('distributors', 'audit_logs')
      return delay('archived' as const)
    }
    db.distributors = db.distributors.filter((x) => x.id !== id)
    audit('DELETE', 'distributors', id, `Distributeur supprimé : ${d.name}`)
    commit('distributors', 'audit_logs')
    return delay('deleted' as const)
  },
  async getDistributor(id) {
    const user = me()
    guard(user, 'distributors.view')
    const db = distributorTables(load())
    const scope = warehouseScope(db, user)
    if (scope !== null && !scope.length) throw new Error('Le magasin central est hors de votre périmètre.')
    const d = db.distributors.find((x) => x.id === id)
    if (!d) throw new Error('Distributeur introuvable.')
    const inS = (w: string) => scope === null || scope.includes(w)
    return delay({
      distributor: presentDistributor(db, d, scope),
      stock: db.distributor_stock
        .filter((s) => s.distributor_id === id && s.quantity > 0 && inS(s.warehouse_id))
        .map((s) => ({ warehouse_id: s.warehouse_id, product_id: s.product_id, product_name: db.products.find((p) => p.id === s.product_id)?.name ?? '', quantity: s.quantity, unit_net_price: s.unit_net_price })),
      operations: db.distributor_operations
        .filter((o) => o.distributor_id === id && inS(o.warehouse_id))
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.reference.localeCompare(a.reference))
        .map((o) => presentDistributorOp(db, o)),
    })
  },
  async consignToDistributor(id, input) {
    const user = me()
    return atomically((db) => {
      distributorTables(db)
      const { d, lines } = distributorGuard(db, user, id, input.warehouse_id, input.items, true)
      for (const l of lines) {
        const avail = available(db, input.warehouse_id, l.product_id)
        if (avail < l.quantity) throw new Error(`Stock disponible insuffisant pour « ${db.products.find((p) => p.id === l.product_id)?.name ?? 'produit'} » (${avail}).`)
      }
      const op = openOperation(db, user, d, input.warehouse_id, 'consign', input.notes)
      for (const l of lines) {
        const price = round2(db.products.find((p) => p.id === l.product_id)?.selling_price ?? 0)
        const net = round2(price * (1 - d.discount_rate / 100))
        applyMovement({ product_id: l.product_id, store_id: input.warehouse_id, user_id: user.id, type: 'consign_out', quantity: -l.quantity, reason: `Dépôt-vente ${d.name}`, lot_number: null, expiry_date: null, reference: op.reference })
        holdStock(db, d, input.warehouse_id, l.product_id, l.quantity, net)
        op.items.push({ product_id: l.product_id, quantity: l.quantity, unit_price: price, discount_rate: d.discount_rate, unit_net_price: net })
      }
      return closeOperation(db, op, d, 'Marchandise confiée', `${op.reference} : ${unitsOf(lines)} unité(s) confiée(s) à ${d.name}.`)
    })
  },
  async returnFromDistributor(id, input) {
    const user = me()
    return atomically((db) => {
      distributorTables(db)
      const { d, lines } = distributorGuard(db, user, id, input.warehouse_id, input.items, true)
      const rows = lines.map((l) => heldRow(db, d, input.warehouse_id, l.product_id, l.quantity))
      const op = openOperation(db, user, d, input.warehouse_id, 'return', input.notes)
      lines.forEach((l, i) => {
        const net = rows[i].unit_net_price
        applyMovement({ product_id: l.product_id, store_id: input.warehouse_id, user_id: user.id, type: 'consign_return', quantity: l.quantity, reason: `Retour dépôt-vente ${d.name}`, lot_number: null, expiry_date: null, reference: op.reference })
        releaseStock(rows[i], l.quantity)
        op.items.push({ product_id: l.product_id, quantity: l.quantity, unit_price: round2(net / (1 - d.discount_rate / 100)), discount_rate: d.discount_rate, unit_net_price: net })
      })
      return closeOperation(db, op, d, 'Retour distributeur', `${op.reference} : ${unitsOf(lines)} unité(s) rapportée(s) par ${d.name}.`)
    })
  },
  async settleDistributor(id, input) {
    const user = me()
    return atomically((db) => {
      distributorTables(db)
      const { d, lines } = distributorGuard(db, user, id, input.warehouse_id, input.items, false)
      const paid = Number(input.amount_paid ?? 0)
      if (paid < 0) throw new Error('Le montant versé ne peut pas être négatif.')
      if (!lines.length && !(paid > 0)) throw new Error('Indiquez les produits vendus ou le montant versé.')
      if (paid > 0 && !['cash', 'mobile_money'].includes(input.payment_method ?? '')) throw new Error('Choisissez le mode de paiement.')
      const rows = lines.map((l) => heldRow(db, d, input.warehouse_id, l.product_id, l.quantity))
      const op = openOperation(db, user, d, input.warehouse_id, 'settlement', input.notes)
      let due = 0
      lines.forEach((l, i) => {
        const net = rows[i].unit_net_price
        due += l.quantity * net
        releaseStock(rows[i], l.quantity)
        op.items.push({ product_id: l.product_id, quantity: l.quantity, unit_price: round2(net / (1 - d.discount_rate / 100)), discount_rate: d.discount_rate, unit_net_price: net })
      })
      Object.assign(op, {
        amount_due: Math.round(due), amount_paid: Math.round(paid), payment_method: paid > 0 ? input.payment_method : null,
        payment_provider: paid > 0 && input.payment_method === 'mobile_money' ? input.payment_provider ?? null : null,
      })
      return closeOperation(db, op, d, 'Versement distributeur', `${op.reference} : ${d.name} — ventes déclarées ${fcfa(due)}, versé ${fcfa(paid)}.`)
    })
  },
  async cancelDistributorOperation(operationId) {
    const user = me()
    guard(user, 'distributors.manage')
    if (user.role !== 'super_admin') throw new Error('Seul le Super Admin peut annuler une opération.')
    atomically((db) => {
      distributorTables(db)
      const op = db.distributor_operations.find((o) => o.id === operationId)
      if (!op) throw new Error('Opération introuvable.')
      requireStore(user, op.warehouse_id)
      if (op.cancelled_at) throw new Error('Opération déjà annulée.')
      const last = db.distributor_operations
        .filter((o) => o.distributor_id === op.distributor_id && !o.cancelled_at)
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.reference.localeCompare(a.reference))[0]
      if (last?.id !== op.id) throw new Error('Seule la dernière opération peut être annulée.')
      const d = db.distributors.find((x) => x.id === op.distributor_id)!
      const label = `Annulation ${op.reference}`
      for (const it of op.items) {
        if (op.type === 'consign') {
          releaseStock(heldRow(db, d, op.warehouse_id, it.product_id, it.quantity), it.quantity, it.unit_net_price)
          applyMovement({ product_id: it.product_id, store_id: op.warehouse_id, user_id: user.id, type: 'consign_return', quantity: it.quantity, reason: label, lot_number: null, expiry_date: null, reference: op.reference })
        } else {
          if (op.type === 'return') {
            // Ne pas reprendre ce qu'un transfert en route a déjà réservé
            const avail = available(db, op.warehouse_id, it.product_id)
            if (avail < it.quantity) throw new Error(`Stock disponible insuffisant pour « ${db.products.find((p) => p.id === it.product_id)?.name ?? 'produit'} » (${avail}).`)
          }
          if (op.type === 'return')
            applyMovement({ product_id: it.product_id, store_id: op.warehouse_id, user_id: user.id, type: 'consign_out', quantity: -it.quantity, reason: label, lot_number: null, expiry_date: null, reference: op.reference })
          holdStock(db, d, op.warehouse_id, it.product_id, it.quantity, it.unit_net_price)
        }
      }
      Object.assign(op, { cancelled_at: nowIso(), cancelled_by: user.id })
      audit('UPDATE', 'distributor_operations', op.id, `${label} (${d.name})`)
      notify({ type: 'distributor', severity: 'warning', title: 'Opération distributeur annulée', message: `${op.reference} (${d.name}) a été annulée.`, store_id: op.warehouse_id, target_roles: ['super_admin', 'store_admin', 'store_manager', 'stock_manager'] })
      commit('distributors', 'inventory', 'movements', 'notifications', 'audit_logs')
    })
    return delay(undefined)
  },
  async stockEntry(input) {
    const user = me()
    guard(user, 'inventory.move')
    requireStore(user, input.store_id)
    if (input.quantity <= 0) throw new Error('La quantité doit être positive.')
    const db = load()
    lotRule(db, input.product_id, input.lot_number, input.expiry_date)
    if (!db.stores.some((s) => s.kind === 'warehouse' && s.is_active && !s.deleted_at))
      throw new Error("Créez d'abord le magasin central (Administration → Boutiques).")
    const target = db.stores.find((s) => s.id === input.store_id && s.is_active && !s.deleted_at)
    if (!isWarehouse(target)) throw new Error('Les livraisons se réceptionnent au magasin central.')
    applyMovement({
      product_id: input.product_id, store_id: input.store_id, user_id: user.id, type: 'entry', quantity: input.quantity,
      reason: 'Réception marchandise', lot_number: input.lot_number.trim() || null, expiry_date: input.expiry_date, reference: input.reference,
    })
    commit('inventory', 'movements', 'notifications')
  },
  async adjustStock(input) {
    const user = me()
    guard(user, 'inventory.adjust')
    requireStore(user, input.store_id)
    if (!input.quantity) throw new Error('Quantité nulle.')
    applyMovement({
      product_id: input.product_id, store_id: input.store_id, user_id: user.id, type: 'adjustment', quantity: input.quantity,
      reason: `${input.reason}${input.note ? ` — ${input.note}` : ''}`, lot_number: null, expiry_date: null, reference: null,
    })
    audit('ADJUST', 'inventory', input.product_id, `Ajustement ${input.quantity > 0 ? '+' : ''}${input.quantity} (${input.reason})`)
    commit('inventory', 'movements', 'notifications', 'audit_logs')
  },
  async listTransfers() {
    const user = me()
    const scope = storeScope(user)
    return delay(
      clone(
        load()
          .transfers.filter((t) => scope === null || scope.includes(t.source_store_id) || scope.includes(t.dest_store_id))
          .sort((a, b) => b.created_at.localeCompare(a.created_at)),
      ),
    )
  },
  async createTransfer(input) {
    const user = me()
    guard(user, 'transfers.create')
    requireStore(user, input.source_store_id)
    if (input.source_store_id === input.dest_store_id) throw new Error('Boutiques source et destination identiques.')
    const items = input.items.filter((i) => i.quantity > 0)
    if (!items.length) throw new Error('Ajoutez au moins un article.')
    const db = load()
    items.forEach((it) => {
      const inv = db.inventory.find((i) => i.store_id === input.source_store_id && i.product_id === it.product_id)
      const reserved = db.transfers
        .filter((t) => t.status === 'in_transit' && t.source_store_id === input.source_store_id)
        .flatMap((t) => t.items)
        .filter((x) => x.product_id === it.product_id)
        .reduce((a, x) => a + x.quantity, 0)
      if (!inv || inv.quantity - reserved < it.quantity) {
        const p = db.products.find((x) => x.id === it.product_id)
        throw new Error(`Stock disponible insuffisant pour « ${p?.name} » (${(inv?.quantity ?? 0) - reserved}).`)
      }
    })
    const t: Transfer = {
      id: uid(), reference: nextRef('TRF', db.transfers.map((x) => x.reference)), source_store_id: input.source_store_id,
      dest_store_id: input.dest_store_id, status: 'in_transit', notes: input.notes, created_by: user.id, received_by: null,
      created_at: nowIso(), received_at: null, items,
    }
    db.transfers.unshift(t)
    const src = db.stores.find((s) => s.id === t.source_store_id)?.name
    const dst = db.stores.find((s) => s.id === t.dest_store_id)?.name
    notify({ type: 'transfer', severity: 'info', title: 'Transfert en transit', message: `${t.reference} : ${src} → ${dst}. À réceptionner.`, store_id: t.dest_store_id, target_roles: ['super_admin', 'store_admin', 'store_manager', 'stock_manager'] })
    audit('INSERT', 'stock_transfers', t.id, `Expédition ${t.reference}`)
    commit('transfers', 'notifications', 'audit_logs')
    return clone(t)
  },
  async receiveTransfer(id) {
    const user = me()
    guard(user, 'transfers.receive')
    const db = load()
    const t = db.transfers.find((x) => x.id === id)
    if (!t || t.status !== 'in_transit') throw new Error('Transfert introuvable ou déjà traité.')
    requireStore(user, t.dest_store_id)
    // Transaction atomique : on travaille sur une copie et on ne remplace qu'en cas de succès.
    const snapshot = structuredClone(db)
    try {
      t.items.forEach((it) => {
        applyMovement({ product_id: it.product_id, store_id: t.source_store_id, user_id: user.id, type: 'transfer_out', quantity: -it.quantity, reason: null, lot_number: null, expiry_date: null, reference: t.reference })
        applyMovement({ product_id: it.product_id, store_id: t.dest_store_id, user_id: user.id, type: 'transfer_in', quantity: it.quantity, reason: null, lot_number: null, expiry_date: null, reference: t.reference })
      })
      t.status = 'received'
      t.received_by = user.id
      t.received_at = nowIso()
      const units = t.items.reduce((a, it) => a + it.quantity, 0)
      const name = (id: string) => db.stores.find((x) => x.id === id)?.name ?? ''
      notify({
        type: 'stock_in',
        severity: 'info',
        title: 'Transfert réceptionné',
        message: `${t.reference} : ${units} unité(s) (${t.items.length} produit(s)) reçue(s) à ${name(t.dest_store_id)}, en provenance de ${name(t.source_store_id)}.`,
        store_id: t.dest_store_id,
        target_roles: null,
      })
      audit('RECEIVE', 'stock_transfers', t.id, `Réception ${t.reference}`)
    } catch (e) {
      cache = snapshot
      throw e
    }
    commit('transfers', 'inventory', 'movements', 'notifications', 'audit_logs')
  },
  async correctEntry(id, input) {
    const user = me()
    guard(user, 'stock.correct')
    const reason = checkReason(input.reason)
    if (!Number.isInteger(input.quantity) || input.quantity < 0) throw new Error('Quantité invalide.')
    lotRule(load(), input.product_id, input.lot_number, input.expiry_date)
    const out = atomically((db) => {
      const m = db.movements.find((x) => x.id === id)
      if (!m) throw new Error('Mouvement introuvable.')
      if (m.type !== 'entry') throw new Error('Seules les entrées de marchandise se corrigent ici.')
      const before = entryVersion(db, m)
      requireStore(user, before.store_id)
      requireStore(user, input.store_id)
      const after: EntryVersion = {
        product_id: input.product_id, store_id: input.store_id, quantity: input.quantity, lot_number: input.lot_number,
        expiry_date: input.expiry_date ?? null, reference: input.reference ?? null,
      }
      const c: DemoCorrection = { id: uid(), kind: 'entry', movement_id: m.id, transfer_id: null, user_id: user.id, reason, before, after, created_at: nowIso() }
      db.stock_corrections.unshift(c)
      applyDeltas(db, { [`${before.store_id}|${before.product_id}`]: before.quantity }, { [`${after.store_id}|${after.product_id}`]: after.quantity }, c,
        { lot: after.lot_number, expiry: after.expiry_date, reference: after.reference })
      const d = (v: EntryVersion) => `${v.quantity} × ${db.products.find((p) => p.id === v.product_id)?.name ?? '?'} à ${db.stores.find((s) => s.id === v.store_id)?.name ?? '?'} (lot ${v.lot_number})`
      audit('CORRECT', 'stock_movements', m.id, `Correction de l’entrée : ${d(before)} → ${d(after)} — ${reason}`)
      return presentMovement(db, m)
    })
    commit('inventory', 'movements', 'notifications', 'audit_logs')
    return clone(out)
  },
  async editTransfer(id, input) {
    const user = me()
    guard(user, 'stock.correct')
    const reason = checkReason(input.reason)
    if (input.items.some((i) => !Number.isInteger(i.quantity) || i.quantity < 1)) throw new Error('Quantité invalide (au moins 1).')
    const out = atomically((db) => {
      const t = db.transfers.find((x) => x.id === id)
      if (!t) throw new Error('Transfert introuvable.')
      if (t.status !== 'in_transit') throw new Error('Seuls les transferts en transit se modifient.')
      const before = transferCheck(user, db, t, input)
      input.items.forEach((it) => {
        const avail = available(db, t.source_store_id, it.product_id, t.id)
        if (avail < it.quantity) {
          const p = db.products.find((x) => x.id === it.product_id)
          throw new Error(`Stock disponible insuffisant pour « ${p?.name ?? 'produit'} » (${avail}).`)
        }
      })
      const after = { dest_store_id: input.dest_store_id, items: input.items.map((i) => ({ product_id: i.product_id, quantity: i.quantity })) }
      db.stock_corrections.unshift({ id: uid(), kind: 'transfer', movement_id: null, transfer_id: t.id, user_id: user.id, reason, before, after, created_at: nowIso() })
      Object.assign(t, { dest_store_id: after.dest_store_id, items: after.items, edited_at: nowIso() })
      if (before.dest_store_id !== after.dest_store_id) {
        const name = (s: string) => db.stores.find((x) => x.id === s)?.name
        notify({ type: 'transfer', severity: 'info', title: 'Transfert en transit', message: `${t.reference} : ${name(t.source_store_id)} → ${name(t.dest_store_id)}. À réceptionner.`, store_id: t.dest_store_id, target_roles: ['super_admin', 'store_admin', 'store_manager', 'stock_manager'] })
      }
      audit('CORRECT', 'stock_transfers', t.id, `Modification de ${t.reference} : ${describeTransfer(db, before)} → ${describeTransfer(db, after)} — ${reason}`)
      return t
    })
    commit('transfers', 'notifications', 'audit_logs')
    return clone(out)
  },
  async correctTransfer(id, input) {
    const user = me()
    guard(user, 'stock.correct')
    const reason = checkReason(input.reason)
    if (input.items.some((i) => !Number.isInteger(i.quantity) || i.quantity < 0)) throw new Error('Quantité invalide.')
    const out = atomically((db) => {
      const t = db.transfers.find((x) => x.id === id)
      if (!t) throw new Error('Transfert introuvable.')
      if (t.status !== 'received') throw new Error('Seuls les transferts reçus se corrigent.')
      const before = transferCheck(user, db, t, input)
      const qty = new Map(before.items.map((i) => [i.product_id, i.quantity]))
      input.items.forEach((i) => qty.set(i.product_id, i.quantity))
      const after = { dest_store_id: input.dest_store_id, items: [...qty].map(([product_id, quantity]) => ({ product_id, quantity })) }
      const flows = (v: typeof after) => {
        const out: Record<string, number> = {}
        v.items.forEach((i) => {
          const s = `${t.source_store_id}|${i.product_id}`
          const d = `${v.dest_store_id}|${i.product_id}`
          out[s] = (out[s] ?? 0) - i.quantity
          out[d] = (out[d] ?? 0) + i.quantity
        })
        return out
      }
      const c: DemoCorrection = { id: uid(), kind: 'transfer', movement_id: null, transfer_id: t.id, user_id: user.id, reason, before, after, created_at: nowIso() }
      db.stock_corrections.unshift(c)
      applyDeltas(db, flows(before), flows(after), c, { lot: null, expiry: null, reference: t.reference })
      Object.assign(t, { dest_store_id: after.dest_store_id, items: after.items, corrected_at: nowIso(), corrected_by: user.id })
      audit('CORRECT', 'stock_transfers', t.id, `Correction de ${t.reference} : ${describeTransfer(db, before)} → ${describeTransfer(db, after)} — ${reason}`)
      return t
    })
    commit('transfers', 'inventory', 'movements', 'notifications', 'audit_logs')
    return clone(out)
  },
  async cancelTransfer(id) {
    const user = me()
    guard(user, 'transfers.create')
    const t = load().transfers.find((x) => x.id === id)
    if (!t || t.status !== 'in_transit') throw new Error('Seuls les transferts en transit peuvent être annulés.')
    requireStore(user, t.source_store_id)
    t.status = 'cancelled'
    audit('CANCEL', 'stock_transfers', t.id, `Annulation ${t.reference}`)
    commit('transfers', 'audit_logs')
  },

  /* ---------------- Ventes ---------------- */
  async listSales(filter = {}) {
    const user = me()
    const scope = storeScope(user)
    let list = load().sales.filter((s) => scope === null || scope.includes(s.store_id))
    if (user.role === 'cashier') list = list.filter((s) => s.cashier_id === user.id)
    if (filter.store_id) list = list.filter((s) => s.store_id === filter.store_id)
    if (filter.cashier_id) list = list.filter((s) => s.cashier_id === filter.cashier_id)
    if (filter.review) list = list.filter((s) => s.review_status === filter.review)
    if (filter.from) list = list.filter((s) => toLocalDate(s.created_at) >= filter.from!)
    if (filter.to) list = list.filter((s) => toLocalDate(s.created_at) <= filter.to!)
    return delay(list.map((s) => presentSale(s, user)), 80)
  },
  async createSale(input) {
    const user = me()
    guard(user, 'pos')
    requireStore(user, input.store_id)
    const db = load()
    if (isWarehouse(db.stores.find((s) => s.id === input.store_id))) throw new Error(NO_SALES)
    const settings = db.sales_settings
    const map = new Map(db.products.map((p) => [p.id, p]))
    const pre = computeSaleTotals(input.items, map, input.discount_amount)
    if (!pre.items.length) throw new Error('Le panier est vide.')
    const pct = discountPercent(pre.subtotal, pre.discount_amount)
    const rule = discountCheck(settings, pct)
    if (rule.overMax) throw new Error(rule.maxMessage)
    const approver = () => {
      if (can(user, 'discount.approve')) return true
      const sup = db.users.find((u) => u.id === input.supervisor_id)
      return !!sup && sup.is_active && !sup.deleted_at && can(strip(sup), 'discount.approve')
    }
    if (rule.overThreshold && !approver()) throw new Error(rule.supervisorMessage)

    // Client et points (mêmes règles que le serveur)
    const client = customerInput(db, input.customer ?? null)
    const loyalty = settings.loyalty
    const pointsUsed = Math.max(0, Math.floor(input.points_used ?? 0))
    let pointsDiscount = 0
    let needApproval = false
    if (pointsUsed > 0) {
      if (!loyalty.enabled) throw new Error('Programme de fidélité inactif')
      if (!client) throw new Error('Téléphone du client obligatoire pour utiliser des points')
      if (pointsUsed < loyalty.min_redeem) throw new Error(`Minimum ${loyalty.min_redeem} points pour les utiliser`)
      pointsDiscount = pointsUsed * loyalty.point_value
      if (pointsDiscount > pre.total) throw new Error('La réduction par points dépasse le montant à payer')
      needApproval = pointsNeedApproval(pointsUsed, loyalty)
      if (needApproval && !approver()) throw new Error(pointsSupervisorMessage(loyalty))
    }
    const t = computeSaleTotals(input.items, map, input.discount_amount, pointsDiscount)

    // Paiements et référence Mobile Money
    const refLevel = settings.fields.mobile_money_reference
    const payments = input.payments.map((p) => {
      assertPayment(settings, input.store_id, p)
      let reference: string | null = null
      if (p.method === 'mobile_money' && refLevel !== 'hidden') {
        const r = normalizeReference(p.reference)
        if (r === null) throw new Error('Référence Mobile Money invalide : 4 à 40 lettres, chiffres, tirets ou points')
        if (r === '' && refLevel === 'required') throw new Error('Référence Mobile Money obligatoire')
        reference = r || null
      }
      return { ...p, provider: p.method === 'mobile_money' ? p.provider : null, reference }
    })
    const seen = new Set<string>()
    for (const p of payments) {
      if (!p.reference) continue
      const k = `${p.provider}|${p.reference}`
      const used = db.sales.find((s) => s.payments.some((x) => x.provider === p.provider && x.reference === p.reference))
      if (used || seen.has(k)) throw new Error(`Référence déjà utilisée sur le ticket ${used?.reference ?? 'en cours'}`)
      seen.add(k)
    }
    const paid = payments.reduce((a, p) => a + p.amount, 0)
    if (Math.round(paid) !== Math.round(t.total)) throw new Error('Le montant réglé ne correspond pas au total.')

    const existing = client ? db.customers.find((c) => c.phone === client.phone && !c.erased_at) : undefined
    if (pointsUsed > 0 && (!existing || existing.points < pointsUsed)) throw new Error('Solde de points insuffisant')

    const snapshot = structuredClone(db)
    const ref = nextRef('TK', db.sales.slice(0, 50).map((s) => s.reference))
    const store = db.stores.find((s) => s.id === input.store_id)!
    const sale: Sale = {
      id: uid(), reference: ref.replace('TK-', `TK-${store.code.slice(4)}-`), store_id: input.store_id, cashier_id: user.id,
      subtotal: t.subtotal, discount_amount: t.discount_amount, tax_amount: t.tax_amount, total: t.total, status: 'completed',
      created_at: nowIso(), items: t.items, payments,
      customer_id: null, points_used: pointsUsed, points_discount: t.points_discount, points_earned: 0,
      review_status: can(user, 'sales.validate') ? null : 'pending',
    }
    try {
      // Un mouvement par produit, en unités (unités + cartons cumulés)
      mergeSaleItems(t.items).forEach((it) =>
        applyMovement({ product_id: it.product_id!, store_id: input.store_id, user_id: user.id, type: 'sale', quantity: -it.quantity, reason: null, lot_number: null, expiry_date: null, reference: sale.reference }),
      )
      if (client) {
        const buyer = resolveCustomer(db, client, user, input.store_id)
        sale.customer_id = buyer.id
        sale.points_earned = pointsFor(t.total, loyalty)
        movePoints(db, buyer, -pointsUsed, 'redeem', sale.id, user.id)
        movePoints(db, buyer, sale.points_earned, 'earn', sale.id, user.id)
      }
    } catch (e) {
      cache = snapshot
      throw e
    }
    db.sales.unshift(sale)
    if (sale.review_status === 'pending')
      notify({ type: 'sale_pending', severity: 'info', title: 'Vente à valider', message: `${sale.reference} · ${thousands(sale.total)} XOF · par ${shortName(user)}`,
        store_id: sale.store_id, target_roles: ['store_manager', 'store_admin'] })
    if (rule.overThreshold)
      audit('DISCOUNT', 'sales', sale.id, `Remise de ${pct.toFixed(1)} % sur ${sale.reference}`)
    if (needApproval) {
      const sup = can(user, 'discount.approve') ? null : db.users.find((u) => u.id === input.supervisor_id)
      const buyer = db.customers.find((c) => c.id === sale.customer_id)!
      audit('POINTS', 'sales', sale.id,
        `${pointsUsed} points utilisés (${pointsDiscount} XOF) sur ${sale.reference} par ${user.first_name} ${user.last_name}${sup ? `, validé par ${sup.first_name} ${sup.last_name}` : ''}, client ${buyer.name || buyer.phone}`)
    }
    commit('sales', 'inventory', 'movements', 'notifications', 'audit_logs', 'customers')
    return delay(presentSale(sale, user), 150)
  },

  async validateSales(ids) {
    const user = me()
    guard(user, 'sales.validate')
    const db = load()
    const unique = [...new Set(ids)]
    const ok = db.sales.filter((s) => unique.includes(s.id) && s.review_status === 'pending' && inScope(user, s.store_id))
    ok.forEach((s) => Object.assign(s, { review_status: 'validated', reviewed_by: user.id, reviewed_at: nowIso() }))
    if (ok.length) audit('SALE_VALIDATE', 'sales', ok.length === 1 ? ok[0].id : null, `Ventes validées : ${ok.map((s) => s.reference).sort().join(', ')}`)
    commit('sales', 'audit_logs')
    return delay({ validated: ok.length, skipped: unique.length - ok.length })
  },
  async flagSale(id, note) {
    const user = me()
    guard(user, 'sales.validate')
    const clean = (note ?? '').replace(/\s+/g, ' ').trim()
    if (clean.length < 3) throw new Error('Précisez le problème (3 caractères au moins).')
    const sale = load().sales.find((s) => s.id === id)
    if (!sale) throw new Error('Vente introuvable.')
    requireStore(user, sale.store_id)
    if (sale.review_status !== 'pending') throw new Error("Cette vente n'est plus à valider.")
    Object.assign(sale, { review_status: 'flagged', reviewed_by: user.id, reviewed_at: nowIso(), review_note: clean.slice(0, 255) })
    notify({ type: 'sale_flagged', severity: 'warning', title: 'Vente signalée', message: `${sale.reference} · ${sale.review_note} · par ${shortName(user)}`,
      store_id: sale.store_id, target_roles: ['store_admin', 'super_admin'] })
    audit('SALE_FLAG', 'sales', sale.id, `Vente ${sale.reference} signalée : ${sale.review_note}`)
    commit('sales', 'notifications', 'audit_logs')
    return delay(presentSale(sale, user))
  },
  async salesReviewCount() {
    const user = me()
    if (!can(user, 'sales.validate')) return delay({ pending: 0 })
    const scope = storeScope(user)
    return delay({ pending: load().sales.filter((s) => s.review_status === 'pending' && (scope === null || scope.includes(s.store_id))).length })
  },
  async lookupSale(reference) {
    const user = me()
    guard(user, 'returns.request')
    const ref = reference.replace(/\s+/g, '').toUpperCase()
    const sale = load().sales.find((s) => s.reference === ref)
    if (!sale) throw new Error('Ticket introuvable : vérifiez le numéro.')
    requireStore(user, sale.store_id)
    return delay(presentSale(sale, user))
  },

  /* ---------------- Retours (mêmes règles que ReturnService du serveur) ---------------- */
  async createReturn(saleId, input) {
    const user = me()
    // Sans le droit de valider, mais avec celui de demander : une demande, sans effet avant validation
    if (!can(user, 'returns.create') && can(user, 'returns.request')) return delay({ request: requestReturn(user, saleId, input) }, 150)
    guard(user, 'returns.create')
    const note = returnNote(input.reason, input.reason_note)
    const db = load()
    const sale = db.sales.find((s) => s.id === saleId)
    if (!sale) throw new Error('Vente introuvable.')
    requireStore(user, sale.store_id)
    const ret = applyReturn(user, sale, input.items, input.reason, note, null)
    commit('sales', 'sale_returns', 'inventory', 'movements', 'notifications', 'audit_logs', 'customers', 'daily_reports')
    // Rapport de caisse du jour déjà envoyé : le retour y sera signalé (comme le serveur)
    const today = toLocalDate(ret.created_at)
    const reportSent = db.daily_reports.some((r) => r.store_id === ret.store_id && r.report_date === today && ['submitted', 'validated'].includes(r.status))
    return delay({ ...presentReturn(db, ret, user), report_sent: reportSent }, 150)
  },
  async listReturnRequests(status) {
    const user = me()
    const validator = can(user, 'returns.create')
    if (!validator) guard(user, 'returns.request')
    const scope = storeScope(user)
    const list = load().return_requests
      .filter((r) => (scope === null || scope.includes(r.store_id)) && (validator || r.requested_by === user.id) && (!status || r.status === status))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
    return delay(clone(list), 80)
  },
  async approveReturnRequest(id) {
    const user = me()
    guard(user, 'returns.create')
    const db = load()
    const req = pendingRequest(user, id)
    const sale = db.sales.find((s) => s.id === req.sale_id)!
    const requester = db.users.find((u) => u.id === req.requested_by) ?? null
    const ret = applyReturn(user, sale, req.items, req.reason, req.reason_note ?? '', requester)
    Object.assign(req, { status: 'approved', decided_by: user.id, decider_name: `${user.first_name} ${user.last_name}`, decided_at: nowIso(), sale_return_id: ret.id })
    tellRequester(req, 'Retour validé', `${sale.reference} · ${ret.refund_amount} XOF rendus · validé par ${shortName(user)}`)
    commit('sales', 'sale_returns', 'return_requests', 'inventory', 'movements', 'notifications', 'audit_logs', 'customers', 'daily_reports')
    return delay(presentReturn(db, ret, user), 150)
  },
  async rejectReturnRequest(id, note) {
    const user = me()
    guard(user, 'returns.create')
    const clean = (note ?? '').replace(/\s+/g, ' ').trim()
    if (clean.length < 3) throw new Error('Précisez le motif du refus (3 caractères au moins).')
    const req = pendingRequest(user, id)
    Object.assign(req, { status: 'rejected', decided_by: user.id, decider_name: `${user.first_name} ${user.last_name}`, decided_at: nowIso(), decision_note: clean.slice(0, 255) })
    tellRequester(req, 'Retour refusé', `${req.sale_reference} · ${req.decision_note} · par ${shortName(user)}`)
    audit('RETURN_REJECT', 'sales', req.sale_id, `Demande de retour sur ${req.sale_reference} refusée : ${req.decision_note}`)
    commit('return_requests', 'notifications', 'audit_logs')
    return delay(clone(req))
  },
  async cancelReturnRequest(id) {
    const user = me()
    const req = load().return_requests.find((r) => r.id === id)
    if (!req) throw new Error('Demande introuvable.')
    if (req.requested_by !== user.id) throw new Error('Seul le demandeur peut annuler sa demande.')
    if (req.status !== 'pending') throw new Error("Cette demande n'est plus en attente.")
    Object.assign(req, { status: 'cancelled', decided_by: user.id, decider_name: `${user.first_name} ${user.last_name}`, decided_at: nowIso() })
    audit('RETURN_CANCEL', 'sales', req.sale_id, `Demande de retour sur ${req.sale_reference} annulée`)
    commit('return_requests', 'audit_logs')
    return delay(clone(req))
  },
  async listReturns(filter = {}) {
    const user = me()
    guard(user, 'sales.view')
    if (filter.store_id) requireStore(user, filter.store_id)
    const scope = storeScope(user)
    const db = load()
    const list = db.sale_returns
      .filter((r) => (scope === null || scope.includes(r.store_id))
        // Comme l'historique des ventes : un caissier ne voit que les retours de ses propres tickets
        && (user.role !== 'cashier' || db.sales.find((s) => s.id === r.sale_id)?.cashier_id === user.id)
        && (!filter.store_id || r.store_id === filter.store_id)
        && (!filter.sale_id || r.sale_id === filter.sale_id)
        && (!filter.from || toLocalDate(r.created_at) >= filter.from)
        && (!filter.to || toLocalDate(r.created_at) <= filter.to))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
    return delay(list.map((r) => presentReturn(db, r, user)), 80)
  },

  /* ---------------- Clients ---------------- */
  async listCustomers(filter = {}) {
    const user = me()
    guard(user, 'customers.view')
    if (filter.store_id) requireStore(user, filter.store_id)
    const db = load()
    const scope = storeScope(user)
    const q = (filter.q ?? '').trim().toLowerCase()
    const digits = q.replace(/\D+/g, '')
    const list = visibleCustomers(db, user)
      .filter((c) => !q || (c.name ?? '').toLowerCase().includes(q) || (digits.length >= 2 && c.phone.includes(digits)))
      .filter((c) => filter.consent === undefined || c.contact_consent === filter.consent)
      .filter((c) => !filter.store_id || db.sales.some((s) => s.customer_id === c.id && s.store_id === filter.store_id))
      .map((c) => presentCustomer(db, c, scope))
      .sort((a, b) => (b.last_purchase_at ?? '').localeCompare(a.last_purchase_at ?? '') || (a.name ?? '').localeCompare(b.name ?? ''))
    return delay(list, 60)
  },
  async getCustomer(id) {
    const user = me()
    guard(user, 'customers.view')
    const db = load()
    const c = visibleCustomers(db, user).find((x) => x.id === id)
    if (!c) throw new Error('Client introuvable.')
    const scope = storeScope(user)
    const inScope = (storeId: string) => scope === null || scope.includes(storeId)
    const sales = db.sales.filter((s) => s.customer_id === c.id && inScope(s.store_id))
    const detail: CustomerDetail = {
      ...presentCustomer(db, c, scope),
      sales: sales.map((s) => presentSale(s, user)),
      points_history: db.customer_points
        .filter((h) => h.customer_id === c.id)
        .filter((h) => {
          const sale = h.sale_id ? db.sales.find((s) => s.id === h.sale_id) : null
          return !sale || inScope(sale.store_id)
        })
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)
        .map((h) => {
          const u = db.users.find((x) => x.id === h.user_id)
          return {
            delta: h.delta, balance_after: h.balance_after, reason: h.reason, note: h.note,
            sale_reference: h.sale_id ? db.sales.find((s) => s.id === h.sale_id)?.reference ?? null : null,
            user_name: u ? `${u.first_name} ${u.last_name}` : null, created_at: h.created_at,
          }
        }),
      contacts: db.customer_contacts.filter((k) => k.customer_id === c.id && inScope(k.store_id))
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
        .slice(0, 200)
        .map((k) => presentContact(db, k)),
      do_not_call_by_name: c.do_not_call_at ? userName(db, c.do_not_call_by) : null,
    }
    return delay(detail, 60)
  },
  async lookupCustomer(phone) {
    guard(me(), 'pos')
    const n = normalizePhone(phone)
    if (!n) throw new Error('Numéro de téléphone invalide')
    const c = load().customers.find((x) => x.phone === n && !x.erased_at)
    return delay(c ? { found: true, name: c.name, points: c.points, contact_consent: c.contact_consent, do_not_call: !!c.do_not_call_at } : { found: false }, 40)
  },
  async saveCustomer(input) {
    const user = me()
    guard(user, 'customers.edit')
    const db = load()
    const target = input.id ? visibleCustomers(db, user).find((c) => c.id === input.id) : undefined
    if (input.id && !target) throw new Error('Client introuvable.')
    const phone = normalizePhone(input.phone)
    if (!phone) throw new Error('Numéro de téléphone invalide')
    if (db.customers.some((c) => c.phone === phone && c.id !== input.id)) throw new Error('Ce numéro appartient déjà à un client')
    const name = cleanName(input.name)
    let c: DemoCustomer
    if (target?.do_not_call_at && input.contact_consent) throw new Error('Ce client a demandé à ne plus être appelé')
    if (target) {
      const consentChanged = target.contact_consent !== input.contact_consent
      Object.assign(target, { phone, name, contact_consent: input.contact_consent })
      if (consentChanged) target.consent_at = input.contact_consent ? nowIso() : null
      c = target
      audit('UPDATE', 'customers', c.id, `Fiche client modifiée : ${c.name || maskPhone(c.phone)}${consentChanged ? (c.contact_consent ? ' (accord donné)' : ' (accord retiré)') : ''}`)
    } else {
      c = {
        id: uid(), phone, name, contact_consent: input.contact_consent, consent_at: input.contact_consent ? nowIso() : null, points: 0,
        created_store_id: user.store_id, created_by: user.id, created_at: nowIso(), erased_at: null, do_not_call_at: null, do_not_call_by: null,
      }
      db.customers.push(c)
      audit('INSERT', 'customers', c.id, `Client ajouté : ${c.name || maskPhone(c.phone)}`)
    }
    commit('customers', 'audit_logs')
    return delay(presentCustomer(db, c, storeScope(user)))
  },
  async adjustCustomerPoints(id, delta, note) {
    const user = me()
    guard(user, 'settings.manage')
    const db = load()
    const c = db.customers.find((x) => x.id === id && !x.erased_at)
    if (!c) throw new Error('Client introuvable.')
    if (!Number.isInteger(delta) || delta === 0) throw new Error('Indiquez un nombre de points différent de 0.')
    if (note.trim().length < 3) throw new Error('Le motif est obligatoire (3 caractères au moins).')
    if (c.points + delta < 0) throw new Error('Le solde de points ne peut pas devenir négatif')
    movePoints(db, c, delta, 'adjust', null, user.id, note.trim())
    audit('POINTS', 'customers', c.id, `Ajustement de ${delta > 0 ? '+' : ''}${delta} points (solde ${c.points}) pour ${c.name || maskPhone(c.phone)} : ${note.trim()}`)
    commit('customers', 'audit_logs')
    return delay(presentCustomer(db, c, storeScope(user)))
  },
  async eraseCustomer(id) {
    guard(me(), 'settings.manage')
    const db = load()
    const c = db.customers.find((x) => x.id === id && !x.erased_at)
    if (!c) throw new Error('Client introuvable.')
    const label = c.name || maskPhone(c.phone)
    Object.assign(c, { name: null, phone: `X${uid().replace(/-/g, '').slice(0, 19)}`, contact_consent: false, consent_at: null, points: 0, erased_at: nowIso() })
    db.customer_points.filter((h) => h.customer_id === c.id).forEach((h) => (h.note = null))
    db.customer_contacts.filter((k) => k.customer_id === c.id).forEach((k) => (k.note = null))
    audit('ERASE', 'customers', c.id, `Données personnelles effacées : ${label}`)
    commit('customers', 'audit_logs')
    await delay(null)
  },

  /* ---------------- Relance des clients ---------------- */
  async listTopCustomers(filter = {}) {
    const user = me()
    guard(user, 'customers.view')
    if (filter.store_id) requireStore(user, filter.store_id)
    const db = load()
    const { list, att, scope } = attachedCustomers(db, user, filter.store_id)
    const months = { '3m': 3, '6m': 6, '12m': 12, all: null }[filter.period ?? '12m']
    const since = months === null ? null : subMonths(new Date(), months).toISOString()
    const rows = list.map((c) => ({ c, a: amounts(db, c.id, scope, since) }))
      .filter((r) => r.a.period_purchases > 0)
      .sort((x, y) => y.a.period_amount - x.a.period_amount || (x.c.name ?? '').localeCompare(y.c.name ?? ''))
      .slice(0, 1000)
    return delay(rows.map(({ c, a }, i): TopCustomer => ({
      ...presentCustomer(db, c, scope),
      purchases: a.purchases, total_spent: a.amount, last_purchase_at: att.get(c.id)!.last_at,
      rank: i + 1, store_id: att.get(c.id)!.store_id, period_purchases: a.period_purchases, period_amount: a.period_amount,
      basket: Math.round(a.period_amount / a.period_purchases),
    })), 60)
  },
  async listCustomersToCall(filter = {}) {
    const user = me()
    guard(user, 'customers.view')
    if (filter.store_id) requireStore(user, filter.store_id)
    const db = load()
    const now = new Date()
    const days = db.sales_settings.relance?.inactive_days ?? 60
    const { list, att, scope } = attachedCustomers(db, user, filter.store_id)
    let lost = 0
    const rows: CustomerToCall[] = []
    for (const c of list) {
      const a = att.get(c.id)!
      const last = lastContact(db, c.id)
      const k = classifyToCall({ purchases: a.purchases, last_purchase_at: a.last_at, contact_consent: c.contact_consent,
        do_not_call_at: c.do_not_call_at, erased: false, last_contact: last }, days, now)
      if (k.state === 'lost') lost++
      if (k.state !== 'callable') continue
      rows.push({
        ...presentCustomer(db, c, scope),
        purchases: a.purchases, total_spent: amounts(db, c.id, scope).amount, last_purchase_at: a.last_at, store_id: a.store_id,
        days_since: differenceInCalendarDays(now, new Date(a.last_at)), group: k.group, last_contact: last ? presentContact(db, last) : null,
      })
    }
    rows.sort((x, y) => x.group - y.group || y.total_spent - x.total_spent || (x.last_purchase_at ?? '').localeCompare(y.last_purchase_at ?? ''))
    return delay({ customers: rows, stats: { ...toCallStats(db, user, filter.store_id, now), callable: rows.length, lost_without_consent: lost } }, 60)
  },
  async addCustomerContact(id, input) {
    const user = me()
    guard(user, 'customers.view')
    guard(user, 'customers.contact')
    const result = input.result
    if (!(result in CONTACT_RESULT_LABEL)) throw new Error('Résultat de l’appel obligatoire')
    const on = input.call_back_on || null
    if (on !== null && (result !== 'call_back' || !/^\d{4}-\d{2}-\d{2}$/.test(on) || on <= format(new Date(), 'yyyy-MM-dd')))
      throw new Error('Date de rappel invalide')
    const note = (input.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 255) || null
    const db = load()
    const c = db.customers.find((x) => x.id === id && !x.erased_at)
    if (!c) throw new Error('Client introuvable.')
    const store = attachments(db).get(c.id)?.store_id
    if (!store || !inScope(user, store)) throw new Error('Ce client n’est pas rattaché à vos boutiques')
    const k: DemoContact = { id: uid(), customer_id: c.id, store_id: store, user_id: user.id, result, call_back_on: on, note, created_at: nowIso() }
    db.customer_contacts.push(k)
    const label = c.name || maskPhone(c.phone)
    if (result === 'do_not_call') {
      Object.assign(c, { contact_consent: false, consent_at: null, do_not_call_at: nowIso(), do_not_call_by: user.id })
      audit('CUSTOMER_DO_NOT_CALL', 'customers', c.id, `Ne souhaite plus être appelé : ${label}`)
    }
    audit('CUSTOMER_CONTACT', 'customers', c.id, `Appel de relance (${CONTACT_RESULT_LABEL[result]}) : ${label}`)
    commit('customer_contacts', 'customers', 'audit_logs')
    return delay(presentContact(db, k), 60)
  },
  async allowCustomerContact(id) {
    const user = me()
    guard(user, 'customers.edit')
    const db = load()
    const c = visibleCustomers(db, user).find((x) => x.id === id)
    if (!c) throw new Error('Client introuvable.')
    Object.assign(c, { do_not_call_at: null, do_not_call_by: null, contact_consent: true, consent_at: nowIso() })
    audit('CUSTOMER_ALLOW_CONTACT', 'customers', c.id, `Refus d’être appelé levé : ${c.name || maskPhone(c.phone)}`)
    commit('customers', 'audit_logs')
    return delay(presentCustomer(db, c, storeScope(user)))
  },

  /* ---------------- Déclarations journalières ---------------- */
  async listDailyReports() {
    const user = me()
    guard(user, 'reports.daily.view')
    const scope = storeScope(user)
    const db = load()
    return delay(
      db.daily_reports
        .filter((r) => scope === null || scope.includes(r.store_id))
        .sort((a, b) => b.report_date.localeCompare(a.report_date) || b.created_at.localeCompare(a.created_at))
        .map((r) => presentReport(db, r)),
    )
  },
  async theoreticalAmount(storeId, date) {
    const user = me()
    requireStore(user, storeId)
    return theoretical(load(), storeId, date)
  },
  async saveDailyReport(input) {
    const user = me()
    guard(user, 'reports.daily.edit')
    requireStore(user, input.store_id)
    if (isWarehouse(load().stores.find((s) => s.id === input.store_id))) throw new Error(NO_SALES)
    if (!(input.declared_amount >= 0)) throw new Error('Le montant encaissé ne peut pas être négatif.')
    if (input.expenses.some((e) => e.amount < 0)) throw new Error('Une dépense ne peut pas être négative.')
    const db = load()
    const theo = theoretical(db, input.store_id, input.report_date)
    const expenses = input.expenses.filter((e) => e.label && e.amount > 0).map((e) => ({ ...e, id: uid() }))
    const expTotal = expenses.reduce((a, e) => a + e.amount, 0)
    const v = computeVariance(theo, input.declared_amount, expTotal)
    if (input.id) {
      const r = db.daily_reports.find((x) => x.id === input.id)!
      if (!['draft', 'rejected'].includes(r.status)) throw new Error('Une déclaration envoyée ne peut plus être modifiée.')
      Object.assign(r, {
        report_date: input.report_date, declared_amount: input.declared_amount, notes: input.notes, expenses,
        theoretical_amount: theo, expenses_total: expTotal, ...v, status: 'draft', rejection_reason: null,
      })
      commit('daily_reports')
      return clone(r)
    }
    if (db.daily_reports.some((r) => r.store_id === input.store_id && r.report_date === input.report_date))
      throw new Error('Une déclaration existe déjà pour cette boutique à cette date.')
    const r: DailyReport = {
      id: uid(), store_id: input.store_id, user_id: user.id, report_date: input.report_date, theoretical_amount: theo,
      declared_amount: input.declared_amount, expenses_total: expTotal, ...v, status: 'draft', notes: input.notes,
      rejection_reason: null, validated_by: null, validated_at: null, created_at: nowIso(), expenses,
    }
    db.daily_reports.unshift(r)
    commit('daily_reports')
    return clone(r)
  },
  async submitDailyReport(id) {
    const user = me()
    guard(user, 'reports.daily.edit')
    const db = load()
    const r = db.daily_reports.find((x) => x.id === id)!
    requireStore(user, r.store_id)
    if (!['draft', 'rejected'].includes(r.status)) throw new Error('Déclaration déjà envoyée.')
    // Recalcul au moment de l'envoi (les ventes ont pu évoluer)
    r.theoretical_amount = theoretical(db, r.store_id, r.report_date)
    Object.assign(r, computeVariance(r.theoretical_amount, r.declared_amount, r.expenses_total))
    r.status = 'submitted'
    r.submitted_at = nowIso()
    const store = db.stores.find((s) => s.id === r.store_id)!
    notify({ type: 'daily_report', severity: 'info', title: 'Nouvelle déclaration', message: `${user.first_name} ${user.last_name} a soumis la déclaration du ${r.report_date} — ${store.name}.`, store_id: r.store_id, target_roles: ['super_admin', 'store_admin'] })
    if (Math.abs(r.variance_pct) > CASH_VARIANCE_TOLERANCE)
      notify({ type: 'cash_variance', severity: 'critical', title: 'Écart de caisse', message: `Écart de ${r.variance_pct.toFixed(1)} % (${Math.round(r.variance)} XOF) sur ${store.name} le ${r.report_date}.`, store_id: r.store_id, target_roles: ['super_admin', 'store_admin'] })
    audit('SUBMIT', 'daily_reports', r.id, `Déclaration ${store.code} du ${r.report_date}`)
    commit('daily_reports', 'notifications', 'audit_logs')
  },
  async validateDailyReport(id) {
    const user = me()
    guard(user, 'reports.daily.validate')
    const r = load().daily_reports.find((x) => x.id === id)!
    requireStore(user, r.store_id)
    if (r.status !== 'submitted') throw new Error('Seules les déclarations envoyées peuvent être validées.')
    Object.assign(r, { status: 'validated', validated_by: user.id, validated_at: nowIso() })
    notify({ type: 'report_status', severity: 'info', title: 'Déclaration validée', message: `Votre déclaration du ${r.report_date} a été validée.`, store_id: r.store_id, target_roles: null, user_id: r.user_id })
    audit('VALIDATE', 'daily_reports', r.id, 'Déclaration validée')
    commit('daily_reports', 'notifications', 'audit_logs')
  },
  async rejectDailyReport(id, reason) {
    const user = me()
    guard(user, 'reports.daily.validate')
    if (!reason.trim()) throw new Error('Le motif de rejet est obligatoire.')
    const r = load().daily_reports.find((x) => x.id === id)!
    requireStore(user, r.store_id)
    if (r.status !== 'submitted') throw new Error('Seules les déclarations envoyées peuvent être rejetées.')
    Object.assign(r, { status: 'rejected', rejection_reason: reason, validated_by: user.id, validated_at: nowIso() })
    notify({ type: 'report_status', severity: 'warning', title: 'Déclaration rejetée', message: `Déclaration du ${r.report_date} à corriger : ${reason}`, store_id: r.store_id, target_roles: null, user_id: r.user_id })
    audit('REJECT', 'daily_reports', r.id, reason)
    commit('daily_reports', 'notifications', 'audit_logs')
  },

  /* ---------------- Notifications & audit ---------------- */
  async listNotifications() {
    const user = me()
    ensureDemoDailySummary(user)
    return delay(clone(load().notifications.filter((n) => visibleNotification(n, user)).slice(0, 100)), 60)
  },
  async markNotificationRead(id) {
    const n = load().notifications.find((x) => x.id === id)
    if (n) n.read = true
    commit('notifications')
  },
  async markAllNotificationsRead() {
    const user = me()
    load().notifications.forEach((n) => visibleNotification(n, user) && (n.read = true))
    commit('notifications')
  },
  async listAuditLogs() {
    guard(me(), 'audit')
    return delay(clone(load().audit_logs.slice(0, 500)))
  },

  subscribe(onChange) {
    listeners.add(onChange)
    return () => listeners.delete(onChange)
  },
}
