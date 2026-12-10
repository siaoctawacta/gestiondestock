<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Clients et fidélité : fichier clients (identifié par le téléphone normalisé), historique des points,
 * client et points sur la vente, référence Mobile Money sur le paiement, réglages de la caisse associés.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('customers', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('phone', 20)->unique();
            $table->string('name', 100)->nullable();
            $table->boolean('contact_consent')->default(false);
            $table->timestamp('consent_at')->nullable();
            $table->unsignedInteger('points')->default(0);
            $table->foreignUuid('created_store_id')->nullable()->constrained('stores')->nullOnDelete();
            $table->foreignUuid('created_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamps();
            $table->timestamp('erased_at')->nullable();
            $table->index('name');
        });

        Schema::create('customer_points', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('customer_id')->constrained('customers')->cascadeOnDelete();
            $table->foreignUuid('sale_id')->nullable()->constrained('sales')->nullOnDelete();
            $table->integer('delta');
            $table->unsignedInteger('balance_after');
            $table->string('reason', 10);
            $table->string('note', 255)->nullable();
            $table->foreignUuid('user_id')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('created_at')->useCurrent();
            $table->index(['customer_id', 'created_at']);
        });

        Schema::table('sales', function (Blueprint $table) {
            $table->foreignUuid('customer_id')->nullable()->after('supervisor_id')->constrained('customers')->nullOnDelete();
            $table->unsignedInteger('points_used')->default(0);
            $table->decimal('points_discount', 12, 2)->default(0);
            $table->unsignedInteger('points_earned')->default(0);
        });

        Schema::table('payments', function (Blueprint $table) {
            $table->string('reference', 40)->nullable();
            $table->index(['provider', 'reference']);
        });

        $now = now();
        $settings = [
            'fields.customer_phone' => 'optional',
            'fields.customer_name' => 'optional',
            'fields.mobile_money_reference' => 'optional',
            'loyalty.enabled' => false,
            'loyalty.xof_per_point' => 1000,
            'loyalty.point_value' => 10,
            'loyalty.min_redeem' => 100,
            'loyalty.supervisor_points' => 500,
        ];
        foreach ($settings as $key => $value) {
            DB::table('settings')->insertOrIgnore(['key' => $key, 'value' => json_encode($value), 'updated_at' => $now]);
        }

        $rights = [
            'customers.view' => ['store_admin', 'store_manager', 'pole_chief'],
            'customers.edit' => ['store_admin'],
        ];
        foreach ($rights as $permission => $roles) {
            foreach ($roles as $role) {
                DB::table('role_permissions')->insertOrIgnore(['role_id' => $role, 'permission' => $permission]);
            }
        }
    }

    public function down(): void
    {
        DB::table('role_permissions')->whereIn('permission', ['customers.view', 'customers.edit'])->delete();
        DB::table('user_permissions')->whereIn('permission', ['customers.view', 'customers.edit'])->delete();
        DB::table('settings')->where('key', 'like', 'fields.%')->orWhere('key', 'like', 'loyalty.%')->delete();
        Schema::table('payments', function (Blueprint $table) {
            $table->dropIndex(['provider', 'reference']);
            $table->dropColumn('reference');
        });
        Schema::table('sales', function (Blueprint $table) {
            $table->dropConstrainedForeignId('customer_id');
            $table->dropColumn(['points_used', 'points_discount', 'points_earned']);
        });
        Schema::dropIfExists('customer_points');
        Schema::dropIfExists('customers');
    }
};
