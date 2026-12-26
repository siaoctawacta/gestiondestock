import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useAction, useInventory, useLookups, useProducts, useStores } from '@/hooks/queries'
import { useAuth } from '@/store/auth'
import { api } from '@/data'
import { storeScope } from '@/lib/permissions'
import { receivingStores } from '@/lib/utils'
import type { AdjustmentReason, InventoryItem } from '@/types'

/** Fenêtres de stock partagées (écran Produits) : entrée, ajustement, seuil propre à une boutique. */
export const ADJUST_REASONS: Record<AdjustmentReason, string> = {
  breakage: 'Casse',
  theft: 'Vol / démarque',
  expired: 'Péremption',
  tester: 'Testeur magasin',
  inventory: 'Correction d’inventaire',
  other: 'Autre',
}

/** Ligne de stock d'une boutique, avec le nom du produit. */
export type MinLevelRow = InventoryItem & { name: string; min: number }

export function useScopedStores() {
  const user = useAuth((s) => s.user)
  const stores = useStores().data ?? []
  const scope = storeScope(user)
  return stores.filter((s) => s.is_active && (scope === null || scope.includes(s.id)))
}

export function StockEntryDialog({ onClose, productId, storeId }: { onClose: () => void; productId?: string; storeId?: string }) {
  const activeStoreId = useAuth((s) => s.activeStoreId)
  // Les livraisons arrivent au magasin central ; sans magasin, le serveur explique quoi faire
  const stores = receivingStores(useScopedStores())
  const products = (useProducts().data ?? []).filter((p) => p.is_active)
  const [f, setF] = useState({
    store_id: storeId ?? stores.find((s) => s.id === activeStoreId)?.id ?? stores[0]?.id ?? '',
    product_id: productId ?? '',
    quantity: 1,
    lot_number: '',
    expiry_date: '',
    reference: '',
    cartons: false,
  })
  // Alimentation générale : péremption obligatoire, lot facultatif ; saisie en cartons possible (stock en unités)
  const product = products.find((p) => p.id === f.product_id)
  const grocery = product?.family === 'grocery'
  const cartons = !!product?.pack_size && f.cartons
  const units = f.quantity * (cartons ? product?.pack_size ?? 1 : 1)
  const save = useAction(
    () =>
      api.stockEntry({
        store_id: f.store_id, product_id: f.product_id, quantity: units, lot_number: f.lot_number,
        expiry_date: f.expiry_date || null, reference: f.reference || null,
      }),
    { tables: ['inventory', 'movements', 'notifications'], success: 'Entrée de stock enregistrée', onSuccess: onClose },
  )
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent title="Entrée de stock" description="Réception de marchandise avec traçabilité lot / péremption">
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate(undefined)
          }}
        >
          <Field label="Lieu de réception *">
            <Select value={f.store_id} onChange={(e) => setF({ ...f, store_id: e.target.value })} required>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={cartons ? 'Cartons reçus *' : 'Quantité reçue *'} hint={cartons ? `= ${units} unités (carton de ${product?.pack_size})` : undefined}>
            <div className="flex gap-1.5">
              <Input type="number" min={1} value={f.quantity} onChange={(e) => setF({ ...f, quantity: Number(e.target.value) })} required />
              {product?.pack_size && (
                <Select value={f.cartons ? 'pack' : 'unit'} onChange={(e) => setF({ ...f, cartons: e.target.value === 'pack' })} aria-label="Unité de saisie" className="w-28">
                  <option value="unit">Unités</option>
                  <option value="pack">Cartons</option>
                </Select>
              )}
            </div>
          </Field>
          <Field label="Produit *" className="sm:col-span-2">
            <Select value={f.product_id} onChange={(e) => setF({ ...f, product_id: e.target.value })} required>
              <option value="">Sélectionner…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {p.sku}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={grocery ? 'Numéro de lot (facultatif)' : 'Numéro de lot *'}>
            <Input value={f.lot_number} onChange={(e) => setF({ ...f, lot_number: e.target.value })} placeholder="LOT-2026-001" required={!grocery} />
          </Field>
          <Field label={grocery ? 'Date de péremption *' : 'Date de péremption'} hint={grocery ? 'Obligatoire pour l’alimentation générale' : 'Obligatoire pour les soins et maquillage'}>
            <Input type="date" value={f.expiry_date} onChange={(e) => setF({ ...f, expiry_date: e.target.value })} required={grocery} />
          </Field>
          <Field label="Référence bon de réception" className="sm:col-span-2">
            <Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="BR-…" />
          </Field>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" loading={save.isPending} disabled={!f.product_id || !f.store_id}>
              Enregistrer l’entrée
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function AdjustDialog({ initial, onClose }: { initial: { store_id?: string; product_id?: string }; onClose: () => void }) {
  const activeStoreId = useAuth((s) => s.activeStoreId)
  const stores = useScopedStores()
  const products = (useProducts().data ?? []).filter((p) => p.is_active)
  const inventory = useInventory().data ?? []
  const [f, setF] = useState({
    store_id: initial.store_id ?? activeStoreId ?? stores[0]?.id ?? '',
    product_id: initial.product_id ?? '',
    direction: 'out' as 'in' | 'out',
    quantity: 1,
    reason: 'breakage' as AdjustmentReason,
    note: '',
  })
  const current = inventory.find((i) => i.store_id === f.store_id && i.product_id === f.product_id)?.quantity ?? 0
  const signed = f.direction === 'out' ? -f.quantity : f.quantity
  const save = useAction(
    () => api.adjustStock({ store_id: f.store_id, product_id: f.product_id, quantity: signed, reason: f.reason, note: f.note }),
    { tables: ['inventory', 'movements', 'notifications', 'audit_logs'], success: 'Ajustement enregistré', onSuccess: onClose },
  )
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent title="Ajustement de stock" description="Casse, vol, péremption, testeurs — motif obligatoire, tracé dans l’audit">
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate(undefined)
          }}
        >
          <Field label="Boutique">
            <Select value={f.store_id} onChange={(e) => setF({ ...f, store_id: e.target.value })}>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Produit">
            <Select value={f.product_id} onChange={(e) => setF({ ...f, product_id: e.target.value })} required>
              <option value="">Sélectionner…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Sens">
            <div className="grid grid-cols-2 gap-1 rounded-lg border p-1">
              {(['out', 'in'] as const).map((d) => (
                <button
                  type="button"
                  key={d}
                  onClick={() => setF({ ...f, direction: d })}
                  className={`rounded-md py-1.5 text-xs font-medium ${f.direction === d ? 'bg-muted' : 'text-muted-foreground'}`}
                >
                  {d === 'out' ? 'Sortie (−)' : 'Correction (+)'}
                </button>
              ))}
            </div>
          </Field>
          <Field label="Quantité" hint={f.product_id ? `Stock actuel : ${current} → ${current + signed}` : undefined}>
            <Input type="number" min={1} value={f.quantity} onChange={(e) => setF({ ...f, quantity: Number(e.target.value) })} />
          </Field>
          <Field label="Motif *" className="sm:col-span-2">
            <Select value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value as AdjustmentReason })}>
              {Object.entries(ADJUST_REASONS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Commentaire" className="sm:col-span-2">
            <Textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Détail de l’incident…" />
          </Field>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" variant={f.direction === 'out' ? 'destructive' : 'default'} loading={save.isPending} disabled={!f.product_id || current + signed < 0}>
              Valider l’ajustement
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function MinLevelDialog({ row, onClose }: { row: MinLevelRow; onClose: () => void }) {
  const L = useLookups()
  const [v, setV] = useState(String(row.min_stock_level ?? ''))
  const save = useAction(() => api.setStoreMinLevel(row.store_id, row.product_id, v === '' ? null : Number(v)), {
    tables: ['inventory'],
    success: 'Seuil mis à jour',
    onSuccess: onClose,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm" title="Seuil d’alerte boutique" description={`${row.name} · ${L.store.get(row.store_id)?.name}`}>
        <Field label="Seuil minimum" hint={`Laisser vide pour utiliser le seuil catalogue (${L.product.get(row.product_id)?.min_stock_level})`}>
          <Input type="number" min={0} value={v} onChange={(e) => setV(e.target.value)} autoFocus />
        </Field>
        <DialogFooter>
          <Button onClick={() => save.mutate(undefined)} loading={save.isPending}>
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
