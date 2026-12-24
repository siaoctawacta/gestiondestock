import { lazy, Suspense, useEffect } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { LockKeyhole } from 'lucide-react'
import { AppLayout, RequirePermission } from '@/components/layout/AppLayout'
import { useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'
import { can, type Permission } from '@/lib/permissions'
import { homePath } from '@/components/layout/nav'
import { api } from '@/data'
import LoginPage from '@/pages/Login'
import { ForgotPasswordPage, ResetPasswordPage } from '@/pages/PasswordReset'
import { ForbiddenPage, NotFoundPage } from '@/pages/Errors'

const Dashboard = lazy(() => import('@/pages/Dashboard'))
const Pos = lazy(() => import('@/pages/Pos'))
const Sales = lazy(() => import('@/pages/Sales'))
const Customers = lazy(() => import('@/pages/Customers'))
const Products = lazy(() => import('@/pages/Products'))
const Inventory = lazy(() => import('@/pages/Inventory'))
const Transfers = lazy(() => import('@/pages/Transfers'))
const Warehouse = lazy(() => import('@/pages/Warehouse'))
const Movements = lazy(() => import('@/pages/Movements'))
const DailyReports = lazy(() => import('@/pages/DailyReports'))
const Reports = lazy(() => import('@/pages/Reports'))
const DailySummary = lazy(() => import('@/pages/DailySummary'))
const Stores = lazy(() => import('@/pages/Stores'))
const Users = lazy(() => import('@/pages/Users'))
const Roles = lazy(() => import('@/pages/Roles'))
const SalesSettings = lazy(() => import('@/pages/SalesSettings'))
const CatalogSettings = lazy(() => import('@/pages/CatalogSettings'))
const Audit = lazy(() => import('@/pages/Audit'))
const Notifications = lazy(() => import('@/pages/Notifications'))
const Settings = lazy(() => import('@/pages/Settings'))

export const GUARDED_ROUTES: [string, Permission, React.ComponentType][] = [
  ['/pos', 'pos', Pos],
  ['/sales', 'sales.view', Sales],
  ['/customers', 'customers.view', Customers],
  ['/products', 'products.view', Products],
  ['/warehouse', 'inventory.view', Warehouse],
  ['/transfers', 'transfers.view', Transfers],
  ['/movements', 'inventory.view', Movements],
  ['/daily-reports', 'reports.daily.view', DailyReports],
  ['/daily-summary', 'analytics', DailySummary],
  ['/reports', 'analytics', Reports],
  ['/stores', 'stores.view', Stores],
  ['/users', 'users.manage', Users],
  ['/roles', 'roles.manage', Roles],
  ['/sales-settings', 'settings.manage', SalesSettings],
  ['/catalog-settings', 'catalog.settings', CatalogSettings],
  ['/audit', 'audit', Audit],
]

/** Accueil : tableau de bord s'il est permis, sinon la première page ouverte, sinon un message. */
function Home() {
  const user = useAuth((s) => s.user)
  if (can(user, 'dashboard')) return <Dashboard />
  const to = user ? homePath(user, api.mode) : null
  if (to) return <Navigate to={to} replace />
  return (
    <div className="grid min-h-[60vh] place-items-center text-center">
      <div>
        <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-primary/10 text-primary">
          <LockKeyhole className="size-6" />
        </span>
        <p className="mx-auto mt-5 max-w-sm text-sm text-muted-foreground">Aucune page ne vous est ouverte : contactez le Super Admin.</p>
      </div>
    </div>
  )
}

function Splash() {
  return (
    <div className="grid min-h-[50vh] place-items-center">
      <span className="size-6 animate-spin rounded-full border-2 border-primary border-r-transparent" />
    </div>
  )
}

export default function App() {
  const { ready, init } = useAuth()
  const theme = useUi((s) => s.theme)

  useEffect(() => {
    void init()
  }, [init])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
  }, [theme])

  if (!ready)
    return (
      <div className="grid min-h-screen place-items-center">
        <Splash />
      </div>
    )

  return (
    <Suspense fallback={<Splash />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route element={<AppLayout />}>
          <Route index element={<Home />} />
          {GUARDED_ROUTES.map(([path, perm, C]) => (
            <Route
              key={path}
              path={path}
              element={
                <RequirePermission permission={perm}>
                  <C />
                </RequirePermission>
              }
            />
          ))}
          {/* Ancienne page Stocks : renvoie vers Produits (filtre gardé), qui vérifie le droit. */}
          <Route path="/inventory" element={<Inventory />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/forbidden" element={<ForbiddenPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </Suspense>
  )
}
