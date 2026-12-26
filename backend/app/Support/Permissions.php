<?php

namespace App\Support;

use App\Models\User;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Support\Facades\DB;

/**
 * Droits des utilisateurs.
 *
 * DEFAULTS est la matrice par défaut (copie exacte de frontend/src/lib/permissions.ts) ;
 * le Super Admin la modifie par rôle (table role_permissions) et par personne
 * (table user_permissions : droit ajouté ou retiré).
 */
final class Permissions
{
    public const ROLES = ['super_admin', 'store_admin', 'store_manager', 'pole_chief', 'cashier', 'stock_manager'];

    /** Tolérance d'écart de caisse (en %) avant alerte. */
    public const CASH_VARIANCE_TOLERANCE = 2;

    public const DEFAULTS = [
        'dashboard' => self::ROLES,
        'pos' => ['super_admin', 'store_admin', 'store_manager', 'cashier'],
        'sales.view' => ['super_admin', 'store_admin', 'store_manager', 'pole_chief', 'cashier'],
        'products.view' => self::ROLES,
        'products.edit' => ['super_admin'],
        'products.delete' => ['super_admin'],
        'catalog.settings' => ['super_admin'],
        'inventory.view' => ['super_admin', 'store_admin', 'store_manager', 'pole_chief', 'stock_manager'],
        'inventory.move' => ['super_admin', 'store_admin', 'store_manager', 'stock_manager'],
        'inventory.adjust' => ['super_admin', 'store_admin', 'store_manager', 'stock_manager'],
        'stock.correct' => ['super_admin'],
        'transfers.view' => ['super_admin', 'store_admin', 'store_manager', 'stock_manager'],
        'transfers.create' => ['super_admin', 'store_admin', 'stock_manager'],
        'transfers.receive' => ['super_admin', 'store_admin', 'store_manager', 'stock_manager'],
        'distributors.view' => ['super_admin', 'stock_manager'],
        'distributors.manage' => ['super_admin', 'stock_manager'],
        'reports.daily.view' => ['super_admin', 'store_admin', 'store_manager', 'pole_chief'],
        'reports.daily.edit' => ['pole_chief', 'super_admin'],
        'reports.daily.validate' => ['super_admin', 'store_admin'],
        'analytics' => ['super_admin', 'store_admin', 'store_manager', 'pole_chief'],
        'stores.view' => ['super_admin', 'store_admin', 'pole_chief'],
        'stores.edit' => ['super_admin'],
        'users.view' => ['super_admin', 'store_admin', 'store_manager', 'pole_chief'],
        'users.manage' => ['super_admin'],
        'audit' => ['super_admin'],
        'discount.approve' => ['super_admin', 'store_admin', 'store_manager'],
        'customers.view' => ['super_admin', 'store_admin', 'store_manager', 'pole_chief'],
        'customers.edit' => ['super_admin', 'store_admin'],
        'customers.contact' => ['super_admin', 'store_admin', 'store_manager'],
        'sales.validate' => ['super_admin', 'store_admin', 'store_manager'],
        'returns.request' => ['super_admin', 'store_admin', 'store_manager', 'cashier'],
        'returns.create' => ['super_admin', 'store_admin', 'store_manager'],
        'roles.manage' => ['super_admin'],
        'system.reset' => ['super_admin'],
        'settings.manage' => ['super_admin'],
    ];

    /** Libellé et groupe de chaque droit (mêmes textes que l'application). */
    public const LABELS = [
        'dashboard' => ['Tableau de bord', 'Pilotage'],
        'analytics' => ['Rapports, bilan du jour et exports', 'Pilotage'],
        'pos' => ['Caisse : encaisser', 'Ventes'],
        'sales.view' => ['Historique des ventes', 'Ventes'],
        'discount.approve' => ['Autoriser les remises au-delà du seuil', 'Ventes'],
        'customers.view' => ['Clients : consulter', 'Ventes'],
        'customers.edit' => ['Clients : modifier', 'Ventes'],
        'customers.contact' => ['Clients : appeler', 'Ventes'],
        'sales.validate' => ['Ventes : valider et signaler', 'Ventes'],
        'returns.request' => ['Retours : préparer une demande', 'Ventes'],
        'returns.create' => ['Retours : valider et rembourser', 'Ventes'],
        'products.view' => ['Catalogue : consulter', 'Catalogue'],
        'products.edit' => ['Catalogue : créer et modifier', 'Catalogue'],
        'products.delete' => ['Catalogue : supprimer ou retirer un produit', 'Catalogue'],
        'catalog.settings' => ['Catégories, fournisseurs et distributeurs : créer, modifier, supprimer', 'Catalogue'],
        'inventory.view' => ['Stock : consulter (et mouvements)', 'Stock'],
        'inventory.move' => ['Stock : entrées de marchandise', 'Stock'],
        'inventory.adjust' => ['Stock : ajustements (casse, perte…) et seuils', 'Stock'],
        'stock.correct' => ['Stock : corriger les entrées et transferts', 'Stock'],
        'transfers.view' => ['Transferts : consulter', 'Transferts'],
        'transfers.create' => ['Transferts : expédier et annuler', 'Transferts'],
        'transfers.receive' => ['Transferts : réceptionner', 'Transferts'],
        'distributors.view' => ['Distributeurs : consulter', 'Distributeurs'],
        'distributors.manage' => ['Distributeurs : confier, retours et versements', 'Distributeurs'],
        'reports.daily.view' => ['Déclarations : consulter', 'Déclarations'],
        'reports.daily.edit' => ['Déclarations : saisir et envoyer', 'Déclarations'],
        'reports.daily.validate' => ['Déclarations : valider ou rejeter', 'Déclarations'],
        'stores.view' => ['Boutiques : consulter', 'Administration'],
        'stores.edit' => ['Boutiques : créer et modifier', 'Administration'],
        'users.view' => ['Utilisateurs : consulter', 'Administration'],
        'users.manage' => ['Utilisateurs : créer, modifier, supprimer', 'Administration'],
        'audit' => ['Journal d’audit', 'Administration'],
        'roles.manage' => ['Rôles et droits', 'Administration'],
        'system.reset' => ['Système : repartir à zéro', 'Administration'],
        'settings.manage' => ['Paramètres de la caisse', 'Administration'],
    ];

    /** Droit réservé au Super Admin (Rôles et droits) : jamais accordé à un autre rôle ni à une personne. */
    public const RESERVED = ['roles.manage', 'system.reset'];

    /** Droits accordés à tous les rôles, non décochables : aucun, le Super Admin peut tout retirer. */
    public const ALWAYS = [];

    public static function can(?User $user, string $permission): bool
    {
        return $user !== null && in_array($permission, self::effective($user), true);
    }

    /** @return list<string> droits effectifs de l'utilisateur */
    public static function effective(User $user): array
    {
        if ($user->role_id === 'super_admin') {
            return array_keys(self::DEFAULTS);
        }
        $memo = app()->bound('mm.permissions.users') ? app('mm.permissions.users') : [];
        if (isset($memo[$user->id])) {
            return $memo[$user->id];
        }
        $set = array_fill_keys(self::roleMatrix()[$user->role_id] ?? [], true);
        foreach (self::overrides($user) as $permission => $granted) {
            if ($granted) {
                $set[$permission] = true;
            } else {
                unset($set[$permission]);
            }
        }
        foreach (self::RESERVED as $permission) {
            unset($set[$permission]);
        }
        foreach (self::ALWAYS as $permission) {
            $set[$permission] = true;
        }
        $perms = array_values(array_filter(array_keys(self::DEFAULTS), fn ($p) => isset($set[$p])));
        $memo[$user->id] = $perms;
        app()->instance('mm.permissions.users', $memo);

        return $perms;
    }

    /** @return array<string, list<string>> droits de chaque rôle (Super Admin : tous) */
    public static function roleMatrix(): array
    {
        if (app()->bound('mm.permissions.roles')) {
            return app('mm.permissions.roles');
        }
        $matrix = array_fill_keys(self::ROLES, []);
        $matrix['super_admin'] = array_keys(self::DEFAULTS);
        foreach (DB::table('role_permissions')->get() as $row) {
            if ($row->role_id !== 'super_admin' && isset(self::DEFAULTS[$row->permission])) {
                $matrix[$row->role_id][] = $row->permission;
            }
        }
        foreach ($matrix as $role => $perms) {
            $matrix[$role] = array_values(array_filter(array_keys(self::DEFAULTS), fn ($p) => in_array($p, $perms, true)));
        }
        app()->instance('mm.permissions.roles', $matrix);

        return $matrix;
    }

    /** @return array<string, list<string>> matrice par défaut par rôle */
    public static function defaultMatrix(): array
    {
        $matrix = [];
        foreach (self::ROLES as $role) {
            $matrix[$role] = array_keys(array_filter(self::DEFAULTS, fn ($roles) => in_array($role, $roles, true)));
        }

        return $matrix;
    }

    /** @return array<string, bool> droits ajoutés (true) ou retirés (false) à la personne */
    public static function overrides(User $user): array
    {
        return DB::table('user_permissions')->where('user_id', $user->id)->pluck('granted', 'permission')
            ->map(fn ($g) => (bool) $g)->all();
    }

    /**
     * Ne garde que les différences avec le rôle : ajout d'un droit que le rôle n'a pas,
     * retrait d'un droit qu'il a. Les droits réservés ou toujours accordés sont ignorés.
     *
     * @param  array<string, bool>  $overrides
     * @return array<string, bool>
     */
    public static function normalize(string $role, array $overrides): array
    {
        if ($role === 'super_admin') {
            return [];
        }
        $rolePerms = self::roleMatrix()[$role] ?? [];
        $out = [];
        foreach ($overrides as $perm => $granted) {
            if (! isset(self::DEFAULTS[$perm]) || in_array($perm, self::RESERVED, true) || in_array($perm, self::ALWAYS, true)) {
                continue;
            }
            if ($granted !== in_array($perm, $rolePerms, true)) {
                $out[$perm] = $granted;
            }
        }

        return $out;
    }

    /** À appeler après toute modification des droits. */
    public static function flush(): void
    {
        app()->forgetInstance('mm.permissions.users');
        app()->forgetInstance('mm.permissions.roles');
    }

    /** @throws AuthorizationException */
    public static function require(User $user, string $permission): void
    {
        if (! self::can($user, $permission)) {
            throw new AuthorizationException('Action non autorisée pour votre rôle.');
        }
    }

    /**
     * Boutiques accessibles. null = tout le réseau (Super Admin, Gestionnaire Stock).
     *
     * @return array<string>|null
     */
    public static function storeScope(User $user): ?array
    {
        if (in_array($user->role_id, ['super_admin', 'stock_manager'], true)) {
            return null;
        }
        $ids = $user->extraStores()->whereNull('stores.deleted_at')->pluck('stores.id')->all();
        if ($user->store_id) {
            $ids[] = $user->store_id;
        }

        return array_values(array_unique($ids));
    }

    public static function inScope(User $user, ?string $storeId): bool
    {
        $scope = self::storeScope($user);

        return $scope === null || ($storeId !== null && in_array($storeId, $scope, true));
    }

    /** @throws AuthorizationException */
    public static function requireStore(User $user, ?string $storeId): void
    {
        if (! self::inScope($user, $storeId)) {
            throw new AuthorizationException('Cette boutique est hors de votre périmètre.');
        }
    }
}
