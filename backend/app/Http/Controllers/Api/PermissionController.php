<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\User;
use App\Services\BusinessException;
use App\Support\Audit;
use App\Support\Permissions;
use App\Support\Present;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/** Rôles et droits : tableau par rôle et droits individuels, réservés au Super Admin. */
class PermissionController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        Permissions::require($request->user(), 'roles.manage');

        return response()->json([
            'catalog' => array_map(fn (string $key) => [
                'key' => $key,
                'label' => Permissions::LABELS[$key][0],
                'group' => Permissions::LABELS[$key][1],
                'reserved' => in_array($key, Permissions::RESERVED, true),
                'always' => in_array($key, Permissions::ALWAYS, true),
            ], array_keys(Permissions::DEFAULTS)),
            'matrix' => Permissions::roleMatrix(),
            'defaults' => Permissions::defaultMatrix(),
        ]);
    }

    public function updateRole(Request $request, string $role): JsonResponse
    {
        Permissions::require($request->user(), 'roles.manage');
        $perms = $request->validate(['permissions' => 'present|array', 'permissions.*' => 'string'])['permissions'];
        $this->saveRole($role, array_values(array_unique($perms)));

        return response()->json(['permissions' => Permissions::roleMatrix()[$role]]);
    }

    public function resetRole(Request $request, string $role): JsonResponse
    {
        Permissions::require($request->user(), 'roles.manage');
        $this->assertEditableRole($role);
        $this->saveRole($role, Permissions::defaultMatrix()[$role], ' (valeurs par défaut)');

        return response()->json(['permissions' => Permissions::roleMatrix()[$role]]);
    }

    public function updateUser(Request $request, string $id): JsonResponse
    {
        Permissions::require($request->user(), 'roles.manage');
        $data = $request->validate(['overrides' => 'present|array', 'overrides.*' => 'boolean']);
        $user = User::whereKey($id)->whereNull('deleted_at')->firstOrFail();
        if ($user->role_id === 'super_admin') {
            throw new BusinessException('Le Super Admin a toujours tous les droits : ils ne se modifient pas.');
        }
        $overrides = array_map(fn ($g) => (bool) $g, $data['overrides']);
        foreach ($overrides as $perm => $granted) {
            $this->assertKnown($perm);
            if (in_array($perm, Permissions::RESERVED, true) && $granted) {
                throw new BusinessException('« '.Permissions::LABELS[$perm][0].' » est réservé au Super Admin.');
            }
            if (in_array($perm, Permissions::ALWAYS, true) && ! $granted) {
                throw new BusinessException('« '.Permissions::LABELS[$perm][0].' » est accordé à tous et ne peut pas être retiré.');
            }
        }

        DB::transaction(function () use ($user, $overrides) {
            $before = Permissions::overrides($user);
            self::storeOverrides($user, Permissions::normalize($user->role_id, $overrides));
            $after = Permissions::overrides($user);
            if ($before != $after) {
                Audit::log('UPDATE', 'user_permissions', $user->id,
                    "Droits de {$user->first_name} {$user->last_name} : ".self::describe($before, $after));
            }
        });

        return response()->json(Present::user($user->fresh('extraStores')));
    }

    /** Remplace les droits individuels d'une personne (déjà normalisés). */
    public static function storeOverrides(User $user, array $overrides): void
    {
        DB::table('user_permissions')->where('user_id', $user->id)->delete();
        foreach ($overrides as $perm => $granted) {
            DB::table('user_permissions')->insert(['user_id' => $user->id, 'permission' => $perm, 'granted' => $granted]);
        }
        Permissions::flush();
    }

    /** « + Stock : consulter, − Remises » à partir de deux états d'overrides. */
    public static function describe(array $before, array $after): string
    {
        $parts = [];
        foreach (array_keys(Permissions::DEFAULTS) as $perm) {
            $b = $before[$perm] ?? null;
            $a = $after[$perm] ?? null;
            if ($a === $b) {
                continue;
            }
            $label = Permissions::LABELS[$perm][0];
            $parts[] = match ($a) {
                true => "+ {$label}",
                false => "− {$label}",
                null => "{$label} : comme le rôle",
            };
        }

        return $parts ? implode(', ', $parts) : 'aucun changement';
    }

    private function saveRole(string $role, array $perms, string $suffix = ''): void
    {
        $this->assertEditableRole($role);
        foreach ($perms as $perm) {
            $this->assertKnown($perm);
            if (in_array($perm, Permissions::RESERVED, true)) {
                throw new BusinessException('« '.Permissions::LABELS[$perm][0].' » est réservé au Super Admin.');
            }
        }
        foreach (Permissions::ALWAYS as $perm) {
            if (! in_array($perm, $perms, true)) {
                throw new BusinessException('« '.Permissions::LABELS[$perm][0].' » est accordé à tous et ne peut pas être retiré.');
            }
        }

        DB::transaction(function () use ($role, $perms, $suffix) {
            $before = Permissions::roleMatrix()[$role];
            DB::table('role_permissions')->where('role_id', $role)->delete();
            DB::table('role_permissions')->insert(array_map(fn ($p) => ['role_id' => $role, 'permission' => $p], $perms));
            Permissions::flush();

            // Les droits individuels des personnes de ce rôle ne gardent que leurs différences.
            User::where('role_id', $role)->get()->each(function (User $u) use ($role) {
                $current = Permissions::overrides($u);
                if ($current) {
                    self::storeOverrides($u, Permissions::normalize($role, $current));
                }
            });

            $added = array_diff($perms, $before);
            $removed = array_diff($before, $perms);
            $label = DB::table('roles')->where('id', $role)->value('label') ?? $role;
            $changes = array_merge(
                array_map(fn ($p) => '+ '.Permissions::LABELS[$p][0], array_values($added)),
                array_map(fn ($p) => '− '.Permissions::LABELS[$p][0], array_values($removed)),
            );
            Audit::log('UPDATE', 'role_permissions', $role,
                "Droits du rôle {$label}{$suffix} : ".($changes ? implode(', ', $changes) : 'aucun changement'));
        });
    }

    private function assertEditableRole(string $role): void
    {
        if (! in_array($role, Permissions::ROLES, true)) {
            throw new BusinessException('Rôle inconnu.');
        }
        if ($role === 'super_admin') {
            throw new BusinessException('Le Super Admin a toujours tous les droits : ils ne se modifient pas.');
        }
    }

    private function assertKnown(string $perm): void
    {
        if (! isset(Permissions::DEFAULTS[$perm])) {
            throw new BusinessException("Droit inconnu : {$perm}.");
        }
    }
}
