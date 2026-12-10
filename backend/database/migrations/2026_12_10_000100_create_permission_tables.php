<?php

use App\Support\Permissions;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Droits configurables : tableau des droits par rôle (rempli avec les valeurs par défaut)
 * et droits ajoutés ou retirés à une personne.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('role_permissions', function (Blueprint $table) {
            $table->string('role_id', 30);
            $table->string('permission', 40);
            $table->primary(['role_id', 'permission']);
        });

        Schema::create('user_permissions', function (Blueprint $table) {
            $table->foreignUuid('user_id')->constrained('users')->cascadeOnDelete();
            $table->string('permission', 40);
            $table->boolean('granted');
            $table->primary(['user_id', 'permission']);
        });

        $rows = [];
        foreach (Permissions::DEFAULTS as $permission => $roles) {
            foreach ($roles as $role) {
                if ($role !== 'super_admin') {
                    $rows[] = ['role_id' => $role, 'permission' => $permission];
                }
            }
        }
        DB::table('role_permissions')->insert($rows);
    }

    public function down(): void
    {
        Schema::dropIfExists('user_permissions');
        Schema::dropIfExists('role_permissions');
    }
};
