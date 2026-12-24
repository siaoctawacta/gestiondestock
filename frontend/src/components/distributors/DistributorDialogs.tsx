import { useState } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, Ban, Banknote, Plus, Printer, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, Input, Select, Textarea } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table'
import { DataTable } from '@/components/common/DataTable'
import { useAction, useDistributor, useDistributors, useInventory, useProducts, useSalesSettings, useStores } from '@/hooks/queries'
import { useAuth } from '@/store/auth'
import { api } from '@/data'
import { can } from '@/lib/permissions'
import { activeProviders, providerLabel } from '@/lib/salesSettings'
import { DISTRIBUTOR_OP_LABEL, generateDistributorReceiptPdf } from '@/lib/distributorReceipt'
import { cn, formatDateTime, formatMoney } from '@/lib/utils'
import type { Distributor, DistributorDetail, DistributorOperation } from '@/types'

/** Solde affiché : ce que le distributeur doit (rouge) ou l'avance qu'il a versée. */
function BalanceText({ value }: { value: number }) {
  if (value === 0) return <span className="tabular text-muted-foreground">Soldé</span>
  return value > 0 ? (
    <span className="font-semibold tabular text-destructive">doit {formatMoney(value)}</span>
  ) : (
    <span className="font-semibold tabular text-success">avance {formatMoney(-value)}</span>
  )
}

/** Onglet Distributeurs de l'écran Magasin. */
export function DistributorsTab({ warehouseId }: { warehouseId: string }) {
  const list = useDistributors()
  const [archived, setArchived] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const rows = (list.data ?? []).filter((d) => archived || d.is_active)
  return (
    <Card>
      <DataTable
        data={rows}
        loading={list.isLoading}
        rowKey={(d) => d.id}
        onRowClick={(d) => setOpen(d.id)}
        search={(d) => `${d.name} ${d.contact_name} ${d.phone}`}
        searchPlaceholder="Distributeur, contact, téléphone…"
        toolbar={
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" className="accent-primary" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
            Afficher les archivés
          </label>
        }
        columns={[
          {
            key: 'name',
            header: 'Distributeur',
            sort: (d) => d.name,
            cell: (d) => (
              <span>
                <span className="flex items-center gap-2 font-medium">
                  {d.name} {!d.is_active && <Badge variant="neutral">archivé</Badge>}
                </span>
                <span className="text-[11px] text-muted-foreground">{[d.contact_name, d.phone].filter(Boolean).join(' · ')}</span>
              </span>
            ),
          },
          { key: 'rate', header: 'Remise', sort: (d) => d.discount_rate, cell: (d) => <span className="tabular">{d.discount_rate} %</span> },
          { key: 'units', header: 'En main', sort: (d) => d.held_units, cell: (d) => <span className="tabular">{d.held_units} u.</span> },
          { key: 'value', header: 'Valeur (prix net)', sort: (d) => d.held_value, cell: (d) => <span className="tabular">{formatMoney(d.held_value)}</span> },
          { key: 'balance', header: 'Solde', sort: (d) => d.balance, cell: (d) => <BalanceText value={d.balance} /> },
        ]}
        initialSort={{ key: 'balance', dir: 'desc' }}
        emptyTitle="Aucun distributeur"
        emptyDescription="Le Super Admin les crée dans Administration → Catégories & fournisseurs."
      />
      {open && <DistributorSheet id={open} warehouseId={warehouseId} onClose={() => setOpen(null)} />}
    </Card>
  )
}

type Kind = 'consign' | 'return' | 'settlement'

/** Fiche d'un distributeur : en main, opérations, actions. */
export function DistributorSheet({ id, warehouseId, onClose }: { id: string; warehouseId: string; onClose: () => void }) {
  const user = useAuth((s) => s.user)!
  const q = useDistributor(id)
  const stores = useStores().data ?? []
  const [kind, setKind] = useState<Kind | null>(null)
  const detail = q.data
  const d = detail?.distributor
  const mayManage = can(user, 'distributors.manage') && !!d?.is_active
  const lastActive = detail?.operations.find((o) => !o.cancelled_at)
  const cancel = useAction((opId: string) => api.cancelDistributorOperation(opId), {
    tables: ['distributors', 'inventory', 'movements'],
    success: 'Opération annulée',
  })
  const print = (op: DistributorOperation) =>
    d && void generateDistributorReceiptPdf(op, d, stores.find((s) => s.id === op.warehouse_id), op.id === detail?.operations[0]?.id ? d.balance : null)

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="xl" title={d?.name ?? 'Distributeur'} description={d ? `${d.contact_name || 'Sans contact'} · ${d.phone || '—'} · remise ${d.discount_rate} %` : 'Chargement…'}>
        {d && detail && (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-3">
              <Card className="p-3">
                <p className="text-xs text-muted-foreground">Solde</p>
                <p className="mt-1 text-base">
                  <BalanceText value={d.balance} />
                </p>
              </Card>
              <Card className="p-3">
                <p className="text-xs text-muted-foreground">Marchandise en main</p>
                <p className="mt-1 text-base font-semibold tabular">{d.held_units} u. · {formatMoney(d.held_value)}</p>
              </Card>
              <Card className="p-3">
                <p className="text-xs text-muted-foreground">Au prix d’achat</p>
                <p className="mt-1 text-base font-semibold tabular">{formatMoney(d.held_cost)}</p>
              </Card>
            </div>
            {!d.is_active && <p className="text-sm text-warning">Distributeur archivé : consultation seulement.</p>}
            {mayManage && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setKind('consign')}>
                  <ArrowUpFromLine /> Confier de la marchandise
                </Button>
                <Button size="sm" variant="outline" onClick={() => setKind('return')} disabled={!detail.stock.length}>
                  <ArrowDownToLine /> Retour d’invendus
                </Button>
                <Button size="sm" variant="outline" onClick={() => setKind('settlement')}>
                  <Banknote /> Versement
                </Button>
              </div>
            )}
            <section>
              <h3 className="mb-2 text-sm font-semibold">En main</h3>
              <Table>
                <THead>
                  <TR className="hover:bg-transparent">
                    <TH>Produit</TH>
                    <TH className="text-right">Quantité</TH>
                    <TH className="text-right">Prix net</TH>
                    <TH className="text-right">Valeur</TH>
                  </TR>
                </THead>
                <TBody>
                  {detail.stock.map((s) => (
                    <TR key={`${s.warehouse_id}|${s.product_id}`}>
                      <TD>{s.product_name}</TD>
                      <TD className="text-right tabular">{s.quantity}</TD>
                      <TD className="text-right tabular">{formatMoney(s.unit_net_price)}</TD>
                      <TD className="text-right tabular">{formatMoney(Math.round(s.quantity * s.unit_net_price))}</TD>
                    </TR>
                  ))}
                  {!detail.stock.length && (
                    <TR>
                      <TD colSpan={4} className="py-4 text-center text-sm text-muted-foreground">
                        Rien en main.
                      </TD>
                    </TR>
                  )}
                </TBody>
              </Table>
            </section>
            <section>
              <h3 className="mb-2 text-sm font-semibold">Historique</h3>
              <Table>
                <THead>
                  <TR className="hover:bg-transparent">
                    <TH>Bon</TH>
                    <TH>Opération</TH>
                    <TH className="text-right">Unités</TH>
                    <TH className="text-right">Dû</TH>
                    <TH className="text-right">Versé</TH>
                    <TH />
                  </TR>
                </THead>
                <TBody>
                  {detail.operations.map((o) => (
                    <TR key={o.id} className={cn(o.cancelled_at && 'opacity-60')}>
                      <TD>
                        <p className="font-medium tabular">{o.reference}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {formatDateTime(o.created_at)} · {o.created_by_name ?? '—'}
                        </p>
                      </TD>
                      <TD>
                        <span className="flex flex-wrap items-center gap-1">
                          {DISTRIBUTOR_OP_LABEL[o.type]}
                          {o.cancelled_at && <Badge variant="danger">annulé</Badge>}
                        </span>
                      </TD>
                      <TD className="text-right tabular">{o.items.reduce((a, i) => a + i.quantity, 0) || '—'}</TD>
                      <TD className="text-right tabular">{o.amount_due ? formatMoney(o.amount_due) : '—'}</TD>
                      <TD className="text-right tabular">{o.amount_paid ? formatMoney(o.amount_paid) : '—'}</TD>
                      <TD className="text-right">
                        <Button variant="ghost" size="icon-sm" title="Imprimer le reçu" onClick={() => print(o)}>
                          <Printer />
                        </Button>
                        {user.role === 'super_admin' && can(user, 'distributors.manage') && o.id === lastActive?.id && (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="text-destructive"
                            title="Annuler cette opération"
                            loading={cancel.isPending}
                            onClick={() => confirm(`Annuler ${o.reference} ? Le stock et le solde reviennent à l’état d’avant.`) && cancel.mutate(o.id)}
                          >
                            <Ban />
                          </Button>
                        )}
                      </TD>
                    </TR>
                  ))}
                  {!detail.operations.length && (
                    <TR>
                      <TD colSpan={6} className="py-4 text-center text-sm text-muted-foreground">
                        Aucune opération.
                      </TD>
                    </TR>
                  )}
                </TBody>
              </Table>
            </section>
          </div>
        )}
        {kind && d && detail && <OperationDialog kind={kind} detail={detail} warehouseId={warehouseId} onClose={() => setKind(null)} />}
      </DialogContent>
    </Dialog>
  )
}

const TITLES: Record<Kind, [string, string]> = {
  consign: ['Confier de la marchandise', 'Sort du magasin central au prix de vente moins la remise du distributeur'],
  return: ['Retour d’invendus', 'Les produits reviennent au magasin central'],
  settlement: ['Versement', 'Produits vendus par le distributeur et argent rapporté'],
}

/** Confier, retour ou versement ; une fois enregistré, le reçu peut être imprimé. */
function OperationDialog({ kind, detail, warehouseId, onClose }: { kind: Kind; detail: DistributorDetail; warehouseId: string; onClose: () => void }) {
  const d: Distributor = detail.distributor
  const products = (useProducts().data ?? []).filter((p) => p.is_active)
  const inventory = useInventory().data ?? []
  const stores = useStores().data ?? []
  const settings = useSalesSettings().data
  const providers = settings ? activeProviders(settings) : []
  const held = detail.stock.filter((s) => s.warehouse_id === warehouseId)
  const [lines, setLines] = useState<{ product_id: string; quantity: number }[]>(
    kind === 'consign' ? [{ product_id: '', quantity: 1 }] : held.map((s) => ({ product_id: s.product_id, quantity: 0 })),
  )
  const [amount, setAmount] = useState(0)
  const [method, setMethod] = useState<'cash' | 'mobile_money'>('cash')
  const [provider, setProvider] = useState('')
  const [notes, setNotes] = useState('')
  const [done, setDone] = useState<DistributorOperation | null>(null)
  const avail = (pid: string) => inventory.find((i) => i.store_id === warehouseId && i.product_id === pid)?.quantity ?? 0
  const heldOf = (pid: string) => held.find((s) => s.product_id === pid)
  const selling = (pid: string) => products.find((p) => p.id === pid)?.selling_price ?? 0
  const net = (pid: string) => (kind === 'consign' ? Math.round(selling(pid) * (1 - d.discount_rate / 100) * 100) / 100 : heldOf(pid)?.unit_net_price ?? 0)
  const total = Math.round(lines.reduce((a, l) => a + (l.product_id ? l.quantity * net(l.product_id) : 0), 0))
  const input = {
    warehouse_id: warehouseId,
    items: lines.filter((l) => l.product_id && l.quantity > 0),
    notes: notes || null,
    ...(kind === 'settlement' ? { amount_paid: amount, payment_method: amount > 0 ? method : null, payment_provider: method === 'mobile_money' ? provider || null : null } : {}),
  }
  const save = useAction(
    () => (kind === 'consign' ? api.consignToDistributor(d.id, input) : kind === 'return' ? api.returnFromDistributor(d.id, input) : api.settleDistributor(d.id, input)),
    { tables: ['distributors', 'inventory', 'movements', 'notifications'], success: (op) => `${op.reference} enregistré`, onSuccess: setDone },
  )
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const [title, description] = TITLES[kind]

  if (done)
    return (
      <Dialog open onOpenChange={(v) => !v && onClose()}>
        <DialogContent size="sm" title={`${done.reference} enregistré`} description={`${DISTRIBUTOR_OP_LABEL[done.type]} — ${d.name}`}>
          <p className="text-sm text-muted-foreground">Remettez le reçu signé au distributeur.</p>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Fermer
            </Button>
            <Button
              onClick={async () => {
                const fresh = await api.getDistributor(d.id).catch(() => null)
                void generateDistributorReceiptPdf(done, fresh?.distributor ?? d, stores.find((s) => s.id === done.warehouse_id), fresh?.distributor.balance ?? null)
              }}
            >
              <Printer /> Imprimer le reçu
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="lg" title={`${title} — ${d.name}`} description={description}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate(undefined)
          }}
        >
          {kind === 'consign' ? (
            <div className="space-y-2">
              {lines.map((l, i) => (
                <div key={i} className="grid grid-cols-[1fr_7rem_auto] items-end gap-2">
                  <Field label={i === 0 ? 'Produit' : ''}>
                    <Select value={l.product_id} onChange={(e) => set(i, { product_id: e.target.value })}>
                      <option value="">Produit…</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id} disabled={avail(p.id) <= 0}>
                          {p.name} — {avail(p.id)} au magasin
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={i === 0 ? 'Quantité' : ''}>
                    <Input type="number" min={1} max={l.product_id ? avail(l.product_id) : undefined} value={l.quantity} onChange={(e) => set(i, { quantity: Number(e.target.value) })} />
                  </Field>
                  <Button type="button" variant="ghost" size="icon-sm" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} disabled={lines.length === 1}>
                    <Trash2 />
                  </Button>
                  {l.product_id && (
                    <p className="col-span-3 -mt-1 text-[11px] text-muted-foreground">
                      {formatMoney(selling(l.product_id))} − {d.discount_rate} % = <b>{formatMoney(net(l.product_id))}</b> l’unité
                    </p>
                  )}
                </div>
              ))}
              <Button type="button" variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, { product_id: '', quantity: 1 }])}>
                <Plus /> Ajouter une ligne
              </Button>
            </div>
          ) : (
            <Table>
              <THead>
                <TR className="hover:bg-transparent">
                  <TH>Produit en main</TH>
                  <TH className="text-right">En main</TH>
                  <TH className="text-right">Prix net</TH>
                  <TH className="w-28 text-right">{kind === 'return' ? 'Rapporté' : 'Vendu'}</TH>
                </TR>
              </THead>
              <TBody>
                {lines.map((l, i) => {
                  const h = heldOf(l.product_id)
                  return (
                    <TR key={l.product_id}>
                      <TD>{h?.product_name}</TD>
                      <TD className="text-right tabular">{h?.quantity ?? 0}</TD>
                      <TD className="text-right tabular">{formatMoney(h?.unit_net_price ?? 0)}</TD>
                      <TD className="text-right">
                        <Input type="number" min={0} max={h?.quantity ?? 0} value={l.quantity} onChange={(e) => set(i, { quantity: Number(e.target.value) })} className="ml-auto w-24 text-right" />
                      </TD>
                    </TR>
                  )
                })}
                {!lines.length && (
                  <TR>
                    <TD colSpan={4} className="py-4 text-center text-sm text-muted-foreground">
                      Rien en main pour ce magasin.
                    </TD>
                  </TR>
                )}
              </TBody>
            </Table>
          )}
          <p className="text-right text-sm">
            {kind === 'settlement' ? 'Ventes déclarées' : 'Valeur au prix net'} : <b className="tabular">{formatMoney(total)}</b>
          </p>
          {kind === 'settlement' && (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Montant versé (FCFA)">
                <Input type="number" min={0} value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
              </Field>
              <Field label="Mode de paiement">
                <Select value={method} onChange={(e) => setMethod(e.target.value as 'cash' | 'mobile_money')}>
                  <option value="cash">Espèces</option>
                  {providers.length > 0 && <option value="mobile_money">Mobile money</option>}
                </Select>
              </Field>
              {method === 'mobile_money' && (
                <Field label="Opérateur">
                  <Select value={provider} onChange={(e) => setProvider(e.target.value)} required>
                    <option value="">Choisir…</option>
                    {providers.map((p) => (
                      <option key={p.code} value={p.code}>
                        {providerLabel(p.code, settings)}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <p className="text-xs text-muted-foreground sm:col-span-3">
                Solde actuel : <BalanceText value={d.balance} /> → après ce versement : <BalanceText value={d.balance + total - amount} />
              </p>
            </div>
          )}
          <Field label="Note">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Transporteur, remarque…" />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" loading={save.isPending} disabled={kind !== 'settlement' && !input.items.length}>
              Enregistrer
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
