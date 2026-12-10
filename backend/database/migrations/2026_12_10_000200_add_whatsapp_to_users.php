<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/** Case « Recevoir sur WhatsApp » (bilan du soir, ruptures). Activée d'office pour les Super Admin ayant un téléphone. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->boolean('whatsapp_notifications')->default(false)->after('phone');
        });
        $this->optIn();
    }

    public function optIn(): void
    {
        DB::table('users')->where('role_id', 'super_admin')->whereNull('deleted_at')
            ->whereNotNull('phone')->where('phone', '!=', '')
            ->update(['whatsapp_notifications' => true]);
    }

    public function down(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->dropColumn('whatsapp_notifications');
        });
    }
};
