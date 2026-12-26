<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** Alimentation générale : famille de la catégorie, vente au carton (le stock reste en unités), lignes de vente au carton. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('categories', function (Blueprint $table) {
            $table->string('family', 10)->default('cosmetic');
        });
        Schema::table('products', function (Blueprint $table) {
            $table->unsignedSmallInteger('pack_size')->nullable();
            $table->decimal('pack_price', 12, 2)->nullable();
            $table->string('pack_barcode', 100)->nullable()->unique();
        });
        Schema::table('sale_items', function (Blueprint $table) {
            $table->unsignedSmallInteger('pack_size')->default(1);
            $table->unsignedInteger('packs')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('sale_items', function (Blueprint $table) {
            $table->dropColumn(['pack_size', 'packs']);
        });
        Schema::table('products', function (Blueprint $table) {
            $table->dropUnique(['pack_barcode']);
            $table->dropColumn(['pack_size', 'pack_price', 'pack_barcode']);
        });
        Schema::table('categories', function (Blueprint $table) {
            $table->dropColumn('family');
        });
    }
};
