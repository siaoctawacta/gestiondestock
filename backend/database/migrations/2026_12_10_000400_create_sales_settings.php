<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Paramètres de la caisse : réglages réseau (remises, Espèces, Carte), opérateurs Mobile Money
 * gérés par le Super Admin, modes de paiement retirés à une boutique.
 * La colonne payments.provider devient un texte libre : un opérateur ajouté plus tard y trouve sa place
 * et l'historique garde les anciens codes (wave, orange_money, mtn).
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('settings', function (Blueprint $table) {
            $table->string('key', 60)->primary();
            $table->json('value');
            $table->timestamp('updated_at')->nullable();
        });

        Schema::create('payment_providers', function (Blueprint $table) {
            $table->string('code', 30)->primary();
            $table->string('name', 50);
            $table->string('color', 7);
            $table->boolean('is_active')->default(true);
            $table->unsignedSmallInteger('sort')->default(0);
            $table->timestamps();
        });

        Schema::create('store_payment_exclusions', function (Blueprint $table) {
            $table->foreignUuid('store_id')->constrained('stores')->cascadeOnDelete();
            $table->string('mode', 30);
            $table->primary(['store_id', 'mode']);
        });

        Schema::table('payments', function (Blueprint $table) {
            $table->string('provider', 30)->nullable()->change();
        });

        $now = now();
        DB::table('settings')->insert([
            ['key' => 'discount.supervisor_threshold', 'value' => json_encode(15), 'updated_at' => $now],
            ['key' => 'discount.max', 'value' => json_encode(100), 'updated_at' => $now],
            ['key' => 'payment.cash_enabled', 'value' => json_encode(true), 'updated_at' => $now],
            ['key' => 'payment.card_enabled', 'value' => json_encode(true), 'updated_at' => $now],
        ]);
        $providers = [
            ['mixx', 'Mixx by Yas', '#facc15', true],
            ['moov', 'Moov Money', '#2563eb', true],
            ['wave', 'Wave', '#0ea5e9', false],
            ['orange_money', 'Orange Money', '#f97316', false],
            ['mtn', 'MTN MoMo', '#eab308', false],
        ];
        DB::table('payment_providers')->insert(array_map(fn ($p, $i) => [
            'code' => $p[0], 'name' => $p[1], 'color' => $p[2], 'is_active' => $p[3], 'sort' => $i,
            'created_at' => $now, 'updated_at' => $now,
        ], $providers, array_keys($providers)));
    }

    public function down(): void
    {
        DB::table('payments')->whereNotIn('provider', ['mixx', 'moov', 'wave', 'orange_money', 'mtn'])->update(['provider' => null]);
        Schema::table('payments', function (Blueprint $table) {
            $table->enum('provider', ['mixx', 'moov', 'wave', 'orange_money', 'mtn'])->nullable()->change();
        });
        Schema::dropIfExists('store_payment_exclusions');
        Schema::dropIfExists('payment_providers');
        Schema::dropIfExists('settings');
    }
};
