<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\SaleReturn;
use App\Services\ReturnService;
use App\Support\Permissions;
use App\Support\Present;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/** Retours de produits : enregistrement sur un ticket et liste par date de retour. */
class ReturnController extends Controller
{
    public function __construct(private ReturnService $returns) {}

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
        $ret = $this->returns->create($request->user(), $id, $data['items'], $data['reason'] ?? null, $data['reason_note'] ?? null);

        return response()->json(Present::saleReturn($ret), 201);
    }
}
