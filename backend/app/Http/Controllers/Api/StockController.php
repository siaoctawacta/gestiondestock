<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\StockMovement;
use App\Models\Store;
use App\Services\BusinessException;
use App\Services\CorrectionService;
use App\Services\StockService;
use App\Support\Audit;
use App\Support\Permissions;
use App\Support\Present;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

/** Stocks par boutique, entrées, ajustements, seuils et journal des mouvements. */
class StockController extends Controller
{
    public const ADJUST_REASONS = ['breakage', 'theft', 'expired', 'tester', 'inventory', 'other'];

    public function __construct(private StockService $stock) {}

    public function inventory(Request $request): JsonResponse
    {
        // La caisse a besoin des quantités disponibles, même sans le droit « Stock : consulter ».
        if (! Permissions::can($request->user(), 'inventory.view')) {
            Permissions::require($request->user(), 'pos');
        }
        $scope = Permissions::storeScope($request->user());
        $rows = InventoryItem::query()->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope))->get();

        return response()->json($rows->map(fn ($i) => Present::inventory($i)));
    }

    public function setMinLevel(Request $request): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'inventory.adjust');
        $data = $request->validate([
            'store_id' => 'required|uuid',
            'product_id' => 'required|uuid',
            'min_stock_level' => 'nullable|integer|min:0',
        ]);
        Permissions::requireStore($user, $data['store_id']);
        InventoryItem::where('store_id', $data['store_id'])->where('product_id', $data['product_id'])
            ->update(['min_stock_level' => $data['min_stock_level']]);

        return response()->json(null, 204);
    }

    public function movements(Request $request): JsonResponse
    {
        Permissions::require($request->user(), 'inventory.view');
        $limit = min(max((int) $request->query('limit', 500), 1), 2000);
        $scope = Permissions::storeScope($request->user());
        $rows = StockMovement::query()
            ->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope))
            ->orderByDesc('created_at')->limit($limit)->get();
        $last = Present::lastCorrections($rows);

        return response()->json($rows->map(fn ($m) => Present::movement($m, $last[$m->id] ?? null)));
    }

    /**
     * Bip des opérations : mouvements de stock arrivés après le curseur (created_at + id), dans le périmètre de la personne.
     * Sans curseur : renvoie seulement le curseur actuel (pas de bip pour l'historique). Accessible à tous les rôles.
     */
    public function events(Request $request): JsonResponse
    {
        $scope = Permissions::storeScope($request->user());
        // Délai de 3 s : un mouvement n'est visible qu'à la validation de sa transaction ; une vente commencée
        // avant une entrée peut être validée après elle. On attend qu'il soit « posé » pour ne rien perdre.
        $settled = now()->subSeconds(self::EVENTS_SETTLE_SECONDS)->format('Y-m-d H:i:s');
        $base = StockMovement::query()->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope))
            ->where('created_at', '<=', $settled);
        $since = $request->query('since');
        $after = (string) $request->query('id', '');
        if (! is_string($since) || strtotime($since) === false) {
            $last = (clone $base)->orderByDesc('created_at')->orderByDesc('id')->first();

            return response()->json(['cursor' => ['since' => self::cursorTime($last?->created_at), 'id' => $last?->id ?? ''], 'events' => []]);
        }
        $rows = (clone $base)
            ->where(fn ($q) => $q->where('created_at', '>', $since)->when($after !== '', fn ($o) => $o->orWhere(fn ($w) => $w->where('created_at', $since)->where('id', '>', $after))))
            ->orderBy('created_at')->orderBy('id')->limit(50)
            ->with(['product:id,name', 'store:id,name', 'user:id,first_name,last_name'])->get();
        $last = $rows->last();

        return response()->json([
            'cursor' => $last ? ['since' => self::cursorTime($last->created_at), 'id' => $last->id] : ['since' => $since, 'id' => $after],
            'events' => $rows->map(fn (StockMovement $m) => [
                'id' => $m->id,
                'type' => $m->type,
                'quantity' => (int) $m->quantity,
                'product_name' => $m->product?->name ?? '',
                'store_id' => $m->store_id,
                'store_name' => $m->store?->name ?? '',
                'user_id' => $m->user_id,
                'user_name' => $m->user ? trim("{$m->user->first_name} {$m->user->last_name}") : '',
                'reference' => $m->reference,
                'created_at' => $m->created_at?->toIso8601String(),
            ])->values(),
        ]);
    }

    private const EVENTS_SETTLE_SECONDS = 3;

    private static function cursorTime(mixed $t): string
    {
        return $t ? $t->format('Y-m-d H:i:s') : '1970-01-01 00:00:00';
    }

    public function entry(Request $request): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'inventory.move');
        $data = $request->validate([
            'store_id' => 'required|uuid|exists:stores,id',
            'product_id' => 'required|uuid|exists:products,id',
            'quantity' => 'required|integer|min:1',
            'lot_number' => 'nullable|string|max:100',
            'expiry_date' => 'nullable|date',
            'reference' => 'nullable|string|max:100',
        ], ['quantity.min' => 'La quantité doit être positive.']);
        self::lotRule(Product::with('category')->findOrFail($data['product_id']), $data['lot_number'] ?? null, $data['expiry_date'] ?? null);
        Permissions::requireStore($user, $data['store_id']);
        if (! Store::warehouses()->whereNull('deleted_at')->where('is_active', true)->exists()) {
            throw new BusinessException("Créez d'abord le magasin central (Administration → Boutiques).");
        }
        $target = Store::whereKey($data['store_id'])->whereNull('deleted_at')->where('is_active', true)->first();
        if (! $target?->isWarehouse()) {
            throw new BusinessException('Les livraisons se réceptionnent au magasin central.');
        }

        DB::transaction(fn () => $this->stock->apply(
            $data['store_id'], $data['product_id'], (int) $data['quantity'], 'entry', 'Réception marchandise',
            $data['lot_number'] ?? null, $data['expiry_date'] ?? null, $data['reference'] ?? null,
        ));

        return response()->json(null, 201);
    }

    /** Cosmétique : numéro de lot obligatoire. Alimentation générale : date de péremption obligatoire, lot facultatif. */
    public static function lotRule(Product $product, ?string $lot, ?string $expiry): void
    {
        if ($product->family() === 'grocery') {
            if (! $expiry) {
                throw new BusinessException('Date de péremption obligatoire pour l’alimentation générale.');
            }
        } elseif (trim((string) $lot) === '') {
            throw new BusinessException('Le numéro de lot est obligatoire.');
        }
    }

    /** Corriger une entrée de marchandise en gardant la trace (droit « Stock : corriger les entrées et transferts »). */
    public function correctEntry(Request $request, CorrectionService $corrections, string $id): JsonResponse
    {
        Permissions::require($request->user(), 'stock.correct');
        $data = $request->validate([
            'store_id' => ['required', 'uuid', Rule::exists('stores', 'id')->whereNull('deleted_at')],
            'product_id' => 'required|uuid|exists:products,id',
            'quantity' => 'required|integer|min:0',
            'lot_number' => 'nullable|string|max:100',
            'expiry_date' => 'nullable|date',
            'reference' => 'nullable|string|max:100',
            'reason' => 'required|string|min:3|max:255',
        ], [
            'reason.required' => 'Indiquez la raison de la correction.',
            'reason.min' => 'La raison doit faire au moins 3 caractères.',
        ]);
        self::lotRule(Product::with('category')->findOrFail($data['product_id']), $data['lot_number'] ?? null, $data['expiry_date'] ?? null);
        $data['reason'] = trim($data['reason']);
        $m = $corrections->correctEntry($request->user(), $id, $data);

        return response()->json(Present::movement($m->fresh()));
    }

    public function adjust(Request $request): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'inventory.adjust');
        $data = $request->validate([
            'store_id' => 'required|uuid|exists:stores,id',
            'product_id' => 'required|uuid|exists:products,id',
            'quantity' => 'required|integer|not_in:0',
            'reason' => ['required', Rule::in(self::ADJUST_REASONS)],
            'note' => 'nullable|string|max:500',
        ], ['quantity.not_in' => 'Quantité nulle.']);
        Permissions::requireStore($user, $data['store_id']);

        DB::transaction(function () use ($data) {
            $note = trim((string) ($data['note'] ?? ''));
            $this->stock->apply($data['store_id'], $data['product_id'], (int) $data['quantity'], 'adjustment',
                $data['reason'].($note !== '' ? " — {$note}" : ''));
            Audit::log('ADJUST', 'inventory', $data['product_id'], sprintf('Ajustement %+d (%s)', $data['quantity'], $data['reason']));
        });

        return response()->json(null, 201);
    }
}
