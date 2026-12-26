import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { toast } from 'sonner'
import { api } from '@/data'
import { useAuth } from '@/store/auth'
import { errorMessage } from '@/lib/utils'
import { can } from '@/lib/permissions'
import type { CustomerFilter, ReturnRequestStatus, ReturnsFilter, SalesFilter, TopPeriod } from '@/types'

export const qk = {
  stores: ['stores'] as const,
  users: ['users'] as const,
  categories: ['categories'] as const,
  suppliers: ['suppliers'] as const,
  products: ['products'] as const,
  inventory: ['inventory'] as const,
  movements: ['movements'] as const,
  transfers: ['transfers'] as const,
  sales: (f: SalesFilter = {}) => ['sales', f] as const,
  dailyReports: ['daily_reports'] as const,
  notifications: ['notifications'] as const,
  audit: ['audit_logs'] as const,
  permissions: ['permissions'] as const,
  salesSettings: ['sales_settings'] as const,
  customers: (f: CustomerFilter = {}) => ['customers', f] as const,
  customer: (id: string) => ['customers', 'detail', id] as const,
  returns: (f: ReturnsFilter = {}) => ['returns', f] as const,
  topCustomers: (f: { period?: TopPeriod; store_id?: string } = {}) => ['customers', 'top', f] as const,
  toCall: (f: { store_id?: string } = {}) => ['customers', 'to-call', f] as const,
}

/** Correspondance table modifiée → requêtes à invalider (temps réel). */
export const TABLE_KEYS: Record<string, QueryKey[]> = {
  stores: [qk.stores, qk.inventory],
  users: [qk.users, qk.permissions],
  categories: [qk.categories],
  suppliers: [qk.suppliers],
  products: [qk.products, qk.inventory],
  inventory: [qk.inventory],
  movements: [qk.movements],
  stock_movements: [qk.movements],
  transfers: [qk.transfers],
  stock_transfers: [qk.transfers],
  sales: [['sales'], ['sales_review']],
  return_requests: [['return_requests'], ['sales'], ['sales_review']],
  daily_reports: [qk.dailyReports],
  notifications: [qk.notifications],
  audit_logs: [qk.audit],
  sales_settings: [qk.salesSettings],
  payment_providers: [qk.salesSettings],
  customers: [['customers'], ['sales']],
  customer_contacts: [['customers']],
  sale_returns: [['returns'], ['sales'], ['sales_review'], ['return_requests'], ['customers'], qk.inventory, qk.movements, qk.dailyReports],
}

const useUserId = () => useAuth((s) => s.user?.id)

/** Paramètres de la caisse (valeurs d'origine tant que le chargement n'est pas fini). */
/**
 * Une caisse reste ouverte toute la journée : les réglages sont relus toutes les 5 minutes,
 * au retour sur l'onglet, et après une vente refusée (voir Pos).
 */
export const salesSettingsQuery = {
  queryKey: qk.salesSettings,
  queryFn: () => api.getSalesSettings(),
  staleTime: 60_000,
  refetchInterval: 5 * 60_000,
  refetchOnWindowFocus: true,
}
export const useSalesSettings = () => useQuery(salesSettingsQuery)

export const useCustomers = (f: CustomerFilter = {}, enabled = true) =>
  useQuery({ queryKey: qk.customers(f), queryFn: () => api.listCustomers(f), enabled })
export const useCustomer = (id: string | null) =>
  useQuery({ queryKey: qk.customer(id ?? ''), queryFn: () => api.getCustomer(id!), enabled: !!id })

export const useTopCustomers = (f: { period?: TopPeriod; store_id?: string } = {}, enabled = true) =>
  useQuery({ queryKey: qk.topCustomers(f), queryFn: () => api.listTopCustomers(f), enabled })
export const useCustomersToCall = (f: { store_id?: string } = {}, enabled = true) =>
  useQuery({ queryKey: qk.toCall(f), queryFn: () => api.listCustomersToCall(f), enabled })

export const useStores = () => useQuery({ queryKey: qk.stores, queryFn: api.listStores })
export const useCategories = () => useQuery({ queryKey: qk.categories, queryFn: api.listCategories })
export const useSuppliers = () => useQuery({ queryKey: qk.suppliers, queryFn: api.listSuppliers })
export const useProducts = () => useQuery({ queryKey: qk.products, queryFn: api.listProducts })

export function useUsers() {
  const user = useAuth((s) => s.user)
  return useQuery({
    queryKey: [...qk.users, user?.id],
    queryFn: api.listUsers,
    enabled: can(user, 'users.view'),
  })
}

export function usePermissionMatrix() {
  const user = useAuth((s) => s.user)
  return useQuery({ queryKey: qk.permissions, queryFn: api.getPermissions, enabled: can(user, 'roles.manage') })
}

/** WhatsApp configuré sur le serveur (Super Admin). */
export function useWhatsAppStatus() {
  const user = useAuth((s) => s.user)
  return useQuery({ queryKey: ['whatsapp-status'], queryFn: api.getWhatsAppStatus, enabled: can(user, 'users.manage') && api.mode !== 'supabase' })
}

export function useInventory() {
  const user = useAuth((s) => s.user)
  return useQuery({
    queryKey: [...qk.inventory, user?.id],
    queryFn: api.listInventory,
    // La caisse lit les quantités même sans « Stock : consulter ».
    enabled: can(user, 'inventory.view') || can(user, 'pos'),
  })
}
export function useMovements() {
  const user = useAuth((s) => s.user)
  return useQuery({
    queryKey: [...qk.movements, user?.id],
    queryFn: () => api.listMovements(1000),
    enabled: can(user, 'inventory.view'),
  })
}
export function useTransfers() {
  const id = useUserId()
  return useQuery({ queryKey: [...qk.transfers, id], queryFn: api.listTransfers })
}
export function useSales(filter: SalesFilter = {}, enabled = true) {
  const id = useUserId()
  return useQuery({ queryKey: [...qk.sales(filter), id], queryFn: () => api.listSales(filter), enabled })
}
/** Retours de produits (lecture : « Ventes : consulter »). */
export function useReturns(filter: ReturnsFilter = {}, enabled = true) {
  const user = useAuth((s) => s.user)
  return useQuery({ queryKey: [...qk.returns(filter), user?.id], queryFn: () => api.listReturns(filter), enabled: enabled && can(user, 'sales.view') })
}
/** Ventes à valider du périmètre (0 sans « Ventes : valider et signaler »). */
export function useSalesReviewCount() {
  const user = useAuth((s) => s.user)
  return useQuery({ queryKey: ['sales_review', user?.id], queryFn: api.salesReviewCount, enabled: can(user, 'sales.validate') })
}
/** Demandes de retour : toutes pour qui valide, les siennes pour le Chargé(e) de vente. */
export function useReturnRequests(status?: ReturnRequestStatus, enabled = true) {
  const user = useAuth((s) => s.user)
  return useQuery({
    queryKey: ['return_requests', status ?? 'all', user?.id],
    queryFn: () => api.listReturnRequests(status),
    enabled: enabled && (can(user, 'returns.create') || can(user, 'returns.request')),
  })
}
export function useDailyReports() {
  const user = useAuth((s) => s.user)
  return useQuery({
    queryKey: [...qk.dailyReports, user?.id],
    queryFn: api.listDailyReports,
    enabled: can(user, 'reports.daily.view'),
  })
}
export function useNotifications() {
  const id = useUserId()
  return useQuery({ queryKey: [...qk.notifications, id], queryFn: api.listNotifications, refetchInterval: 60_000 })
}
export function useAuditLogs() {
  return useQuery({ queryKey: qk.audit, queryFn: api.listAuditLogs })
}

/** Index pratiques (id → entité). */
export function useLookups() {
  const stores = useStores().data ?? []
  const products = useProducts().data ?? []
  const categories = useCategories().data ?? []
  const suppliers = useSuppliers().data ?? []
  const users = useUsers().data ?? []
  return useMemo(
    () => ({
      store: new Map(stores.map((s) => [s.id, s])),
      product: new Map(products.map((p) => [p.id, p])),
      category: new Map(categories.map((c) => [c.id, c])),
      supplier: new Map(suppliers.map((s) => [s.id, s])),
      user: new Map(users.map((u) => [u.id, u])),
    }),
    [stores, products, categories, suppliers, users],
  )
}

/** Mutation avec toast de succès / erreur et invalidation des tables touchées. */
export function useAction<TArgs, TRes = unknown>(
  fn: (args: TArgs) => Promise<TRes>,
  opts: { success?: string | ((r: TRes) => string); tables?: string[]; onSuccess?: (r: TRes) => void } = {},
) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: (res) => {
      ;(opts.tables ?? []).forEach((t) => (TABLE_KEYS[t] ?? [[t]]).forEach((k) => qc.invalidateQueries({ queryKey: k })))
      if (opts.success) toast.success(typeof opts.success === 'function' ? opts.success(res) : opts.success)
      opts.onSuccess?.(res)
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
}

/** Distributeurs (dépôt-vente) : liste et fiche détaillée (opérations, marchandise en main). */
export const useDistributors = (enabled = true) => useQuery({ queryKey: ['distributors'], queryFn: api.listDistributors, enabled })
export const useDistributor = (id: string | null) =>
  useQuery({ queryKey: ['distributors', 'detail', id], queryFn: () => api.getDistributor(id!), enabled: !!id })
