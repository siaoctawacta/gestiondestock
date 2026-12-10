<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

/**
 * Catégories et fournisseurs réservés au Super Admin : l'Admin Boutique et le Gestionnaire Stock perdent
 * « catalog.settings ». Les droits accordés à une personne (droits individuels) restent.
 */
return new class extends Migration
{
    private const ROLES = ['store_admin', 'stock_manager'];

    public function up(): void
    {
        DB::table('role_permissions')->whereIn('role_id', self::ROLES)->where('permission', 'catalog.settings')->delete();
    }

    public function down(): void
    {
        foreach (self::ROLES as $role) {
            DB::table('role_permissions')->insertOrIgnore(['role_id' => $role, 'permission' => 'catalog.settings']);
        }
    }
};
