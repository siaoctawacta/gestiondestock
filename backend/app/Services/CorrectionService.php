<?php

namespace App\Services;

use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\StockCorrection;
use App\Models\StockMovement;
use App\Models\StockTransfer;
use App\Models\Store;
use App\Models\User;
use App\Support\Audit;
use App\Support\Notify;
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
            // Verrou : deux corrections simultanées de la même entrée partiraient de la même version
            $m = StockMovement::whereKey($movementId)->lockForUpdate()->firstOrFail();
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
                'lot_number' => $data['lot_number'] ?? null,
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

    /** Modifier un transfert en route : aucun mouvement de stock, seulement ce qui partira et où. */
    public function editTransfer(User $user, string $id, array $data): StockTransfer
    {
        Permissions::require($user, 'stock.correct');

        return DB::transaction(function () use ($user, $id, $data) {
            $t = StockTransfer::whereKey($id)->lockForUpdate()->firstOrFail();
            if ($t->status !== 'in_transit') {
                throw new BusinessException('Seuls les transferts en transit se modifient.');
            }
            $before = $this->checkTransferStores($user, $t, $data['dest_store_id']);
            foreach ($data['items'] as $it) {
                $available = $this->available($t->source_store_id, $it['product_id'], $t->id);
                if ($available < (int) $it['quantity']) {
                    $name = Product::whereKey($it['product_id'])->value('name') ?? 'produit';
                    throw new BusinessException("Stock disponible insuffisant pour « {$name} » ({$available}).");
                }
            }
            $after = ['dest_store_id' => $data['dest_store_id'], 'items' => self::items($data['items'])];
            StockCorrection::create([
                'kind' => 'transfer', 'transfer_id' => $t->id, 'user_id' => $user->id,
                'reason' => $data['reason'], 'before' => $before, 'after' => $after,
            ]);
            $t->items()->delete();
            $t->items()->createMany(array_map(fn ($i) => ['product_id' => $i['product_id'], 'quantity' => $i['quantity']], $after['items']));
            $t->update(['dest_store_id' => $data['dest_store_id'], 'edited_at' => now()]);
            if ($before['dest_store_id'] !== $data['dest_store_id']) {
                $src = Store::whereKey($t->source_store_id)->value('name');
                $dst = Store::whereKey($data['dest_store_id'])->value('name');
                Notify::send('transfer', 'info', 'Transfert en transit', "{$t->reference} : {$src} → {$dst}. À réceptionner.", $data['dest_store_id'], Notify::STOCK_ROLES);
            }
            Audit::log('CORRECT', 'stock_transfers', $t->id,
                "Modification de {$t->reference} : ".self::describeTransfer($before).' → '.self::describeTransfer($after)." — {$data['reason']}");

            return $t->fresh('items');
        });
    }

    /**
     * Corriger un transfert reçu : l'écart part de l'ancienne arrivée et va à la nouvelle,
     * le départ récupère ce qui n'est finalement pas parti. Les lignes à 0 restent visibles.
     */
    public function correctTransfer(User $user, string $id, array $data): StockTransfer
    {
        Permissions::require($user, 'stock.correct');

        return DB::transaction(function () use ($user, $id, $data) {
            $t = StockTransfer::whereKey($id)->lockForUpdate()->firstOrFail();
            if ($t->status !== 'received') {
                throw new BusinessException('Seuls les transferts reçus se corrigent.');
            }
            $before = $this->checkTransferStores($user, $t, $data['dest_store_id']);
            $newQty = array_column($before['items'], 'quantity', 'product_id');
            foreach ($data['items'] as $it) {
                $newQty[$it['product_id']] = (int) $it['quantity'];
            }
            $after = ['dest_store_id' => $data['dest_store_id'], 'items' => self::items(
                array_map(fn ($p, $q) => ['product_id' => $p, 'quantity' => $q], array_keys($newQty), $newQty))];

            $flows = function (array $v) use ($t): array {
                $out = [];
                foreach ($v['items'] as $i) {
                    $s = $t->source_store_id.'|'.$i['product_id'];
                    $d = $v['dest_store_id'].'|'.$i['product_id'];
                    $out[$s] = ($out[$s] ?? 0) - $i['quantity'];
                    $out[$d] = ($out[$d] ?? 0) + $i['quantity'];
                }

                return $out;
            };
            $c = StockCorrection::create([
                'kind' => 'transfer', 'transfer_id' => $t->id, 'user_id' => $user->id,
                'reason' => $data['reason'], 'before' => $before, 'after' => $after,
            ]);
            $this->applyDeltas($flows($before), $flows($after), $c->id, $data['reason'], null, null, $t->reference);

            foreach ($after['items'] as $i) {
                $t->items()->updateOrCreate(['product_id' => $i['product_id']], ['quantity' => $i['quantity']]);
            }
            $t->update(['dest_store_id' => $data['dest_store_id'], 'corrected_at' => now(), 'corrected_by' => $user->id]);
            Audit::log('CORRECT', 'stock_transfers', $t->id,
                "Correction de {$t->reference} : ".self::describeTransfer($before).' → '.self::describeTransfer($after)." — {$data['reason']}");

            return $t->fresh('items');
        });
    }

    /** Contrôle le périmètre (départ, ancienne et nouvelle arrivée) et renvoie l'état actuel du transfert. */
    private function checkTransferStores(User $user, StockTransfer $t, string $destId): array
    {
        if ($destId === $t->source_store_id) {
            throw new BusinessException('Boutiques source et destination identiques.');
        }
        foreach (array_unique([$t->source_store_id, $t->dest_store_id, $destId]) as $sid) {
            Permissions::requireStore($user, $sid);
        }

        return ['dest_store_id' => $t->dest_store_id, 'items' => self::items(
            $t->items->map(fn ($i) => ['product_id' => $i->product_id, 'quantity' => (int) $i->quantity])->all())];
    }

    /** @return list<array{product_id:string,quantity:int}> */
    private static function items(array $items): array
    {
        return array_values(array_map(fn ($i) => ['product_id' => $i['product_id'], 'quantity' => (int) $i['quantity']], $items));
    }

    private static function describeTransfer(array $v): string
    {
        $names = Product::whereIn('id', array_column($v['items'], 'product_id'))->pluck('name', 'id');
        $lines = array_map(fn ($i) => "{$i['quantity']} × ".($names[$i['product_id']] ?? '?'), $v['items']);

        return implode(', ', $lines).' vers '.(Store::whereKey($v['dest_store_id'])->value('name') ?? '?');
    }

    private static function describeEntry(array $v): string
    {
        $product = Product::whereKey($v['product_id'])->value('name') ?? '?';
        $store = Store::whereKey($v['store_id'])->value('name') ?? '?';

        return "{$v['quantity']} × {$product} à {$store} (lot {$v['lot_number']})";
    }
}
