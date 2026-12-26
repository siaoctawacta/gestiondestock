import { useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Printer, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input, Select, Textarea } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { api } from '@/data'
import { computeReturn, mergeSaleItems } from '@/data/logic'
import { useAction, useLookups } from '@/hooks/queries'
import { generateReturnReceiptPdf } from '@/lib/receipt'
import { formatMoney } from '@/lib/utils'
import { can } from '@/lib/permissions'
import { useAuth } from '@/store/auth'
import { RETURN_REASON_LABEL, type ReturnReason, type Sale, type SaleReturn } from '@/types'

type Line = { quantity: number; restock: boolean }

/**
 * Retour de produits sur un ticket : quantités par ligne, état du produit, motif,
 * puis remboursement en espèces calculé comme le serveur (computeReturn).
 */
export function ReturnDialog({
  sale,
  open,
  onOpenChange,
  onDone,
}: {
  sale: Sale
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone?: (ret: SaleReturn) => void
}) {
  const L = useLookups()
  // Sans le droit de valider un retour : le Chargé(e) de vente prépare une demande pour le responsable
  const requestOnly = !can(useAuth((st) => st.user), 'returns.create')
  const [lines, setLines] = useState<Record<string, Line>>({})
  const [reason, setReason] = useState<ReturnReason | ''>('')
  const [note, setNote] = useState('')
  const [done, setDone] = useState<SaleReturn | null>(null)

  // Lignes dont le produit existe encore (un produit supprimé définitivement ne se retourne plus)
  // Un produit vendu à l'unité et au carton : une seule ligne, en unités, au prix moyen payé
  const merged = mergeSaleItems(sale.items)
  const items = merged.filter((i): i is Sale['items'][number] & { product_id: string } => i.product_id !== null)
  const gone = sale.items.filter((i) => i.product_id === null)
  const rest = (i: Sale['items'][number]) => i.quantity - (i.returned_quantity ?? 0)
  const line = (id: string): Line => lines[id] ?? { quantity: 0, restock: true }
  const set = (id: string, patch: Partial<Line>) => setLines((l) => ({ ...l, [id]: { ...line(id), ...patch } }))

  const chosen = items.filter((i) => line(i.product_id).quantity > 0).map((i) => ({ product_id: i.product_id, quantity: line(i.product_id).quantity }))
  const previousGross = merged.reduce((a, i) => a + i.unit_price * (i.returned_quantity ?? 0), 0)
  const final = merged.reduce((a, i) => a + rest(i), 0) === chosen.reduce((a, c) => a + c.quantity, 0)
  const calc = useMemo(() => computeReturn(sale, previousGross, chosen, final), [sale, previousGross, final, JSON.stringify(chosen)]) // eslint-disable-line react-hooks/exhaustive-deps
  const balance = (sale.customer?.points ?? 0) + calc.credited
  const debit = Math.min(calc.debitTarget, balance)
  const noteOk = reason !== 'other' || note.replace(/\s+/g, ' ').trim().length >= 3

  const save = useAction(
    () =>
      api.createReturn(sale.id, {
        items: items.filter((i) => line(i.product_id).quantity > 0).map((i) => ({ product_id: i.product_id, ...line(i.product_id) })),
        reason: reason as ReturnReason,
        reason_note: reason === 'other' ? note : null,
      }),
    {
      tables: ['sale_returns', 'return_requests', 'sales'],
      onSuccess: (res) => {
        if ('request' in res) {
          toast.success(`Demande de retour envoyée au responsable : ${res.request.sale_reference}`, {
            description: 'Rien n’est remboursé ni remis en stock avant sa validation.',
          })
          close(false)
          return
        }
        const ret = res
        toast.success(`Retour ${ret.reference} enregistré : ${formatMoney(ret.refund_amount)} rendus en espèces`, {
          description: ret.report_sent ? 'Le rapport de caisse du jour est déjà envoyé : ce retour y sera signalé.' : undefined,
        })
        setDone(ret)
        onDone?.(ret)
      },
    },
  )

  const close = (v: boolean) => {
    if (!v) {
      setLines({})
      setReason('')
      setNote('')
      setDone(null)
    }
    onOpenChange(v)
  }

  const print = (r: SaleReturn) => void generateReturnReceiptPdf(r, L.store.get(r.store_id))

  return (
    <Dialog open={open} onOpenChange={close}>
      {done ? (
        <DialogContent size="sm" title={`Retour ${done.reference}`} description={`Ticket ${sale.reference}`}>
          <div className="flex flex-col items-center gap-2 text-center">
            <span className="grid size-14 place-items-center rounded-full bg-emerald-500/10 text-emerald-600">
              <CheckCircle2 className="size-7" />
            </span>
            <p className="text-2xl font-bold tabular">{formatMoney(done.refund_amount)}</p>
            <p className="text-sm text-muted-foreground">à rendre en espèces au client</p>
            {(done.points_credited > 0 || done.points_debited > 0) && (
              <p className="text-xs text-muted-foreground">
                Points rendus : {done.points_credited} · points repris : {done.points_debited}
                {done.points_not_debited > 0 && ` (${done.points_not_debited} non repris, déjà utilisés)`}
              </p>
            )}
            {done.report_sent && (
              <p className="mt-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                Le rapport de caisse du jour est déjà envoyé : ce retour y sera signalé.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => close(false)}>
              Fermer
            </Button>
            <Button onClick={() => print(done)}>
              <Printer /> Ticket de retour
            </Button>
          </DialogFooter>
        </DialogContent>
      ) : (
        <DialogContent size="lg" title={requestOnly ? `Demander un retour sur le ticket ${sale.reference}` : `Retour sur le ticket ${sale.reference}`}
          description={requestOnly ? 'Le responsable de la boutique valide avant tout remboursement' : 'Remboursement en espèces, le jour même'}
        >
          <div className="space-y-3">
            {gone.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Produit supprimé définitivement, non retournable : {gone.map((i) => i.product_name).join(', ')}
              </p>
            )}
            {items.map((i) => {
              const left = rest(i)
              const l = line(i.product_id)
              return (
                <div key={i.product_id} className="rounded-lg border p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <p className="min-w-0 break-words font-medium">{i.product_name}</p>
                    <p className="text-xs text-muted-foreground tabular">
                      vendu {i.quantity} × {formatMoney(i.unit_price)}
                      {(i.returned_quantity ?? 0) > 0 && ` · déjà rendu ${i.returned_quantity}`}
                    </p>
                  </div>
                  {left > 0 ? (
                    <div className="mt-2 grid gap-2 sm:grid-cols-[8rem_1fr]">
                      <Input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={left}
                        aria-label={`Quantité rendue — ${i.product_name}`}
                        value={l.quantity || ''}
                        placeholder={`0 à ${left}`}
                        onChange={(e) => set(i.product_id, { quantity: Math.max(0, Math.min(left, Math.floor(Number(e.target.value) || 0))) })}
                      />
                      <Select
                        aria-label={`État du produit — ${i.product_name}`}
                        value={l.restock ? 'restock' : 'loss'}
                        onChange={(e) => set(i.product_id, { restock: e.target.value === 'restock' })}
                      >
                        <option value="restock">Remis en vente</option>
                        <option value="loss">Non revendable</option>
                      </Select>
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">Déjà rendu en entier</p>
                  )}
                </div>
              )
            })}

            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span className="font-medium">Motif du retour</span>
                <Select aria-label="Motif du retour" value={reason} onChange={(e) => setReason(e.target.value as ReturnReason)}>
                  <option value="">Choisir…</option>
                  {Object.entries(RETURN_REASON_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </label>
              {reason === 'other' && (
                <label className="space-y-1 text-sm">
                  <span className="font-medium">Précision</span>
                  <Textarea aria-label="Précision du motif" value={note} maxLength={255} onChange={(e) => setNote(e.target.value)} className="min-h-9" />
                </label>
              )}
            </div>

            <dl className="space-y-1 rounded-lg bg-muted/50 px-3 py-2 text-sm">
              <div className="flex justify-between font-semibold">
                <dt>{requestOnly ? 'À rendre si le responsable valide' : 'À rendre en espèces'}</dt>
                <dd className="tabular">{formatMoney(calc.refund)}</dd>
              </div>
              {sale.customer && (calc.credited > 0 || calc.debitTarget > 0) && (
                <>
                  <div className="flex justify-between text-muted-foreground">
                    <dt>Points rendus au client</dt>
                    <dd className="tabular">{calc.credited}</dd>
                  </div>
                  <div className="flex justify-between text-muted-foreground">
                    <dt>Points gagnés repris</dt>
                    <dd className="tabular">{debit}</dd>
                  </div>
                  {debit < calc.debitTarget && (
                    <p className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
                      <AlertTriangle className="size-3.5" /> {calc.debitTarget - debit} points non repris, déjà utilisés
                    </p>
                  )}
                </>
              )}
            </dl>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => close(false)} disabled={save.isPending}>
              Annuler
            </Button>
            <Button onClick={() => save.mutate(undefined)} loading={save.isPending} disabled={!chosen.length || !reason || !noteOk}>
              <Undo2 /> {requestOnly ? `Envoyer la demande (${formatMoney(calc.refund)})` : `Rendre ${formatMoney(calc.refund)} en espèces`}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}
