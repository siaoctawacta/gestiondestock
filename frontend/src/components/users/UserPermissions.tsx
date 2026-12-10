import { useEffect, useMemo, useState } from 'react'
import { Lock, Save } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { useAction, usePermissionMatrix } from '@/hooks/queries'
import { api } from '@/data'
import {
  effectivePermissions,
  normalizeOverrides,
  PERMISSION_CATALOG,
  ROLE_LABELS,
  ROLES,
  withRequiredViews,
  type Overrides,
  type Permission,
} from '@/lib/permissions'
import { cn } from '@/lib/utils'
import type { Profile, Role } from '@/types'

type State = 'inherit' | 'grant' | 'revoke'
const GROUPS = [...new Set(PERMISSION_CATALOG.map((p) => p.group))]

/**
 * Droits individuels d'une personne : chaque droit est hérité du rôle, ajouté ou retiré.
 * Enregistrés avec le bouton dédié, ou avec le bouton « Enregistrer » de la fiche
 * (la fiche reçoit les changements en attente via `onChange`).
 */
export function UserPermissions({
  user,
  onSaved,
  onChange,
}: {
  user: Profile
  onSaved?: (u: Profile) => void
  onChange?: (pending: Overrides | null) => void
}) {
  const q = usePermissionMatrix()
  const [overrides, setOverrides] = useState<Overrides>({ ...(user.permission_overrides ?? {}) })
  const matrix = q.data?.matrix
  const rolePerms = matrix?.[user.role] ?? []
  const normalized = useMemo(() => (matrix ? normalizeOverrides(user.role, matrix, overrides) : {}), [matrix, user.role, overrides])
  const dirty = JSON.stringify(normalized) !== JSON.stringify(normalizeOverrides(user.role, matrix ?? ({} as never), user.permission_overrides ?? {}))
  useEffect(() => {
    onChange?.(matrix && dirty ? normalized : null)
  }, [matrix, dirty, normalized, onChange])
  const save = useAction(() => api.saveUserPermissions(user.id, normalized), {
    tables: ['users', 'audit_logs'],
    success: 'Droits individuels enregistrés',
    onSuccess: (u) => {
      setOverrides({ ...(u.permission_overrides ?? {}) })
      onSaved?.(u)
    },
  })

  if (!matrix) return <div className="h-24 animate-pulse rounded-lg bg-muted" />

  const effective = effectivePermissions(user.role, matrix, normalized)
  const stateOf = (p: Permission): State => (normalized[p] === true ? 'grant' : normalized[p] === false ? 'revoke' : 'inherit')
  const setState = (p: Permission, s: State) =>
    setOverrides((o) => {
      const next = { ...o }
      if (s === 'inherit') delete next[p]
      else next[p] = s === 'grant'
      return withRequiredViews(user.role, matrix, next, p)
    })
  const addRole = (r: Role) => {
    if (!r) return
    setOverrides((o) => {
      const next = { ...o }
      matrix[r].forEach((p) => {
        if (!rolePerms.includes(p)) next[p] = true
      })
      return withRequiredViews(user.role, matrix, next)
    })
  }
  const count = Object.keys(normalized).length

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {count ? `${count} droit(s) personnalisé(s)` : `Droits du rôle ${ROLE_LABELS[user.role]}, sans personnalisation`}
        </p>
        <Select className="w-full sm:w-64" value="" onChange={(e) => addRole(e.target.value as Role)} aria-label="Ajouter les droits d’un rôle">
          <option value="">Ajouter les droits d’un rôle…</option>
          {ROLES.filter((r) => r !== 'super_admin' && r !== user.role).map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </Select>
      </div>
      <div className="max-h-[45vh] space-y-3 overflow-y-auto rounded-lg border p-3">
        {GROUPS.map((g) => (
          <div key={g}>
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{g}</p>
            {PERMISSION_CATALOG.filter((p) => p.group === g).map((p) => {
              const st = stateOf(p.key)
              const on = effective.includes(p.key)
              const fixed = p.reserved || p.always
              return (
                <div key={p.key} className="flex flex-wrap items-center justify-between gap-2 border-b py-1.5 text-sm last:border-0">
                  <span className={cn('inline-flex min-w-0 items-center gap-1.5', !on && 'text-muted-foreground')}>
                    {fixed && <Lock className="size-3 shrink-0" />}
                    {p.label}
                  </span>
                  {fixed ? (
                    <span className="text-xs text-muted-foreground">{p.always ? 'Accordé à tous' : 'Super Admin seul'}</span>
                  ) : (
                    <div className="inline-flex overflow-hidden rounded-md border text-xs" role="group" aria-label={p.label}>
                      {(
                        [
                          ['inherit', rolePerms.includes(p.key) ? 'Rôle : oui' : 'Rôle : non'],
                          ['grant', 'Ajouté'],
                          ['revoke', 'Retiré'],
                        ] as [State, string][]
                      ).map(([s, label]) => (
                        <button
                          key={s}
                          type="button"
                          aria-pressed={st === s}
                          disabled={(s === 'grant' && rolePerms.includes(p.key)) || (s === 'revoke' && !rolePerms.includes(p.key))}
                          onClick={() => setState(p.key, s)}
                          className={cn(
                            'px-2 py-1 disabled:cursor-not-allowed disabled:opacity-30',
                            st === s
                              ? s === 'grant'
                                ? 'bg-emerald-600 text-white'
                                : s === 'revoke'
                                  ? 'bg-red-600 text-white'
                                  : 'bg-muted font-medium'
                              : 'hover:bg-muted',
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </div>
      <div className="flex justify-end">
        <Button type="button" variant="outline" onClick={() => save.mutate(undefined)} disabled={!dirty} loading={save.isPending}>
          <Save /> Enregistrer les droits
        </Button>
      </div>
    </div>
  )
}
