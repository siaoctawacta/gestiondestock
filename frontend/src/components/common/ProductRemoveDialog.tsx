import { useState } from 'react'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { Input } from '@/components/ui/input'
import { useAction } from '@/hooks/queries'
import { api } from '@/data'
import { can } from '@/lib/permissions'
import type { Product, Profile } from '@/types'

/**
 * Supprimer : un produit jamais utilisé s'efface ; un produit qui a servi se retire du catalogue (archivé) ;
 * un produit archivé se supprime définitivement (ses ventes passées gardent son nom).
 */
export function canRemoveProduct(user: Profile | null | undefined, _p: Product) {
  return can(user, 'products.delete') && api.mode !== 'supabase'
}

/** Libellé de l'icône corbeille selon l'état du produit. */
export function removeLabel(p: Product) {
  return !p.is_active && !p.deletable ? 'Supprimer définitivement' : 'Supprimer'
}

const norm = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase()

/** Confirmation de Supprimer : effacement, retrait du catalogue, ou suppression définitive d'un produit archivé. */
export function ProductRemoveDialog({ product: p, onClose, onDone }: { product: Product; onClose: () => void; onDone?: () => void }) {
  const purge = !p.is_active && !p.deletable
  const erase = !!p.deletable
  const [typed, setTyped] = useState('')
  const done = () => {
    onClose()
    onDone?.()
  }
  const remove = useAction(() => api.deleteProduct(p.id), {
    tables: ['products', 'inventory', 'audit_logs'],
    success: (r) => (r === 'deleted' ? `${p.name} supprimé` : `${p.name} retiré du catalogue`),
    onSuccess: done,
  })
  const purgeIt = useAction(() => api.purgeProduct(p.id, typed), {
    tables: ['products', 'inventory', 'movements', 'transfers', 'sales', 'audit_logs'],
    success: () => `${p.name} supprimé définitivement`,
    onSuccess: done,
  })

  if (purge)
    return (
      <ConfirmDialog
        open
        title="Supprimer définitivement le produit"
        confirmLabel="Supprimer définitivement"
        loading={purgeIt.isPending}
        disabled={norm(typed) !== norm(p.name)}
        onCancel={onClose}
        onConfirm={() => purgeIt.mutate(undefined)}
      >
        <p>
          <b className="text-foreground">{p.name}</b> ({p.sku}) sera effacé pour de bon, dans toutes les boutiques : sa fiche, son stock, ses
          mouvements et ses transferts.
        </p>
        <p>Les ventes passées restent : les tickets et les rapports gardent le nom du produit et leurs montants. Cette action est irréversible.</p>
        <label className="block space-y-1 pt-1">
          <span className="text-foreground">Tapez le nom du produit pour confirmer</span>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={p.name} autoComplete="off" aria-label="Nom du produit à supprimer" />
        </label>
      </ConfirmDialog>
    )

  return (
    <ConfirmDialog
      open
      title={erase ? 'Supprimer le produit' : 'Retirer le produit du catalogue'}
      confirmLabel={erase ? 'Supprimer définitivement' : 'Retirer du catalogue'}
      loading={remove.isPending}
      onCancel={onClose}
      onConfirm={() => remove.mutate(undefined)}
    >
      {erase ? (
        <>
          <p>
            Supprimer définitivement <b className="text-foreground">{p.name}</b> ({p.sku}) ?
          </p>
          <p>Ce produit n’a jamais servi (aucune entrée, vente ni transfert) : il sera effacé du catalogue, dans toutes les boutiques.</p>
        </>
      ) : (
        <>
          <p>
            <b className="text-foreground">{p.name}</b> ({p.sku}) a déjà servi : il sera retiré du catalogue et de la caisse, dans toutes les boutiques.
          </p>
          <p>
            Ses ventes, mouvements, tickets et rapports passés restent. Pour le remettre en vente : Modifier → « Produit actif ». Une fois archivé, il
            pourra être supprimé définitivement.
          </p>
        </>
      )}
    </ConfirmDialog>
  )
}
