import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { useAction } from '@/hooks/queries'
import { api } from '@/data'
import { can } from '@/lib/permissions'
import type { Product, Profile } from '@/types'

/** Un produit jamais utilisé s'efface ; un produit qui a servi se retire du catalogue, une seule fois. */
export function canRemoveProduct(user: Profile | null | undefined, p: Product) {
  return can(user, 'products.delete') && api.mode !== 'supabase' && (!!p.deletable || p.is_active)
}

/** Confirmation de Supprimer : « Supprimer définitivement » ou « Retirer du catalogue » selon l'historique. */
export function ProductRemoveDialog({ product: p, onClose, onDone }: { product: Product; onClose: () => void; onDone?: () => void }) {
  const erase = !!p.deletable
  const remove = useAction(() => api.deleteProduct(p.id), {
    tables: ['products', 'inventory', 'audit_logs'],
    success: (r) => (r === 'deleted' ? `${p.name} supprimé` : `${p.name} retiré du catalogue`),
    onSuccess: () => {
      onClose()
      onDone?.()
    },
  })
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
          <p>Ses ventes, mouvements, tickets et rapports passés restent. Pour le remettre en vente : Modifier → « Produit actif ».</p>
        </>
      )}
    </ConfirmDialog>
  )
}
