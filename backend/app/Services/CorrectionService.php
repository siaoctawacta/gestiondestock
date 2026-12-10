<?php

namespace App\Services;

use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\StockCorrection;
use App\Models\StockMovement;
use App\Models\Store;
use App\Models\User;
use App\Support\Audit;
use App\Support\Permissions;
use Illuminate\Support\Facades\DB;

/**
 * Corrections des erreurs de saisie en gardant la trace : la ligne d'origine reste,
 * une correction (avant / après, raison) explique l'écart, appliqué par des mouvements « correction ».
 */
class CorrectionService
{
    public function __construct(private StockService $stock) {}

    /**
     * Applique, par (boutique, article), l'écart entre l'ancienne et la nouvelle saisie.
     * Retraits d'abord, contrôlés contre le disponible (stock − réservé par les transferts en route), puis ajouts.
     *
     * @param  array<string, int>  $old  "storeId|productId" => quantité
     * @param  array<string, int>  $new
     */
    public function applyDeltas(array $old, array $new, string $correctionId, string $reason, ?string $lot, ?string $expiry,
        ?string $reference, ?string $ignoreTransferId = null): void
    {
        $deltas = [];
        foreach (array_unique([...array_keys($old), ...array_keys($new)]) as $key) {
            $d = ($new[$key] ?? 0) - ($old[$key] ?? 0);
            if ($d !== 0) {
                $deltas[$key] = $d;
            }
        }
        uasort($deltas, fn ($a, $b) => $a <=> $b);
        foreach ($deltas as $key => $d) {
            [$storeId, $productId] = explode('|', $key);
            if ($d < 0) {
                $available = $this->available($storeId, $productId, $ignoreTransferId);
                if ($available + $d < 0) {
                    $name = Product::whereKey($productId)->value('name') ?? 'produit';
                    $store = Store::whereKey($storeId)->value('name') ?? 'la boutique';
                    throw new BusinessException("Stock insuffisant pour corriger « {$name} » : ".max(0, $available)." disponible(s) dans {$store}");
                }
            }
            $this->stock->apply($storeId, $productId, $d, 'correction', $reason, $lot, $expiry, $reference, $correctionId);
        }
    }

    /** Stock d'un article dans une boutique, moins ce que les transferts en route y réservent. */
    public function available(string $storeId, string $productId, ?string $ignoreTransferId = null): int
    {
        $stock = (int) InventoryItem::where('store_id', $storeId)->where('product_id', $productId)->lockForUpdate()->value('quantity');
        $reserved = (int) DB::table('transfer_items')
            ->join('stock_transfers', 'stock_transfers.id', '=', 'transfer_items.transfer_id')
            ->where('stock_transfers.status', 'in_transit')
            ->where('stock_transfers.source_store_id', $storeId)
            ->where('transfer_items.product_id', $productId)
            ->when($ignoreTransferId, fn ($q) => $q->where('stock_transfers.id', '!=', $ignoreTransferId))
            ->sum('transfer_items.quantity');

        return $stock - $reserved;
    }

    /** Version en vigueur d'une entrée : la dernière correction, sinon la saisie d'origine. */
    public static function entryVersion(StockMovement $m): array
    {
        $last = StockCorrection::where('movement_id', $m->id)->orderByDesc('created_at')->orderByDesc('id')->first();

        return $last?->after ?? [
            'product_id' => $m->product_id,
            'store_id' => $m->store_id,
            'quantity' => (int) $m->quantity,
            'lot_number' => $m->lot_number,
            'expiry_date' => $m->expiry_date?->format('Y-m-d'),
            'reference' => $m->reference,
        ];
    }

    public function correctEntry(User $user, string $movementId, array $data): StockMovement
    {
        Permissions::require($user, 'stock.correct');

        return DB::transaction(function () use ($user, $movementId, $data) {
            $m = StockMovement::whereKey($movementId)->firstOrFail();
            if ($m->type !== 'entry') {
                throw new BusinessException('Seules les entrées de marchandise se corrigent ici.');
            }
            $before = self::entryVersion($m);
            Permissions::requireStore($user, $before['store_id']);
            Permissions::requireStore($user, $data['store_id']);
            $after = [
                'product_id' => $data['product_id'],
                'store_id' => $data['store_id'],
                'quantity' => (int) $data['quantity'],
                'lot_number' => $data['lot_number'],
                'expiry_date' => $data['expiry_date'] ?? null,
                'reference' => $data['reference'] ?? null,
            ];

            $c = StockCorrection::create([
                'kind' => 'entry', 'movement_id' => $m->id, 'user_id' => $user->id,
                'reason' => $data['reason'], 'before' => $before, 'after' => $after,
            ]);
            $this->applyDeltas(
                [$before['store_id'].'|'.$before['product_id'] => (int) $before['quantity']],
                [$after['store_id'].'|'.$after['product_id'] => $after['quantity']],
                $c->id, $data['reason'], $after['lot_number'], $after['expiry_date'], $after['reference'],
            );
            Audit::log('CORRECT', 'stock_movements', $m->id,
                'Correction de l’entrée : '.self::describeEntry($before).' → '.self::describeEntry($after)." — {$data['reason']}");

            return $m;
        });
    }

    private static function describeEntry(array $v): string
    {
        $product = Product::whereKey($v['product_id'])->value('name') ?? '?';
        $store = Store::whereKey($v['store_id'])->value('name') ?? '?';

        return "{$v['quantity']} × {$product} à {$store} (lot {$v['lot_number']})";
    }
}
