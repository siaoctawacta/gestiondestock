<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Sale;
use App\Services\SaleReviewService;
use App\Services\SaleService;
use App\Support\Permissions;
use App\Support\Present;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class SaleController extends Controller
{
    public function __construct(private SaleService $sales, private SaleReviewService $review) {}

    /** Un caissier ne voit que ses ventes ; le Gestionnaire Stock ne voit pas les ventes. */
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'sales.view');
        $f = $request->validate([
            'from' => 'nullable|date_format:Y-m-d',
            'to' => 'nullable|date_format:Y-m-d',
            'store_id' => 'nullable|uuid',
            'cashier_id' => 'nullable|uuid',
            'review' => 'nullable|in:pending,flagged,validated',
        ]);
        $scope = Permissions::storeScope($user);

        $rows = Sale::with('items', 'payments', 'customer', 'returns.items', 'returns.user', 'pendingReturnRequest')
            ->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope))
            ->when($user->role_id === 'cashier', fn ($q) => $q->where('cashier_id', $user->id))
            ->when($f['store_id'] ?? null, fn ($q, $v) => $q->where('store_id', $v))
            ->when($f['cashier_id'] ?? null, fn ($q, $v) => $q->where('cashier_id', $v))
            ->when($f['review'] ?? null, fn ($q, $v) => $q->where('review_status', $v))
            ->when($f['from'] ?? null, fn ($q, $v) => $q->where('created_at', '>=', $v.' 00:00:00'))
            ->when($f['to'] ?? null, fn ($q, $v) => $q->where('created_at', '<=', $v.' 23:59:59'))
            ->orderByDesc('created_at')->limit(5000)->get();

        return response()->json($rows->map(fn ($s) => Present::sale($s)));
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'store_id' => 'required|uuid',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'required|uuid',
            'items.*.quantity' => 'required|integer|min:1',
            'items.*.unit' => 'nullable|in:unit,pack',
            'discount_amount' => 'nullable|numeric|min:0',
            'supervisor_id' => 'nullable|uuid',
            'payments' => 'present|array',
            'payments.*.method' => ['required', Rule::in(['cash', 'mobile_money', 'card'])],
            'payments.*.provider' => 'nullable|string|max:30',
            'payments.*.amount' => 'required|numeric|min:0',
            'payments.*.amount_received' => 'nullable|numeric|min:0',
            'payments.*.change_given' => 'nullable|numeric|min:0',
            'payments.*.reference' => 'nullable|string|max:60',
            'customer' => 'nullable|array',
            'customer.phone' => 'nullable|string|max:30',
            'customer.name' => 'nullable|string|max:150',
            'customer.contact_consent' => 'nullable|boolean',
            'points_used' => 'nullable|integer|min:0|max:100000000',
        ]);
        $sale = $this->sales->create(
            $request->user(), $data['store_id'], $data['items'], (float) ($data['discount_amount'] ?? 0),
            $data['payments'], $data['supervisor_id'] ?? null, $data['customer'] ?? null, (int) ($data['points_used'] ?? 0),
        );

        return response()->json(Present::sale($sale), 201);
    }

    public function validateMany(Request $request): JsonResponse
    {
        $data = $request->validate(['ids' => 'required|array|min:1|max:200', 'ids.*' => 'required|uuid']);

        return response()->json($this->review->validate($request->user(), $data['ids']));
    }

    public function flag(Request $request, string $id): JsonResponse
    {
        $data = $request->validate(['note' => 'nullable|string|max:500']);

        return response()->json(Present::sale($this->review->flag($request->user(), $id, (string) ($data['note'] ?? ''))));
    }

    /** Ticket de la boutique retrouvé par sa référence, pour préparer un retour même vendu par un(e) collègue. */
    public function lookup(Request $request): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'returns.request');
        $data = $request->validate(['reference' => 'required|string|max:40']);
        $ref = strtoupper(preg_replace('/\s+/u', '', $data['reference']) ?? '');
        $sale = Sale::with('items', 'payments', 'customer', 'returns.items', 'returns.user', 'pendingReturnRequest')
            ->where('reference', $ref)->firstOrFail();
        Permissions::requireStore($user, $sale->store_id);

        return response()->json(Present::sale($sale));
    }

    public function reviewCount(Request $request): JsonResponse
    {
        return response()->json(['pending' => $this->review->pendingCount($request->user())]);
    }
}
