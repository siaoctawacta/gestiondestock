<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * Magasin central : un lieu de stock (type « warehouse ») où arrivent toutes les livraisons, jamais un point de vente.
 * Crée « Magasin central » (code MAG) s'il n'existe aucun magasin ; le stock des boutiques ne bouge pas.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('stores', function (Blueprint $table) {
            $table->string('kind', 10)->default('shop')->after('name');
        });
        if (! DB::table('stores')->where('kind', 'warehouse')->exists()) {
            $code = DB::table('stores')->where('code', 'MAG')->whereNull('deleted_at')->exists() ? 'MAG-CENTRAL' : 'MAG';
            DB::table('stores')->insert([
                'id' => (string) Str::uuid7(), 'code' => $code, 'name' => 'Magasin central', 'kind' => 'warehouse',
                'address' => '', 'phone' => '', 'email' => '', 'region' => '', 'is_active' => true,
                'created_at' => now(), 'updated_at' => now(),
            ]);
        }
    }

    public function down(): void
    {
        // Le magasin créé ici n'est retiré que s'il n'a jamais servi
        foreach (DB::table('stores')->where('kind', 'warehouse')->where('name', 'Magasin central')->pluck('id') as $id) {
            $used = DB::table('stock_movements')->where('store_id', $id)->exists()
                || DB::table('stock_transfers')->where('source_store_id', $id)->orWhere('dest_store_id', $id)->exists()
                || DB::table('users')->where('store_id', $id)->exists();
            if (! $used) {
                DB::table('inventory')->where('store_id', $id)->delete();
                DB::table('user_stores')->where('store_id', $id)->delete();
                DB::table('stores')->where('id', $id)->delete();
            }
        }
        Schema::table('stores', function (Blueprint $table) {
            $table->dropColumn('kind');
        });
    }
};
