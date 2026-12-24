import {
  ArrowLeftRight,
  BarChart3,
  CalendarCheck,
  Bell,
  ClipboardCheck,
  History,
  KeyRound,
  WalletCards,
  LayoutDashboard,
  Package,
  Receipt,
  ScrollText,
  Settings,
  ShoppingCart,
  Warehouse,
  Store,
  Tags,
  Users,
  UserRound,
  type LucideIcon,
} from 'lucide-react'
import { can, type Permission } from '@/lib/permissions'
import type { Role } from '@/types'

export interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  /** Droit requis ; absent = toujours visible (pages personnelles). */
  permission?: Permission
  /** Masqué pour ce mode de données (page réservée à l'API Laravel et à la démo). */
  hiddenIn?: 'supabase'
  /** Visible seulement si un magasin central actif est dans le périmètre de la personne. */
  needsWarehouse?: true
}

export const NAV: { title: string; items: NavItem[] }[] = [
  {
    title: 'Pilotage',
    items: [
      { to: '/', label: 'Tableau de bord', icon: LayoutDashboard, permission: 'dashboard' },
      { to: '/daily-summary', label: 'Bilan du jour', icon: CalendarCheck, permission: 'analytics' },
      { to: '/reports', label: 'Rapports & exports', icon: BarChart3, permission: 'analytics' },
    ],
  },
  {
    title: 'Ventes',
    items: [
      { to: '/pos', label: 'Caisse POS', icon: ShoppingCart, permission: 'pos' },
      { to: '/sales', label: 'Historique ventes', icon: Receipt, permission: 'sales.view' },
      { to: '/customers', label: 'Clients', icon: UserRound, permission: 'customers.view', hiddenIn: 'supabase' },
      { to: '/daily-reports', label: 'Déclarations', icon: ClipboardCheck, permission: 'reports.daily.view' },
    ],
  },
  {
    title: 'Stock',
    items: [
      { to: '/warehouse', label: 'Magasin', icon: Warehouse, permission: 'inventory.view', needsWarehouse: true },
      { to: '/products', label: 'Produits', icon: Package, permission: 'products.view' },
      { to: '/transfers', label: 'Transferts', icon: ArrowLeftRight, permission: 'transfers.view' },
      { to: '/movements', label: 'Mouvements', icon: History, permission: 'inventory.view' },
    ],
  },
  {
    title: 'Administration',
    items: [
      { to: '/stores', label: 'Boutiques', icon: Store, permission: 'stores.view' },
      { to: '/users', label: 'Utilisateurs', icon: Users, permission: 'users.manage' },
      { to: '/roles', label: 'Rôles et droits', icon: KeyRound, permission: 'roles.manage' },
      { to: '/sales-settings', label: 'Caisse et paiements', icon: WalletCards, permission: 'settings.manage', hiddenIn: 'supabase' },
      { to: '/catalog-settings', label: 'Catégories & fournisseurs', icon: Tags, permission: 'catalog.settings' },
      { to: '/audit', label: 'Journal d’audit', icon: ScrollText, permission: 'audit' },
    ],
  },
  {
    title: 'Compte',
    items: [
      { to: '/notifications', label: 'Notifications', icon: Bell },
      { to: '/settings', label: 'Paramètres', icon: Settings },
    ],
  },
]

/**
 * Page d'accueil : le tableau de bord s'il est permis, sinon la première page permise
 * dans l'ordre du menu (hors pages personnelles), sinon null (aucune page ouverte).
 */
export function homePath(user: { role: Role; permissions?: Permission[] }, mode: string): string | null {
  if (can(user, 'dashboard')) return '/'
  for (const group of NAV) {
    if (group.title === 'Compte') continue
    const item = group.items.find((i) => i.to !== '/' && i.permission && can(user, i.permission) && i.hiddenIn !== mode)
    if (item) return item.to
  }
  return null
}
