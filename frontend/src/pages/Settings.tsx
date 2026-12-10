import { useState } from 'react'
import { Database, KeyRound, MessageCircle, RotateCcw, Send, ShieldCheck, UserRound } from 'lucide-react'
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
      {can(u, 'users.manage') && api.mode !== 'supabase' && <WhatsAppCard phone={u.phone} />}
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
