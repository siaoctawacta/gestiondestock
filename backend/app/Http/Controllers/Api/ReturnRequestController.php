<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\ReturnRequest;
use App\Services\ReturnRequestService;
use App\Support\Permissions;
use App\Support\Present;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/** Demandes de retour : liste, validation, refus, annulation. */
class ReturnRequestController extends Controller
{
    public function __construct(private ReturnRequestService $requests) {}

    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        $validator = Permissions::can($user, 'returns.create');
        if (! $validator && ! Permissions::can($user, 'returns.request')) {
            throw new AuthorizationException;
        }
        $f = $request->validate(['status' => 'nullable|in:pending,approved,rejected,cancelled']);
        $scope = Permissions::storeScope($user);

        $rows = ReturnRequest::with('sale.items', 'requester', 'decider')
            ->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope))
            // Sans le droit de valider : seulement les demandes faites par soi
            ->when(! $validator, fn ($q) => $q->where('requested_by', $user->id))
            ->when($f['status'] ?? null, fn ($q, $v) => $q->where('status', $v))
            ->orderByDesc('created_at')->limit(1000)->get();

        return response()->json($rows->map(fn ($r) => Present::returnRequest($r)));
    }

    public function approve(Request $request, string $id): JsonResponse
    {
        $ret = $this->requests->approve($request->user(), $id);

        return response()->json(Present::saleReturn($ret->load('items', 'user', 'sale.customer')));
    }

    public function reject(Request $request, string $id): JsonResponse
    {
        $data = $request->validate(['note' => 'nullable|string|max:500']);

        return response()->json(Present::returnRequest($this->requests->reject($request->user(), $id, (string) ($data['note'] ?? ''))));
    }

    public function cancel(Request $request, string $id): JsonResponse
    {
        return response()->json(Present::returnRequest($this->requests->cancel($request->user(), $id)));
    }
}
