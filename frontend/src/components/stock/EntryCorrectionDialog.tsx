import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useAction, useLookups, useProducts, useStores } from '@/hooks/queries'
import { useAuth } from '@/store/auth'
import { api } from '@/data'
import { storeScope } from '@/lib/permissions'
import type { EntryVersion, StockMovement } from '@/types'

/**
 * Corriger une entrée de marchandise mal saisie. La ligne d'origine reste au journal ;
 * seul l'écart entre l'ancienne et la nouvelle saisie bouge le stock.
 */
export function EntryCorrectionDialog({ movement: m, onClose }: { movement: StockMovement; onClose: () => void }) {
  const user = useAuth((s) => s.user)!
  const L = useLookups()
  const scope = storeScope(user)
  const stores = (useStores().data ?? []).filter((s) => s.is_active && !s.deleted_at && (scope === null || scope.includes(s.id)))
  const products = useProducts().data ?? []
  const now: EntryVersion = m.current ?? {
    product_id: m.product_id, store_id: m.store_id, quantity: m.quantity, lot_number: m.lot_number ?? '', expiry_date: m.expiry_date, reference: m.reference,
  }
  const [v, setV] = useState<EntryVersion>(now)
  const [reason, setReason] = useState('')
  const set = <K extends keyof EntryVersion>(k: K, val: EntryVersion[K]) => setV((s) => ({ ...s, [k]: val }))
  const changed = JSON.stringify(v) !== JSON.stringify(now)
  const valid = changed && v.product_id && v.store_id && Number.isInteger(v.quantity) && v.quantity >= 0 && v.lot_number.trim() && reason.trim().length >= 3

  const save = useAction(() => api.correctEntry(m.id, { ...v, reference: v.reference || null, expiry_date: v.expiry_date || null, reason: reason.trim() }), {
    tables: ['movements', 'inventory', 'audit_logs'],
    success: 'Entrée corrigée — stock mis à jour',
    onSuccess: onClose,
  })

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        size="lg"
        title="Corriger l’entrée"
        description={`Saisie actuelle : ${now.quantity} × ${L.product.get(now.product_id)?.name ?? '?'} à ${L.store.get(now.store_id)?.name ?? '?'}. La ligne d’origine reste au journal.`}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Produit" className="sm:col-span-2">
            <Select value={v.product_id} onChange={(e) => set('product_id', e.target.value)}>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Boutique">
            <Select value={v.store_id} onChange={(e) => set('store_id', e.target.value)}>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Quantité réellement reçue">
            <Input type="number" min={0} value={v.quantity} onChange={(e) => set('quantity', Math.max(0, Math.trunc(Number(e.target.value))))} />
          </Field>
          <Field label="Numéro de lot">
            <Input value={v.lot_number} onChange={(e) => set('lot_number', e.target.value)} />
          </Field>
          <Field label="Péremption">
            <Input type="date" value={v.expiry_date ?? ''} onChange={(e) => set('expiry_date', e.target.value || null)} />
          </Field>
          <Field label="Référence (bon de livraison)" className="sm:col-span-2">
            <Input value={v.reference ?? ''} onChange={(e) => set('reference', e.target.value || null)} />
          </Field>
          <Field label="Raison de la correction" className="sm:col-span-2">
            <Textarea value={reason} maxLength={255} onChange={(e) => setReason(e.target.value)} placeholder="Ex. : 21 cartons reçus, 12 saisis par erreur" />
          </Field>
        </div>
        {v.quantity !== now.quantity && v.product_id === now.product_id && v.store_id === now.store_id && (
          <p className="mt-3 text-xs text-muted-foreground">
            Stock de la boutique : {v.quantity > now.quantity ? '+' : ''}
            {v.quantity - now.quantity}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Annuler
          </Button>
          <Button onClick={() => save.mutate(undefined)} disabled={!valid} loading={save.isPending}>
            Enregistrer la correction
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
