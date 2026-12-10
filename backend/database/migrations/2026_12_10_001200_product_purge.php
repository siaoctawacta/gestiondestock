<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** Suppression définitive d'un produit : ses lignes de vente et de retour gardent le nom, sans lien vers la fiche. */
return new class extends Migration
{
    public function up(): void
    {
        foreach (['sale_items', 'sale_return_items'] as $t) {
            Schema::table($t, function (Blueprint $table) {
                $table->uuid('product_id')->nullable()->change();
            });
        }
    }

    public function down(): void
    {
        // Retour impossible si des lignes n'ont plus de produit : on laisse la colonne facultative.
    }
};
