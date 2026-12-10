<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** Relance des clients : dernier achat et montants par client lus dans l'index, sans parcourir toute la table des ventes. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('sales', function (Blueprint $t) {
            $t->index(['customer_id', 'status', 'created_at', 'store_id'], 'sales_customer_insights_index');
        });
    }

    public function down(): void
    {
        Schema::table('sales', function (Blueprint $t) {
            $t->dropIndex('sales_customer_insights_index');
        });
    }
};
