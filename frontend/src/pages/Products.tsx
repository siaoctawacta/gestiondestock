import { useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { QRCodeSVG } from 'qrcode.react'
import { AlertTriangle, Boxes, ImagePlus, PackagePlus, PackageX, Pencil, Plus, QrCode, RefreshCw, SlidersHorizontal, Trash2, Wallet } from 'lucide-react'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { StatCard } from '@/components/common/StatCard'
import { AdjustDialog, MinLevelDialog, StockEntryDialog, useScopedStores, type MinLevelRow } from '@/components/stock/StockDialogs'
import { ProductRemoveDialog, canRemoveProduct, removeLabel } from '@/components/common/ProductRemoveDialog'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { PageHeader } from '@/components/common/PageHeader'
import { DataTable } from '@/components/common/DataTable'
import { ProductThumb } from '@/components/common/ProductThumb'
import { ExportMenu } from '@/components/common/ExportMenu'
import { StockBadge } from '@/components/common/badges'
import { useAction, useCategories, useInventory, useLookups, useProducts, useSuppliers } from '@/hooks/queries'
import { useAuth } from '@/store/auth'
import { api } from '@/data'
import { can } from '@/lib/permissions'
import { ean13, generateSku, isValidEan13 } from '@/data/logic'
import { computeMargin, formatMoney, formatNumber, formatPackStock, formatPct, receivingStores } from '@/lib/utils'
import { exportExcel, exportPdf, pdfMoney } from '@/lib/export'
import { effectiveMin, productStock, stockStats } from '@/lib/analytics'
import type { InventoryItem, Product } from '@/types'

export default function Products() {
  const user = useAuth((s) => s.user)
  const activeStoreId = useAuth((s) => s.activeStoreId)
  const products = useProducts()
  const categories = useCategories().data ?? []
  const inventoryQ = useInventory()
  const L = useLookups()
  const [params, setParams] = useSearchParams()
  const status = params.get('filter') ?? 'all'
  const [cat, setCat] = useState('')
  const [editing, setEditing] = useState<Partial<Product> | null>(null)
  const [detail, setDetail] = useState<Product | null>(null)
  const [removing, setRemoving] = useState<Product | null>(null)
  const [entry, setEntry] = useState<{ productId?: string } | null>(null)
  const [adjust, setAdjust] = useState<{ store_id?: string; product_id?: string } | null>(null)
  const editable = can(user, 'products.edit')
  const deleter = can(user, 'products.delete')
  const seeStock = can(user, 'inventory.view')
  const canMove = can(user, 'inventory.move')
  const canAdjust = can(user, 'inventory.adjust')

  // Stock de la boutique choisie en haut, sinon de tout le périmètre
  const inventory = useMemo(
    () => (inventoryQ.data ?? []).filter((i) => !activeStoreId || i.store_id === activeStoreId),
    [inventoryQ.data, activeStoreId],
  )
  const stockOf = useMemo(() => {
    const byProduct = new Map<string, InventoryItem[]>()
    inventory.forEach((i) => byProduct.set(i.product_id, [...(byProduct.get(i.product_id) ?? []), i]))
    const m = new Map<string, ReturnType<typeof productStock>>()
    ;(products.data ?? []).forEach((p) => m.set(p.id, productStock(p, byProduct.get(p.id) ?? [])))
    return m
  }, [products.data, inventory])
  const stats = stockStats(inventory, L.product)
  const where = activeStoreId ? L.store.get(activeStoreId)?.name ?? 'boutique' : 'réseau'

  const rows = (products.data ?? [])
    .filter((p) => !cat || p.category_id === cat)
    .filter((p) => {
      if (status === 'all' || !seeStock) return true
      const st = stockOf.get(p.id)
      return p.is_active && (status === 'out' ? st?.out : st?.low)
    })
  const exportCols = [
    { header: 'SKU', value: (p: Product) => p.sku },
    { header: 'EAN13', value: (p: Product) => p.barcode ?? '' },
    { header: 'Produit', value: (p: Product) => p.name },
    { header: 'Marque', value: (p: Product) => p.brand },
    { header: 'Catégorie', value: (p: Product) => L.category.get(p.category_id ?? '')?.name ?? '' },
    { header: 'PA HT', value: (p: Product) => pdfMoney(p.purchase_price), numeric: true },
    { header: 'PV TTC', value: (p: Product) => pdfMoney(p.selling_price), numeric: true },
    { header: 'Taux de marque', value: (p: Product) => formatPct(computeMargin(p.purchase_price, p.selling_price, p.vat_rate).markupRate), numeric: true },
    ...(seeStock ? [{ header: `Stock (${where})`, value: (p: Product) => stockOf.get(p.id)?.quantity ?? 0, numeric: true }] : []),
  ]

  return (
    <div>
      <PageHeader
        title="Produits"
        description={`${products.data?.length ?? 0} références · stock ${activeStoreId ? `de ${where}` : 'de tout le réseau'}`}
        actions={
          <>
            <ExportMenu
              onPdf={() => exportPdf('Produits et stock', [{ name: 'Produits', columns: exportCols, rows }])}
              onExcel={() =>
                exportExcel('Produits et stock', [
                  {
                    name: 'Produits',
                    columns: exportCols.map((c) =>
                      c.header === 'PA HT'
                        ? { ...c, value: (p: Product) => p.purchase_price }
                        : c.header === 'PV TTC'
                          ? { ...c, value: (p: Product) => p.selling_price }
                          : c,
                    ),
                    rows,
                  },
                ])
              }
            />
            {canAdjust && (
              <Button variant="outline" onClick={() => setAdjust({})}>
                <SlidersHorizontal /> Ajustement
              </Button>
            )}
            {canMove && (
              <Button variant="outline" onClick={() => setEntry({})}>
                <PackagePlus /> Entrée de stock
              </Button>
            )}
            {editable && (
              <Button onClick={() => setEditing({ vat_rate: 18, min_stock_level: 5, is_active: true })}>
                <Plus /> Ajouter un produit
              </Button>
            )}
          </>
        }
      />
      {seeStock && (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label="Valeur du stock (PA HT)" value={formatMoney(stats.valueHT)} icon={Wallet} hint={`Valeur vente ${formatMoney(stats.retailValue)}`} loading={inventoryQ.isLoading} />
          <StatCard label="Unités en stock" value={formatNumber(stats.units)} icon={Boxes} loading={inventoryQ.isLoading} tone="success" />
          <StatCard label="Stocks faibles" value={String(stats.low)} icon={AlertTriangle} tone="warning" loading={inventoryQ.isLoading} />
          <StatCard label="Ruptures" value={String(stats.out)} icon={PackageX} tone="danger" loading={inventoryQ.isLoading} />
        </div>
      )}
      <Card>
        <DataTable
          data={rows}
          loading={products.isLoading}
          rowKey={(p) => p.id}
          onRowClick={setDetail}
          search={(p) => `${p.name} ${p.brand} ${p.sku} ${p.barcode ?? ''}`}
          searchPlaceholder="Nom, marque, SKU, EAN…"
          toolbar={
            <div className="flex flex-wrap items-center gap-2">
              <Select value={cat} onChange={(e) => setCat(e.target.value)} className="w-48" aria-label="Catégorie">
                <option value="">Toutes catégories</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              {seeStock && (
                <Tabs value={status} onValueChange={(v) => setParams(v === 'all' ? {} : { filter: v })}>
                  <TabsList>
                    <TabsTrigger value="all">Tous</TabsTrigger>
                    <TabsTrigger value="alert">Stock faible</TabsTrigger>
                    <TabsTrigger value="out">Ruptures</TabsTrigger>
                  </TabsList>
                </Tabs>
              )}
            </div>
          }
          columns={[
            {
              key: 'name',
              header: 'Produit',
              sort: (p) => p.name,
              cell: (p) => (
                <div className="flex items-center gap-3">
                  <ProductThumb product={p} />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{p.name}</p>
                    <p className="font-mono text-[11px] text-muted-foreground">{p.sku}</p>
                  </div>
                </div>
              ),
            },
            { key: 'cat', header: 'Catégorie', cell: (p) => <Badge variant="neutral">{L.category.get(p.category_id ?? '')?.name ?? '—'}</Badge> },
            {
              key: 'pv',
              header: 'PV TTC',
              headerClassName: 'text-right',
              className: 'text-right font-semibold tabular',
              cell: (p) => formatMoney(p.selling_price),
              sort: (p) => p.selling_price,
            },
            ...(seeStock
              ? [
                  {
                    key: 'stock',
                    header: activeStoreId ? 'Stock' : 'Stock réseau',
                    headerClassName: 'text-right',
                    className: 'text-right font-semibold tabular',
                    sort: (p: Product) => stockOf.get(p.id)?.quantity ?? 0,
                    cell: (p: Product) => formatPackStock(stockOf.get(p.id)?.quantity ?? 0, p.pack_size),
                  },
                ]
              : []),
            {
              key: 'status',
              header: 'État',
              cell: (p) =>
                !p.is_active ? (
                  <Badge variant="neutral" dot>Archivé</Badge>
                ) : seeStock ? (
                  <StockState st={stockOf.get(p.id)} />
                ) : (
                  <Badge variant="success" dot>Actif</Badge>
                ),
            },
            ...(editable || deleter || canMove || canAdjust
              ? [
                  {
                    key: 'actions',
                    header: '',
                    className: 'text-right whitespace-nowrap',
                    cell: (p: Product) => (
                      <>
                        {canMove && p.is_active && (
                          <IconAction label="Entrée de stock" onClick={() => setEntry({ productId: p.id })}>
                            <PackagePlus />
                          </IconAction>
                        )}
                        {canAdjust && p.is_active && (
                          <IconAction label="Ajuster" onClick={() => setAdjust({ product_id: p.id, store_id: activeStoreId ?? undefined })}>
                            <SlidersHorizontal />
                          </IconAction>
                        )}
                        {editable && (
                          <IconAction label="Modifier" onClick={() => setEditing(p)}>
                            <Pencil />
                          </IconAction>
                        )}
                        {deleter && canRemoveProduct(user, p) && (
                          <IconAction label={removeLabel(p)} danger onClick={() => setRemoving(p)}>
                            <Trash2 />
                          </IconAction>
                        )}
                      </>
                    ),
                  },
                ]
              : []),
          ]}
          emptyTitle={status === 'all' ? 'Aucun produit' : 'Aucun produit dans ce filtre'}
        />
      </Card>
      {editing && <ProductForm initial={editing} onClose={() => setEditing(null)} />}
      {removing && <ProductRemoveDialog product={removing} onClose={() => setRemoving(null)} />}
      {entry && <StockEntryDialog productId={entry.productId} onClose={() => setEntry(null)} />}
      {adjust && <AdjustDialog initial={adjust} onClose={() => setAdjust(null)} />}
      {detail && (
        <ProductDetail
          product={detail}
          onClose={() => setDetail(null)}
          onEdit={
            editable
              ? () => {
                  setEditing(detail)
                  setDetail(null)
                }
              : undefined
          }
        />
      )}
    </div>
  )
}

/** Bouton icône d'une ligne (le clic n'ouvre pas la fiche). */
function IconAction({ label, danger, onClick, children }: { label: string; danger?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={danger ? 'text-destructive' : undefined}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    >
      {children}
    </Button>
  )
}

function StockState({ st }: { st?: ReturnType<typeof productStock> }) {
  if (!st || st.stores === 0) return <Badge variant="neutral">Non stocké</Badge>
  if (st.out)
    return (
      <Badge variant="danger" dot>
        {st.stores > 1 && st.outStores < st.stores ? `Rupture (${st.outStores} bout.)` : 'Rupture'}
      </Badge>
    )
  if (st.low) return <Badge variant="warning" dot>Faible</Badge>
  return <Badge variant="success" dot>OK</Badge>
}

function ProductForm({ initial, onClose }: { initial: Partial<Product>; onClose: () => void }) {
  const [p, setP] = useState<Partial<Product>>(initial)
  const categories = useCategories().data ?? []
  const suppliers = useSuppliers().data ?? []
  const products = useProducts().data ?? []
  const [uploading, setUploading] = useState(false)
  const set = <K extends keyof Product>(k: K, v: Product[K]) => setP((s) => ({ ...s, [k]: v }))
  const m = computeMargin(p.purchase_price ?? 0, p.selling_price ?? 0, p.vat_rate ?? 18)
  const cat = categories.find((c) => c.id === p.category_id)
  const skuPreview = p.sku || (cat ? generateSku(cat.code, products.map((x) => x.sku)) : 'COSM-XXX-0000')

  const errors: Record<string, string> = {}
  if (!p.name?.trim()) errors.name = 'Nom requis'
  if (!p.category_id) errors.category = 'Catégorie requise'
  if ((p.purchase_price ?? 0) <= 0) errors.pa = 'Prix d’achat requis'
  if ((p.selling_price ?? 0) < (p.purchase_price ?? 0)) errors.pv = 'Le prix de vente doit être ≥ au prix d’achat'
  if (p.barcode && !isValidEan13(p.barcode)) errors.barcode = 'EAN13 invalide (13 chiffres, clé de contrôle)'
  // Vente au carton (le stock reste compté en unités)
  const grocery = (cat?.family ?? 'cosmetic') === 'grocery'
  const packOn = p.pack_size !== null && p.pack_size !== undefined
  if (packOn && (!Number.isInteger(p.pack_size) || (p.pack_size ?? 0) < 2 || (p.pack_size ?? 0) > 1000)) errors.pack = 'Un carton contient de 2 à 1 000 unités'
  else if (packOn && !((p.pack_price ?? 0) > 0)) errors.pack = 'Prix du carton obligatoire'
  else if (packOn && p.pack_barcode && !isValidEan13(p.pack_barcode)) errors.pack = 'EAN13 du carton invalide (13 chiffres, clé de contrôle)'
  else if (packOn && p.pack_barcode && p.pack_barcode === p.barcode) errors.pack = 'Le code-barres du carton doit différer de celui de l’unité'
  const [touched, setTouched] = useState(false)
  // Stock de départ (nouveau produit, si la personne peut saisir des entrées)
  const user = useAuth((s) => s.user)
  const activeStoreId = useAuth((s) => s.activeStoreId)
  // Comme une livraison : au magasin central (le serveur refuse une entrée en boutique)
  const stores = receivingStores(useScopedStores())
  const withStart = !p.id && can(user, 'inventory.move')
  const [start, setStart] = useState({ store_id: activeStoreId ?? '', quantity: '', lot_number: '', expiry_date: '', cartons: false })
  // Lieu retenu : celui choisi s'il est proposé, sinon le premier de la liste (jamais une boutique cachée)
  const startStoreId = stores.some((st) => st.id === start.store_id) ? start.store_id : (stores[0]?.id ?? '')
  // Saisie en cartons possible ; le stock est enregistré en unités
  const startCartons = packOn && start.cartons
  const startQty = (Number(start.quantity) || 0) * (startCartons ? p.pack_size ?? 1 : 1)
  if (withStart && startQty < 0) errors.start = 'Quantité de départ invalide'
  if (withStart && startQty > 0 && grocery && !start.expiry_date) errors.start = 'Date de péremption obligatoire pour l’alimentation générale'
  if (withStart && startQty > 0 && !grocery && !start.lot_number.trim()) errors.start = 'Numéro de lot requis pour le stock de départ'
  if (withStart && startQty > 0 && !startStoreId) errors.start = 'Choisissez le lieu du stock de départ'

  const save = useAction(
    async () => {
      const saved = await api.saveProduct(p)
      if (withStart && startQty > 0) {
        try {
          await api.stockEntry({
            store_id: startStoreId, product_id: saved.id, quantity: startQty,
            lot_number: start.lot_number.trim(), expiry_date: start.expiry_date || null, reference: 'Stock de départ',
          })
        } catch (e) {
          // Le produit existe déjà : on ferme quand même (pas de doublon en réessayant) et on prévient.
          toast.error(`${saved.name} est créé, mais le stock de départ n’a pas été enregistré : ${(e as Error).message} Faites une entrée de stock.`)
          return { ...saved, startFailed: true }
        }
      }
      return saved
    },
    {
      tables: ['products', 'inventory', 'movements', 'notifications'],
      success: (r: Product & { startFailed?: boolean }) =>
        `${r.name} enregistré (${r.sku})${withStart && startQty > 0 && !r.startFailed ? ` avec ${startQty} en stock` : ''}`,
      onSuccess: onClose,
    },
  )

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="lg" title={p.id ? 'Modifier le produit' : 'Ajouter un produit'} description={`SKU : ${skuPreview}`}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            setTouched(true)
            if (!Object.keys(errors).length) save.mutate(undefined)
          }}
          className="grid gap-4 sm:grid-cols-2"
        >
          <div className="flex items-center gap-4 sm:col-span-2">
            <ProductThumb product={{ name: p.name || 'Nouveau produit', image_url: p.image_url ?? null, brand: '' }} className="size-16" />
            <label className="cursor-pointer">
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0]
                  if (!f) return
                  setUploading(true)
                  try {
                    set('image_url', await api.uploadProductImage(f))
                  } catch (err) {
                    alert((err as Error).message)
                  } finally {
                    setUploading(false)
                  }
                }}
              />
              <span className="inline-flex h-8 items-center gap-2 rounded-md border px-3 text-xs font-medium hover:bg-muted">
                <ImagePlus className="size-4" /> {uploading ? 'Envoi…' : 'Téléverser une image'}
              </span>
            </label>
          </div>
          <Field label="Nom du produit *" error={touched ? errors.name : undefined} className="sm:col-span-2">
            <Input value={p.name ?? ''} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label="Marque">
            <Input value={p.brand ?? ''} onChange={(e) => set('brand', e.target.value)} />
          </Field>
          <Field label="Conditionnement">
            <Input value={p.packaging ?? ''} onChange={(e) => set('packaging', e.target.value)} placeholder="Flacon 50 ml" />
          </Field>
          <Field label="Catégorie *" error={touched ? errors.category : undefined}>
            <Select value={p.category_id ?? ''} onChange={(e) => set('category_id', e.target.value || null)} disabled={!!p.id}>
              <option value="">—</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Fournisseur principal">
            <Select value={p.supplier_id ?? ''} onChange={(e) => set('supplier_id', e.target.value || null)}>
              <option value="">—</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Code-barres EAN13" error={touched ? errors.barcode : undefined}>
            <div className="flex gap-2">
              <Input value={p.barcode ?? ''} onChange={(e) => set('barcode', e.target.value.replace(/\D/g, '').slice(0, 13) || null)} className="font-mono" />
              <Button
                type="button"
                variant="outline"
                size="icon"
                title="Générer"
                onClick={() => set('barcode', ean13(`619${String(Date.now()).slice(-9)}`))}
              >
                <RefreshCw />
              </Button>
            </div>
          </Field>
          <Field label="Seuil de stock minimum">
            <Input type="number" min={0} value={p.min_stock_level ?? 5} onChange={(e) => set('min_stock_level', Number(e.target.value))} />
          </Field>
          <Field label="Prix d’achat HT *" error={touched ? errors.pa : undefined}>
            <Input type="number" min={0} value={p.purchase_price ?? ''} onChange={(e) => set('purchase_price', Number(e.target.value))} />
          </Field>
          <Field label="Prix de vente TTC *" error={touched ? errors.pv : undefined}>
            <Input type="number" min={0} value={p.selling_price ?? ''} onChange={(e) => set('selling_price', Number(e.target.value))} />
          </Field>
          <Field label="Taux de TVA (%)">
            <Input type="number" min={0} max={100} value={p.vat_rate ?? 18} onChange={(e) => set('vat_rate', Number(e.target.value))} />
          </Field>
          <div className="grid grid-cols-3 gap-2 rounded-xl bg-muted/60 p-3 text-center">
            <div>
              <p className="text-[10px] uppercase text-muted-foreground">PV HT</p>
              <p className="text-sm font-semibold tabular">{formatMoney(m.sellingHT)}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase text-muted-foreground">Marge brute</p>
              <p className={`text-sm font-semibold tabular ${m.margin < 0 ? 'text-destructive' : ''}`}>{formatMoney(m.margin)}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase text-muted-foreground">Taux marque</p>
              <p className="text-sm font-semibold tabular">{formatPct(m.markupRate)}</p>
            </div>
          </div>
          <fieldset className="grid gap-3 rounded-xl border p-3 sm:col-span-2 sm:grid-cols-3">
            <legend className="px-1 text-xs font-semibold">Vente au carton</legend>
            <label className="flex items-center gap-2 text-sm sm:col-span-3">
              <input
                type="checkbox"
                className="accent-primary"
                checked={packOn}
                onChange={(e) =>
                  setP((s) => ({ ...s, ...(e.target.checked ? { pack_size: 24, pack_price: null } : { pack_size: null, pack_price: null, pack_barcode: null }) }))
                }
              />
              Se vend aussi au carton (boissons, biscuits…) — le stock reste compté en unités
            </label>
            {packOn && (
              <>
                <Field label="Unités par carton *">
                  <Input type="number" min={2} max={1000} value={p.pack_size ?? ''} onChange={(e) => set('pack_size', Number(e.target.value))} />
                </Field>
                <Field
                  label="Prix du carton TTC *"
                  hint={p.pack_size && p.pack_price ? `Soit ${formatMoney(p.pack_price / p.pack_size)} l’unité (à l’unité : ${formatMoney(p.selling_price ?? 0)})` : undefined}
                >
                  <Input type="number" min={0} value={p.pack_price ?? ''} onChange={(e) => set('pack_price', Number(e.target.value) || null)} />
                </Field>
                <Field label="Code-barres du carton">
                  <Input value={p.pack_barcode ?? ''} onChange={(e) => set('pack_barcode', e.target.value.replace(/\D/g, '').slice(0, 13) || null)} className="font-mono" />
                </Field>
              </>
            )}
            {touched && errors.pack && <p className="text-xs text-destructive sm:col-span-3">{errors.pack}</p>}
          </fieldset>
          <Field label="Description" className="sm:col-span-2">
            <Textarea value={p.description ?? ''} onChange={(e) => set('description', e.target.value)} />
          </Field>
          {p.id && (
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" checked={p.is_active ?? true} onChange={(e) => set('is_active', e.target.checked)} className="accent-primary" />
              Produit actif (visible en caisse)
            </label>
          )}
          {withStart && (
            <fieldset className="grid gap-3 rounded-xl border p-3 sm:col-span-2 sm:grid-cols-4">
              <legend className="px-1 text-xs font-semibold">Stock de départ (facultatif)</legend>
              <Field label="Lieu de réception">
                <Select value={startStoreId} onChange={(e) => setStart({ ...start, store_id: e.target.value })}>
                  {stores.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={startCartons ? 'Cartons' : 'Quantité'} hint={startCartons && startQty > 0 ? `= ${startQty} unités` : undefined}>
                <div className="flex gap-1.5">
                  <Input type="number" min={0} value={start.quantity} placeholder="0" onChange={(e) => setStart({ ...start, quantity: e.target.value })} />
                  {packOn && (
                    <Select value={start.cartons ? 'pack' : 'unit'} onChange={(e) => setStart({ ...start, cartons: e.target.value === 'pack' })} aria-label="Unité de saisie" className="w-28">
                      <option value="unit">Unités</option>
                      <option value="pack">Cartons</option>
                    </Select>
                  )}
                </div>
              </Field>
              <Field label={grocery ? 'Numéro de lot (facultatif)' : 'Numéro de lot'}>
                <Input value={start.lot_number} placeholder="LOT-…" onChange={(e) => setStart({ ...start, lot_number: e.target.value })} />
              </Field>
              <Field label={grocery ? 'Péremption *' : 'Péremption'}>
                <Input type="date" value={start.expiry_date} onChange={(e) => setStart({ ...start, expiry_date: e.target.value })} />
              </Field>
              {touched && errors.start && <p className="text-xs text-destructive sm:col-span-4">{errors.start}</p>}
            </fieldset>
          )}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" loading={save.isPending}>
              Enregistrer
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ProductDetail({ product: p, onClose, onEdit }: { product: Product; onClose: () => void; onEdit?: () => void }) {
  const L = useLookups()
  const user = useAuth((s) => s.user)
  const [confirming, setConfirming] = useState(false)
  const removable = canRemoveProduct(user, p)
  const canAdjust = can(user, 'inventory.adjust')
  const [minEdit, setMinEdit] = useState<MinLevelRow | null>(null)
  const inventory = (useInventory().data ?? []).filter((i) => i.product_id === p.id)
  const m = computeMargin(p.purchase_price, p.selling_price, p.vat_rate)
  const qrValue = JSON.stringify({ sku: p.sku, ean: p.barcode, name: p.name })
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="lg" title={p.name} description={`${p.brand} · ${p.packaging}`}>
        <div className="grid gap-6 sm:grid-cols-[1fr_180px]">
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{p.description}</p>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {[
                ['SKU', <span className="font-mono">{p.sku}</span>],
                ['EAN13', <span className="font-mono">{p.barcode ?? '—'}</span>],
                ['Catégorie', L.category.get(p.category_id ?? '')?.name ?? '—'],
                ['Fournisseur', L.supplier.get(p.supplier_id ?? '')?.name ?? '—'],
                ['PA HT', formatMoney(p.purchase_price)],
                ['PV TTC', formatMoney(p.selling_price)],
                ...(p.pack_size && p.pack_price
                  ? [
                      ['Carton', `${p.pack_size} unités · ${formatMoney(p.pack_price)}`],
                      ['EAN13 du carton', <span className="font-mono">{p.pack_barcode ?? '—'}</span>],
                    ]
                  : []),
                ['Marge brute HT', formatMoney(m.margin)],
                ['Taux de marque', formatPct(m.markupRate)],
              ].map(([k, v], i) => (
                <div key={i} className="rounded-lg border px-3 py-2">
                  <dt className="text-[11px] text-muted-foreground">{k}</dt>
                  <dd className="mt-0.5 font-medium tabular">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="flex flex-col items-center rounded-xl border p-4">
            <QRCodeSVG value={qrValue} size={140} level="M" fgColor="#184620" />
            <p className="mt-2 flex items-center gap-1 text-[11px] text-muted-foreground">
              <QrCode className="size-3" /> Inventaire mobile
            </p>
          </div>
        </div>
        <h4 className="mb-2 mt-6 text-sm font-semibold">Stock par boutique</h4>
        <div className="divide-y rounded-xl border">
          {inventory.map((i) => (
            <div key={i.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
              <span>{L.store.get(i.store_id)?.name}</span>
              <span className="flex items-center gap-3">
                <span className="font-semibold tabular">{formatPackStock(i.quantity, p.pack_size)}</span>
                <span className="text-xs text-muted-foreground">
                  seuil{' '}
                  {canAdjust ? (
                    <button
                      className="rounded px-1 underline decoration-dotted underline-offset-4 hover:bg-muted hover:text-foreground"
                      aria-label={`Seuil ${L.store.get(i.store_id)?.name ?? ''}`}
                      onClick={() => setMinEdit({ ...i, name: p.name, min: effectiveMin(i, p) })}
                    >
                      {effectiveMin(i, p)}
                    </button>
                  ) : (
                    effectiveMin(i, p)
                  )}
                </span>
                <StockBadge quantity={i.quantity} min={effectiveMin(i, p)} />
              </span>
            </div>
          ))}
        </div>
        {(onEdit || removable) && (
          <DialogFooter>
            {removable && (
              <Button variant="outline" className="text-destructive" onClick={() => setConfirming(true)}>
                <Trash2 /> {removeLabel(p)}
              </Button>
            )}
            {onEdit && (
              <Button variant="outline" onClick={onEdit}>
                <Pencil /> Modifier
              </Button>
            )}
          </DialogFooter>
        )}
        {minEdit && <MinLevelDialog row={minEdit} onClose={() => setMinEdit(null)} />}
        {confirming && <ProductRemoveDialog product={p} onClose={() => setConfirming(false)} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  )
}
