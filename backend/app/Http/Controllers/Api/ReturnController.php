<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\DailyReport;
use App\Models\SaleReturn;
use App\Services\ReturnRequestService;
use App\Services\ReturnService;
use App\Support\Permissions;
use App\Support\Present;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/** Retours de produits : enregistrement sur un ticket et liste par date de retour. */
class ReturnController extends Controller
{
    public function __construct(private ReturnService $returns, private ReturnRequestService $requests) {}

    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'sales.view');
        $f = $request->validate([
            'from' => 'nullable|date_format:Y-m-d',
            'to' => 'nullable|date_format:Y-m-d',
            'store_id' => 'nullable|uuid',
            'sale_id' => 'nullable|uuid',
        ]);
        if (! empty($f['store_id'])) {
            Permissions::requireStore($user, $f['store_id']);
        }
        $scope = Permissions::storeScope($user);

        $rows = SaleReturn::with('items', 'user', 'sale.customer')
            ->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope))
            // Comme l'historique des ventes : un caissier ne voit que les retours de ses propres tickets
            ->when($user->role_id === 'cashier', fn ($q) => $q->whereHas('sale', fn ($s) => $s->where('cashier_id', $user->id)))
            ->when($f['store_id'] ?? null, fn ($q, $v) => $q->where('store_id', $v))
            ->when($f['sale_id'] ?? null, fn ($q, $v) => $q->where('sale_id', $v))
            ->when($f['from'] ?? null, fn ($q, $v) => $q->where('created_at', '>=', $v.' 00:00:00'))
            ->when($f['to'] ?? null, fn ($q, $v) => $q->where('created_at', '<=', $v.' 23:59:59'))
            ->orderByDesc('created_at')->limit(5000)->get();

        return response()->json($rows->map(fn ($r) => Present::saleReturn($r)));
    }

    public function store(Request $request, string $id): JsonResponse
    {
        $data = $request->validate([
            'items' => 'present|array',
            'items.*.product_id' => 'required|uuid',
            'items.*.quantity' => 'required|integer|min:0|max:100000',
            'items.*.restock' => 'nullable|boolean',
            'reason' => 'nullable|string|max:20',
            'reason_note' => 'nullable|string|max:500',
        ]);
        $user = $request->user();
        // Sans le droit de valider un retour, mais avec celui de le demander : une demande, sans effet avant validation
        if (! Permissions::can($user, 'returns.create') && Permissions::can($user, 'returns.request')) {
            $req = $this->requests->request($user, $id, $data['items'], $data['reason'] ?? null, $data['reason_note'] ?? null);

            return response()->json(['request' => Present::returnRequest($req)], 201);
        }
        $ret = $this->returns->create($request->user(), $id, $data['items'], $data['reason'] ?? null, $data['reason_note'] ?? null);

        // Rapport de caisse du jour déjà envoyé : le retour y sera signalé (message à l'écran, même sans droit sur les rapports)
        $sent = DailyReport::where('store_id', $ret->store_id)->whereDate('report_date', $ret->created_at->format('Y-m-d'))
            ->whereIn('status', ['submitted', 'validated'])->exists();

        return response()->json(Present::saleReturn($ret) + ['report_sent' => $sent], 201);
    }
}
