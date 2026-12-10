<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

/**
 * Catalogue réservé au Super Admin : l'Admin Boutique et le Gestionnaire Stock perdent « Catalogue : créer et modifier ».
 * Les droits accordés à une personne (droits individuels) restent. « products.delete » est Super Admin seul (aucune ligne).
 */
return new class extends Migration
{
    private const ROLES = ['store_admin', 'stock_manager'];

    public function up(): void
    {
        DB::table('role_permissions')->whereIn('role_id', self::ROLES)->where('permission', 'products.edit')->delete();
    }

    public function down(): void
    {
        foreach (self::ROLES as $role) {
            DB::table('role_permissions')->insertOrIgnore(['role_id' => $role, 'permission' => 'products.edit']);
        }
        DB::table('role_permissions')->where('permission', 'products.delete')->delete();
        DB::table('user_permissions')->where('permission', 'products.delete')->delete();
    }
};
