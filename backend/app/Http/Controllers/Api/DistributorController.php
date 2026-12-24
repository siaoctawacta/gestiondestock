<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Distributor;
use App\Models\DistributorOperation;
use App\Models\DistributorStock;
use App\Models\Product;
use App\Models\User;
use App\Services\DistributorService;
use App\Support\Audit;
use App\Support\Permissions;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/** Distributeurs (dépôt-vente) : fiches dans Paramètres, opérations depuis l'écran Magasin. */
class DistributorController extends Controller
{
    public function __construct(private DistributorService $service) {}

    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        if (! Permissions::can($user, 'distributors.view') && ! Permissions::can($user, 'catalog.settings')) {
            throw new AuthorizationException('Action non autorisée pour votre rôle.');
        }
        $scope = DistributorService::warehouseScope($user);
        $list = Distributor::orderByDesc('is_active')->orderBy('name')->get()->filter(function (Distributor $d) use ($scope) {
            if ($scope === null) {
                return true;
            }
            $ops = DistributorOperation::where('distributor_id', $d->id);

            return ! (clone $ops)->exists() || $ops->whereIn('warehouse_id', $scope)->exists();
        });

        return response()->json($list->map(fn ($d) => $this->present($d, $scope))->values());
    }

    public function show(Request $request, string $id): JsonResponse
    {
        $user = $request->user();
        $scope = $this->viewScope($user);
        $d = Distributor::findOrFail($id);
        $stock = DistributorStock::where('distributor_id', $d->id)->where('quantity', '>', 0)
            ->when($scope !== null, fn ($q) => $q->whereIn('warehouse_id', $scope))->get();
        $names = Product::whereIn('id', $stock->pluck('product_id'))->pluck('name', 'id');
        $ops = DistributorOperation::with('items')->where('distributor_id', $d->id)
            ->when($scope !== null, fn ($q) => $q->whereIn('warehouse_id', $scope))
            ->orderByDesc('created_at')->orderByDesc('reference')->limit(500)->get();

        return response()->json([
            'distributor' => $this->present($d, $scope),
            'stock' => $stock->map(fn ($s) => [
                'warehouse_id' => $s->warehouse_id, 'product_id' => $s->product_id, 'product_name' => $names[$s->product_id] ?? '',
                'quantity' => (int) $s->quantity, 'unit_net_price' => (float) $s->unit_net_price,
            ])->values(),
            'operations' => $this->operations($ops),
        ]);
    }

    public function save(Request $request, ?string $id = null): JsonResponse
    {
        Permissions::require($request->user(), 'catalog.settings');
        $d = $id ? Distributor::findOrFail($id) : new Distributor;
        $data = $request->validate([
            'name' => 'required|string|max:255',
            'contact_name' => 'nullable|string|max:255',
            'phone' => 'nullable|string|max:50',
            'address' => 'nullable|string|max:255',
            'discount_rate' => 'required|numeric|min:0|max:90',
            'is_active' => 'sometimes|boolean',
        ], [
            'discount_rate.min' => 'La remise doit être comprise entre 0 et 90 %.',
            'discount_rate.max' => 'La remise doit être comprise entre 0 et 90 %.',
        ]);
        $data = array_map(fn ($v) => $v ?? '', $data);
        $d->fill($data)->save();
        Audit::log($id ? 'UPDATE' : 'INSERT', 'distributors', $d->id, ($id ? 'Modification' : 'Création')." du distributeur {$d->name} (remise {$d->discount_rate} %)");

        return response()->json($this->present($d->fresh(), null), $id ? 200 : 201);
    }

    public function destroy(Request $request, string $id): JsonResponse
    {
        Permissions::require($request->user(), 'catalog.settings');
        $d = Distributor::findOrFail($id);
        if (DistributorOperation::where('distributor_id', $d->id)->exists()) {
            $d->update(['is_active' => false]);
            Audit::log('UPDATE', 'distributors', $d->id, "Distributeur archivé : {$d->name}");

            return response()->json(['result' => 'archived']);
        }
        $d->delete();
        Audit::log('DELETE', 'distributors', $id, "Distributeur supprimé : {$d->name}");

        return response()->json(['result' => 'deleted']);
    }

    public function consign(Request $request, string $id): JsonResponse
    {
        $data = $this->body($request);
        $op = $this->service->consign($request->user(), Distributor::findOrFail($id), $data['warehouse_id'], $data['items'] ?? [], $data['notes'] ?? null);

        return response()->json($this->operations(collect([$op]))[0], 201);
    }

    public function returns(Request $request, string $id): JsonResponse
    {
        $data = $this->body($request);
        $op = $this->service->returnGoods($request->user(), Distributor::findOrFail($id), $data['warehouse_id'], $data['items'] ?? [], $data['notes'] ?? null);

        return response()->json($this->operations(collect([$op]))[0], 201);
    }

    public function settle(Request $request, string $id): JsonResponse
    {
        $data = $this->body($request);
        $op = $this->service->settle($request->user(), Distributor::findOrFail($id), $data['warehouse_id'], $data['items'] ?? [],
            (float) ($data['amount_paid'] ?? 0), $data['payment_method'] ?? null, $data['payment_provider'] ?? null, $data['notes'] ?? null);

        return response()->json($this->operations(collect([$op]))[0], 201);
    }

    public function cancel(Request $request, string $id): JsonResponse
    {
        $op = $this->service->cancel($request->user(), DistributorOperation::findOrFail($id));

        return response()->json($this->operations(collect([$op]))[0]);
    }

    /** @return array<string>|null magasins visibles ; 403 sans droit ou sans magasin dans le périmètre */
    private function viewScope(User $user): ?array
    {
        Permissions::require($user, 'distributors.view');
        $scope = DistributorService::warehouseScope($user);
        if ($scope !== null && ! $scope) {
            throw new AuthorizationException('Le magasin central est hors de votre périmètre.');
        }

        return $scope;
    }

    private function body(Request $request): array
    {
        $user = $request->user();
        Permissions::require($user, 'distributors.manage');
        if (DistributorService::warehouseScope($user) === []) {
            throw new AuthorizationException('Le magasin central est hors de votre périmètre.');
        }

        return $request->validate([
            'warehouse_id' => 'required|uuid',
            'items' => 'sometimes|array',
            'items.*.product_id' => 'required|uuid|exists:products,id',
            'items.*.quantity' => 'required|integer|min:0',
            'notes' => 'nullable|string|max:500',
            'amount_paid' => 'sometimes|numeric|min:0',
            'payment_method' => 'nullable|in:cash,mobile_money',
            'payment_provider' => 'nullable|string|max:30',
        ]);
    }

    private function present(Distributor $d, ?array $scope): array
    {
        $stock = DistributorStock::where('distributor_id', $d->id)->where('quantity', '>', 0)
            ->when($scope !== null, fn ($q) => $q->whereIn('warehouse_id', $scope))->get();
        $cost = Product::whereIn('id', $stock->pluck('product_id'))->pluck('purchase_price', 'id');

        return [
            'id' => $d->id, 'name' => $d->name, 'contact_name' => $d->contact_name, 'phone' => $d->phone, 'address' => $d->address,
            'discount_rate' => (float) $d->discount_rate, 'is_active' => (bool) $d->is_active, 'created_at' => $d->created_at?->toIso8601String(),
            'balance' => $this->service->balance($d, $scope),
            'held_units' => (int) $stock->sum('quantity'),
            'held_value' => round($stock->sum(fn ($s) => $s->quantity * (float) $s->unit_net_price)),
            'held_cost' => round($stock->sum(fn ($s) => $s->quantity * (float) ($cost[$s->product_id] ?? 0))),
        ];
    }

    private function operations($ops): array
    {
        $users = User::whereIn('id', $ops->pluck('created_by')->merge($ops->pluck('cancelled_by'))->filter()->unique())->get()
            ->mapWithKeys(fn ($u) => [$u->id => trim("{$u->first_name} {$u->last_name}")]);
        $names = Product::whereIn('id', $ops->flatMap(fn ($o) => $o->items->pluck('product_id'))->unique())->pluck('name', 'id');

        return $ops->map(fn (DistributorOperation $o) => [
            'id' => $o->id, 'reference' => $o->reference, 'distributor_id' => $o->distributor_id, 'warehouse_id' => $o->warehouse_id,
            'type' => $o->type, 'amount_due' => (float) $o->amount_due, 'amount_paid' => (float) $o->amount_paid,
            'payment_method' => $o->payment_method, 'payment_provider' => $o->payment_provider, 'notes' => $o->notes,
            'created_by_name' => $users[$o->created_by] ?? null, 'created_at' => $o->created_at?->toIso8601String(),
            'cancelled_at' => $o->cancelled_at?->toIso8601String(), 'cancelled_by_name' => $users[$o->cancelled_by] ?? null,
            'items' => $o->items->map(fn ($i) => [
                'product_id' => $i->product_id, 'product_name' => $names[$i->product_id] ?? '', 'quantity' => (int) $i->quantity,
                'unit_price' => (float) $i->unit_price, 'discount_rate' => (float) $i->discount_rate, 'unit_net_price' => (float) $i->unit_net_price,
            ])->values()->all(),
        ])->values()->all();
    }
}
