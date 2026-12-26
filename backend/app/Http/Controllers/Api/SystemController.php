<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\BusinessException;
use App\Support\Audit;
use App\Support\Permissions;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;

/** « Repartir à zéro » : efface catalogue, stock et ventes pour démarrer proprement (Super Admin seul). */
class SystemController extends Controller
{
    public const PHRASE = 'REPARTIR A ZERO';

    /** Ordre compatible avec les clés étrangères (enfants d'abord). */
    public const WIPE = [
        'distributor_operation_items', 'distributor_operations', 'distributor_stock',
        'stock_corrections', 'return_requests', 'sale_return_items', 'sale_returns', 'customer_points', 'payments', 'sale_items',
        'transfer_items', 'stock_movements', 'sales', 'stock_transfers', 'inventory', 'products',
        'report_expenses', 'daily_reports', 'notification_reads', 'app_notifications', 'counters',
    ];

    public function reset(Request $request): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'system.reset');
        $data = $request->validate(['password' => 'required|string', 'confirm' => 'required|string']);
        if (! Hash::check($data['password'], $user->password)) {
            throw new BusinessException('Mot de passe incorrect : rien n’a été effacé.');
        }
        if (trim($data['confirm']) !== self::PHRASE) {
            throw new BusinessException('Tapez exactement « '.self::PHRASE.' » pour confirmer : rien n’a été effacé.');
        }

        DB::transaction(function () use ($user) {
            $counts = [];
            foreach (self::WIPE as $table) {
                $counts[$table] = DB::table($table)->count();
                DB::table($table)->delete();
            }
            DB::table('customers')->update(['points' => 0]);
            Audit::log('RESET', 'system', null, "Remise à zéro par {$user->first_name} {$user->last_name} : "
                ."{$counts['products']} produit(s), {$counts['sales']} vente(s), {$counts['stock_movements']} mouvement(s), "
                ."{$counts['stock_transfers']} transfert(s) effacés ; boutiques, utilisateurs, catégories, fournisseurs et clients conservés");
        });

        return response()->json(['result' => 'reset']);
    }
}
