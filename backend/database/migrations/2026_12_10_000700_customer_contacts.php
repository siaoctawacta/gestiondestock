<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Relance des clients : appels notés par les responsables, refus d'être appelé (définitif tant qu'un admin
 * ne le lève pas), délai avant relance et droit « Clients : appeler ».
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('customer_contacts', function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('customer_id')->constrained('customers')->cascadeOnDelete();
            $table->foreignUuid('store_id')->constrained('stores');
            $table->foreignUuid('user_id')->nullable()->constrained('users')->nullOnDelete();
            $table->string('result', 15);
            $table->date('call_back_on')->nullable();
            $table->string('note', 255)->nullable();
            $table->timestamp('created_at')->useCurrent();
            $table->index(['customer_id', 'created_at']);
            $table->index(['store_id', 'created_at']);
        });

        Schema::table('customers', function (Blueprint $table) {
            $table->timestamp('do_not_call_at')->nullable();
            $table->foreignUuid('do_not_call_by')->nullable()->constrained('users')->nullOnDelete();
        });

        DB::table('settings')->insertOrIgnore(['key' => 'customers.inactive_days', 'value' => json_encode(60), 'updated_at' => now()]);
        foreach (['store_admin', 'store_manager'] as $role) {
            DB::table('role_permissions')->insertOrIgnore(['role_id' => $role, 'permission' => 'customers.contact']);
        }
    }

    public function down(): void
    {
        DB::table('role_permissions')->where('permission', 'customers.contact')->delete();
        DB::table('settings')->where('key', 'customers.inactive_days')->delete();
        Schema::table('customers', function (Blueprint $table) {
            $table->dropConstrainedForeignId('do_not_call_by');
            $table->dropColumn('do_not_call_at');
        });
        Schema::dropIfExists('customer_contacts');
    }
};
