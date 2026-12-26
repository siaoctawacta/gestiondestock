import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Label, Textarea } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import type { Sale } from '@/types'

/** Motif obligatoire (3 caractères au moins) : signaler une vente, refuser une demande de retour. */
export function NoteDialog({
  open,
  title,
  description,
  label,
  confirmLabel,
  loading,
  onConfirm,
  onCancel,
}: {
  open: boolean
  title: string
  description?: string
  label: string
  confirmLabel: string
  loading?: boolean
  onConfirm: (note: string) => void
  onCancel: () => void
}) {
  const [note, setNote] = useState('')
  const ok = note.replace(/\s+/g, ' ').trim().length >= 3
  const close = () => {
    setNote('')
    onCancel()
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent size="sm" title={title} description={description}>
        <Label htmlFor="review-note">{label}</Label>
        <Textarea id="review-note" value={note} maxLength={255} rows={3} onChange={(e) => setNote(e.target.value)} className="mt-1.5" />
        {!ok && note.length > 0 && <p className="mt-1 text-xs text-muted-foreground">3 caractères au moins.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={loading}>
            Annuler
          </Button>
          <Button variant="destructive" disabled={!ok} loading={loading} onClick={() => onConfirm(note)}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Badges d'une vente : validation par le responsable et demande de retour en attente. */
export function ReviewBadges({ sale }: { sale: Sale }) {
  return (
    <>
      {sale.review_status === 'pending' && <Badge variant="info">À valider</Badge>}
      {sale.review_status === 'validated' && <Badge variant="success">Validée</Badge>}
      {sale.review_status === 'flagged' && (
        <Badge variant="danger" title={sale.review_note ?? undefined}>
          Signalée
        </Badge>
      )}
      {sale.return_request_pending && <Badge variant="warning">Retour demandé</Badge>}
    </>
  )
}
