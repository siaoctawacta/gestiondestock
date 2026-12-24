<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Distributeurs en dépôt-vente : fiche (remise), marchandise en main par magasin et produit (prix net moyen),
 * journal des opérations (confié, retour, versement) et deux types de mouvement du magasin.
 */
return new class extends Migration
{
    private const TYPES = ['entry', 'sale', 'adjustment', 'transfer_out', 'transfer_in', 'return', 'correction'];

    private const PERMISSIONS = ['distributors.view', 'distributors.manage'];

    public function up(): void
    {
        Schema::create('distributors', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('name');
            $table->string('contact_name')->default('');
            $table->string('phone', 50)->default('');
            $table->string('address')->default('');
            $table->decimal('discount_rate', 5, 2)->default(0);
            $table->boolean('is_active')->default(true);
            $table->timestamps();
        });

        Schema::create('distributor_stock', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('distributor_id')->constrained('distributors')->cascadeOnDelete();
            $table->foreignUuid('warehouse_id')->constrained('stores');
            $table->foreignUuid('product_id')->constrained('products');
            $table->integer('quantity')->default(0);
            $table->decimal('unit_net_price', 12, 2)->default(0);
            $table->timestamp('updated_at')->nullable();
            $table->unique(['distributor_id', 'warehouse_id', 'product_id']);
        });

        Schema::create('distributor_operations', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('reference', 20)->unique();
            $table->foreignUuid('distributor_id')->constrained('distributors')->cascadeOnDelete();
            $table->foreignUuid('warehouse_id')->constrained('stores');
            $table->string('type', 12);
            $table->decimal('amount_due', 14, 2)->default(0);
            $table->decimal('amount_paid', 14, 2)->default(0);
            $table->string('payment_method', 20)->nullable();
            $table->string('payment_provider', 30)->nullable();
            $table->text('notes')->nullable();
            $table->foreignUuid('created_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('created_at')->useCurrent();
            $table->timestamp('cancelled_at')->nullable();
            $table->foreignUuid('cancelled_by')->nullable()->constrained('users')->nullOnDelete();
            $table->index(['distributor_id', 'created_at']);
        });

        Schema::create('distributor_operation_items', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('operation_id')->constrained('distributor_operations')->cascadeOnDelete();
            $table->foreignUuid('product_id')->constrained('products');
            $table->integer('quantity');
            $table->decimal('unit_price', 12, 2);
            $table->decimal('discount_rate', 5, 2);
            $table->decimal('unit_net_price', 12, 2);
        });

        Schema::table('stock_movements', function (Blueprint $table) {
            $table->enum('type', [...self::TYPES, 'consign_out', 'consign_return'])->change();
        });

        foreach (self::PERMISSIONS as $permission) {
            DB::table('role_permissions')->insertOrIgnore(['role_id' => 'stock_manager', 'permission' => $permission]);
        }
    }

    public function down(): void
    {
        DB::table('role_permissions')->whereIn('permission', self::PERMISSIONS)->delete();
        DB::table('user_permissions')->whereIn('permission', self::PERMISSIONS)->delete();
        DB::table('stock_movements')->whereIn('type', ['consign_out', 'consign_return'])->delete();
        Schema::table('stock_movements', function (Blueprint $table) {
            $table->enum('type', self::TYPES)->change();
        });
        Schema::dropIfExists('distributor_operation_items');
        Schema::dropIfExists('distributor_operations');
        Schema::dropIfExists('distributor_stock');
        Schema::dropIfExists('distributors');
        DB::table('counters')->where('name', 'distributor')->delete();
    }
};
