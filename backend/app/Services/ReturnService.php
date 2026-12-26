<?php

namespace App\Services;

use App\Models\Customer;
use App\Models\Sale;
use App\Models\SaleReturn;
use App\Models\SaleItem;
use App\Models\SaleReturnItem;
use App\Models\Store;
use App\Models\User;
use App\Support\Audit;
use App\Support\Counter;
use App\Support\Permissions;
use Illuminate\Support\Facades\DB;

/**
 * Retour de produits sur un ticket : remboursement en espèces, stock remis ou perte, reprise et restitution des points.
 * Les montants et les points se calculent en cumul sur tous les retours du ticket, pour qu'un ticket rendu en entier
 * rende exactement ce qui a été payé, sans écart d'arrondi.
 */
class ReturnService
{
    public const REASONS = ['defective', 'wrong_product', 'reaction', 'other'];

    public function __construct(private StockService $stock, private SaleService $sales) {}

    /**
     * Motif obligatoire ; « autre » doit être précisé. Rend la précision nettoyée.
     *
     * @throws BusinessException
     */
    public static function reasonNote(?string $reason, ?string $note): ?string
    {
        if (! in_array($reason, self::REASONS, true)) {
            throw new BusinessException('Motif du retour obligatoire');
        }
        $note = trim(preg_replace('/\s+/u', ' ', (string) $note) ?? '');
        if ($reason === 'other' && mb_strlen($note) < 3) {
            throw new BusinessException('Précisez le motif du retour');
        }

        return $note === '' ? null : mb_substr($note, 0, 255);
    }

    /**
     * Lignes rendues, contrôlées contre ce qui a été vendu et déjà rendu sur le ticket (à appeler sous verrou de la vente).
     *
     * @param  array<int, array{product_id: string, quantity: int, restock?: bool}>  $items
     * @return array{lines: list<array{line: \App\Models\SaleItem, quantity: int, restock: bool}>, sold: \Illuminate\Support\Collection, previous: \Illuminate\Support\Collection, prevQty: \Illuminate\Support\Collection, prevGross: float}
     */
    public static function lines(Sale $sale, array $items): array
    {
        if ($sale->status === 'refunded') {
            throw new BusinessException('Vente déjà entièrement remboursée');
        }
        // Un produit peut figurer à l'unité et au carton : rendu en unités, au prix moyen payé par unité
        $sold = $sale->items()->get()->groupBy('product_id')->map(function ($rows) {
            $q = (int) $rows->sum('quantity');
            $first = $rows->first();

            return new SaleItem([
                'product_id' => $first->product_id, 'product_name' => $first->product_name, 'quantity' => $q,
                'unit_price' => $q > 0 ? round((float) $rows->sum('line_total') / $q, 2) : 0.0,
                'purchase_price' => $first->purchase_price, 'vat_rate' => $first->vat_rate,
            ]);
        });
        $previous = SaleReturn::where('sale_id', $sale->id)->get();
        $prevQty = SaleReturnItem::whereIn('sale_return_id', $previous->pluck('id'))
            ->groupBy('product_id')->select('product_id', DB::raw('SUM(quantity) as qty'))->pluck('qty', 'product_id');
        $prevGross = (float) SaleReturnItem::whereIn('sale_return_id', $previous->pluck('id'))->sum(DB::raw('unit_price * quantity'));

        $lines = [];
        $asked = [];
        foreach ($items as $it) {
            $q = (int) ($it['quantity'] ?? 0);
            if ($q <= 0) {
                continue;
            }
            $line = $sold[$it['product_id']] ?? null;
            if (! $line) {
                throw new BusinessException('Produit absent de ce ticket');
            }
            $asked[$line->product_id] = ($asked[$line->product_id] ?? 0) + $q;
            $rest = (int) $line->quantity - (int) ($prevQty[$line->product_id] ?? 0);
            if ($asked[$line->product_id] > $rest) {
                throw new BusinessException("Quantité rendue trop élevée pour {$line->product_name} : {$rest} au plus");
            }
            $lines[] = ['line' => $line, 'quantity' => $q, 'restock' => (bool) ($it['restock'] ?? true)];
        }
        if (! $lines) {
            throw new BusinessException('Choisissez au moins un produit à rendre');
        }

        return compact('lines', 'sold', 'previous', 'prevQty', 'prevGross');
    }

    /**
     * @param  array<int, array{product_id: string, quantity: int, restock?: bool}>  $items
     * @param  ?User  $requester  Chargé(e) de vente dont la demande est validée par $user
     */
    public function create(User $user, string $saleId, array $items, ?string $reason, ?string $note, ?User $requester = null): SaleReturn
    {
        Permissions::require($user, 'returns.create');
        $note = self::reasonNote($reason, $note);

        return DB::transaction(function () use ($user, $saleId, $items, $reason, $note, $requester) {
            $sale = Sale::whereKey($saleId)->lockForUpdate()->firstOrFail();
            Permissions::requireStore($user, $sale->store_id);
            ['lines' => $lines, 'sold' => $sold, 'previous' => $previous, 'prevQty' => $prevQty, 'prevGross' => $prevGross] = self::lines($sale, $items);

            $gross = array_sum(array_map(fn ($l) => (float) $l['line']->unit_price * $l['quantity'], $lines));
            $returned = (int) ($prevQty->sum() + array_sum(array_column($lines, 'quantity')));
            $final = $returned >= (int) $sold->sum('quantity');
            // Ticket rendu en entier : exactement ce qui a été payé, malgré l'arrondi des prix moyens (cartons)
            $g = $final ? (float) $sale->subtotal : $prevGross + $gross;
            $cum = fn (float $value) => $sale->subtotal > 0 ? round($value * $g / $sale->subtotal) : 0.0;
            $refund = $cum($sale->total) - (float) $previous->sum('refund_amount');
            $creditTarget = (int) ($cum($sale->points_used) - $previous->sum('points_credited'));
            $debitTarget = (int) ($cum($sale->points_earned) - $previous->sum('points_debited') - $previous->sum('points_not_debited'));

            $store = Store::findOrFail($sale->store_id);
            $reference = sprintf('RT-%s-%06d', str_replace('BTQ-', '', $store->code), Counter::next('return'));

            // Points : seulement pour un client non effacé ; d'abord rendus, puis repris sans descendre sous 0
            $customer = $sale->customer_id ? Customer::whereKey($sale->customer_id)->lockForUpdate()->first() : null;
            $credited = $debited = $notDebited = 0;
            if ($customer && ! $customer->erased_at) {
                $credited = max(0, $creditTarget);
                $this->sales->movePoints($customer, $credited, 'return_credit', $sale, $user, $reference);
                $debited = min(max(0, $debitTarget), (int) $customer->points);
                $notDebited = max(0, $debitTarget) - $debited;
                $this->sales->movePoints($customer, -$debited, 'return_debit', $sale, $user,
                    $notDebited > 0 ? "{$reference} · {$notDebited} points non repris, déjà utilisés" : $reference);
            }

            $ret = SaleReturn::create([
                'reference' => $reference, 'sale_id' => $sale->id, 'store_id' => $sale->store_id, 'user_id' => $user->id,
                'reason' => $reason, 'reason_note' => $note, 'refund_amount' => $refund, 'requested_by' => $requester?->id,
                'points_credited' => $credited, 'points_debited' => $debited, 'points_not_debited' => $notDebited,
            ]);

            // Part du montant rendu par ligne, au prorata ; la dernière ligne prend le reste
            $left = $refund;
            foreach ($lines as $i => $l) {
                $value = (float) $l['line']->unit_price * $l['quantity'];
                $share = $i === array_key_last($lines) ? $left : ($gross > 0 ? round($refund * $value / $gross) : 0.0);
                $left -= $share;
                $ret->items()->create([
                    'product_id' => $l['line']->product_id, 'product_name' => $l['line']->product_name, 'quantity' => $l['quantity'],
                    'unit_price' => $l['line']->unit_price, 'purchase_price' => $l['line']->purchase_price, 'vat_rate' => $l['line']->vat_rate,
                    'restock' => $l['restock'], 'refund_share' => $share,
                ]);
                if ($l['restock']) {
                    $this->stock->apply($sale->store_id, $l['line']->product_id, $l['quantity'], 'return', 'Retour client', null, null, $reference);
                }
            }

            if ($final) {
                $sale->update(['status' => 'refunded']);
            }

            Audit::log('RETURN', 'sales', $sale->id, sprintf('Retour %s sur %s : %s XOF rendus en espèces, %d points rendus, %d repris%s',
                $reference, $sale->reference, number_format($refund, 0, ',', ' '), $credited, $debited,
                $notDebited ? " ({$notDebited} non repris)" : '').($requester ? ', demandé par '.trim($requester->first_name.' '.$requester->last_name) : ''));

            return $ret->load('items', 'user', 'sale.customer');
        });
    }
}
