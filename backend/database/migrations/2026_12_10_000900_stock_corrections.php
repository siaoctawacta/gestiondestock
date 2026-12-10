<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Corrections des erreurs de saisie : historique des corrections (avant / après, raison, auteur),
 * mouvement de stock « correction » lié à sa correction, marques « modifié » et « corrigé » des transferts.
 */
return new class extends Migration
{
    private const TYPES = ['entry', 'sale', 'adjustment', 'transfer_out', 'transfer_in', 'return'];

    public function up(): void
    {
        Schema::create('stock_corrections', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('kind', 10);
            $table->foreignUuid('movement_id')->nullable()->constrained('stock_movements');
            $table->foreignUuid('transfer_id')->nullable()->constrained('stock_transfers');
            $table->foreignUuid('user_id')->nullable()->constrained('users')->nullOnDelete();
            $table->string('reason', 255);
            $table->json('before');
            $table->json('after');
            $table->timestamp('created_at')->useCurrent();
            $table->index(['movement_id', 'created_at']);
            $table->index(['transfer_id', 'created_at']);
        });

        Schema::table('stock_movements', function (Blueprint $table) {
            $table->enum('type', [...self::TYPES, 'correction'])->change();
            $table->uuid('correction_id')->nullable()->index();
        });

        Schema::table('stock_transfers', function (Blueprint $table) {
            $table->timestamp('edited_at')->nullable();
            $table->timestamp('corrected_at')->nullable();
            $table->foreignUuid('corrected_by')->nullable()->constrained('users')->nullOnDelete();
        });
    }

    public function down(): void
    {
        DB::table('role_permissions')->where('permission', 'stock.correct')->delete();
        DB::table('user_permissions')->where('permission', 'stock.correct')->delete();
        Schema::table('stock_transfers', function (Blueprint $table) {
            $table->dropConstrainedForeignId('corrected_by');
            $table->dropColumn(['edited_at', 'corrected_at']);
        });
        DB::table('stock_movements')->where('type', 'correction')->delete();
        Schema::table('stock_movements', function (Blueprint $table) {
            $table->dropIndex(['correction_id']);
            $table->dropColumn('correction_id');
        });
        Schema::table('stock_movements', function (Blueprint $table) {
            $table->enum('type', self::TYPES)->change();
        });
        Schema::dropIfExists('stock_corrections');
    }
};
