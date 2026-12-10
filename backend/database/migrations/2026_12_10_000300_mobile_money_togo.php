<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Opérateurs Mobile Money du Togo : Mixx by Yas et Moov Money.
 * Les anciennes valeurs (Wave, Orange Money, MTN MoMo) restent admises en base pour l'historique des ventes ;
 * la caisse et l'API n'acceptent plus que mixx et moov.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('payments', function (Blueprint $table) {
            $table->enum('provider', ['mixx', 'moov', 'wave', 'orange_money', 'mtn'])->nullable()->change();
        });
    }

    public function down(): void
    {
        Schema::table('payments', function (Blueprint $table) {
            $table->enum('provider', ['wave', 'orange_money', 'mtn'])->nullable()->change();
        });
    }
};
