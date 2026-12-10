import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useAction, useLookups, useProducts, useStores } from '@/hooks/queries'
import { useAuth } from '@/store/auth'
import { api } from '@/data'
import { storeScope } from '@/lib/permissions'
import type { Transfer, TransferItem } from '@/types'

/**
 * En route : modifier ce qui part et où (aucun mouvement de stock).
 * Reçu : corriger les quantités (jusqu'à 0) ou la boutique d'arrivée ; seul l'écart bouge le stock.
 */
export function TransferCorrectionDialog({ transfer: t, onClose, onAllZero }: { transfer: Transfer; onClose: () => void; onAllZero?: (t: Transfer, before: TransferItem[]) => void }) {
  const user = useAuth((s) => s.user)!
  const L = useLookups()
  // Figés à l'ouverture : si le transfert est reçu entre-temps, « Modifier » ne devient pas « Corriger » (le serveur refuse)
  const [received] = useState(t.status === 'received')
  const [original] = useState<TransferItem[]>(() => t.items.map((i) => ({ ...i })))
  const min = received ? 0 : 1
  const scope = storeScope(user)
  const stores = (useStores().data ?? []).filter((s) => s.is_active && !s.deleted_at && s.id !== t.source_store_id && (scope === null || scope.includes(s.id)))
  const products = (useProducts().data ?? []).filter((p) => p.is_active || t.items.some((i) => i.product_id === p.id))
  const [dest, setDest] = useState(t.dest_store_id)
  const [items, setItems] = useState<TransferItem[]>(() => original.map((i) => ({ ...i })))
  const [reason, setReason] = useState('')
  const filled = items.filter((i) => i.product_id)
  const changed = dest !== t.dest_store_id || JSON.stringify(filled) !== JSON.stringify(original)
  const valid = changed && filled.length > 0 && filled.every((i) => Number.isInteger(i.quantity) && i.quantity >= min) && reason.trim().length >= 3
  const setItem = (idx: number, patch: Partial<TransferItem>) => setItems(items.map((x, i) => (i === idx ? { ...x, ...patch } : x)))

  const save = useAction(
    () => {
      const input = { dest_store_id: dest, items: filled, reason: reason.trim() }
      return received ? api.correctTransfer(t.id, input) : api.editTransfer(t.id, input)
    },
    {
      tables: ['transfers', 'inventory', 'movements', 'notifications', 'audit_logs'],
      success: received ? `${t.reference} corrigé — stocks mis à jour` : `${t.reference} modifié`,
      onSuccess: (r) => {
        onClose()
        if (received && r.items.every((i) => i.quantity === 0)) onAllZero?.(r, original)
      },
    },
  )

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        size="lg"
        title={received ? `Corriger ${t.reference}` : `Modifier ${t.reference}`}
        description={
          received
            ? 'Transfert déjà reçu : l’écart est retiré de l’ancienne arrivée et rendu au départ (ou envoyé à la nouvelle arrivée).'
            : 'Transfert en route : rien n’a encore bougé dans les stocks.'
        }
      >
        <Field label={`Départ : ${L.store.get(t.source_store_id)?.name ?? '?'} → arrivée`}>
          <Select value={dest} onChange={(e) => setDest(e.target.value)}>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="mt-4 space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Articles</p>
          {items.map((it, idx) => {
            const isOriginal = original.some((x) => x.product_id === it.product_id)
            return (
              <div key={idx} className="flex items-start gap-2">
                <Select value={it.product_id} onChange={(e) => setItem(idx, { product_id: e.target.value })} className="min-w-0 flex-1" disabled={received && isOriginal}>
                  <option value="">Produit…</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id} disabled={items.some((x, i) => i !== idx && x.product_id === p.id)}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                <div className="w-20 shrink-0">
                  <Input type="number" min={min} value={it.quantity} onChange={(e) => setItem(idx, { quantity: Math.max(0, Math.trunc(Number(e.target.value))) })} />
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Retirer la ligne"
                  onClick={() => setItems(items.filter((_, i) => i !== idx))}
                  disabled={items.length === 1 || (received && isOriginal)}
                >
                  <Trash2 />
                </Button>
              </div>
            )
          })}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setItems([...items, { product_id: '', quantity: 1 }])}>
              <Plus /> Ajouter un article
            </Button>
            {received && (
              <Button variant="outline" size="sm" onClick={() => setItems(items.map((i) => ({ ...i, quantity: 0 })))}>
                Tout à 0
              </Button>
            )}
          </div>
          {received && <p className="text-[11px] text-muted-foreground">Mauvaise boutique de départ ? Mettez tout à 0, puis refaites le transfert.</p>}
        </div>
        <Field label="Raison" className="mt-4">
          <Textarea value={reason} maxLength={255} onChange={(e) => setReason(e.target.value)} placeholder="Ex. : 8 cartons partis, 10 saisis" />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Annuler
          </Button>
          <Button onClick={() => save.mutate(undefined)} disabled={!valid} loading={save.isPending}>
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
