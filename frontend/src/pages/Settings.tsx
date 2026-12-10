import { useState } from 'react'
import { Database, KeyRound, MessageCircle, RotateCcw, Send, ShieldCheck, TriangleAlert, UserRound, Volume2 } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { getSoundPrefs, playBeep, setSoundPrefs } from '@/lib/beep'
import { toast } from 'sonner'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { PageHeader } from '@/components/common/PageHeader'
import { Avatar } from '@/components/common/Avatar'
import { useAuth } from '@/store/auth'
import { useAction, useLookups, useWhatsAppStatus } from '@/hooks/queries'
import { api, resetDemoData } from '@/data'
import { can, PERMISSION_CATALOG, ROLE_LABELS } from '@/lib/permissions'


export default function Settings() {
  const { user, setUser } = useAuth()
  const L = useLookups()
  const [profile, setProfile] = useState({ first_name: user!.first_name, last_name: user!.last_name, phone: user!.phone ?? '' })
  const [pw, setPw] = useState({ next: '', confirm: '' })
  const saveProfile = useAction(() => api.updateOwnProfile({ ...profile, phone: profile.phone || null }), {
    success: 'Profil mis à jour',
    tables: ['users'],
    onSuccess: setUser,
  })
  const savePw = useAction(() => api.updatePassword(pw.next), { success: 'Mot de passe modifié', onSuccess: () => setPw({ next: '', confirm: '' }) })
  const u = user!
  const stores = [...new Set([u.store_id, ...u.store_ids].filter(Boolean) as string[])]

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Paramètres" description="Profil, sécurité et habilitations" />
      <Card>
        <CardContent className="flex flex-wrap items-center gap-4 p-5">
          <Avatar first={u.first_name} last={u.last_name} className="size-14 text-base" />
          <div className="flex-1">
            <p className="text-lg font-semibold">
              {u.first_name} {u.last_name}
            </p>
            <p className="text-sm text-muted-foreground">{u.email}</p>
          </div>
          <div className="text-right">
            <Badge>{ROLE_LABELS[u.role]}</Badge>
            <p className="mt-1 text-xs text-muted-foreground">
              {stores.length ? stores.map((id) => L.store.get(id)?.name).join(', ') : 'Réseau entier'}
            </p>
          </div>
        </CardContent>
      </Card>
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><UserRound className="size-4" /> Informations personnelles</CardTitle>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); saveProfile.mutate(undefined) }}>
              <Field label="Prénom"><Input value={profile.first_name} onChange={(e) => setProfile({ ...profile, first_name: e.target.value })} /></Field>
              <Field label="Nom"><Input value={profile.last_name} onChange={(e) => setProfile({ ...profile, last_name: e.target.value })} /></Field>
              <Field label="Téléphone"><Input value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} /></Field>
              <Button loading={saveProfile.isPending}>Enregistrer</Button>
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><KeyRound className="size-4" /> Mot de passe</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault()
                if (pw.next !== pw.confirm) return void toast.error('Les mots de passe ne correspondent pas')
                savePw.mutate(undefined)
              }}
            >
              <Field label="Nouveau mot de passe" hint="8 caractères minimum"><Input type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" /></Field>
              <Field label="Confirmation"><Input type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} autoComplete="new-password" /></Field>
              <Button loading={savePw.isPending} disabled={pw.next.length < 8}>Modifier</Button>
            </form>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4" /> Mes habilitations</CardTitle>
            <CardDescription>Droits de votre rôle, avec ceux que le Super Admin vous a ajoutés ou retirés</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {PERMISSION_CATALOG.map(({ key, label }) => {
            const o = u.permission_overrides?.[key]
            return (
              <div key={key} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
                <span className="min-w-0">
                  {label}
                  {o !== undefined && <span className="ml-1.5 text-xs text-muted-foreground">({o ? 'ajouté' : 'retiré'})</span>}
                </span>
                {can(u, key) ? <Badge variant="success">Autorisé</Badge> : <Badge variant="neutral">—</Badge>}
              </div>
            )
          })}
        </CardContent>
      </Card>
      <SoundCard />
      {can(u, 'users.manage') && api.mode !== 'supabase' && <WhatsAppCard phone={u.phone} />}
      {can(u, 'system.reset') && api.mode !== 'supabase' && <ResetCard />}
      {api.mode === 'demo' && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-2"><Database className="size-4" /> Données de démonstration</CardTitle>
              <CardDescription>Réinitialise toutes les données locales (ventes, stocks, déclarations).</CardDescription>
            </div>
            <Button
              variant="outline"
              onClick={() => {
                if (!confirm('Réinitialiser toutes les données de démonstration ?')) return
                resetDemoData()
                toast.success('Données réinitialisées')
              }}
            >
              <RotateCcw /> Réinitialiser
            </Button>
          </CardHeader>
        </Card>
      )}
    </div>
  )
}

/** WhatsApp : état de la configuration serveur et message de test (Super Admin). */
function WhatsAppCard({ phone }: { phone: string | null }) {
  const q = useWhatsAppStatus()
  const test = useAction(() => api.sendWhatsAppTest(), { success: (r) => `Message WhatsApp envoyé au ${r.sent_to}` })
  const enabled = q.data?.enabled
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2"><MessageCircle className="size-4" /> WhatsApp</CardTitle>
          <CardDescription>
            Bilan du soir (avec le fichier Excel) et ruptures de stock, envoyés aux personnes dont la case « Recevoir sur WhatsApp »
            est cochée dans Utilisateurs.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm">
          {q.isLoading ? (
            <span className="text-muted-foreground">Vérification…</span>
          ) : enabled ? (
            <Badge variant="success">Configuré</Badge>
          ) : (
            <span className="text-muted-foreground">
              <Badge variant="neutral">Non configuré</Badge> — voir le Guide technique, chapitre « Notifications WhatsApp ».
            </span>
          )}
          {!phone && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Ajoutez votre numéro de téléphone ci-dessus pour recevoir le message de test.</p>}
        </div>
        <Button variant="outline" onClick={() => test.mutate(undefined)} loading={test.isPending}>
          <Send /> Envoyer un message WhatsApp de test
        </Button>
      </CardContent>
    </Card>
  )
}

/** Son des opérations : bip à chaque entrée ou sortie de stock faite par quelqu'un d'autre (réglage de ce navigateur). */
function SoundCard() {
  const [prefs, setPrefs] = useState(getSoundPrefs)
  const update = (p: typeof prefs) => {
    setPrefs(p)
    setSoundPrefs(p)
  }
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2"><Volume2 className="size-4" /> Son des opérations</CardTitle>
          <CardDescription>
            Un bip à chaque entrée ou sortie de stock dans vos boutiques (vente, arrivage, ajustement, transfert, retour) faite par
            quelqu’un d’autre : deux notes qui montent pour une entrée, une note qui descend pour une sortie. Le son démarre après
            votre premier clic dans la page.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-primary" checked={prefs.enabled} onChange={(e) => update({ ...prefs, enabled: e.target.checked })} />
          Activer le son
        </label>
        <label className="flex items-center gap-2 text-sm">
          Volume
          <input
            type="range"
            min={0}
            max={1}
            step={0.1}
            value={prefs.volume}
            aria-label="Volume"
            disabled={!prefs.enabled}
            onChange={(e) => update({ ...prefs, volume: Number(e.target.value) })}
          />
        </label>
        <Button variant="outline" size="sm" disabled={!prefs.enabled} onClick={() => playBeep('in', prefs.volume)}>
          Tester : entrée
        </Button>
        <Button variant="outline" size="sm" disabled={!prefs.enabled} onClick={() => playBeep('out', prefs.volume)}>
          Tester : sortie
        </Button>
      </CardContent>
    </Card>
  )
}

const PHRASE = 'REPARTIR A ZERO'

/** Repartir à zéro (Super Admin) : efface catalogue, stock, ventes, transferts ; garde boutiques, utilisateurs, catégories… */
function ResetCard() {
  const [open, setOpen] = useState(false)
  const [f, setF] = useState({ password: '', confirm: '' })
  const qc = useQueryClient()
  const navigate = useNavigate()
  const reset = useAction(() => api.resetSystem(f.password, f.confirm), {
    success: 'Remise à zéro faite : catalogue, stock et ventes effacés',
    onSuccess: () => {
      setOpen(false)
      setF({ password: '', confirm: '' })
      void qc.invalidateQueries()
      navigate('/products')
    },
  })
  return (
    <Card className="border-destructive/40">
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2 text-destructive"><TriangleAlert className="size-4" /> Repartir à zéro</CardTitle>
          <CardDescription>
            Efface <b>tous les produits, le stock, les mouvements, les ventes, retours, transferts, déclarations de caisse et notifications</b>,
            pour démarrer proprement. Les boutiques, utilisateurs et droits, catégories, fournisseurs, clients (points remis à 0) et
            réglages de caisse sont gardés. <b>Irréversible</b> : faites d’abord une sauvegarde de la base (cPanel → phpMyAdmin → Exporter).
          </CardDescription>
        </div>
        <Button variant="outline" className="text-destructive" onClick={() => setOpen(true)}>
          <TriangleAlert /> Repartir à zéro
        </Button>
      </CardHeader>
      {open && (
        <Dialog open onOpenChange={(v) => !v && setOpen(false)}>
          <DialogContent title="Repartir à zéro" description="Tout le catalogue, le stock et les ventes seront effacés définitivement.">
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                reset.mutate(undefined)
              }}
            >
              <Field label="Votre mot de passe *">
                <Input type="password" autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required />
              </Field>
              <Field label={`Tapez ${PHRASE} pour confirmer *`}>
                <Input value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} placeholder={PHRASE} required />
              </Field>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Annuler
                </Button>
                <Button type="submit" variant="destructive" loading={reset.isPending} disabled={!f.password || f.confirm.trim() !== PHRASE}>
                  Tout effacer
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  )
}

