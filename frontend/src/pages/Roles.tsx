import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Lock, RotateCcw, Save } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { PageHeader } from '@/components/common/PageHeader'
import { useAction, usePermissionMatrix } from '@/hooks/queries'
import { api } from '@/data'
import { mergeDraft, PERMISSION_CATALOG, REQUIRED_VIEW, ROLE_LABELS, ROLES, type Permission, type PermissionInfo, type RoleMatrix } from '@/lib/permissions'
import { cn } from '@/lib/utils'
import type { Role } from '@/types'

const EDITABLE = ROLES.filter((r) => r !== 'super_admin')
const GROUPS = [...new Set(PERMISSION_CATALOG.map((p) => p.group))]
const same = (a: Permission[], b: Permission[]) => a.length === b.length && a.every((p) => b.includes(p))

/** Rôles et droits : le Super Admin coche ce que chaque rôle peut faire. */
export default function Roles() {
  const q = usePermissionMatrix()
  const [draft, setDraft] = useState<RoleMatrix | null>(null)
  const [mobileRole, setMobileRole] = useState<Role>('cashier')
  // Une mise à jour serveur (ex. « Défaut » sur un rôle) ne doit pas effacer les cases modifiées des autres rôles.
  const prevServer = useRef<RoleMatrix | null>(null)
  useEffect(() => {
    if (!q.data) return
    const next = q.data.matrix
    setDraft((d) => (d && prevServer.current ? mergeDraft(d, prevServer.current, next) : next))
    prevServer.current = next
  }, [q.data])

  const changed = useMemo(
    () => (draft && q.data ? EDITABLE.filter((r) => !same(draft[r], q.data.matrix[r])) : []),
    [draft, q.data],
  )
  const save = useAction(
    async () => {
      for (const r of changed) await api.saveRolePermissions(r, draft![r])
      return changed.length
    },
    { tables: ['users', 'audit_logs'], success: (n) => `Droits enregistrés (${n} rôle${n > 1 ? 's' : ''})` },
  )
  const reset = useAction((r: Role) => api.resetRolePermissions(r).then(() => r), {
    tables: ['users', 'audit_logs'],
    success: 'Valeurs par défaut rétablies',
    onSuccess: (r) => setDraft((d) => (d && q.data ? { ...d, [r]: q.data.defaults[r] } : d)),
  })

  // Cocher une action coche aussi sa consultation ; décocher une consultation décoche ses actions.
  const toggle = (r: Role, p: PermissionInfo) =>
    setDraft((d) => {
      if (!d) return d
      const on = d[r].includes(p.key)
      const dependents = (Object.keys(REQUIRED_VIEW) as Permission[]).filter((a) => REQUIRED_VIEW[a] === p.key)
      const view = REQUIRED_VIEW[p.key]
      const next = on
        ? d[r].filter((x) => x !== p.key && !dependents.includes(x))
        : [...new Set([...d[r], p.key, ...(view ? [view] : [])])]
      return { ...d, [r]: next }
    })
  const locked = (r: Role, p: PermissionInfo) => r === 'super_admin' || p.reserved
  const checked = (r: Role, p: PermissionInfo) => r === 'super_admin' || (!p.reserved && !!draft?.[r].includes(p.key))
  const isDefault = (r: Role) => !!q.data && !!draft && same(draft[r], q.data.defaults[r])

  const Box = ({ r, p }: { r: Role; p: PermissionInfo }) => (
    <input
      type="checkbox"
      aria-label={`${p.label} — ${ROLE_LABELS[r]}`}
      className="size-4 accent-[hsl(var(--primary))] disabled:opacity-50"
      checked={checked(r, p)}
      disabled={locked(r, p)}
      onChange={() => toggle(r, p)}
    />
  )

  return (
    <div>
      <PageHeader
        title="Rôles et droits"
        description="Ce que chaque rôle peut faire. Pour une personne précise, ouvrez sa fiche dans Utilisateurs."
        actions={
          <Button onClick={() => save.mutate(undefined)} disabled={!changed.length} loading={save.isPending}>
            <Save /> Enregistrer{changed.length ? ` (${changed.length})` : ''}
          </Button>
        }
      />
      <Card className="mb-4">
        <CardContent className="flex items-start gap-2 p-4 text-sm text-muted-foreground">
          <Lock className="mt-0.5 size-4 shrink-0" />
          <p>
            Le Super Admin a toujours tous les droits. Seul « Rôles et droits » lui est réservé (cadenas). Tous les autres droits se
            donnent ou se retirent, par rôle ou par personne. Qui reçoit « Utilisateurs : créer, modifier, supprimer » modifie les
            comptes de son périmètre sans en créer ni changer les rôles. Chaque modification est inscrite au journal d’audit et
            s’applique immédiatement.
          </p>
        </CardContent>
      </Card>

      {!draft ? (
        <Card className="h-64 animate-pulse" />
      ) : (
        <>
          {/* Ordinateur et tablette : tableau complet */}
          <Card className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-xs">
                  <th className="px-4 py-3 text-left font-medium">Droit</th>
                  {ROLES.map((r) => (
                    <th key={r} className="px-2 py-3 text-center font-medium">
                      <div>{ROLE_LABELS[r]}</div>
                      {r !== 'super_admin' && !isDefault(r) && (
                        <button
                          type="button"
                          className="mt-1 inline-flex items-center gap-1 text-[11px] font-normal text-primary hover:underline"
                          onClick={() => reset.mutate(r)}
                          title="Rétablir les valeurs par défaut de ce rôle"
                        >
                          <RotateCcw className="size-3" /> Défaut
                        </button>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {GROUPS.map((g) => (
                  <Fragment key={g}>
                    <tr className="border-b bg-muted/20">
                      <td colSpan={ROLES.length + 1} className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {g}
                      </td>
                    </tr>
                    {PERMISSION_CATALOG.filter((p) => p.group === g).map((p) => (
                      <tr key={p.key} className="border-b last:border-0 hover:bg-muted/30">
                        <td className="px-4 py-2.5">
                          <span className="inline-flex items-center gap-1.5">
                            {p.label}
                            {p.reserved && <Lock className="size-3 text-muted-foreground" />}
                          </span>
                        </td>
                        {ROLES.map((r) => (
                          <td key={r} className={cn('px-2 py-2.5 text-center', draft[r] && q.data && r !== 'super_admin' && draft[r].includes(p.key) !== q.data.matrix[r].includes(p.key) && 'bg-amber-50 dark:bg-amber-500/10')}>
                            <Box r={r} p={p} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </Card>

          {/* Téléphone : un rôle à la fois */}
          <Card className="md:hidden">
            <CardHeader className="flex-col items-stretch gap-3">
              <div>
                <CardTitle>Droits du rôle</CardTitle>
                <CardDescription>Choisissez un rôle, cochez puis enregistrez.</CardDescription>
              </div>
              <Select value={mobileRole} onChange={(e) => setMobileRole(e.target.value as Role)}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </Select>
              {mobileRole !== 'super_admin' && !isDefault(mobileRole) && (
                <Button variant="outline" size="sm" onClick={() => reset.mutate(mobileRole)}>
                  <RotateCcw /> Rétablir les valeurs par défaut
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-4">
              {GROUPS.map((g) => (
                <div key={g}>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g}</p>
                  {PERMISSION_CATALOG.filter((p) => p.group === g).map((p) => (
                    <label key={p.key} className="flex items-center justify-between gap-3 border-b py-2 text-sm last:border-0">
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        {p.label}
                        {p.reserved && <Lock className="size-3 shrink-0 text-muted-foreground" />}
                      </span>
                      <Box r={mobileRole} p={p} />
                    </label>
                  ))}
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
