<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Retours de produits : fiche de retour liée au ticket d'origine, lignes rendues (remises en vente ou non),
 * mouvement de stock « return », motifs de points de retour, date d'envoi du rapport de caisse.
 */
return new class extends Migration
{
    private const TYPES = ['entry', 'sale', 'adjustment', 'transfer_out', 'transfer_in'];

    public function up(): void
    {
        Schema::create('sale_returns', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('reference', 30)->unique();
            $table->foreignUuid('sale_id')->constrained('sales');
            $table->foreignUuid('store_id')->constrained('stores');
            $table->foreignUuid('user_id')->nullable()->constrained('users')->nullOnDelete();
            $table->string('reason', 20);
            $table->string('reason_note', 255)->nullable();
            $table->decimal('refund_amount', 12, 2)->default(0);
            $table->unsignedInteger('points_credited')->default(0);
            $table->unsignedInteger('points_debited')->default(0);
            $table->unsignedInteger('points_not_debited')->default(0);
            $table->timestamp('created_at')->useCurrent();
            $table->index(['store_id', 'created_at']);
        });

        Schema::create('sale_return_items', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('sale_return_id')->constrained('sale_returns')->cascadeOnDelete();
            $table->foreignUuid('product_id')->constrained('products');
            $table->string('product_name');
            $table->unsignedInteger('quantity');
            $table->decimal('unit_price', 12, 2);
            $table->decimal('purchase_price', 12, 2)->default(0);
            $table->decimal('vat_rate', 5, 2)->default(0);
            $table->boolean('restock');
            $table->decimal('refund_share', 12, 2)->default(0);
        });

        if (DB::getDriverName() === 'mysql') {
            DB::statement("ALTER TABLE stock_movements MODIFY type ENUM('".implode("','", [...self::TYPES, 'return'])."') NOT NULL");
        }

        Schema::table('customer_points', function (Blueprint $table) {
            $table->string('reason', 15)->change();
        });

        Schema::table('daily_reports', function (Blueprint $table) {
            $table->timestamp('submitted_at')->nullable();
        });

        foreach (['store_admin', 'store_manager'] as $role) {
            DB::table('role_permissions')->insertOrIgnore(['role_id' => $role, 'permission' => 'returns.create']);
        }
    }

    public function down(): void
    {
        DB::table('role_permissions')->where('permission', 'returns.create')->delete();
        DB::table('user_permissions')->where('permission', 'returns.create')->delete();
        Schema::table('daily_reports', function (Blueprint $table) {
            $table->dropColumn('submitted_at');
        });
        DB::table('customer_points')->whereIn('reason', ['return_credit', 'return_debit'])->delete();
        Schema::table('customer_points', function (Blueprint $table) {
            $table->string('reason', 10)->change();
        });
        DB::table('stock_movements')->where('type', 'return')->delete();
        if (DB::getDriverName() === 'mysql') {
            DB::statement("ALTER TABLE stock_movements MODIFY type ENUM('".implode("','", self::TYPES)."') NOT NULL");
        }
        Schema::dropIfExists('sale_return_items');
        Schema::dropIfExists('sale_returns');
    }
};
