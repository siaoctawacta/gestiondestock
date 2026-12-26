<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/** Chargé(e) de vente : libellé du rôle cashier, ventes à valider par le Responsable Boutique, droits de validation et de demande de retour. */
return new class extends Migration
{
    /** @var array<string, list<string>> droits ajoutés aux rôles existants (le Super Admin a tout) */
    private const GRANTS = [
        'sales.validate' => ['store_admin', 'store_manager'],
        'returns.request' => ['store_admin', 'store_manager', 'cashier'],
    ];

    public function up(): void
    {
        Schema::table('sales', function (Blueprint $table) {
            $table->string('review_status', 10)->nullable();
            $table->foreignUuid('reviewed_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('reviewed_at')->nullable();
            $table->string('review_note', 255)->nullable();
            $table->index(['store_id', 'review_status']);
        });
        DB::table('roles')->where('id', 'cashier')->update(['label' => 'Chargé(e) de vente']);
        foreach (self::GRANTS as $permission => $roles) {
            foreach ($roles as $role) {
                DB::table('role_permissions')->insertOrIgnore(['role_id' => $role, 'permission' => $permission]);
            }
        }
    }

    public function down(): void
    {
        DB::table('role_permissions')->whereIn('permission', array_keys(self::GRANTS))->delete();
        DB::table('user_permissions')->whereIn('permission', array_keys(self::GRANTS))->delete();
        DB::table('roles')->where('id', 'cashier')->update(['label' => 'Caissier']);
        Schema::table('sales', function (Blueprint $table) {
            $table->dropIndex(['store_id', 'review_status']);
            $table->dropConstrainedForeignId('reviewed_by');
            $table->dropColumn(['review_status', 'reviewed_at', 'review_note']);
        });
    }
};
