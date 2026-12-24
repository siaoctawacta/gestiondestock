import { differenceInCalendarDays } from 'date-fns'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Ban, Download, Eraser, Pencil, Phone, PhoneCall, Plus, Printer, Star, UserRound } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Field, Input, Select } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { PageHeader } from '@/components/common/PageHeader'
import { DataTable } from '@/components/common/DataTable'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ContactDialog } from '@/components/customers/ContactDialog'
import { TopCustomersTab } from '@/components/customers/TopCustomersTab'
import { RelanceButtons } from '@/components/customers/RelanceButtons'
import { ToCallTab } from '@/components/customers/ToCallTab'
import { useAction, useCustomer, useCustomers, useCustomersToCall, useLookups, useSalesSettings, useStores } from '@/hooks/queries'
import { useAuth } from '@/store/auth'
import { api } from '@/data'
import { can, storeScope } from '@/lib/permissions'
import { formatPhone, normalizePhone } from '@/lib/salesSettings'
import { exportExcel } from '@/lib/export'
import { generateReceiptPdf } from '@/lib/receipt'
import { formatDate, formatDateTime, formatMoney, formatNumber, shopsOnly } from '@/lib/utils'
import { CONTACT_RESULT_LABEL, type Customer, type CustomerFilter } from '@/types'

const REASON_LABEL = { earn: 'Gagnés', redeem: 'Utilisés', adjust: 'Ajustement', return_credit: 'Retour : points rendus', return_debit: 'Retour : points repris' } as const

export default function Customers() {
  const user = useAuth((s) => s.user)!
  const [consent, setConsent] = useState('')
  const [storeId, setStoreId] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<Customer | 'new' | null>(null)
  const scope = storeScope(user)
  const stores = shopsOnly(useStores().data ?? []).filter((s) => !s.deleted_at && (scope === null || scope.includes(s.id)))
  const filter: CustomerFilter = { consent: consent === '' ? undefined : consent === '1', store_id: storeId || undefined }
  const q = useCustomers(filter)
  const list = q.data ?? []
  const canEdit = can(user, 'customers.edit')
  const [params, setParams] = useSearchParams()
  const tab = ['top', 'to-call'].includes(params.get('tab') ?? '') ? params.get('tab')! : 'all'
  const setTab = (t: string) => setParams(t === 'all' ? {} : { tab: t }, { replace: true })
  const toCallCount = useCustomersToCall({}).data?.stats.callable

  const exportList = () =>
    exportExcel('Clients', [
      {
        name: 'Clients',
        columns: [
          { header: 'Nom', value: (c: Customer) => c.name ?? '' },
          { header: 'Téléphone', value: (c: Customer) => formatPhone(c.phone) },
          { header: 'Accepte d’être recontacté', value: (c: Customer) => (c.contact_consent ? 'Oui' : 'Non') },
          { header: 'Achats', value: (c: Customer) => c.purchases },
          { header: 'Total dépensé (XOF)', value: (c: Customer) => c.total_spent },
          { header: 'Dernier achat', value: (c: Customer) => (c.last_purchase_at ? formatDateTime(c.last_purchase_at) : '') },
          { header: 'Points', value: (c: Customer) => c.points },
        ],
        rows: list,
      },
    ])

  return (
    <div>
      <PageHeader
        title="Clients"
        description="Achats et coordonnées des clients de votre périmètre"
        actions={
          <>
            {tab === 'all' && (
              <Button variant="outline" onClick={() => void exportList()} disabled={!list.length}>
                <Download /> Excel
              </Button>
            )}
            {canEdit && (
              <Button onClick={() => setEditing('new')}>
                <Plus /> Nouveau client
              </Button>
            )}
          </>
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4 h-auto max-w-full flex-wrap">
          <TabsTrigger value="all">Tous</TabsTrigger>
          <TabsTrigger value="top">Meilleurs clients</TabsTrigger>
          <TabsTrigger value="to-call">À rappeler{toCallCount !== undefined && ` (${toCallCount})`}</TabsTrigger>
        </TabsList>
        <TabsContent value="top">
          <TopCustomersTab stores={stores} onOpen={setSelected} />
        </TabsContent>
        <TabsContent value="to-call">
          <ToCallTab stores={stores} onOpen={setSelected} />
        </TabsContent>
        <TabsContent value="all">
      <Card>
        <DataTable
          data={list}
          loading={q.isLoading}
          rowKey={(c) => c.id}
          onRowClick={(c) => setSelected(c.id)}
          search={(c) => `${c.name ?? ''} ${c.phone} ${c.phone.slice(-8)}`}
          searchPlaceholder="Nom ou numéro…"
          toolbar={
            <>
              <Select value={consent} onChange={(e) => setConsent(e.target.value)} className="w-auto" aria-label="Accord">
                <option value="">Tous les clients</option>
                <option value="1">Acceptent d’être recontactés</option>
                <option value="0">Sans accord</option>
              </Select>
              {stores.length > 1 && (
                <Select value={storeId} onChange={(e) => setStoreId(e.target.value)} className="w-auto" aria-label="Boutique">
                  <option value="">Toutes boutiques</option>
                  {stores.map((s) => (
                    <option key={s.id} value={s.id}>
                      A acheté à {s.name}
                    </option>
                  ))}
                </Select>
              )}
            </>
          }
          columns={[
            {
              key: 'name',
              header: 'Client',
              cell: (c) => (
                <div>
                  <p className="font-medium">{c.name || <span className="text-muted-foreground">Sans nom</span>}</p>
                  <p className="text-[11px] text-muted-foreground tabular">{formatPhone(c.phone)}</p>
                </div>
              ),
              sort: (c) => (c.name ?? '').toLowerCase(),
            },
            {
              key: 'consent',
              header: 'Accord',
              cell: (c) => (c.contact_consent ? <Badge variant="success">Oui</Badge> : <Badge variant="neutral">Non</Badge>),
            },
            { key: 'purchases', header: 'Achats', cell: (c) => <span className="tabular">{c.purchases}</span>, sort: (c) => c.purchases },
            {
              key: 'spent',
              header: 'Total dépensé',
              headerClassName: 'text-right',
              className: 'text-right',
              cell: (c) => <span className="font-medium tabular">{formatMoney(c.total_spent)}</span>,
              sort: (c) => c.total_spent,
            },
            {
              key: 'last',
              header: 'Dernier achat',
              cell: (c) => <span className="text-muted-foreground">{c.last_purchase_at ? formatDateTime(c.last_purchase_at) : '—'}</span>,
              sort: (c) => c.last_purchase_at ?? '',
            },
            { key: 'points', header: 'Points', cell: (c) => <span className="tabular">{formatNumber(c.points)}</span>, sort: (c) => c.points },
          ]}
          initialSort={{ key: 'last', dir: 'desc' }}
          emptyTitle="Aucun client"
          emptyDescription="Les clients apparaissent dès qu’un numéro est saisi à la caisse."
        />
      </Card>
        </TabsContent>
      </Tabs>
      <CustomerSheet id={selected} onClose={() => setSelected(null)} onEdit={(c) => setEditing(c)} />
      <CustomerForm value={editing} onClose={() => setEditing(null)} />
    </div>
  )
}

function CustomerSheet({ id, onClose, onEdit }: { id: string | null; onClose: () => void; onEdit: (c: Customer) => void }) {
  const user = useAuth((s) => s.user)!
  const L = useLookups()
  const { data: settings } = useSalesSettings()
  const q = useCustomer(id)
  const c = q.data
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [eraseOpen, setEraseOpen] = useState(false)
  const [allowOpen, setAllowOpen] = useState(false)
  const [calling, setCalling] = useState(false)
  const admin = can(user, 'settings.manage')
  const allow = useAction(() => api.allowCustomerContact(id!), {
    success: 'Refus levé : le client accepte à nouveau d’être recontacté',
    tables: ['customers'],
    onSuccess: () => setAllowOpen(false),
  })
  const erase = useAction(() => api.eraseCustomer(id!), {
    success: 'Données personnelles effacées',
    tables: ['customers'],
    onSuccess: () => {
      setEraseOpen(false)
      onClose()
    },
  })
  return (
    <Dialog open={!!id} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="lg" title={c ? c.name || 'Client sans nom' : 'Client'} description={c ? formatPhone(c.phone) : undefined}>
        {!c ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{q.isError ? 'Client introuvable.' : 'Chargement…'}</p>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap gap-2">
              {c.contact_consent ? (
                <>
                  <Button asChild variant="outline" size="sm">
                    <a href={`tel:+${c.phone}`}>
                      <Phone /> Appeler
                    </a>
                  </Button>
                  <RelanceButtons
                    phone={c.phone}
                    data={{
                      name: c.name,
                      days: c.last_purchase_at ? Math.max(0, differenceInCalendarDays(new Date(), new Date(c.last_purchase_at))) : 0,
                      store: L.store.get([...c.sales].sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.store_id ?? c.created_store_id ?? '')?.name ?? null,
                      points: c.points,
                    }}
                  />
                  {can(user, 'customers.contact') && (
                    <Button variant="outline" size="sm" onClick={() => setCalling(true)}>
                      <PhoneCall /> Noter l’appel
                    </Button>
                  )}
                </>
              ) : c.do_not_call_at ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="rounded-lg bg-red-500/10 px-3 py-1.5 text-xs text-red-700 dark:text-red-400">
                    <Ban className="mr-1 inline size-3.5" />
                    Ne souhaite plus être appelé depuis le {formatDate(c.do_not_call_at)}
                    {c.do_not_call_by_name && ` (noté par ${c.do_not_call_by_name})`}
                  </p>
                  {can(user, 'customers.edit') && (
                    <Button variant="ghost" size="sm" onClick={() => setAllowOpen(true)}>
                      Lever le refus
                    </Button>
                  )}
                </div>
              ) : (
                <p className="rounded-lg bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
                  N’a pas accepté d’être recontacté : pas d’appel ni de message.
                </p>
              )}
              {can(user, 'customers.edit') && (
                <Button variant="ghost" size="sm" onClick={() => onEdit(c)}>
                  <Pencil /> Modifier
                </Button>
              )}
            </div>

            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <Stat label="Achats" value={formatNumber(c.purchases)} />
              <Stat label="Total dépensé" value={formatMoney(c.total_spent)} />
              <Stat label="Points" value={formatNumber(c.points)} />
              <Stat label="Accord" value={c.contact_consent ? `Oui${c.consent_at ? ` (${formatDate(c.consent_at)})` : ''}` : 'Non'} />
            </dl>

            <section>
              <h3 className="mb-2 text-sm font-semibold">Tickets</h3>
              {c.sales.length ? (
                <ul className="divide-y rounded-xl border text-sm">
                  {c.sales.slice(0, 50).map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <p className="font-medium tabular">{s.reference}</p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {formatDateTime(s.created_at)} · {L.store.get(s.store_id)?.name}
                        </p>
                      </div>
                      <span className="ml-auto font-medium tabular">{formatMoney(s.total)}</span>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Réimprimer ${s.reference}`}
                        onClick={() => void generateReceiptPdf(s, L.store.get(s.store_id), L.user.get(s.cashier_id), true, settings)}
                      >
                        <Printer />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">Aucun ticket dans votre périmètre.</p>
              )}
            </section>

            <section>
              <h3 className="mb-2 text-sm font-semibold">Appels</h3>
              {c.contacts.length ? (
                <ul className="divide-y rounded-xl border text-sm">
                  {c.contacts.slice(0, 50).map((k) => (
                    <li key={k.id} className="px-3 py-2">
                      <p>
                        {CONTACT_RESULT_LABEL[k.result]}
                        {k.call_back_on && <span className="text-muted-foreground"> · rappeler le {formatDate(k.call_back_on)}</span>}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {formatDateTime(k.created_at)}
                        {k.user_name && ` · ${k.user_name}`}
                        {L.store.get(k.store_id) && ` · ${L.store.get(k.store_id)!.name}`}
                      </p>
                      {k.note && <p className="text-xs">{k.note}</p>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">Aucun appel noté.</p>
              )}
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Historique des points</h3>
                {admin && (
                  <Button variant="outline" size="sm" onClick={() => setAdjustOpen(true)}>
                    <Star /> Ajuster
                  </Button>
                )}
              </div>
              {c.points_history.length ? (
                <ul className="divide-y rounded-xl border text-sm">
                  {c.points_history.slice(0, 50).map((h, i) => (
                    <li key={i} className="flex items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <p>
                          {REASON_LABEL[h.reason]}
                          {h.sale_reference && <span className="text-muted-foreground"> · {h.sale_reference}</span>}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {formatDateTime(h.created_at)}
                          {h.user_name && ` · ${h.user_name}`}
                          {h.note && ` · ${h.note}`}
                        </p>
                      </div>
                      <span className={h.delta > 0 ? 'font-medium text-emerald-700 tabular' : 'font-medium text-destructive tabular'}>
                        {h.delta > 0 ? '+' : ''}
                        {h.delta}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">Aucun mouvement de points.</p>
              )}
            </section>

            {admin && (
              <div className="border-t pt-4">
                <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setEraseOpen(true)}>
                  <Eraser /> Effacer les données personnelles
                </Button>
              </div>
            )}
            <AdjustDialog open={adjustOpen} onClose={() => setAdjustOpen(false)} customer={c} />
            {calling && <ContactDialog customer={c} open={calling} onOpenChange={setCalling} />}
            <ConfirmDialog
              open={allowOpen}
              title="Lever le refus d’être appelé ?"
              confirmLabel="Lever le refus"
              loading={allow.isPending}
              onConfirm={() => allow.mutate(undefined)}
              onCancel={() => setAllowOpen(false)}
            >
              À faire seulement si le client l’a demandé lui-même. Son accord pour être recontacté est rétabli et il pourra de nouveau
              être proposé à l’appel.
            </ConfirmDialog>
            <ConfirmDialog
              open={eraseOpen}
              title="Effacer les données personnelles ?"
              confirmLabel="Effacer"
              loading={erase.isPending}
              onConfirm={() => erase.mutate(undefined)}
              onCancel={() => setEraseOpen(false)}
            >
              Le nom et le numéro sont supprimés, l’accord est retiré et le solde de points remis à 0. Les ventes restent, sans nom.
              Cette action est définitive.
            </ConfirmDialog>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border bg-muted/30 px-3 py-2">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-semibold tabular">{value}</dd>
    </div>
  )
}

function AdjustDialog({ open, onClose, customer }: { open: boolean; onClose: () => void; customer: Customer }) {
  const [delta, setDelta] = useState('')
  const [note, setNote] = useState('')
  const n = Math.trunc(Number(delta) || 0)
  const save = useAction(() => api.adjustCustomerPoints(customer.id, n, note), {
    success: 'Solde de points ajusté',
    tables: ['customers'],
    onSuccess: () => {
      setDelta('')
      setNote('')
      onClose()
    },
  })
  const error = !n ? 'Indiquez un nombre de points (négatif pour retirer)' : customer.points + n < 0 ? 'Le solde de points ne peut pas devenir négatif' : null
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="sm" title="Ajuster les points" description={`Solde actuel : ${customer.points} points`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!error && note.trim().length >= 3) save.mutate(undefined)
          }}
        >
          <Field label="Points à ajouter ou retirer" error={delta ? error ?? undefined : undefined}>
            <Input type="number" inputMode="numeric" value={delta} onChange={(e) => setDelta(e.target.value)} placeholder="Ex. 50 ou -20" autoFocus />
          </Field>
          <Field label="Motif (obligatoire)">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex. geste commercial, correction" maxLength={255} />
          </Field>
          <DialogFooter>
            <Button type="submit" loading={save.isPending} disabled={!!error || note.trim().length < 3}>
              Enregistrer
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function CustomerForm({ value, onClose }: { value: Customer | 'new' | null; onClose: () => void }) {
  const existing = value && value !== 'new' ? value : null
  const [phone, setPhone] = useState('')
  const [name, setName] = useState('')
  const [consent, setConsent] = useState(false)
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const key = value === null ? null : existing?.id ?? 'new'
  if (key !== loadedFor) {
    setLoadedFor(key)
    setPhone(existing ? formatPhone(existing.phone) : '')
    setName(existing?.name ?? '')
    setConsent(existing?.contact_consent ?? false)
  }
  const save = useAction(() => api.saveCustomer({ id: existing?.id, phone, name: name.trim() || null, contact_consent: consent }), {
    success: existing ? 'Fiche client enregistrée' : 'Client ajouté',
    tables: ['customers'],
    onSuccess: onClose,
  })
  const phoneOk = !!normalizePhone(phone)
  return (
    <Dialog open={value !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="sm" title={existing ? 'Modifier le client' : 'Nouveau client'}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (phoneOk) save.mutate(undefined)
          }}
        >
          <Field label="Téléphone" error={phone && !phoneOk ? 'Numéro incomplet ou invalide' : undefined}>
            <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="90 11 22 33" autoFocus />
          </Field>
          <Field label="Nom (facultatif)">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-primary" checked={consent} disabled={!!existing?.do_not_call_at} onChange={(e) => setConsent(e.target.checked)} />
            Accepte d’être recontacté
          </label>
          {existing?.do_not_call_at && <p className="text-xs text-muted-foreground">Ce client a demandé à ne plus être appelé : levez le refus depuis sa fiche.</p>}
          <DialogFooter>
            <Button type="submit" loading={save.isPending} disabled={!phoneOk}>
              <UserRound /> Enregistrer
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
