import { useState } from 'react'
import { Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { EmptyState } from '@/components/common/EmptyState'
import { NoteDialog } from '@/components/sales/ReviewDialogs'
import { useAction, useLookups, useReturnRequests } from '@/hooks/queries'
import { api } from '@/data'
import { can } from '@/lib/permissions'
import { useAuth } from '@/store/auth'
import { generateReturnReceiptPdf } from '@/lib/receipt'
import { formatDateTime, formatMoney } from '@/lib/utils'
import { RETURN_REASON_LABEL, type ReturnRequest, type ReturnRequestStatus } from '@/types'

const STATUS: Record<ReturnRequestStatus, { label: string; variant: 'info' | 'success' | 'danger' | 'neutral' }> = {
  pending: { label: 'En attente', variant: 'info' },
  approved: { label: 'Validé', variant: 'success' },
  rejected: { label: 'Refusé', variant: 'danger' },
  cancelled: { label: 'Annulé', variant: 'neutral' },
}

/**
 * Demandes de retour. Le responsable (« Retours : valider et rembourser ») voit les demandes en attente de son périmètre,
 * le Chargé(e) de vente suit les siennes et peut annuler celles qui attendent.
 */
export function ReturnRequests({ storeId }: { storeId?: string }) {
  const user = useAuth((s) => s.user)!
  const L = useLookups()
  const validator = can(user, 'returns.create')
  const q = useReturnRequests(validator ? 'pending' : undefined)
  const rows = (q.data ?? []).filter((r) => !storeId || r.store_id === storeId)
  const [refusing, setRefusing] = useState<ReturnRequest | null>(null)

  const approve = useAction((id: string) => api.approveReturnRequest(id), {
    tables: ['sale_returns', 'return_requests'],
    success: (r) => `Retour ${r.reference} validé : ${formatMoney(r.refund_amount)} à rendre en espèces`,
    onSuccess: (r) => void generateReturnReceiptPdf(r, L.store.get(r.store_id)),
  })
  const reject = useAction(({ id, note }: { id: string; note: string }) => api.rejectReturnRequest(id, note), {
    tables: ['return_requests'],
    success: 'Demande de retour refusée',
    onSuccess: () => setRefusing(null),
  })
  const cancel = useAction((id: string) => api.cancelReturnRequest(id), { tables: ['return_requests'], success: 'Demande annulée' })

  if (!q.isLoading && !rows.length)
    return <EmptyState title={validator ? 'Aucun retour à valider' : 'Aucune demande de retour'} description="Les demandes des chargé(e)s de vente apparaîtront ici." />

  return (
    <div className="divide-y">
      {rows.map((r) => (
        <div key={r.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
          <div className="min-w-0 space-y-1 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-medium tabular">{r.sale_reference}</span>
              <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
              <span className="text-xs text-muted-foreground">{L.store.get(r.store_id)?.name}</span>
            </p>
            <p className="text-xs text-muted-foreground">
              {formatDateTime(r.created_at)} · demandé par {r.requester_name ?? '—'} · {RETURN_REASON_LABEL[r.reason]}
              {r.reason_note && ` : ${r.reason_note}`}
            </p>
            <ul className="text-sm">
              {r.items.map((i) => (
                <li key={i.product_id}>
                  <span className="tabular text-muted-foreground">{i.quantity} ×</span> {i.product_name ?? 'Produit supprimé'}
                  <span className="text-xs text-muted-foreground"> · {i.restock ? 'remis en vente' : 'non revendable'}</span>
                </li>
              ))}
            </ul>
            {r.decision_note && <p className="text-xs text-red-700">Motif du refus : {r.decision_note}</p>}
          </div>
          {r.status === 'pending' && (
            <div className="flex gap-2">
              {validator ? (
                <>
                  <Button size="sm" variant="success" loading={approve.isPending && approve.variables === r.id} onClick={() => approve.mutate(r.id)}>
                    <Check /> Valider et rembourser
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setRefusing(r)}>
                    <X /> Refuser
                  </Button>
                </>
              ) : (
                r.requested_by === user.id && (
                  <Button size="sm" variant="outline" loading={cancel.isPending} onClick={() => cancel.mutate(r.id)}>
                    <X /> Annuler la demande
                  </Button>
                )
              )}
            </div>
          )}
        </div>
      ))}
      <NoteDialog
        open={!!refusing}
        title={`Refuser le retour sur ${refusing?.sale_reference ?? ''}`}
        description="Le/la chargé(e) de vente est prévenu(e). Rien n’est remboursé ni remis en stock."
        label="Motif du refus"
        confirmLabel="Refuser la demande"
        loading={reject.isPending}
        onConfirm={(note) => refusing && reject.mutate({ id: refusing.id, note })}
        onCancel={() => setRefusing(null)}
      />
    </div>
  )
}
