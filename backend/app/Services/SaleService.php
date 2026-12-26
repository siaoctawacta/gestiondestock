<?php

namespace App\Services;

use App\Models\Customer;
use App\Models\Product;
use App\Models\Sale;
use App\Models\SaleReturn;
use App\Models\Store;
use App\Models\User;
use App\Support\Audit;
use App\Support\Counter;
use App\Support\Notify;
use App\Support\Permissions;
use App\Support\Phone;
use App\Support\SalesSettings;
use Illuminate\Support\Facades\DB;

/**
 * Encaissement. Les totaux sont recalculés ici à partir des prix du catalogue :
 * le poste de caisse n'envoie que les produits, les quantités et la remise.
 * Même calcul que frontend/src/data/logic.ts (computeSaleTotals).
 */
class SaleService
{
    public function __construct(private StockService $stock) {}

    /**
     * @param  array<array{product_id:string,quantity:int}>  $lines
     * @param  array<array<string,mixed>>  $payments
     * @param  array{phone?:?string,name?:?string,contact_consent?:?bool}|null  $customer
     */
    public function create(User $cashier, string $storeId, array $lines, float $discount, array $payments, ?string $supervisorId,
        ?array $customer = null, int $pointsUsed = 0): Sale
    {
        Permissions::require($cashier, 'pos');
        Permissions::requireStore($cashier, $storeId);

        $store = Store::whereKey($storeId)->whereNull('deleted_at')->where('is_active', true)->first();
        if (! $store) {
            throw new BusinessException('Boutique introuvable ou fermée.');
        }
        if ($store->isWarehouse()) {
            throw new BusinessException(Store::NO_SALES);
        }

        // Regroupe les lignes d'un même produit et d'une même unité (unité ou carton)
        $counts = [];
        foreach ($lines as $l) {
            $q = (int) $l['quantity'];
            $unit = ($l['unit'] ?? 'unit') === 'pack' ? 'pack' : 'unit';
            if ($q > 0) {
                $counts[$l['product_id']][$unit] = ($counts[$l['product_id']][$unit] ?? 0) + $q;
            }
        }
        if (! $counts) {
            throw new BusinessException('Le panier est vide.');
        }

        $products = Product::whereIn('id', array_keys($counts))->where('is_active', true)->get()->keyBy('id');
        if ($products->count() !== count($counts)) {
            throw new BusinessException('Un produit du panier est introuvable ou inactif.');
        }

        // Lignes du ticket ; le stock se compte en unités : un carton sort pack_size unités
        $saleLines = [];
        $qty = [];
        foreach ($counts as $pid => $byUnit) {
            $p = $products[$pid];
            foreach ($byUnit as $unit => $n) {
                if ($unit === 'pack') {
                    if (! $p->pack_size || ! $p->pack_price) {
                        throw new BusinessException('Ce produit ne se vend pas au carton.');
                    }
                    $units = $n * (int) $p->pack_size;
                    $saleLines[] = ['product' => $p, 'quantity' => $units, 'pack_size' => (int) $p->pack_size, 'packs' => $n,
                        'unit_price' => round((float) $p->pack_price / (int) $p->pack_size, 2), 'line_total' => (float) $p->pack_price * $n];
                } else {
                    $units = $n;
                    $saleLines[] = ['product' => $p, 'quantity' => $n, 'pack_size' => 1, 'packs' => null,
                        'unit_price' => (float) $p->selling_price, 'line_total' => (float) $p->selling_price * $n];
                }
                $qty[$pid] = ($qty[$pid] ?? 0) + $units;
            }
        }
        $subtotal = (float) array_sum(array_column($saleLines, 'line_total'));
        $discount = min(max(0, round($discount)), $subtotal);
        $total = $subtotal - $discount;
        $pct = $subtotal > 0 ? $discount / $subtotal * 100 : 0;

        // Plafond : personne ne le dépasse, Super Admin compris. Au-delà du seuil : un superviseur valide.
        $threshold = SalesSettings::threshold();
        $max = SalesSettings::max();
        if ($pct > $max + 1e-9) {
            throw new BusinessException('Remise maximale autorisée : '.SalesSettings::pct($max).' %');
        }
        $overThreshold = $pct > $threshold + 1e-9;
        if ($overThreshold && ! Permissions::can($cashier, 'discount.approve')) {
            $sup = $supervisorId ? User::find($supervisorId) : null;
            if (! $sup || ! $sup->isUsable() || ! Permissions::can($sup, 'discount.approve')) {
                throw new BusinessException('Remise supérieure à '.SalesSettings::pct($threshold).' % : validation superviseur requise.');
            }
        }

        // Client, points et référence Mobile Money (réglages du Super Admin)
        $client = $this->customerInput($customer);
        $loyalty = SalesSettings::loyalty();
        $pointsUsed = max(0, $pointsUsed);
        $pointsDiscount = 0.0;
        $pointsNeedApproval = false;
        if ($pointsUsed > 0) {
            if (! $loyalty['enabled']) {
                throw new BusinessException('Programme de fidélité inactif');
            }
            if (! $client) {
                throw new BusinessException('Téléphone du client obligatoire pour utiliser des points');
            }
            if ($pointsUsed < $loyalty['min_redeem']) {
                throw new BusinessException("Minimum {$loyalty['min_redeem']} points pour les utiliser");
            }
            $pointsDiscount = (float) ($pointsUsed * $loyalty['point_value']);
            if ($pointsDiscount > $total) {
                throw new BusinessException('La réduction par points dépasse le montant à payer');
            }
            $total -= $pointsDiscount;
            $sp = $loyalty['supervisor_points'];
            $pointsNeedApproval = $sp !== null && $pointsUsed > $sp;
            if ($pointsNeedApproval && ! Permissions::can($cashier, 'discount.approve')) {
                $sup = $supervisorId ? User::find($supervisorId) : null;
                if (! $sup || ! $sup->isUsable() || ! Permissions::can($sup, 'discount.approve')) {
                    throw new BusinessException("Plus de {$sp} points : validation d'un responsable requise");
                }
            }
        }
        $ratio = $subtotal > 0 ? $total / $subtotal : 0;

        $refLevel = SalesSettings::field('mobile_money_reference');
        foreach ($payments as $i => $p) {
            SalesSettings::assertPayment($store->id, $p);
            $ref = null;
            if (($p['method'] ?? null) === 'mobile_money' && $refLevel !== 'hidden') {
                $ref = strtoupper(preg_replace('/\s+/u', '', (string) ($p['reference'] ?? '')) ?? '');
                if ($ref === '') {
                    $ref = null;
                    if ($refLevel === 'required') {
                        throw new BusinessException('Référence Mobile Money obligatoire');
                    }
                } elseif (! preg_match('/^[A-Z0-9.\-]{4,40}$/', $ref)) {
                    throw new BusinessException('Référence Mobile Money invalide : 4 à 40 lettres, chiffres, tirets ou points');
                }
            }
            $payments[$i]['reference'] = $ref;
        }
        $seen = [];
        foreach ($payments as $p) {
            if ($p['reference'] === null) {
                continue;
            }
            $key = $p['provider'].'|'.$p['reference'];
            $used = DB::table('payments')->join('sales', 'sales.id', '=', 'payments.sale_id')
                ->where('payments.provider', $p['provider'])->where('payments.reference', $p['reference'])->value('sales.reference');
            if ($used || isset($seen[$key])) {
                throw new BusinessException('Référence déjà utilisée sur le ticket '.($used ?? 'en cours'));
            }
            $seen[$key] = true;
        }

        $paid = array_sum(array_map(fn ($p) => (float) ($p['amount'] ?? 0), $payments));
        if (round($paid) !== round($total)) {
            throw new BusinessException('Le montant réglé ne correspond pas au total.');
        }

        return DB::transaction(function () use ($cashier, $store, $qty, $saleLines, $subtotal, $discount, $total, $ratio, $pct, $overThreshold,
            $payments, $supervisorId, $client, $loyalty, $pointsUsed, $pointsDiscount, $pointsNeedApproval) {
            $buyer = $client ? $this->resolveCustomer($client, $cashier, $store->id) : null;
            if ($pointsUsed > 0 && (! $buyer || $buyer->points < $pointsUsed)) {
                throw new BusinessException('Solde de points insuffisant');
            }
            $earned = $buyer && $loyalty['enabled'] ? (int) floor($total / $loyalty['xof_per_point']) : 0;

            $code = str_replace('BTQ-', '', $store->code);
            $reference = sprintf('TK-%s-%06d', $code, Counter::next('sale'));

            $tax = 0.0;
            $items = [];
            foreach ($saleLines as $l) {
                $p = $l['product'];
                $tax += ($l['line_total'] * $ratio) * $p->vat_rate / (100 + $p->vat_rate);
                $items[] = [
                    'product_id' => $p->id,
                    'product_name' => $p->name,
                    'quantity' => $l['quantity'],
                    'unit_price' => $l['unit_price'],
                    'purchase_price' => $p->purchase_price,
                    'vat_rate' => $p->vat_rate,
                    'line_total' => $l['line_total'],
                    'pack_size' => $l['pack_size'],
                    'packs' => $l['packs'],
                ];
            }

            $sale = Sale::create([
                'reference' => $reference,
                'store_id' => $store->id,
                'cashier_id' => $cashier->id,
                'supervisor_id' => ($overThreshold || $pointsNeedApproval) && ! Permissions::can($cashier, 'discount.approve') ? $supervisorId : null,
                'customer_id' => $buyer?->id,
                'points_used' => $pointsUsed,
                'points_discount' => $pointsDiscount,
                'points_earned' => $earned,
                'subtotal' => $subtotal,
                'discount_amount' => $discount,
                'tax_amount' => round($tax),
                'total' => $total,
                'status' => 'completed',
                'review_status' => Permissions::can($cashier, 'sales.validate') ? null : 'pending',
            ]);
            $sale->items()->createMany($items);
            $sale->payments()->createMany(array_map(fn ($p) => [
                'method' => $p['method'],
                'provider' => ($p['method'] ?? null) === 'mobile_money' ? ($p['provider'] ?? null) : null,
                'amount' => (float) $p['amount'],
                'amount_received' => isset($p['amount_received']) ? (float) $p['amount_received'] : null,
                'change_given' => isset($p['change_given']) ? (float) $p['change_given'] : null,
                'reference' => $p['reference'],
            ], $payments));

            if ($buyer) {
                $this->movePoints($buyer, -$pointsUsed, 'redeem', $sale, $cashier);
                $this->movePoints($buyer, $earned, 'earn', $sale, $cashier);
            }

            foreach ($qty as $pid => $q) {
                $this->stock->apply($store->id, $pid, -$q, 'sale', null, null, null, $reference);
            }

            if ($overThreshold) {
                Audit::log('DISCOUNT', 'sales', $sale->id, sprintf('Remise de %s %% sur %s', number_format($pct, 1, ',', ' '), $reference));
            }
            if ($pointsNeedApproval) {
                $sup = $sale->supervisor_id ? User::find($sale->supervisor_id) : null;
                Audit::log('POINTS', 'sales', $sale->id, sprintf('%d points utilisés (%s XOF) sur %s par %s%s, client %s',
                    $pointsUsed, number_format($pointsDiscount, 0, ',', ' '), $reference, trim($cashier->first_name.' '.$cashier->last_name),
                    $sup ? ', validé par '.trim($sup->first_name.' '.$sup->last_name) : '', $buyer->name ?: $buyer->phone));
            }

            if ($sale->review_status === 'pending') {
                Notify::send('sale_pending', 'info', 'Vente à valider', sprintf('%s · %s XOF · par %s %s.', $reference,
                    number_format($total, 0, ',', ' '), $cashier->first_name, mb_substr((string) $cashier->last_name, 0, 1)),
                    $store->id, ['store_manager', 'store_admin'], link: '/sales?review=pending');
            }

            return $sale->load('items', 'payments', 'customer');
        });
    }

    /**
     * Contrôle ce que la caisse envoie sur le client, selon les niveaux réglés.
     *
     * @param  array<string, mixed>|null  $input
     * @return array{phone: string, name: ?string, consent: bool}|null
     */
    private function customerInput(?array $input): ?array
    {
        $phoneLevel = SalesSettings::field('customer_phone');
        $nameLevel = SalesSettings::field('customer_name');
        if ($phoneLevel === 'hidden') {
            return null;
        }
        $raw = trim((string) ($input['phone'] ?? ''));
        if ($raw === '') {
            if ($phoneLevel === 'required') {
                throw new BusinessException('Téléphone du client obligatoire');
            }

            return null;
        }
        $phone = Phone::normalize($raw);
        if ($phone === null) {
            throw new BusinessException('Numéro de téléphone invalide');
        }
        $name = $nameLevel === 'hidden' ? null : trim(preg_replace('/\s+/u', ' ', (string) ($input['name'] ?? '')) ?? '');
        if ($name !== null && $name !== '' && mb_strlen($name) < 2) {
            throw new BusinessException('Nom du client : 2 caractères au moins');
        }
        $name = $name === '' ? null : ($name === null ? null : mb_substr($name, 0, 100));
        if ($nameLevel === 'required' && $name === null) {
            $known = Customer::where('phone', $phone)->value('name');
            if (! $known) {
                throw new BusinessException('Nom du client obligatoire');
            }
        }

        return ['phone' => $phone, 'name' => $name, 'consent' => (bool) ($input['contact_consent'] ?? false)];
    }

    /**
     * Retrouve le client (ligne verrouillée jusqu'à la fin de la vente) ou le crée.
     * La caisse complète un nom vide et peut donner l'accord, jamais le retirer.
     *
     * @param  array{phone: string, name: ?string, consent: bool}  $client
     */
    private function resolveCustomer(array $client, User $cashier, string $storeId): Customer
    {
        $c = Customer::where('phone', $client['phone'])->lockForUpdate()->first();
        if (! $c) {
            $c = Customer::create([
                'phone' => $client['phone'], 'name' => $client['name'], 'points' => 0,
                'contact_consent' => $client['consent'], 'consent_at' => $client['consent'] ? now() : null,
                'created_store_id' => $storeId, 'created_by' => $cashier->id,
            ]);

            return Customer::whereKey($c->id)->lockForUpdate()->firstOrFail();
        }
        $changes = [];
        if (! $c->name && $client['name']) {
            $changes['name'] = $client['name'];
        }
        // Un client qui a demandé à ne plus être appelé ne redonne pas son accord en caisse (seul un admin lève le refus)
        if ($client['consent'] && ! $c->contact_consent && ! $c->do_not_call_at) {
            $changes += ['contact_consent' => true, 'consent_at' => now()];
        }
        if ($changes) {
            $c->update($changes);
        }

        return $c;
    }

    public function movePoints(Customer $c, int $delta, string $reason, ?Sale $sale, User $user, ?string $note = null): void
    {
        if ($delta === 0) {
            return;
        }
        $c->points += $delta;
        if ($c->points < 0) {
            throw new BusinessException('Solde de points insuffisant');
        }
        $c->save();
        DB::table('customer_points')->insert([
            'customer_id' => $c->id, 'sale_id' => $sale?->id, 'delta' => $delta, 'balance_after' => $c->points,
            'reason' => $reason, 'note' => $note, 'user_id' => $user->id, 'created_at' => now(),
        ]);
    }

    /** Total des ventes encaissées d'une boutique pour une journée, moins les retours du jour (montant théorique de caisse). */
    public static function dayTotal(string $storeId, string $date): float
    {
        $day = [$date.' 00:00:00', $date.' 23:59:59'];
        $sales = (float) Sale::where('store_id', $storeId)->whereIn('status', Sale::COUNTED)->whereBetween('created_at', $day)->sum('total');
        $refunds = (float) SaleReturn::where('store_id', $storeId)->whereBetween('created_at', $day)->sum('refund_amount');

        return $sales - $refunds;
    }
}
