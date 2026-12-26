import type { Profile, Role } from '@/types'

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: 'Super Admin',
  store_admin: 'Admin Boutique',
  store_manager: 'Responsable Boutique',
  pole_chief: 'Chef de Pôle',
  cashier: 'Chargé(e) de vente',
  stock_manager: 'Gestionnaire Stock',
}

export const ROLES: Role[] = [
  'super_admin',
  'store_admin',
  'store_manager',
  'pole_chief',
  'cashier',
  'stock_manager',
]

export type Permission =
  | 'dashboard'
  | 'pos'
  | 'sales.view'
  | 'products.view'
  | 'products.edit'
  | 'products.delete'
  | 'catalog.settings'
  | 'inventory.view'
  | 'inventory.move'
  | 'inventory.adjust'
  | 'stock.correct'
  | 'transfers.view'
  | 'transfers.create'
  | 'transfers.receive'
  | 'distributors.view'
  | 'distributors.manage'
  | 'reports.daily.view'
  | 'reports.daily.edit'
  | 'reports.daily.validate'
  | 'analytics'
  | 'stores.view'
  | 'stores.edit'
  | 'users.view'
  | 'users.manage'
  | 'audit'
  | 'discount.approve'
  | 'customers.view'
  | 'customers.edit'
  | 'customers.contact'
  | 'sales.validate'
  | 'returns.request'
  | 'returns.create'
  | 'roles.manage'
  | 'system.reset'
  | 'settings.manage'

const ALL: Role[] = ROLES

export const DEFAULT_MATRIX: Record<Permission, Role[]> = {
  dashboard: ALL,
  pos: ['super_admin', 'store_admin', 'store_manager', 'cashier'],
  'sales.view': ['super_admin', 'store_admin', 'store_manager', 'pole_chief', 'cashier'],
  'products.view': ALL,
  'products.edit': ['super_admin'],
  'products.delete': ['super_admin'],
  'catalog.settings': ['super_admin'],
  'inventory.view': ['super_admin', 'store_admin', 'store_manager', 'pole_chief', 'stock_manager'],
  'inventory.move': ['super_admin', 'store_admin', 'store_manager', 'stock_manager'],
  'inventory.adjust': ['super_admin', 'store_admin', 'store_manager', 'stock_manager'],
  // Corriger une entrée ou un transfert déjà saisi, supprimer un produit créé par erreur
  'stock.correct': ['super_admin'],
  'transfers.view': ['super_admin', 'store_admin', 'store_manager', 'stock_manager'],
  'transfers.create': ['super_admin', 'store_admin', 'stock_manager'],
  'transfers.receive': ['super_admin', 'store_admin', 'store_manager', 'stock_manager'],
  'distributors.view': ['super_admin', 'stock_manager'],
  'distributors.manage': ['super_admin', 'stock_manager'],
  'reports.daily.view': ['super_admin', 'store_admin', 'store_manager', 'pole_chief'],
  'reports.daily.edit': ['pole_chief', 'super_admin'],
  'reports.daily.validate': ['super_admin', 'store_admin'],
  analytics: ['super_admin', 'store_admin', 'store_manager', 'pole_chief'],
  'stores.view': ['super_admin', 'store_admin', 'pole_chief'],
  // Seul le Super Admin ajoute, modifie ou supprime boutiques et utilisateurs, et attribue les rôles.
  'stores.edit': ['super_admin'],
  'users.view': ['super_admin', 'store_admin', 'store_manager', 'pole_chief'],
  'users.manage': ['super_admin'],
  audit: ['super_admin'],
  'discount.approve': ['super_admin', 'store_admin', 'store_manager'],
  'customers.view': ['super_admin', 'store_admin', 'store_manager', 'pole_chief'],
  'customers.edit': ['super_admin', 'store_admin'],
  'customers.contact': ['super_admin', 'store_admin', 'store_manager'],
  'sales.validate': ['super_admin', 'store_admin', 'store_manager'],
  'returns.request': ['super_admin', 'store_admin', 'store_manager', 'cashier'],
  'returns.create': ['super_admin', 'store_admin', 'store_manager'],
  'roles.manage': ['super_admin'],
  'system.reset': ['super_admin'],
  'settings.manage': ['super_admin'],
}

export interface PermissionInfo {
  key: Permission
  label: string
  group: string
  /** Réservé au Super Admin : jamais accordé à un autre rôle ni à une personne. */
  reserved: boolean
  /** Accordé à tous, non décochable. */
  always: boolean
}

/** Droit réservé au Super Admin : Rôles et droits (identique à Permissions::RESERVED côté API). */
export const RESERVED: Permission[] = ['roles.manage', 'system.reset']
/** Droits accordés à tous les rôles, non décochables : aucun, le Super Admin peut tout retirer. */
export const ALWAYS: Permission[] = []

const LABELS: [Permission, string, string][] = [
  ['dashboard', 'Tableau de bord', 'Pilotage'],
  ['analytics', 'Rapports, bilan du jour et exports', 'Pilotage'],
  ['pos', 'Caisse : encaisser', 'Ventes'],
  ['sales.view', 'Historique des ventes', 'Ventes'],
  ['discount.approve', 'Autoriser les remises au-delà du seuil', 'Ventes'],
  ['customers.view', 'Clients : consulter', 'Ventes'],
  ['customers.edit', 'Clients : modifier', 'Ventes'],
  ['customers.contact', 'Clients : appeler', 'Ventes'],
  ['sales.validate', 'Ventes : valider et signaler', 'Ventes'],
  ['returns.request', 'Retours : préparer une demande', 'Ventes'],
  ['returns.create', 'Retours : valider et rembourser', 'Ventes'],
  ['products.view', 'Catalogue : consulter', 'Catalogue'],
  ['products.edit', 'Catalogue : créer et modifier', 'Catalogue'],
  ['products.delete', 'Catalogue : supprimer ou retirer un produit', 'Catalogue'],
  ['catalog.settings', 'Catégories, fournisseurs et distributeurs : créer, modifier, supprimer', 'Catalogue'],
  ['inventory.view', 'Stock : consulter (et mouvements)', 'Stock'],
  ['inventory.move', 'Stock : entrées de marchandise', 'Stock'],
  ['inventory.adjust', 'Stock : ajustements (casse, perte…) et seuils', 'Stock'],
  ['stock.correct', 'Stock : corriger les entrées et transferts', 'Stock'],
  ['transfers.view', 'Transferts : consulter', 'Transferts'],
  ['transfers.create', 'Transferts : expédier et annuler', 'Transferts'],
  ['transfers.receive', 'Transferts : réceptionner', 'Transferts'],
  ['distributors.view', 'Distributeurs : consulter', 'Distributeurs'],
  ['distributors.manage', 'Distributeurs : confier, retours et versements', 'Distributeurs'],
  ['reports.daily.view', 'Déclarations : consulter', 'Déclarations'],
  ['reports.daily.edit', 'Déclarations : saisir et envoyer', 'Déclarations'],
  ['reports.daily.validate', 'Déclarations : valider ou rejeter', 'Déclarations'],
  ['stores.view', 'Boutiques : consulter', 'Administration'],
  ['stores.edit', 'Boutiques : créer et modifier', 'Administration'],
  ['users.view', 'Utilisateurs : consulter', 'Administration'],
  ['users.manage', 'Utilisateurs : créer, modifier, supprimer', 'Administration'],
  ['audit', 'Journal d’audit', 'Administration'],
  ['roles.manage', 'Rôles et droits', 'Administration'],
  ['system.reset', 'Système : repartir à zéro', 'Administration'],
  ['settings.manage', 'Paramètres de la caisse', 'Administration'],
]

/** Catalogue des droits, dans l'ordre d'affichage (mêmes libellés que l'API). */
export const PERMISSION_CATALOG: PermissionInfo[] = LABELS.map(([key, label, group]) => ({
  key,
  label,
  group,
  reserved: RESERVED.includes(key),
  always: ALWAYS.includes(key),
}))

export const PERMISSION_LABEL = Object.fromEntries(LABELS.map(([k, l]) => [k, l])) as Record<Permission, string>

export type RoleMatrix = Record<Role, Permission[]>
export type Overrides = Partial<Record<Permission, boolean>>

/** Matrice par défaut, par rôle. */
export function defaultRoleMatrix(): RoleMatrix {
  return Object.fromEntries(
    ROLES.map((r) => [r, PERMISSION_CATALOG.map((p) => p.key).filter((k) => DEFAULT_MATRIX[k].includes(r))]),
  ) as RoleMatrix
}

/** Droits effectifs : (rôle ∪ ajoutés) − retirés − réservés ; Super Admin : tout. */
export function effectivePermissions(role: Role, matrix: RoleMatrix, overrides: Overrides = {}): Permission[] {
  const all = PERMISSION_CATALOG.map((p) => p.key)
  if (role === 'super_admin') return all
  const set = new Set<Permission>(matrix[role] ?? [])
  for (const [k, granted] of Object.entries(overrides) as [Permission, boolean][]) {
    if (granted) set.add(k)
    else set.delete(k)
  }
  RESERVED.forEach((k) => set.delete(k))
  ALWAYS.forEach((k) => set.add(k))
  return all.filter((k) => set.has(k))
}

/** Ne garde que les différences avec le rôle (mêmes règles que Permissions::normalize). */
export function normalizeOverrides(role: Role, matrix: RoleMatrix, overrides: Overrides): Overrides {
  if (role === 'super_admin') return {}
  const rolePerms = matrix[role] ?? []
  const out: Overrides = {}
  for (const [k, granted] of Object.entries(overrides) as [Permission, boolean | undefined][]) {
    if (granted === undefined || !(k in DEFAULT_MATRIX) || RESERVED.includes(k) || ALWAYS.includes(k)) continue
    if (granted !== rolePerms.includes(k)) out[k] = granted
  }
  return out
}

type WithRights = { role: Role; permissions?: Permission[] }

/** Le droit est-il accordé ? Utilise les droits effectifs renvoyés par l'API, sinon la matrice par défaut. */
export function can(user: WithRights | null | undefined, permission: Permission) {
  if (!user) return false
  if (user.permissions) return user.permissions.includes(permission)
  return DEFAULT_MATRIX[permission].includes(user.role)
}

/** Rôles qu'un utilisateur peut attribuer : réservé au Super Admin. */
export function assignableRoles(role: Role): Role[] {
  return role === 'super_admin' ? ROLES : []
}

/** Tolérance d'écart de caisse (en %). */
export const CASH_VARIANCE_TOLERANCE = 2

/**
 * Périmètre de boutiques d'un utilisateur. `null` = toutes les boutiques.
 * Réplique côté client de la fonction SQL `user_store_ids()`.
 */
export function storeScope(user: Profile | null): string[] | null {
  if (!user) return []
  if (user.role === 'super_admin' || user.role === 'stock_manager') return null
  const ids = new Set<string>(user.store_ids)
  if (user.store_id) ids.add(user.store_id)
  return [...ids]
}

export function inScope(user: Profile | null, storeId: string | null | undefined) {
  const scope = storeScope(user)
  if (scope === null) return true
  return !!storeId && scope.includes(storeId)
}

/**
 * Un délégué (non Super Admin) peut-il gérer ce compte ? Jamais un Super Admin ; le périmètre entier du compte
 * (boutique principale et supplémentaires) doit tenir dans le sien, et ses droits dans les siens. Même règle que UserController côté API.
 */
export function delegateMayTouch(
  me: Profile,
  target: Pick<Profile, 'role' | 'store_id' | 'store_ids'> & { permissions?: Permission[] },
): 'ok' | 'super_admin' | 'scope' | 'rights' {
  if (me.role === 'super_admin') return 'ok'
  if (target.role === 'super_admin') return 'super_admin'
  const mine = storeScope(me)
  if (mine === null) return target.permissions?.some((p) => !can(me, p)) ? 'rights' : 'ok'
  const theirs = storeScope(target as Profile)
  if (theirs === null || !target.store_id || theirs.some((id) => !mine.includes(id))) return 'scope'
  // Pas de reprise d'un compte plus puissant : ses droits doivent être inclus dans les siens.
  if (target.permissions?.some((p) => !can(me, p))) return 'rights'
  return 'ok'
}

/** Droit de consultation sans lequel une action reste inaccessible (sa page est fermée). */
export const REQUIRED_VIEW: Partial<Record<Permission, Permission>> = {
  'inventory.move': 'inventory.view',
  'inventory.adjust': 'inventory.view',
  'transfers.create': 'transfers.view',
  'transfers.receive': 'transfers.view',
  'distributors.manage': 'distributors.view',
  'reports.daily.edit': 'reports.daily.view',
  'reports.daily.validate': 'reports.daily.view',
  'users.manage': 'users.view',
  'stores.edit': 'stores.view',
}

/**
 * Cohérence des droits individuels : accorder une action accorde la consultation de sa page ;
 * retirer la consultation retire les actions qui en dépendent. `last` = dernier droit modifié (il l'emporte).
 */
export function withRequiredViews(role: Role, matrix: RoleMatrix, overrides: Overrides, last?: Permission): Overrides {
  const out: Overrides = { ...overrides }
  const rolePerms = matrix[role] ?? []
  const set = (p: Permission, on: boolean) => {
    if (on === rolePerms.includes(p)) delete out[p]
    else out[p] = on
  }
  const has = (p: Permission) => effectivePermissions(role, matrix, out).includes(p)
  const entries = Object.entries(REQUIRED_VIEW) as [Permission, Permission][]
  const revokeViews = () =>
    entries.forEach(([action, view]) => {
      if (out[view] === false && has(action)) set(action, false)
    })
  const grantViews = () =>
    entries.forEach(([action, view]) => {
      if (out[action] === true && !has(view)) set(view, true)
    })
  if (last && out[last] === false && entries.some(([, v]) => v === last)) {
    revokeViews()
    grantViews()
  } else {
    grantViews()
    revokeViews()
  }
  return out
}

/** Page d'arrivée après connexion : la caisse pour un caissier qui a le droit d'encaisser. */
export function landingPath(user: WithRights) {
  return user.role === 'cashier' && can(user, 'pos') ? '/pos' : '/'
}

/** Rechargement de la matrice : garde les rôles modifiés et non enregistrés, prend la nouvelle valeur ailleurs. */
export function mergeDraft(draft: RoleMatrix, prevServer: RoleMatrix, nextServer: RoleMatrix): RoleMatrix {
  const same = (a: Permission[], b: Permission[]) => a.length === b.length && a.every((p) => b.includes(p))
  return Object.fromEntries(
    ROLES.map((r) => [r, same(draft[r] ?? [], prevServer[r] ?? []) ? nextServer[r] : draft[r]]),
  ) as RoleMatrix
}
