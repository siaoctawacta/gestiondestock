<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** Demandes de retour du Chargé(e) de vente : rien ne bouge avant la validation du Responsable Boutique. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('return_requests', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('sale_id')->constrained('sales')->cascadeOnDelete();
            $table->foreignUuid('store_id')->constrained('stores');
            $table->foreignUuid('requested_by')->nullable()->constrained('users')->nullOnDelete();
            $table->json('items');
            $table->string('reason', 20);
            $table->string('reason_note', 255)->nullable();
            $table->string('status', 10)->default('pending');
            $table->foreignUuid('decided_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('decided_at')->nullable();
            $table->string('decision_note', 255)->nullable();
            $table->foreignUuid('sale_return_id')->nullable()->constrained('sale_returns')->nullOnDelete();
            $table->timestamp('created_at')->nullable();
            $table->index(['store_id', 'status']);
            $table->index(['sale_id', 'status']);
        });
        Schema::table('sale_returns', function (Blueprint $table) {
            $table->foreignUuid('requested_by')->nullable()->constrained('users')->nullOnDelete();
        });
    }

    public function down(): void
    {
        Schema::table('sale_returns', function (Blueprint $table) {
            $table->dropConstrainedForeignId('requested_by');
        });
        Schema::dropIfExists('return_requests');
    }
};
