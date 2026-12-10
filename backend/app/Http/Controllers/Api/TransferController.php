<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\StockTransfer;
use App\Services\CorrectionService;
use App\Services\TransferService;
use App\Support\Permissions;
use App\Support\Present;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class TransferController extends Controller
{
    public function __construct(private TransferService $transfers) {}

    public function index(Request $request): JsonResponse
    {
        Permissions::require($request->user(), 'transfers.view');
        $scope = Permissions::storeScope($request->user());
        $rows = StockTransfer::with('items')
            ->when($scope !== null, fn ($q) => $q->where(fn ($w) => $w->whereIn('source_store_id', $scope)->orWhereIn('dest_store_id', $scope)))
            ->orderByDesc('created_at')->get();

        return response()->json($rows->map(fn ($t) => Present::transfer($t)));
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'source_store_id' => 'required|uuid|exists:stores,id',
            'dest_store_id' => 'required|uuid|exists:stores,id',
            'notes' => 'nullable|string|max:1000',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'required|uuid|exists:products,id',
            'items.*.quantity' => 'required|integer|min:0',
        ]);
        $t = $this->transfers->create($request->user(), $data['source_store_id'], $data['dest_store_id'], $data['items'], $data['notes'] ?? null);

        return response()->json(Present::transfer($t), 201);
    }

    public function receive(Request $request, string $id): JsonResponse
    {
        $this->transfers->receive($request->user(), $id);

        return response()->json(null, 204);
    }

    /** Modifier un transfert encore en route (articles, quantités, boutique d'arrivée). */
    public function update(Request $request, CorrectionService $corrections, string $id): JsonResponse
    {
        $t = $corrections->editTransfer($request->user(), $id, $this->correctionData($request, 1));

        return response()->json(Present::transfer($t));
    }

    /** Corriger un transfert déjà reçu, jusqu'à 0. */
    public function correct(Request $request, CorrectionService $corrections, string $id): JsonResponse
    {
        $t = $corrections->correctTransfer($request->user(), $id, $this->correctionData($request, 0));

        return response()->json(Present::transfer($t));
    }

    private function correctionData(Request $request, int $min): array
    {
        // Sans le droit, « non autorisé » avant toute vérification des champs
        Permissions::require($request->user(), 'stock.correct');
        $data = $request->validate([
            'dest_store_id' => ['required', 'uuid', Rule::exists('stores', 'id')->whereNull('deleted_at')],
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'required|uuid|distinct|exists:products,id',
            'items.*.quantity' => "required|integer|min:{$min}",
            'reason' => 'required|string|min:3|max:255',
        ], [
            'items.required' => 'Ajoutez au moins un article.',
            'items.*.product_id.distinct' => 'Un article apparaît deux fois.',
            'reason.required' => 'Indiquez la raison de la correction.',
            'reason.min' => 'La raison doit faire au moins 3 caractères.',
        ]);
        $data['reason'] = trim($data['reason']);

        return $data;
    }

    public function cancel(Request $request, string $id): JsonResponse
    {
        $this->transfers->cancel($request->user(), $id);

        return response()->json(null, 204);
    }
}
