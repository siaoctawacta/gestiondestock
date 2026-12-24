<?php

namespace App\Services;

use App\Models\Distributor;
use App\Models\DistributorOperation;
use App\Models\DistributorStock;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use App\Support\Audit;
use App\Support\Counter;
use App\Support\Notify;
use App\Support\Permissions;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Support\Facades\DB;

/**
 * Dépôt-vente : le magasin confie de la marchandise à un distributeur au prix de vente moins sa remise
 * (prix figé au moment du dépôt, moyenne pondérée si le produit est déjà en main). Le distributeur
 * rapporte ses invendus au magasin d'origine et déclare ses ventes en versant l'argent.
 * Solde dû = somme due des ventes déclarées − somme versée (opérations non annulées).
 */
class DistributorService
{
    public const TYPES = ['consign', 'return', 'settlement'];

    public function __construct(private StockService $stock) {}

    /** @param array<array{product_id:string,quantity:int}> $items */
    public function consign(User $user, Distributor $d, string $warehouseId, array $items, ?string $notes): DistributorOperation
    {
        $items = $this->guard($user, $d, $warehouseId, $items, true);

        return DB::transaction(function () use ($user, $d, $warehouseId, $items, $notes) {
            $products = Product::whereIn('id', array_column($items, 'product_id'))->get()->keyBy('id');
            foreach ($items as $it) {
                $this->checkAvailable($warehouseId, $it['product_id'], $it['quantity'], $products[$it['product_id']]->name ?? 'produit');
            }
            $op = $this->open($user, $d, $warehouseId, 'consign', $notes);
            $rate = (float) $d->discount_rate;
            foreach ($items as $it) {
                $price = round((float) $products[$it['product_id']]->selling_price, 2);
                $net = round($price * (1 - $rate / 100), 2);
                $this->stock->apply($warehouseId, $it['product_id'], -$it['quantity'], 'consign_out', "Dépôt-vente {$d->name}", null, null, $op->reference);
                $this->hold($d, $warehouseId, $it['product_id'], $it['quantity'], $net);
                $op->items()->create(['product_id' => $it['product_id'], 'quantity' => $it['quantity'], 'unit_price' => $price, 'discount_rate' => $rate, 'unit_net_price' => $net]);
            }

            return $this->close($op, $d, 'Marchandise confiée', "{$op->reference} : ".$this->units($items)." unité(s) confiée(s) à {$d->name}.");
        });
    }

    /** Invendus rapportés au magasin d'où ils sont partis. */
    public function returnGoods(User $user, Distributor $d, string $warehouseId, array $items, ?string $notes): DistributorOperation
    {
        $items = $this->guard($user, $d, $warehouseId, $items, true);

        return DB::transaction(function () use ($user, $d, $warehouseId, $items, $notes) {
            $held = $this->lockHeld($d, $warehouseId, $items);
            $op = $this->open($user, $d, $warehouseId, 'return', $notes);
            foreach ($items as $it) {
                $row = $held[$it['product_id']];
                $this->stock->apply($warehouseId, $it['product_id'], $it['quantity'], 'consign_return', "Retour dépôt-vente {$d->name}", null, null, $op->reference);
                $this->release($row, $it['quantity']);
                $op->items()->create($this->line($it, $row, $d));
            }

            return $this->close($op, $d, 'Retour distributeur', "{$op->reference} : ".$this->units($items)." unité(s) rapportée(s) par {$d->name}.");
        });
    }

    /** Ventes déclarées (au prix net figé) et argent versé. Aucun mouvement du magasin. */
    public function settle(User $user, Distributor $d, string $warehouseId, array $items, float $paid, ?string $method, ?string $provider, ?string $notes): DistributorOperation
    {
        $items = $this->guard($user, $d, $warehouseId, $items, false);
        if ($paid < 0) {
            throw new BusinessException('Le montant versé ne peut pas être négatif.');
        }
        if (! $items && $paid <= 0) {
            throw new BusinessException('Indiquez les produits vendus ou le montant versé.');
        }
        if ($paid > 0 && ! in_array($method, ['cash', 'mobile_money'], true)) {
            throw new BusinessException('Choisissez le mode de paiement.');
        }

        return DB::transaction(function () use ($user, $d, $warehouseId, $items, $paid, $method, $provider, $notes) {
            $held = $this->lockHeld($d, $warehouseId, $items);
            $op = $this->open($user, $d, $warehouseId, 'settlement', $notes);
            $due = 0.0;
            foreach ($items as $it) {
                $row = $held[$it['product_id']];
                $due += $it['quantity'] * (float) $row->unit_net_price;
                $this->release($row, $it['quantity']);
                $op->items()->create($this->line($it, $row, $d));
            }
            $op->update([
                'amount_due' => round($due),
                'amount_paid' => round($paid),
                'payment_method' => $paid > 0 ? $method : null,
                'payment_provider' => $paid > 0 && $method === 'mobile_money' ? $provider : null,
            ]);

            return $this->close($op, $d, 'Versement distributeur',
                "{$op->reference} : {$d->name} — ventes déclarées ".number_format(round($due), 0, ',', ' ').' FCFA, versé '.number_format(round($paid), 0, ',', ' ').' FCFA.');
        });
    }

    /** Annule la dernière opération non annulée du distributeur (Super Admin), en défaisant ses effets. */
    public function cancel(User $user, DistributorOperation $op): DistributorOperation
    {
        Permissions::require($user, 'distributors.manage');
        if ($user->role_id !== 'super_admin') {
            throw new AuthorizationException('Seul le Super Admin peut annuler une opération.');
        }
        Permissions::requireStore($user, $op->warehouse_id);

        return DB::transaction(function () use ($user, $op) {
            $op = DistributorOperation::whereKey($op->id)->lockForUpdate()->firstOrFail();
            $d = Distributor::whereKey($op->distributor_id)->lockForUpdate()->firstOrFail();
            if ($op->cancelled_at) {
                throw new BusinessException('Opération déjà annulée.');
            }
            $last = DistributorOperation::where('distributor_id', $d->id)->whereNull('cancelled_at')
                ->orderByDesc('created_at')->orderByDesc('reference')->first();
            if (! $last || $last->id !== $op->id) {
                throw new BusinessException('Seule la dernière opération peut être annulée.');
            }
            $label = "Annulation {$op->reference}";
            foreach ($op->items as $it) {
                if ($op->type === 'consign') {
                    $row = $this->lockHeld($d, $op->warehouse_id, [['product_id' => $it->product_id, 'quantity' => $it->quantity]])[$it->product_id];
                    $this->release($row, $it->quantity, $it->unit_net_price);
                    $this->stock->apply($op->warehouse_id, $it->product_id, $it->quantity, 'consign_return', $label, null, null, $op->reference);
                } else {
                    if ($op->type === 'return') {
                        // Ne pas reprendre ce qu'un transfert en route a déjà réservé
                        $this->checkAvailable($op->warehouse_id, $it->product_id, $it->quantity, Product::whereKey($it->product_id)->value('name') ?? 'produit');
                        $this->stock->apply($op->warehouse_id, $it->product_id, -$it->quantity, 'consign_out', $label, null, null, $op->reference);
                    }
                    $this->hold($d, $op->warehouse_id, $it->product_id, $it->quantity, $it->unit_net_price);
                }
            }
            $op->update(['cancelled_at' => now(), 'cancelled_by' => $user->id]);
            Audit::log('UPDATE', 'distributor_operations', $op->id, "{$label} ({$d->name})");
            Notify::send('distributor', 'warning', 'Opération distributeur annulée', "{$op->reference} ({$d->name}) a été annulée.", $op->warehouse_id, Notify::STOCK_ROLES);

            return $op->fresh('items');
        });
    }

    /** Solde dû par le distributeur (opérations non annulées), sur les magasins donnés (null = tous). */
    public function balance(Distributor $d, ?array $warehouseIds): float
    {
        $q = DB::table('distributor_operations')->where('distributor_id', $d->id)->whereNull('cancelled_at');
        if ($warehouseIds !== null) {
            $q->whereIn('warehouse_id', $warehouseIds);
        }

        return round((float) $q->sum('amount_due') - (float) $q->sum('amount_paid'));
    }

    /** Vrai si des distributeurs ont encore de la marchandise ou un solde non nul sur ce magasin. */
    public static function warehouseInUse(string $warehouseId): bool
    {
        if (DB::table('distributor_stock')->where('warehouse_id', $warehouseId)->where('quantity', '>', 0)->exists()) {
            return true;
        }
        $ops = DB::table('distributor_operations')->where('warehouse_id', $warehouseId)->whereNull('cancelled_at');

        return round((float) (clone $ops)->sum('amount_due') - (float) $ops->sum('amount_paid')) != 0;
    }

    public const WAREHOUSE_IN_USE = "Des distributeurs ont encore de la marchandise ou un solde sur ce magasin : faites les retours et versements d'abord.";

    /** Magasins centraux du périmètre de la personne (null = tous). */
    public static function warehouseScope(User $user): ?array
    {
        $scope = Permissions::storeScope($user);

        return $scope === null ? null : Store::whereIn('id', $scope)->where('kind', Store::KIND_WAREHOUSE)->pluck('id')->all();
    }

    /** @return array<array{product_id:string,quantity:int}> lignes fusionnées par produit */
    private function guard(User $user, Distributor $d, string $warehouseId, array $items, bool $itemsRequired): array
    {
        Permissions::require($user, 'distributors.manage');
        Permissions::requireStore($user, $warehouseId);
        if (! $d->is_active) {
            throw new BusinessException('Distributeur archivé.');
        }
        if (! Store::whereKey($warehouseId)->where('kind', Store::KIND_WAREHOUSE)->whereNull('deleted_at')->exists()) {
            throw new BusinessException('Choisissez un magasin central.');
        }
        $merged = [];
        foreach ($items as $it) {
            $q = (int) ($it['quantity'] ?? 0);
            if ($q < 0) {
                throw new BusinessException('Les quantités doivent être positives.');
            }
            if ($q > 0) {
                $merged[$it['product_id']] = ($merged[$it['product_id']] ?? 0) + $q;
            }
        }
        if ($itemsRequired && ! $merged) {
            throw new BusinessException('Ajoutez au moins un article.');
        }

        return array_map(fn ($pid, $q) => ['product_id' => (string) $pid, 'quantity' => $q], array_keys($merged), $merged);
    }

    /** Disponible au magasin = stock − quantités réservées par les transferts en route (comme TransferService). */
    private function checkAvailable(string $warehouseId, string $productId, int $quantity, string $name): void
    {
        $stock = (int) DB::table('inventory')->where('store_id', $warehouseId)->where('product_id', $productId)->lockForUpdate()->value('quantity');
        $reserved = (int) DB::table('transfer_items')
            ->join('stock_transfers', 'stock_transfers.id', '=', 'transfer_items.transfer_id')
            ->where('stock_transfers.status', 'in_transit')
            ->where('stock_transfers.source_store_id', $warehouseId)
            ->where('transfer_items.product_id', $productId)
            ->sum('transfer_items.quantity');
        if ($stock - $reserved < $quantity) {
            throw new BusinessException("Stock disponible insuffisant pour « {$name} » (".($stock - $reserved).').');
        }
    }

    /** @return array<string, DistributorStock> lignes en main verrouillées, chacune suffisante */
    private function lockHeld(Distributor $d, string $warehouseId, array $items): array
    {
        $rows = [];
        foreach ($items as $it) {
            $row = DistributorStock::where('distributor_id', $d->id)->where('warehouse_id', $warehouseId)
                ->where('product_id', $it['product_id'])->lockForUpdate()->first();
            $have = $row ? (int) $row->quantity : 0;
            if ($have < $it['quantity']) {
                $name = Product::whereKey($it['product_id'])->value('name') ?? 'produit';
                throw new BusinessException("Le distributeur n'a que {$have} unité(s) de « {$name} ».");
            }
            $rows[$it['product_id']] = $row;
        }

        return $rows;
    }

    /** Ajoute en main au prix net donné : moyenne pondérée arrondie à 2 décimales. */
    private function hold(Distributor $d, string $warehouseId, string $productId, int $quantity, float $net): void
    {
        DistributorStock::query()->insertOrIgnore([
            'id' => (string) \Illuminate\Support\Str::uuid7(), 'distributor_id' => $d->id, 'warehouse_id' => $warehouseId,
            'product_id' => $productId, 'quantity' => 0, 'unit_net_price' => 0, 'updated_at' => now(),
        ]);
        $row = DistributorStock::where('distributor_id', $d->id)->where('warehouse_id', $warehouseId)->where('product_id', $productId)->lockForUpdate()->firstOrFail();
        $q = (int) $row->quantity;
        $row->unit_net_price = $q > 0 ? round(($q * (float) $row->unit_net_price + $quantity * $net) / ($q + $quantity), 2) : round($net, 2);
        $row->quantity = $q + $quantity;
        $row->save();
    }

    /** Retire de la main ; `$net` donné (annulation d'un dépôt) : la moyenne retrouve sa valeur d'avant. */
    private function release(DistributorStock $row, int $quantity, ?float $net = null): void
    {
        $left = (int) $row->quantity - $quantity;
        if ($net !== null && $left > 0) {
            $row->unit_net_price = max(0, round(((int) $row->quantity * (float) $row->unit_net_price - $quantity * $net) / $left, 2));
        }
        $row->quantity = $left;
        if ($left === 0) {
            $row->unit_net_price = 0;
        }
        $row->save();
    }

    private function line(array $it, DistributorStock $row, Distributor $d): array
    {
        $rate = (float) $d->discount_rate;
        $net = (float) $row->unit_net_price;

        return [
            'product_id' => $it['product_id'], 'quantity' => $it['quantity'], 'discount_rate' => $rate, 'unit_net_price' => $net,
            'unit_price' => $rate < 100 ? round($net / (1 - $rate / 100), 2) : $net,
        ];
    }

    private function open(User $user, Distributor $d, string $warehouseId, string $type, ?string $notes): DistributorOperation
    {
        Distributor::whereKey($d->id)->lockForUpdate()->first();

        return DistributorOperation::create([
            'reference' => sprintf('DST-%06d', Counter::next('distributor')),
            'distributor_id' => $d->id, 'warehouse_id' => $warehouseId, 'type' => $type,
            'notes' => $notes ?: null, 'created_by' => $user->id,
        ]);
    }

    private function close(DistributorOperation $op, Distributor $d, string $title, string $message): DistributorOperation
    {
        Audit::log('INSERT', 'distributor_operations', $op->id, "{$title} {$op->reference} ({$d->name})");
        Notify::send('distributor', 'info', $title, $message, $op->warehouse_id, Notify::STOCK_ROLES);

        return $op->load('items');
    }

    private function units(array $items): int
    {
        return array_sum(array_column($items, 'quantity'));
    }
}
