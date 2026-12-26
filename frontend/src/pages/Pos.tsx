import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Banknote,
  Barcode,
  CheckCircle2,
  CreditCard,
  Minus,
  Plus,
  Printer,
  Search,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  Trash2,
  UserRound,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, Input, Select } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { ProductThumb } from '@/components/common/ProductThumb'
import { EmptyState } from '@/components/common/EmptyState'
import { cartUnits, linePrice, useCart } from '@/store/cart'
import { useAuth } from '@/store/auth'
import { qk, useAction, useCategories, useInventory, useLookups, useProducts, useSalesSettings, useStores } from '@/hooks/queries'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/data'
import { computeSaleTotals, discountFromInput, discountPercent } from '@/data/logic'
import { can, storeScope } from '@/lib/permissions'
import {
  activeProviders,
  allowedModes,
  approvalCovers,
  type Approval,
  DEFAULT_SALES_SETTINGS,
  discountCheck,
  effectivePointsUsed,
  maskPhone,
  normalizePhone,
  normalizeReference,
  pctLabel,
  pointsNeedApproval,
} from '@/lib/salesSettings'
import { cn, formatMoney, formatPackStock, formatPct, shopsOnly } from '@/lib/utils'
import { generateReceiptPdf } from '@/lib/receipt'
import type { CustomerLookup, FieldLevel, MobileProvider, Payment, PaymentMethod, ProductFamily, Profile, Sale, SalesSettings, SaleUnit } from '@/types'

function normalize(s: string) {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

export default function Pos() {
  const user = useAuth((s) => s.user)!
  const { activeStoreId, setActiveStore } = useAuth()
  const stores = useStores().data ?? []
  const scope = storeScope(user)
  const posStores = shopsOnly(stores).filter((s) => s.is_active && (scope === null || scope.includes(s.id)))
  const storeId = activeStoreId ?? null

  if (!storeId) {
    return (
      <Card className="mx-auto max-w-md p-6">
        <h2 className="text-base font-semibold">Choisir une boutique</h2>
        <p className="mt-1 text-sm text-muted-foreground">La caisse fonctionne sur une boutique précise.</p>
        <Select className="mt-4" defaultValue="" onChange={(e) => setActiveStore(e.target.value)}>
          <option value="" disabled>
            Sélectionner…
          </option>
          {posStores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Card>
    )
  }
  return <PosTerminal storeId={storeId} user={user} />
}

function PosTerminal({ storeId, user }: { storeId: string; user: Profile }) {
  const products = useProducts().data ?? []
  const categories = useCategories().data ?? []
  const inventory = useInventory().data ?? []
  const L = useLookups()
  const cart = useCart()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  const [family, setFamily] = useState<ProductFamily>('cosmetic')
  const [payOpen, setPayOpen] = useState(false)
  const [supervisorOpen, setSupervisorOpen] = useState(false)
  const [supervisor, setSupervisor] = useState<{ profile: Profile; approved: Approval } | null>(null)
  const [completed, setCompleted] = useState<Sale | null>(null)
  const [client, setClient] = useState<ClientDraft>(EMPTY_CLIENT)
  const [pointsUsed, setPointsUsed] = useState(0)
  const [pointsOpen, setPointsOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  const stockMap = useMemo(() => {
    const m = new Map<string, number>()
    inventory.filter((i) => i.store_id === storeId).forEach((i) => m.set(i.product_id, i.quantity))
    return m
  }, [inventory, storeId])

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const active = products.filter((p) => p.is_active)
  // Deux rayons à la caisse dès qu'un produit d'alimentation générale est en vente
  const hasGrocery = active.some((p) => p.family === 'grocery')
  const shelf: ProductFamily = hasGrocery ? family : 'cosmetic'
  const shelfCategories = hasGrocery ? categories.filter((c) => (c.family ?? 'cosmetic') === shelf) : categories
  const filtered = useMemo(() => {
    const q = normalize(query.trim())
    return active.filter(
      (p) =>
        (!hasGrocery || (p.family ?? 'cosmetic') === shelf) &&
        (!category || p.category_id === category) &&
        (!q || normalize(`${p.name} ${p.brand} ${p.sku} ${p.barcode ?? ''}`).includes(q)),
    )
  }, [active, query, category, hasGrocery, shelf])

  const subtotal = cart.lines.reduce((a, l) => { const p = productMap.get(l.product_id); return a + (p ? linePrice(p, l.unit) : 0) * l.quantity }, 0)
  const discount = discountFromInput(subtotal, cart.discountMode, cart.discountValue)
  const { data: settings = DEFAULT_SALES_SETTINGS } = useSalesSettings()
  const loyalty = settings.loyalty
  const phoneLevel = settings.fields.customer_phone
  const sentPoints = effectivePointsUsed(pointsUsed, loyalty, phoneLevel)
  const pointsDiscount = sentPoints * loyalty.point_value
  const totals = useMemo(() => {
    try {
      return computeSaleTotals(
        cart.lines.filter((l) => productMap.has(l.product_id)),
        productMap,
        discount,
        pointsDiscount,
      )
    } catch {
      return null
    }
  }, [cart.lines, productMap, discount, pointsDiscount])
  const qc = useQueryClient()
  const pct = discountPercent(subtotal, discount)
  const rule = discountCheck(settings, pct)
  const threshold = pctLabel(settings.discount.supervisor_threshold)
  const approver = can(user, 'discount.approve')
  const discountNeedsSupervisor = !rule.overMax && rule.overThreshold && !approver
  const pointsNeedSupervisor = pointsNeedApproval(sentPoints, loyalty) && !approver
  const needsSupervisor = discountNeedsSupervisor || pointsNeedSupervisor
  // Une autorisation ne vaut que pour la remise et les points que le responsable a vus
  const current: Approval = { discount, points: sentPoints }
  const approvedBy = supervisor && approvalCovers(supervisor.approved, current) ? supervisor.profile : null
  const itemsCount = cart.lines.reduce((a, l) => a + l.quantity, 0)

  // Client : recherche en arrière-plan (un échec n'empêche jamais d'encaisser)
  const nameLevel = settings.fields.customer_name
  const phone = normalizePhone(client.phone)
  const lookup = useQuery({
    queryKey: ['customer-lookup', phone],
    queryFn: () => api.lookupCustomer(phone!),
    enabled: phoneLevel !== 'hidden' && !!phone,
    staleTime: 30_000,
    retry: false,
  })
  const found: CustomerLookup | undefined = phone ? lookup.data : undefined
  const balance = found?.found ? found.points ?? 0 : 0
  const afterDiscount = Math.max(0, subtotal - discount)

  // Les points ne valent que pour ce client et ce panier
  useEffect(() => {
    setPointsUsed(0)
  }, [phone])
  useEffect(() => {
    if (pointsDiscount > afterDiscount) setPointsUsed(0)
  }, [afterDiscount, pointsDiscount])
  // Fidélité coupée ou téléphone masqué entre-temps : on oublie les points choisis
  useEffect(() => {
    if (sentPoints === 0 && pointsUsed > 0) setPointsUsed(0)
  }, [sentPoints, pointsUsed])

  // Le superviseur ne vaut que pour la remise ou les points en cours
  useEffect(() => {
    if (!needsSupervisor) setSupervisor(null)
  }, [needsSupervisor])

  // Le stock se compte en unités : un carton prend pack_size unités
  const step = (id: string, unit: SaleUnit) => (unit === 'pack' ? productMap.get(id)?.pack_size ?? 0 : 1)
  const fits = (id: string, unit: SaleUnit, more = 1) => cartUnits(cart.lines, productMap, id) + step(id, unit) * more <= (stockMap.get(id) ?? 0)
  const addProduct = (id: string, unit: SaleUnit = 'unit') => {
    const available = stockMap.get(id) ?? 0
    if (!fits(id, unit)) {
      toast.error(`Stock insuffisant (${available} disponible${available > 1 ? 's' : ''})`)
      return
    }
    cart.add(id, 1, unit)
  }

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    const q = query.trim()
    if (!q) return
    // Lecteur code-barres : correspondance exacte EAN13 ou SKU
    const pack = active.find((p) => p.pack_size && p.pack_barcode === q)
    if (pack) {
      // Code-barres du carton : un carton entier
      addProduct(pack.id, 'pack')
      setQuery('')
      return
    }
    const exact = active.find((p) => p.barcode === q || p.sku.toLowerCase() === q.toLowerCase())
    const target = exact ?? (filtered.length === 1 ? filtered[0] : null)
    if (target) {
      addProduct(target.id)
      setQuery('')
    } else if (/^\d{8,13}$/.test(q)) {
      toast.error(`Code-barres inconnu : ${q}`)
      setQuery('')
    }
  }

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault()
        searchRef.current?.focus()
      }
      if (e.key === 'F9' && cart.lines.length) {
        e.preventDefault()
        startPayment()
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })

  /** Contrôles du bloc Client avant d'encaisser (le serveur refait les mêmes). */
  const clientError = (): string | null => {
    if (phoneLevel === 'hidden') return null
    if (!client.phone.trim()) return phoneLevel === 'required' ? 'Téléphone du client obligatoire' : null
    if (!phone) return 'Numéro de téléphone invalide'
    const knownName = found?.found ? found.name : null
    if (nameLevel === 'required' && !knownName && client.name.trim().length < 2) return 'Nom du client obligatoire'
    return null
  }

  const submitSale = async (payments: Payment[], approver: Profile | null = approvedBy) => {
    const sale = await api
      .createSale({
        store_id: storeId,
        items: cart.lines,
        discount_amount: discount,
        payments,
        supervisor_id: approver?.id ?? null,
        customer: phoneLevel !== 'hidden' && phone
          ? { phone, name: nameLevel !== 'hidden' && client.name.trim() ? client.name.trim() : null, contact_consent: client.consent }
          : null,
        points_used: sentPoints,
      })
      .catch((e) => {
        // Réglages ou solde peut-être changés depuis l'ouverture de la caisse : on les relit
        void qc.invalidateQueries({ queryKey: qk.salesSettings })
        void qc.invalidateQueries({ queryKey: ['customer-lookup'] })
        throw e
      })
    cart.clear()
    setSupervisor(null)
    setClient(EMPTY_CLIENT)
    setPointsUsed(0)
    setPayOpen(false)
    void qc.invalidateQueries({ queryKey: ['customer-lookup'] })
    setCompleted(sale)
  }

  const paidByPoints = !!totals && totals.total === 0 && sentPoints > 0

  const proceed = async (approver: Profile | null = approvedBy) => {
    if (!paidByPoints) return setPayOpen(true)
    setBusy(true)
    try {
      await submitSale([], approver)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const startPayment = () => {
    if (!cart.lines.length) return
    if (rule.overMax) return void toast.error(rule.maxMessage)
    const err = clientError()
    if (err) return void toast.error(err)
    if (needsSupervisor && !approvedBy) return setSupervisorOpen(true)
    void proceed()
  }

  return (
    <div className="-m-4 grid h-[calc(100dvh-4rem-var(--banner-h,0px))] grid-cols-1 grid-rows-[1fr_auto] sm:-m-6 lg:-m-8 lg:grid-cols-[1fr_420px] lg:grid-rows-1">
      {/* Catalogue */}
      <section className="flex min-h-0 flex-col">
        <div className="space-y-3 border-b bg-card p-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onSearchKey}
              placeholder="Rechercher un produit ou scanner un code-barres…"
              className="h-12 rounded-xl pl-10 pr-24 text-base"
            />
            <span className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-1.5 text-[11px] text-muted-foreground">
              <Barcode className="size-4" />
              <kbd className="rounded border bg-muted px-1.5 font-mono">F2</kbd>
            </span>
          </div>
          {hasGrocery && (
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1" role="tablist" aria-label="Rayon">
              {(['cosmetic', 'grocery'] as ProductFamily[]).map((f) => (
                <button
                  key={f}
                  role="tab"
                  aria-selected={shelf === f}
                  onClick={() => {
                    setFamily(f)
                    setCategory(null)
                  }}
                  className={cn('rounded-lg py-2 text-sm font-medium transition-colors', shelf === f ? 'bg-card shadow-sm' : 'text-muted-foreground hover:text-foreground')}
                >
                  {f === 'cosmetic' ? 'Cosmétique' : 'Alimentation générale'}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-thin">
            {[{ id: null, name: 'Tout' }, ...shelfCategories].map((c) => (
              <button
                key={c.id ?? 'all'}
                onClick={() => setCategory(c.id)}
                className={cn(
                  'shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors',
                  category === c.id ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-muted',
                )}
              >
                {c.name}
              </button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-4 scrollbar-thin">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
            {filtered.map((p) => {
              const stock = stockMap.get(p.id) ?? 0
              const inCart = cartUnits(cart.lines, productMap, p.id)
              const packs = !!(p.pack_size && p.pack_price)
              const stockLabel = (
                <span
                  className={cn(
                    'text-[10px] font-medium tabular',
                    stock <= 0 ? 'text-red-600' : stock <= p.min_stock_level ? 'text-amber-600' : 'text-muted-foreground',
                  )}
                >
                  {stock <= 0 ? 'Rupture' : `${formatPackStock(stock, p.pack_size)} en stock`}
                </span>
              )
              const badge = inCart > 0 && (
                <span className="absolute right-2 top-2 z-10 grid h-6 min-w-6 place-items-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">
                  {inCart}
                </span>
              )
              const face = (
                <>
                  <ProductThumb product={p} className="mb-3 aspect-square h-auto w-full rounded-lg text-lg" />
                  <p className="line-clamp-2 min-h-[2.5em] text-[13px] font-medium leading-tight">{p.name}</p>
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{p.brand}</p>
                </>
              )
              const cardCls = cn(
                'group relative flex flex-col rounded-xl border bg-card p-3 text-left transition-all hover:border-primary/40 hover:shadow-md',
                inCart > 0 && 'border-primary ring-1 ring-primary/30',
              )
              if (packs)
                // Produit vendu à l'unité ou au carton : deux boutons
                return (
                  <div key={p.id} className={cn(cardCls, stock <= 0 && 'opacity-50')}>
                    {badge}
                    {face}
                    <div className="mt-1.5">{stockLabel}</div>
                    <div className="mt-2 grid grid-cols-2 gap-1.5">
                      <button
                        onClick={() => addProduct(p.id, 'unit')}
                        disabled={stock <= 0}
                        aria-label={`${p.name} à l'unité`}
                        className="rounded-lg border px-1.5 py-1.5 text-center hover:bg-muted active:scale-[0.98] disabled:cursor-not-allowed"
                      >
                        <span className="block text-[10px] text-muted-foreground">Unité</span>
                        <span className="block truncate text-xs font-semibold tabular">{formatMoney(p.selling_price, false)}</span>
                      </button>
                      <button
                        onClick={() => addProduct(p.id, 'pack')}
                        disabled={stock < (p.pack_size ?? 0)}
                        aria-label={`${p.name} au carton`}
                        className="rounded-lg border border-primary/40 bg-primary/5 px-1.5 py-1.5 text-center hover:bg-primary/10 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <span className="block text-[10px] text-muted-foreground">Carton ×{p.pack_size}</span>
                        <span className="block truncate text-xs font-semibold tabular">{formatMoney(p.pack_price ?? 0, false)}</span>
                      </button>
                    </div>
                  </div>
                )
              return (
                <button
                  key={p.id}
                  onClick={() => addProduct(p.id)}
                  disabled={stock <= 0}
                  className={cn(cardCls, 'active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50')}
                >
                  {badge}
                  {face}
                  <div className="mt-2 flex items-end justify-between">
                    <span className="text-sm font-semibold tabular">{formatMoney(p.selling_price)}</span>
                    {stockLabel}
                  </div>
                </button>
              )
            })}
          </div>
          {!filtered.length && <EmptyState icon={Search} title="Aucun produit trouvé" description="Essayez un autre terme ou une autre catégorie." />}
        </div>
      </section>

      {/* Panier */}
      <aside className="flex max-h-[55vh] min-h-0 flex-col border-t bg-card lg:max-h-none lg:border-l lg:border-t-0">
        <div className="flex items-center justify-between border-b px-5 py-4">
          <div>
            <p className="text-sm font-semibold">Panier</p>
            <p className="text-[11px] text-muted-foreground">
              {L.store.get(storeId)?.name} · {itemsCount} article{itemsCount > 1 ? 's' : ''}
            </p>
          </div>
          {cart.lines.length > 0 && (
            <Button variant="ghost" size="sm" onClick={cart.clear} className="text-muted-foreground">
              <Trash2 /> Vider
            </Button>
          )}
        </div>
        <div className="flex-1 overflow-y-auto px-3 py-2 scrollbar-thin">
          {cart.lines.length === 0 ? (
            <EmptyState icon={ShoppingCart} title="Panier vide" description="Scannez ou touchez un produit pour l’ajouter." />
          ) : (
            <ul className="divide-y">
              {cart.lines.map((l) => {
                const p = productMap.get(l.product_id)
                if (!p) return null
                const unit: SaleUnit = l.unit ?? 'unit'
                const price = linePrice(p, unit)
                const per = step(p.id, unit)
                // Ce que cette ligne peut encore prendre, les autres lignes du même produit comptées
                const room = Math.floor(((stockMap.get(p.id) ?? 0) - cartUnits(cart.lines, productMap, p.id) + l.quantity * per) / Math.max(1, per))
                return (
                  <li key={`${l.product_id}-${unit}`} className="flex items-center gap-3 px-2 py-3">
                    <ProductThumb product={p} className="size-10" />
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-[13px] font-medium leading-tight">{p.name}</p>
                      <p className="text-[11px] text-muted-foreground tabular">
                        {unit === 'pack' ? `Carton ×${p.pack_size} · ` : ''}
                        {formatMoney(price)}
                      </p>
                    </div>
                    <div className="flex items-center rounded-lg border">
                      <button className="grid size-8 place-items-center hover:bg-muted" onClick={() => cart.setQty(p.id, l.quantity - 1, unit)} aria-label="Moins">
                        <Minus className="size-3.5" />
                      </button>
                      <input
                        value={l.quantity}
                        inputMode="numeric"
                        onChange={(e) => {
                          const v = parseInt(e.target.value, 10) || 0
                          cart.setQty(p.id, Math.min(v, room), unit)
                        }}
                        className="w-8 bg-transparent text-center text-sm font-semibold tabular outline-none"
                      />
                      <button
                        className="grid size-8 place-items-center hover:bg-muted disabled:opacity-40"
                        disabled={l.quantity >= room}
                        onClick={() => cart.setQty(p.id, l.quantity + 1, unit)}
                        aria-label="Plus"
                      >
                        <Plus className="size-3.5" />
                      </button>
                    </div>
                    <span className="min-w-[5.5rem] text-right text-sm font-semibold tabular">{formatMoney(price * l.quantity)}</span>
                    <button onClick={() => cart.remove(p.id, unit)} className="text-muted-foreground hover:text-destructive" aria-label="Retirer">
                      <X className="size-4" />
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="space-y-3 border-t p-5">
          {phoneLevel !== 'hidden' && (
            <ClientBlock
              client={client}
              onChange={setClient}
              phoneLevel={phoneLevel}
              nameLevel={nameLevel}
              lookup={found}
              searching={!!phone && lookup.isFetching}
              phoneValid={!!phone}
              loyaltyOn={loyalty.enabled}
              canUsePoints={loyalty.enabled && !!found?.found && balance >= Math.max(1, loyalty.min_redeem) && afterDiscount > 0}
              pointsUsed={pointsUsed}
              pointsDiscount={pointsDiscount}
              onPoints={() => setPointsOpen(true)}
              onClearPoints={() => setPointsUsed(0)}
            />
          )}
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg border p-0.5 text-xs">
              {(['percent', 'amount'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => cart.setDiscount(m, 0)}
                  className={cn('rounded-md px-2.5 py-1 font-medium', cart.discountMode === m ? 'bg-muted text-foreground' : 'text-muted-foreground')}
                >
                  {m === 'percent' ? '%' : 'XOF'}
                </button>
              ))}
            </div>
            <Input
              type="number"
              min={0}
              value={cart.discountValue || ''}
              onChange={(e) => cart.setDiscount(cart.discountMode, Number(e.target.value))}
              placeholder="Remise"
              className="h-8"
            />
          </div>
          {rule.overMax && (
            <p role="alert" className="flex items-center gap-1.5 rounded-lg bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
              <ShieldCheck className="size-3.5" />
              {rule.maxMessage}
            </p>
          )}
          {needsSupervisor && (
            <p className={cn('flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px]', approvedBy ? 'bg-emerald-500/10 text-emerald-700' : 'bg-amber-500/10 text-amber-700')}>
              <ShieldCheck className="size-3.5" />
              {approvedBy
                ? `${discountNeedsSupervisor ? 'Remise' : 'Points'} ${discountNeedsSupervisor && pointsNeedSupervisor ? 'et points autorisés' : 'autorisé' + (discountNeedsSupervisor ? 'e' : 's')} par ${approvedBy.first_name} ${approvedBy.last_name}`
                : discountNeedsSupervisor
                  ? `Remise > ${threshold} % : validation superviseur requise`
                  : `Plus de ${loyalty.supervisor_points} points : validation d'un responsable requise`}
            </p>
          )}
          <dl className="space-y-1.5 text-sm">
            <div className="flex justify-between text-muted-foreground">
              <dt>Sous-total</dt>
              <dd className="tabular">{formatMoney(subtotal)}</dd>
            </div>
            {discount > 0 && (
              <div className="flex justify-between text-muted-foreground">
                <dt>Remise ({formatPct(pct)})</dt>
                <dd className="tabular text-primary">− {formatMoney(discount)}</dd>
              </div>
            )}
            {pointsDiscount > 0 && (
              <div className="flex justify-between text-muted-foreground">
                <dt>Points utilisés ({pointsUsed})</dt>
                <dd className="tabular text-primary">− {formatMoney(pointsDiscount)}</dd>
              </div>
            )}
            <div className="flex justify-between text-xs text-muted-foreground">
              <dt>dont TVA</dt>
              <dd className="tabular">{formatMoney(totals?.tax_amount ?? 0)}</dd>
            </div>
            <div className="flex items-baseline justify-between pt-2">
              <dt className="font-semibold">Total TTC</dt>
              <dd className="text-2xl font-semibold tracking-tight tabular">{formatMoney(totals?.total ?? 0)}</dd>
            </div>
          </dl>
          <Button size="xl" className="w-full" disabled={!cart.lines.length} loading={busy} onClick={startPayment}>
            {paidByPoints ? 'Valider (réglé en points)' : 'Encaisser'} <kbd className="ml-1 rounded bg-white/20 px-1.5 font-mono text-xs">F9</kbd>
          </Button>
        </div>
      </aside>

      <PointsDialog
        open={pointsOpen}
        onOpenChange={setPointsOpen}
        balance={balance}
        minRedeem={loyalty.min_redeem}
        pointValue={loyalty.point_value}
        maxByTotal={Math.floor(afterDiscount / loyalty.point_value)}
        initial={pointsUsed}
        onConfirm={(n) => {
          setPointsUsed(n)
          setPointsOpen(false)
        }}
      />
      <SupervisorDialog
        description={
          discountNeedsSupervisor && pointsNeedSupervisor
            ? `La remise dépasse ${threshold} % et plus de ${loyalty.supervisor_points} points sont utilisés : un responsable doit autoriser la vente.`
            : discountNeedsSupervisor
              ? `Une remise supérieure à ${threshold} % doit être autorisée par un responsable.`
              : `L'utilisation de plus de ${loyalty.supervisor_points} points doit être autorisée par un responsable.`
        }
        open={supervisorOpen}
        onOpenChange={setSupervisorOpen}
        onApproved={(p) => {
          setSupervisor({ profile: p, approved: current })
          setSupervisorOpen(false)
          void proceed(p)
        }}
      />
      {totals && (
        <PaymentDialog
          open={payOpen}
          onOpenChange={setPayOpen}
          total={totals.total}
          settings={settings}
          storeId={storeId}
          onConfirm={(payments) => submitSale(payments)}
        />
      )}
      <ReceiptDialog sale={completed} onClose={() => {
        setCompleted(null)
        setTimeout(() => searchRef.current?.focus(), 50)
      }} />
    </div>
  )
}

function SupervisorDialog({
  open,
  onOpenChange,
  onApproved,
  description,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  onApproved: (p: Profile) => void
  description: string
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const verify = useAction(() => api.verifySupervisor(email, password), {
    onSuccess: (p) => {
      setPassword('')
      onApproved(p)
    },
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" title="Validation superviseur" description={description}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            verify.mutate(undefined)
          }}
        >
          <Field label="Email du superviseur">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          </Field>
          <Field label="Mot de passe">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <DialogFooter>
            <Button type="submit" loading={verify.isPending}>
              <ShieldCheck /> Autoriser
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const METHODS: { key: PaymentMethod; label: string; icon: typeof Banknote }[] = [
  { key: 'cash', label: 'Espèces', icon: Banknote },
  { key: 'mobile_money', label: 'Mobile Money', icon: Smartphone },
  { key: 'card', label: 'Carte', icon: CreditCard },
]

function PaymentDialog({
  open,
  onOpenChange,
  total,
  settings,
  storeId,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  total: number
  settings: SalesSettings
  storeId: string
  onConfirm: (payments: Payment[]) => Promise<void>
}) {
  // Modes proposés : réglages du réseau, opérateurs actifs, moins ce que le Super Admin a retiré à la boutique
  const modes = allowedModes(settings, storeId)
  const providers = activeProviders(settings).filter((p) => modes.includes(p.code))
  const methods = METHODS.filter((m) => (m.key === 'mobile_money' ? providers.length > 0 : modes.includes(m.key)))
  const firstMethod = methods[0]?.key ?? 'cash'
  const [method, setMethod] = useState<PaymentMethod>(firstMethod)
  const [provider, setProvider] = useState<MobileProvider>(providers[0]?.code ?? '')
  const [received, setReceived] = useState('')
  const [txRef, setTxRef] = useState('')
  const [busy, setBusy] = useState(false)
  const refLevel: FieldLevel = settings.fields.mobile_money_reference
  const ref = normalizeReference(txRef)
  const refOk = refLevel === 'hidden' || (ref !== null && (ref !== '' || refLevel === 'optional'))

  useEffect(() => {
    if (open) {
      setMethod(firstMethod)
      setProvider((p) => (providers.some((x) => x.code === p) ? p : providers[0]?.code ?? ''))
      setReceived('')
      setTxRef('')
    }
  }, [open])

  const receivedNum = Number(received) || 0
  const change = receivedNum - total
  const quick = [...new Set([total, Math.ceil(total / 1000) * 1000, Math.ceil(total / 5000) * 5000, Math.ceil(total / 10000) * 10000])]
    .filter((v) => v >= total)
    .slice(0, 4)
  const available = methods.some((m) => m.key === method)
  const canPay = available && (method === 'mobile_money' ? !!provider && refOk : method !== 'cash' || receivedNum >= total)

  const confirm = async () => {
    if (!canPay) return
    setBusy(true)
    try {
      await onConfirm([
        {
          method,
          provider: method === 'mobile_money' ? provider : null,
          amount: total,
          amount_received: method === 'cash' ? receivedNum : null,
          change_given: method === 'cash' ? change : null,
          reference: method === 'mobile_money' && refLevel !== 'hidden' ? ref || null : null,
        },
      ])
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" title="Encaissement" description="Sélectionnez le mode de règlement">
        <div className="rounded-xl bg-muted/60 p-4 text-center">
          <p className="text-xs text-muted-foreground">Montant à encaisser</p>
          <p className="mt-1 text-3xl font-semibold tracking-tight tabular">{formatMoney(total)}</p>
        </div>
        {!methods.length && (
          <p role="alert" className="mt-4 rounded-xl border border-dashed p-4 text-center text-sm text-muted-foreground">
            Aucun mode de paiement n’est proposé dans cette boutique. Contactez le Super Admin.
          </p>
        )}
        <div className={cn('mt-4 grid gap-2', methods.length === 3 ? 'grid-cols-3' : methods.length === 2 ? 'grid-cols-2' : 'grid-cols-1')}>
          {methods.map((m) => (
            <button
              key={m.key}
              onClick={() => setMethod(m.key)}
              className={cn(
                'flex flex-col items-center gap-1.5 rounded-xl border p-3 text-xs font-medium transition-colors',
                method === m.key ? 'border-primary bg-accent text-accent-foreground' : 'hover:bg-muted',
              )}
            >
              <m.icon className="size-5" />
              {m.label}
            </button>
          ))}
        </div>

        <div className="mt-5">
          {method === 'cash' && (
            <div className="space-y-3">
              <Field label="Montant reçu">
                <Input
                  type="number"
                  inputMode="numeric"
                  autoFocus
                  value={received}
                  onChange={(e) => setReceived(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && confirm()}
                  className="h-12 text-lg font-semibold tabular"
                  placeholder="0"
                />
              </Field>
              <div className="grid grid-cols-4 gap-2">
                {quick.map((q) => (
                  <Button key={q} variant="outline" size="sm" onClick={() => setReceived(String(q))} className="tabular">
                    {formatMoney(q, false)}
                  </Button>
                ))}
              </div>
              <div className={cn('flex items-center justify-between rounded-xl border p-4', change >= 0 && receivedNum > 0 ? 'border-emerald-500/30 bg-emerald-500/5' : '')}>
                <span className="text-sm text-muted-foreground">Monnaie à rendre</span>
                <span className={cn('text-xl font-semibold tabular', change < 0 && 'text-muted-foreground')}>
                  {formatMoney(Math.max(0, change))}
                </span>
              </div>
            </div>
          )}
          {method === 'mobile_money' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                {providers.map((p) => (
                  <button
                    key={p.code}
                    onClick={() => setProvider(p.code)}
                    className={cn(
                      'flex items-center justify-center gap-2 rounded-xl border p-3 text-xs font-medium',
                      provider === p.code ? 'border-primary bg-accent' : 'hover:bg-muted',
                    )}
                  >
                    <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: p.color }} />
                    {p.name}
                  </button>
                ))}
              </div>
              {refLevel !== 'hidden' && (
                <Field
                  label={refLevel === 'required' ? 'Référence de transaction' : 'Référence de transaction (facultatif)'}
                  error={txRef.trim() && ref === null ? '4 à 40 lettres, chiffres, tirets ou points' : undefined}
                >
                  <Input value={txRef} onChange={(e) => setTxRef(e.target.value)} placeholder="Ex. MP2611…" autoCapitalize="characters" />
                </Field>
              )}
              <p className="text-xs text-muted-foreground">Confirmez la réception du paiement sur le terminal marchand avant de valider.</p>
            </div>
          )}
          {method === 'card' && (
            <p className="rounded-xl border border-dashed p-4 text-center text-sm text-muted-foreground">
              Présentez la carte sur le TPE puis validez une fois le paiement accepté.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Annuler
          </Button>
          <Button size="lg" onClick={confirm} disabled={!canPay} loading={busy}>
            <CheckCircle2 /> Valider la vente
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ReceiptDialog({ sale, onClose }: { sale: Sale | null; onClose: () => void }) {
  const L = useLookups()
  const user = useAuth((s) => s.user)
  const { data: settings } = useSalesSettings()
  if (!sale) return null
  const store = L.store.get(sale.store_id)
  const pay = sale.payments[0]
  return (
    <Dialog open={!!sale} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="sm" title="Vente enregistrée" description={sale.reference}>
        <div className="flex flex-col items-center text-center">
          <span className="grid size-14 place-items-center rounded-full bg-emerald-500/10 text-emerald-600">
            <CheckCircle2 className="size-7" />
          </span>
          <p className="mt-3 text-3xl font-semibold tracking-tight tabular">{formatMoney(sale.total)}</p>
          {pay?.method === 'cash' && pay.change_given !== null && pay.change_given > 0 && (
            <p className="mt-1 rounded-full bg-emerald-500/10 px-3 py-1 text-sm font-medium text-emerald-700">
              Rendu : {formatMoney(pay.change_given)}
            </p>
          )}
        </div>
        <div className="mt-5 space-y-1 rounded-xl border bg-muted/30 p-4 font-mono text-[11px]">
          {sale.items.map((i, n) => (
            <div key={`${i.product_id}-${n}`} className="flex justify-between gap-2">
              <span className="truncate">
                {i.packs ? `${i.packs} carton${i.packs > 1 ? 's' : ''} ×${i.pack_size}` : i.quantity} × {i.product_name}
              </span>
              <span className="tabular">{formatMoney(i.line_total, false)}</span>
            </div>
          ))}
          {sale.discount_amount > 0 && (
            <div className="flex justify-between border-t pt-1">
              <span>Remise</span>
              <span>−{formatMoney(sale.discount_amount, false)}</span>
            </div>
          )}
          {(sale.points_discount ?? 0) > 0 && (
            <div className="flex justify-between">
              <span>Points utilisés ({sale.points_used})</span>
              <span>−{formatMoney(sale.points_discount ?? 0, false)}</span>
            </div>
          )}
          {sale.customer && (
            <div className="border-t pt-1">
              Client : {sale.customer.name || maskPhone(sale.customer.phone)}
              {settings?.loyalty.enabled || (sale.points_earned ?? 0) > 0 ? (
                <span className="block">
                  Points gagnés : {sale.points_earned ?? 0} — solde : {sale.customer.points}
                </span>
              ) : null}
            </div>
          )}
        </div>
        <DialogFooter className="sm:justify-between">
          <Button variant="outline" onClick={() => generateReceiptPdf(sale, store, user ?? undefined, true, settings)}>
            <Printer /> Imprimer le ticket
          </Button>
          <Button onClick={onClose}>Nouvelle vente</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/* ------------------------------------------------------------------ Client */

interface ClientDraft {
  phone: string
  name: string
  consent: boolean
}

const EMPTY_CLIENT: ClientDraft = { phone: '', name: '', consent: false }

function ClientBlock({
  client,
  onChange,
  phoneLevel,
  nameLevel,
  lookup,
  searching,
  phoneValid,
  loyaltyOn,
  canUsePoints,
  pointsUsed,
  pointsDiscount,
  onPoints,
  onClearPoints,
}: {
  client: ClientDraft
  onChange: (c: ClientDraft) => void
  phoneLevel: FieldLevel
  nameLevel: FieldLevel
  lookup: CustomerLookup | undefined
  searching: boolean
  phoneValid: boolean
  loyaltyOn: boolean
  canUsePoints: boolean
  pointsUsed: number
  pointsDiscount: number
  onPoints: () => void
  onClearPoints: () => void
}) {
  const known = lookup?.found ? lookup : null
  const showName = nameLevel !== 'hidden' && phoneValid && !searching && !known?.name
  return (
    <div className="space-y-2 rounded-xl border bg-muted/30 p-2.5" aria-label="Client">
      <div className="flex items-center gap-2">
        <UserRound className="size-4 shrink-0 text-muted-foreground" />
        <Input
          type="tel"
          inputMode="tel"
          value={client.phone}
          onChange={(e) => onChange({ ...client, phone: e.target.value })}
          placeholder={phoneLevel === 'required' ? 'Téléphone du client (obligatoire)' : 'Téléphone du client'}
          aria-label="Téléphone du client"
          className="h-8"
        />
      </div>
      {client.phone.trim() && !phoneValid && <p className="pl-6 text-[11px] text-destructive">Numéro incomplet ou invalide</p>}
      {phoneValid && searching && <p className="pl-6 text-[11px] text-muted-foreground">Recherche du client…</p>}
      {known && (
        <p className="pl-6 text-xs">
          <span className="font-medium">{known.name || 'Client sans nom'}</span>
          {loyaltyOn && <span className="text-muted-foreground"> · {known.points ?? 0} points</span>}
        </p>
      )}
      {phoneValid && !searching && lookup && !lookup.found && <p className="pl-6 text-[11px] text-muted-foreground">Nouveau client</p>}
      {showName && (
        <Input
          value={client.name}
          onChange={(e) => onChange({ ...client, name: e.target.value })}
          placeholder={nameLevel === 'required' ? 'Nom du client (obligatoire)' : 'Nom du client'}
          aria-label="Nom du client"
          className="h-8"
        />
      )}
      {phoneValid && (
        <div className="flex flex-wrap items-center justify-between gap-2 pl-6">
          {known?.contact_consent ? (
            <span className="text-[11px] text-emerald-700">Accepte d’être recontacté</span>
          ) : known?.do_not_call ? (
            <span className="text-[11px] text-muted-foreground">Ce client a demandé à ne plus être appelé</span>
          ) : (
            <label className="flex items-center gap-1.5 text-[11px]">
              <input type="checkbox" className="size-3.5 accent-primary" checked={client.consent} onChange={(e) => onChange({ ...client, consent: e.target.checked })} />
              Accepte d’être recontacté
            </label>
          )}
          {pointsUsed > 0 ? (
            <button type="button" onClick={onClearPoints} className="text-[11px] font-medium text-primary hover:underline">
              {pointsUsed} points (−{formatMoney(pointsDiscount)}) · retirer
            </button>
          ) : (
            canUsePoints && (
              <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" onClick={onPoints}>
                Utiliser des points
              </Button>
            )
          )}
        </div>
      )}
    </div>
  )
}

function PointsDialog({
  open,
  onOpenChange,
  balance,
  minRedeem,
  pointValue,
  maxByTotal,
  initial,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  balance: number
  minRedeem: number
  pointValue: number
  maxByTotal: number
  initial: number
  onConfirm: (n: number) => void
}) {
  const max = Math.min(balance, maxByTotal)
  const [value, setValue] = useState('')
  useEffect(() => {
    if (open) setValue(String(initial || max))
  }, [open])
  const n = Math.floor(Number(value) || 0)
  const error =
    n <= 0 ? 'Indiquez un nombre de points'
      : n < minRedeem ? `Minimum ${minRedeem} points pour les utiliser`
        : n > balance ? 'Solde de points insuffisant'
          : n > maxByTotal ? 'La réduction par points dépasse le montant à payer'
            : null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" title="Utiliser des points" description={`Solde : ${balance} points · 1 point = ${formatMoney(pointValue)}`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!error) onConfirm(n)
          }}
        >
          <Field label="Nombre de points" error={value ? error ?? undefined : undefined}>
            <Input type="number" inputMode="numeric" min={0} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          </Field>
          <p className="text-sm">
            Réduction : <span className="font-semibold tabular">{formatMoney(error ? 0 : n * pointValue)}</span>
            <span className="block text-xs text-muted-foreground">Au plus {max} points pour ce panier.</span>
          </p>
          <DialogFooter>
            <Button type="submit" disabled={!!error}>
              Appliquer
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
