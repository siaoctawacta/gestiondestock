import { useEffect, useMemo, useState } from 'react'
import { Archive, ArrowDown, ArrowUp, Pencil, Plus, RotateCcw, Save } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { PageHeader } from '@/components/common/PageHeader'
import { useAction, useSalesSettings, useStores } from '@/hooks/queries'
import { api } from '@/data'
import { activeProviders, allowedModes, pctLabel, providerCode, RESERVED_MODE_CODES } from '@/lib/salesSettings'
import { cn } from '@/lib/utils'
import type { PaymentProviderInfo, SalesSettings as Settings, Store } from '@/types'

const PALETTE = ['#facc15', '#2563eb', '#16a34a', '#dc2626', '#9333ea', '#0ea5e9', '#f97316', '#db2777']

/** Caisse et paiements : le Super Admin règle les remises, les modes de paiement et les opérateurs Mobile Money. */
export default function SalesSettings() {
  const q = useSalesSettings()
  // Boutiques fermées comprises : rouvertes plus tard, elles doivent pouvoir encaisser
  const stores = (useStores().data ?? []).filter((s) => !s.deleted_at)
  if (api.mode === 'supabase')
    return (
      <>
        <PageHeader title="Caisse et paiements" />
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">
            Ces réglages ne sont disponibles qu’avec l’API Laravel. La caisse applique les valeurs d’origine : validation superviseur
            au-delà de 15 %, Espèces, Carte, Mixx by Yas et Moov Money.
          </CardContent>
        </Card>
      </>
    )
  if (!q.data) return <PageHeader title="Caisse et paiements" description="Chargement…" />
  return (
    <>
      <PageHeader
        title="Caisse et paiements"
        description="Règles appliquées à toutes les caisses du réseau, avec des exceptions par boutique."
      />
      <div className="space-y-6">
        <DiscountAndMethods settings={q.data} />
        <Providers settings={q.data} />
        <PerStore settings={q.data} stores={stores} />
      </div>
    </>
  )
}

/* ------------------------------------------------------------ Remises, Espèces et Carte */

function DiscountAndMethods({ settings }: { settings: Settings }) {
  const [threshold, setThreshold] = useState(String(settings.discount.supervisor_threshold))
  const [max, setMax] = useState(String(settings.discount.max))
  const [cash, setCash] = useState(settings.methods.cash)
  const [card, setCard] = useState(settings.methods.card)
  useEffect(() => {
    setThreshold(String(settings.discount.supervisor_threshold))
    setMax(String(settings.discount.max))
    setCash(settings.methods.cash)
    setCard(settings.methods.card)
  }, [settings])

  const t = Number(threshold.replace(',', '.'))
  const m = Number(max.replace(',', '.'))
  const error =
    threshold === '' || max === '' || Number.isNaN(t) || Number.isNaN(m)
      ? 'Indiquez deux pourcentages.'
      : m < 0 || m > 100
        ? 'La remise maximale doit être comprise entre 0 et 100 %.'
        : t < 0 || t > m
          ? 'Le seuil de validation doit être compris entre 0 et la remise maximale.'
          : null
  const dirty =
    t !== settings.discount.supervisor_threshold || m !== settings.discount.max || cash !== settings.methods.cash || card !== settings.methods.card
  const save = useAction(() => api.saveSalesSettings({ supervisor_threshold: t, max: m, cash, card }), {
    tables: ['sales_settings', 'audit_logs'],
    success: 'Remises et modes de paiement enregistrés',
  })

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Remises et modes de paiement</CardTitle>
          <CardDescription>
            Au-delà du seuil, un responsable autorisé valide la remise. Personne ne dépasse la remise maximale, Super Admin compris.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberField id="ss-threshold" label="Validation superviseur au-delà de (%)" value={threshold} onChange={setThreshold}
            hint={`Aujourd’hui : ${pctLabel(settings.discount.supervisor_threshold)} %`} />
          <NumberField id="ss-max" label="Remise maximale (%)" value={max} onChange={setMax}
            hint={settings.discount.max >= 100 ? 'Aujourd’hui : pas de plafond (100 %)' : `Aujourd’hui : ${pctLabel(settings.discount.max)} %`} />
        </div>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Modes proposés dans tout le réseau</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <Check label="Espèces" checked={cash} onChange={setCash} />
            <Check label="Carte bancaire" checked={card} onChange={setCard} />
            <span className="text-muted-foreground">Mobile Money : selon les opérateurs actifs ci-dessous.</span>
          </div>
        </fieldset>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end">
          <Button onClick={() => save.mutate(undefined)} disabled={!dirty || !!error} loading={save.isPending}>
            <Save /> Enregistrer les remises et modes
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function NumberField({ id, label, value, onChange, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; hint: string }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      <Input id={id} type="number" inputMode="decimal" min={0} max={100} step="0.5" value={value} onChange={(e) => onChange(e.target.value)} />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  )
}

function Check({ label, checked, onChange, disabled, title }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) {
  return (
    <label className={cn('inline-flex items-center gap-2', disabled && 'opacity-50')} title={title}>
      <input type="checkbox" className="size-4 accent-primary" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

/* ------------------------------------------------------------ Opérateurs Mobile Money */

function Providers({ settings }: { settings: Settings }) {
  const active = activeProviders(settings)
  const archived = settings.providers.filter((p) => !p.is_active).sort((a, b) => a.name.localeCompare(b.name))
  const [editing, setEditing] = useState<PaymentProviderInfo | 'new' | null>(null)
  const update = useAction(
    ({ code, patch }: { code: string; patch: Partial<PaymentProviderInfo> }) => api.updatePaymentProvider(code, patch),
    { tables: ['sales_settings', 'audit_logs'], success: (p) => (p.is_active ? `${p.name} enregistré` : `${p.name} archivé`) },
  )
  const move = (i: number, dir: -1 | 1) => {
    const a = active[i]
    const b = active[i + dir]
    if (!a || !b) return
    // Échange des rangs (sort) : deux appels, le second ne vérifie rien de plus
    void api.updatePaymentProvider(a.code, { sort: b.sort === a.sort ? b.sort + dir : b.sort })
      .then(() => update.mutateAsync({ code: b.code, patch: { sort: a.sort } }))
      .catch(() => undefined)
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle>Opérateurs Mobile Money</CardTitle>
          <CardDescription>Proposés en caisse dans cet ordre. Un opérateur n’est jamais supprimé : il est archivé, l’historique garde son nom.</CardDescription>
        </div>
        <Button variant="outline" onClick={() => setEditing('new')}>
          <Plus /> Ajouter un opérateur
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="divide-y rounded-xl border">
          {active.map((p, i) => (
            <li key={p.code} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
              <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: p.color }} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{p.name}</span>
                <span className="block text-xs text-muted-foreground">Code {p.code}</span>
              </span>
              <span className="flex items-center gap-0.5 sm:gap-1">
                <Button variant="ghost" size="icon-sm" aria-label={`Monter ${p.name}`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Descendre ${p.name}`} disabled={i === active.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Modifier ${p.name}`} onClick={() => setEditing(p)}><Pencil /></Button>
                <Button variant="ghost" size="sm" aria-label={`Archiver ${p.name}`} onClick={() => update.mutate({ code: p.code, patch: { is_active: false } })}>
                  <Archive /> <span className="hidden sm:inline">Archiver</span>
                </Button>
              </span>
            </li>
          ))}
          {!active.length && <li className="px-3 py-4 text-sm text-muted-foreground">Aucun opérateur actif : Mobile Money n’est plus proposé en caisse.</li>}
        </ul>
        {archived.length > 0 && (
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Archivés</p>
            <ul className="flex flex-wrap gap-2">
              {archived.map((p) => (
                <li key={p.code} className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm">
                  <span className="size-2.5 rounded-full opacity-60" style={{ backgroundColor: p.color }} />
                  {p.name}
                  <Button variant="link" size="sm" className="h-auto px-0" onClick={() => update.mutate({ code: p.code, patch: { is_active: true } })}>
                    <RotateCcw /> Réactiver
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
      <ProviderDialog settings={settings} editing={editing} onClose={() => setEditing(null)} />
    </Card>
  )
}

function ProviderDialog({ settings, editing, onClose }: { settings: Settings; editing: PaymentProviderInfo | 'new' | null; onClose: () => void }) {
  const isNew = editing === 'new'
  const [name, setName] = useState('')
  const [color, setColor] = useState(PALETTE[2])
  useEffect(() => {
    if (editing === 'new') {
      setName('')
      setColor(PALETTE.find((c) => !settings.providers.some((p) => p.color === c)) ?? PALETTE[2])
    } else if (editing) {
      setName(editing.name)
      setColor(editing.color)
    }
  }, [editing, settings.providers])

  const code = providerCode(name)
  const clash = useMemo(
    () => settings.providers.find((p) => (isNew || p.code !== (editing as PaymentProviderInfo | null)?.code) && (p.code === code || providerCode(p.name) === code)),
    [settings.providers, code, isNew, editing],
  )
  const trimmed = name.trim()
  const problem =
    trimmed.length < 2 ? 'Le nom doit compter au moins 2 caractères.'
      : trimmed.length > 50 ? 'Le nom ne doit pas dépasser 50 caractères.'
        : isNew && (!code || RESERVED_MODE_CODES.includes(code)) ? 'Ce nom est réservé : choisissez-en un autre.'
          : clash?.is_active ? `L’opérateur ${clash.name} existe déjà.`
            : clash ? `L’opérateur ${clash.name} existe déjà, archivé.`
              : null

  const add = useAction(() => api.addPaymentProvider({ name: trimmed, color }), {
    tables: ['sales_settings', 'audit_logs'], success: (p) => `${p.name} ajouté : proposé en caisse`, onSuccess: onClose,
  })
  const edit = useAction(() => api.updatePaymentProvider((editing as PaymentProviderInfo).code, { name: trimmed, color }), {
    tables: ['sales_settings', 'audit_logs'], success: (p) => `${p.name} enregistré`, onSuccess: onClose,
  })
  const reactivate = useAction(() => api.updatePaymentProvider(clash!.code, { is_active: true }), {
    tables: ['sales_settings', 'audit_logs'], success: (p) => `${p.name} réactivé`, onSuccess: onClose,
  })
  const busy = add.isPending || edit.isPending

  return (
    <Dialog open={!!editing} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="sm" title={isNew ? 'Ajouter un opérateur' : 'Modifier l’opérateur'}
        description={isNew ? 'Son code est tiré du nom et ne change plus ensuite.' : `Code ${(editing as PaymentProviderInfo | null)?.code ?? ''} (inchangé)`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (problem) return
            if (isNew) add.mutate(undefined)
            else edit.mutate(undefined)
          }}
        >
          <div className="space-y-1.5">
            <label htmlFor="pp-name" className="text-sm font-medium">Nom</label>
            <Input id="pp-name" value={name} maxLength={50} autoFocus onChange={(e) => setName(e.target.value)} placeholder="Ex. Flooz" />
            {isNew && code && !problem && <p className="text-xs text-muted-foreground">Code : {code}</p>}
          </div>
          <div className="space-y-1.5">
            <span className="text-sm font-medium">Couleur du bouton en caisse</span>
            <div className="flex flex-wrap items-center gap-2">
              {PALETTE.map((c) => (
                <button key={c} type="button" aria-label={`Couleur ${c}`} onClick={() => setColor(c)}
                  className={cn('size-7 rounded-full ring-offset-2 ring-offset-card', color === c && 'ring-2 ring-primary')} style={{ backgroundColor: c }} />
              ))}
              <input type="color" aria-label="Autre couleur" value={color} onChange={(e) => setColor(e.target.value)} className="h-7 w-10 cursor-pointer rounded border bg-transparent" />
            </div>
          </div>
          {problem && name !== '' && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
              {problem}
              {clash && !clash.is_active && (
                <Button type="button" size="sm" variant="outline" onClick={() => reactivate.mutate(undefined)} loading={reactivate.isPending}>
                  <RotateCcw /> Réactiver {clash.name}
                </Button>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Annuler</Button>
            <Button type="submit" disabled={!!problem} loading={busy}>
              {isNew ? <><Plus /> Ajouter</> : <><Save /> Enregistrer</>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/* ------------------------------------------------------------ Exceptions par boutique */

function PerStore({ settings, stores }: { settings: Settings; stores: Store[] }) {
  const providers = activeProviders(settings)
  const modes: { code: string; label: string; network: boolean }[] = [
    { code: 'cash', label: 'Espèces', network: settings.methods.cash },
    { code: 'card', label: 'Carte', network: settings.methods.card },
    ...providers.map((p) => ({ code: p.code, label: p.name, network: true })),
  ]
  // Affichage immédiat du clic ; revient à l'état du serveur si l'enregistrement est refusé
  const [pending, setPending] = useState<Record<string, string[]>>({})
  const exclusionsOf = (storeId: string) => pending[storeId] ?? settings.exclusions[storeId] ?? []
  const save = useAction(
    ({ store, modes }: { store: Store; modes: string[] }) =>
      api.saveStoreExclusions(store.id, modes).then(() => store).finally(() =>
        setPending(({ [store.id]: _done, ...rest }) => rest)),
    { tables: ['sales_settings', 'audit_logs'], success: (s) => `Modes de paiement de ${s.name} enregistrés` },
  )
  const toggle = (store: Store, code: string, offered: boolean) => {
    const current = exclusionsOf(store.id)
    const next = offered ? current.filter((m) => m !== code) : [...current, code]
    setPending((p) => ({ ...p, [store.id]: next }))
    save.mutate({ store, modes: next })
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Par boutique</CardTitle>
          <CardDescription>Décochez un mode pour le retirer d’une boutique. Une boutique garde toujours au moins un mode de paiement.</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-xl border">
          {stores.map((s) => {
            const excluded = exclusionsOf(s.id)
            const usable = allowedModes({ ...settings, exclusions: { ...settings.exclusions, [s.id]: excluded } }, s.id).length
            return (
              <li key={s.id} className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(10rem,14rem)_1fr] sm:items-center">
                <span className="text-sm font-medium">
                  {s.name}
                  {!s.is_active && <Badge variant="neutral" className="ml-2">fermée</Badge>}
                  {excluded.length > 0 && <Badge variant="warning" className="ml-2">{excluded.length} retiré{excluded.length > 1 ? 's' : ''}</Badge>}
                </span>
                <span className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                  {modes.map((m) => {
                    const offered = !excluded.includes(m.code)
                    const last = offered && m.network && usable <= 1
                    return (
                      <label key={m.code} className={cn('inline-flex items-center gap-2', (!m.network || last) && 'opacity-50')}
                        title={!m.network ? 'Désactivé pour tout le réseau' : last ? 'Dernier mode de paiement de la boutique' : undefined}>
                        <input type="checkbox" className="size-4 accent-primary" aria-label={`${m.label} — ${s.name}`}
                          checked={offered && m.network} disabled={!m.network || last || s.id in pending}
                          onChange={(e) => toggle(s, m.code, e.target.checked)} />
                        {m.label}
                      </label>
                    )
                  })}
                </span>
              </li>
            )
          })}
        </ul>
      </CardContent>
    </Card>
  )
}
