import { useState } from 'react'
import { ArrowRight, PackagePlus, SlidersHorizontal, Truck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Select } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PageHeader } from '@/components/common/PageHeader'
import { DataTable } from '@/components/common/DataTable'
import { TransferStatusBadge } from '@/components/common/badges'
import { ProductThumb } from '@/components/common/ProductThumb'
import { AdjustDialog, StockEntryDialog } from '@/components/stock/StockDialogs'
import { useInventory, useLookups, useProducts, useStores, useTransfers } from '@/hooks/queries'
import { useAuth } from '@/store/auth'
import { can, storeScope } from '@/lib/permissions'
import { effectiveMin } from '@/lib/analytics'
import { formatDateTime, formatMoney, formatPackStock, isWarehouse } from '@/lib/utils'
import Movements from '@/pages/Movements'
import { TransferDetail, TransferForm } from '@/pages/Transfers'
import { DistributorsTab } from '@/components/distributors/DistributorDialogs'
import { api } from '@/data'
import type { Transfer } from '@/types'

/** Magasin central : son stock, ses mouvements et ses transferts vers les boutiques. */
export default function Warehouse() {
  const user = useAuth((s) => s.user)!
  const scope = storeScope(user)
  const warehouses = (useStores().data ?? []).filter((s) => isWarehouse(s) && !s.deleted_at && (scope === null || scope.includes(s.id)))
  const [picked, setPicked] = useState('')
  const [tab, setTab] = useState('stock')
  const withDistributors = can(user, 'distributors.view') && api.mode !== 'supabase'
  const current = warehouses.find((w) => w.id === picked) ?? warehouses.find((w) => w.is_active) ?? warehouses[0]

  if (!current)
    return (
      <div>
        <PageHeader title="Magasin central" description="Toutes les livraisons arrivent ici avant de partir vers les boutiques" />
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Aucun magasin central dans votre périmètre. Le Super Admin le crée dans Administration → Boutiques (Type : Magasin central).
        </Card>
      </div>
    )

  return (
    <div>
      <PageHeader
        title={current.name}
        description="Toutes les livraisons arrivent ici avant de partir vers les boutiques"
        actions={
          warehouses.length > 1 && (
            <Select value={current.id} onChange={(e) => setPicked(e.target.value)} className="w-56" aria-label="Magasin">
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          )
        }
      />
      {!current.is_active && <p className="mb-3 text-sm text-warning">Ce magasin est fermé : il ne reçoit plus de livraisons.</p>}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="stock">Stock</TabsTrigger>
          <TabsTrigger value="movements">Mouvements</TabsTrigger>
          <TabsTrigger value="transfers">Transferts</TabsTrigger>
          {withDistributors && <TabsTrigger value="distributors">Distributeurs</TabsTrigger>}
        </TabsList>
        <TabsContent value="stock">
          <WarehouseStock storeId={current.id} />
        </TabsContent>
        <TabsContent value="movements">
          <Movements storeId={current.id} embedded />
        </TabsContent>
        <TabsContent value="transfers">
          <WarehouseTransfers storeId={current.id} />
        </TabsContent>
        {withDistributors && (
          <TabsContent value="distributors">
            <DistributorsTab warehouseId={current.id} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  )
}

function WarehouseStock({ storeId }: { storeId: string }) {
  const user = useAuth((s) => s.user)!
  const inventory = useInventory()
  const products = new Map((useProducts().data ?? []).map((p) => [p.id, p]))
  const [entry, setEntry] = useState<{ productId?: string } | null>(null)
  const [adjust, setAdjust] = useState<{ product_id?: string } | null>(null)
  const [shipping, setShipping] = useState(false)
  const mayMove = can(user, 'inventory.move')
  const rows = (inventory.data ?? [])
    .filter((i) => i.store_id === storeId && products.get(i.product_id)?.is_active)
    .map((i) => {
      const p = products.get(i.product_id)!
      return { ...i, product: p, min: effectiveMin(i, p), value: Math.max(0, i.quantity) * p.purchase_price }
    })
  const total = rows.reduce((a, r) => a + r.value, 0)
  const out = rows.filter((r) => r.quantity <= 0).length
  const low = rows.filter((r) => r.quantity > 0 && r.quantity <= r.min).length

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Valeur du stock (prix d’achat)</p>
          <p className="mt-1 text-lg font-semibold tabular">{formatMoney(total)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Ruptures</p>
          <p className="mt-1 text-lg font-semibold tabular">{out}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Stocks faibles</p>
          <p className="mt-1 text-lg font-semibold tabular">{low}</p>
        </Card>
      </div>
      <Card>
        <DataTable
          data={rows}
          loading={inventory.isLoading}
          rowKey={(r) => r.id}
          search={(r) => `${r.product.name} ${r.product.sku} ${r.product.barcode ?? ''}`}
          searchPlaceholder="Produit, référence, code-barres…"
          toolbar={
            mayMove && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setEntry({})}>
                  <PackagePlus /> Réceptionner une livraison
                </Button>
                {can(user, 'transfers.create') && (
                  <Button size="sm" variant="outline" onClick={() => setShipping(true)}>
                    <Truck /> Expédier vers une boutique
                  </Button>
                )}
              </div>
            )
          }
          columns={[
            {
              key: 'name',
              header: 'Produit',
              sort: (r) => r.product.name,
              cell: (r) => (
                <span className="flex items-center gap-3">
                  <ProductThumb product={r.product} />
                  <span>
                    <span className="block font-medium">{r.product.name}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{r.product.sku}</span>
                  </span>
                </span>
              ),
            },
            {
              key: 'qty',
              header: 'En stock',
              sort: (r) => r.quantity,
              cell: (r) => (
                <span className="flex items-center gap-2">
                  <span className="font-semibold tabular">{formatPackStock(r.quantity, r.product.pack_size)}</span>
                  {r.quantity <= 0 ? <Badge variant="danger">Rupture</Badge> : r.quantity <= r.min && <Badge variant="warning">Faible</Badge>}
                </span>
              ),
            },
            { key: 'min', header: 'Seuil', cell: (r) => <span className="tabular text-muted-foreground">{r.min}</span> },
            { key: 'value', header: 'Valeur', sort: (r) => r.value, cell: (r) => <span className="tabular">{formatMoney(r.value)}</span> },
            {
              key: 'actions',
              header: '',
              cell: (r) =>
                mayMove && (
                  <span className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" title="Réceptionner" onClick={() => setEntry({ productId: r.product_id })}>
                      <PackagePlus />
                    </Button>
                    <Button size="sm" variant="ghost" title="Ajuster" onClick={() => setAdjust({ product_id: r.product_id })}>
                      <SlidersHorizontal />
                    </Button>
                  </span>
                ),
            },
          ]}
          initialSort={{ key: 'qty', dir: 'asc' }}
          emptyTitle="Aucun produit au magasin"
        />
      </Card>
      {entry && <StockEntryDialog storeId={storeId} productId={entry.productId} onClose={() => setEntry(null)} />}
      {adjust && <AdjustDialog initial={{ store_id: storeId, ...adjust }} onClose={() => setAdjust(null)} />}
      {shipping && <TransferForm sourceId={storeId} onClose={() => setShipping(false)} />}
    </>
  )
}

function WarehouseTransfers({ storeId }: { storeId: string }) {
  const user = useAuth((s) => s.user)!
  const transfers = useTransfers()
  const L = useLookups()
  const [creating, setCreating] = useState<Partial<Pick<Transfer, 'notes' | 'items'>> | null>(null)
  const [selected, setSelected] = useState<Transfer | null>(null)
  const rows = (transfers.data ?? []).filter((t) => t.source_store_id === storeId || t.dest_store_id === storeId)
  return (
    <Card>
      <DataTable
        data={rows}
        loading={transfers.isLoading}
        rowKey={(t) => t.id}
        onRowClick={setSelected}
        search={(t) => `${t.reference} ${L.store.get(t.source_store_id)?.name} ${L.store.get(t.dest_store_id)?.name}`}
        toolbar={
          can(user, 'transfers.create') && (
            <Button size="sm" onClick={() => setCreating({})}>
              <Truck /> Expédier vers une boutique
            </Button>
          )
        }
        columns={[
          {
            key: 'ref',
            header: 'Bon de transfert',
            sort: (t) => t.created_at,
            cell: (t) => (
              <div>
                <p className="font-medium tabular">{t.reference}</p>
                <p className="text-[11px] text-muted-foreground">{formatDateTime(t.created_at)}</p>
              </div>
            ),
          },
          {
            key: 'route',
            header: 'Trajet',
            cell: (t) => (
              <span className="flex items-center gap-2 text-sm">
                {L.store.get(t.source_store_id)?.name}
                <ArrowRight className="size-3.5 text-muted-foreground" />
                {L.store.get(t.dest_store_id)?.name}
              </span>
            ),
          },
          { key: 'qty', header: 'Unités', cell: (t) => <span className="font-semibold tabular">{t.items.reduce((a, i) => a + i.quantity, 0)}</span> },
          { key: 'status', header: 'Statut', cell: (t) => <TransferStatusBadge status={t.status} /> },
        ]}
        initialSort={{ key: 'ref', dir: 'desc' }}
        emptyTitle="Aucun transfert"
        emptyDescription="Les expéditions du magasin vers les boutiques apparaîtront ici."
      />
      {creating && <TransferForm initial={creating} sourceId={storeId} onClose={() => setCreating(null)} />}
      {selected && (
        <TransferDetail
          transfer={(transfers.data ?? []).find((x) => x.id === selected.id) ?? selected}
          onClose={() => setSelected(null)}
          onRedo={(t) => setCreating({ notes: `Remplace ${t.reference}`, items: t.items })}
        />
      )}
    </Card>
  )
}

