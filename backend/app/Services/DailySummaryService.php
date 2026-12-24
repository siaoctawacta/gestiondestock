<?php

namespace App\Services;

use App\Models\DailyReport;
use App\Models\Sale;
use App\Models\SaleReturn;
use App\Models\Store;
use App\Models\User;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Bilan d'une journée pour la direction : ventes, marge, articles écoulés, ruptures,
 * stocks faibles, produits à réapprovisionner, arrivages, transferts et déclarations.
 * Les calculs sont ceux de l'application (frontend/src/lib/analytics.ts).
 */
class DailySummaryService
{
    /** Couverture (en jours) en dessous de laquelle un produit est à réapprovisionner. */
    public const REORDER_DAYS = 7;

    /** Période de référence du rythme de vente, en jours. */
    public const PACE_DAYS = 30;

    /**
     * @param  array<string>|null  $storeIds  boutiques couvertes (null = tout le réseau)
     * @return array<string, mixed>
     */
    public function build(Carbon $date, ?array $storeIds = null): array
    {
        $day = $date->copy()->startOfDay();
        // Ventes, déclarations, ruptures et réassort : boutiques seulement ; le magasin central a sa propre rubrique
        $stores = Store::query()->shops()->whereNull('deleted_at')
            ->when($storeIds !== null, fn ($q) => $q->whereIn('id', $storeIds))
            ->orderBy('name')->get(['id', 'name', 'code']);
        $warehouseIds = Store::query()->warehouses()->whereNull('deleted_at')
            ->when($storeIds !== null, fn ($q) => $q->whereIn('id', $storeIds))->pluck('id')->all();
        $ids = $stores->pluck('id')->all();

        $sales = $this->sales($day, $ids);
        $returns = $this->returns($day, $ids);
        $total = $this->kpis($sales, $returns);
        $previous = $this->kpis($this->sales($day->copy()->subDay(), $ids), $this->returns($day->copy()->subDay(), $ids));
        $lastWeek = $this->kpis($this->sales($day->copy()->subWeek(), $ids), $this->returns($day->copy()->subWeek(), $ids));

        $stock = $this->stock($ids);
        $reports = DailyReport::query()->whereIn('store_id', $ids)->whereDate('report_date', $day->toDateString())->get()->keyBy('store_id');

        $perStore = $stores->map(function (Store $s) use ($sales, $returns, $stock, $reports) {
            $r = $reports->get($s->id);

            return [
                'id' => $s->id,
                'name' => $s->name,
                'code' => $s->code,
                ...$this->kpis($sales->where('store_id', $s->id), $returns->where('store_id', $s->id)),
                'out' => $stock['out']->where('store_id', $s->id)->count(),
                'low' => $stock['low']->where('store_id', $s->id)->count(),
                'report' => $r ? ['status' => $r->status, 'variance' => (float) $r->variance, 'variance_pct' => (float) $r->variance_pct] : null,
            ];
        })->values()->all();

        $cashiers = User::query()->whereIn('id', $sales->pluck('cashier_id')->unique())->get()->keyBy('id');
        $storeNames = $stores->pluck('name', 'id');

        $movements = DB::table('stock_movements')->whereIn('store_id', $ids)
            ->whereBetween('created_at', [$day, $day->copy()->endOfDay()]);

        return [
            'date' => $day->toDateString(),
            'label' => ucfirst($day->locale('fr')->isoFormat('dddd D MMMM YYYY')),
            'scope' => $storeIds === null ? 'Tout le réseau' : implode(', ', $stores->pluck('name')->all()),
            'total' => $total,
            'previous_day' => $previous,
            'last_week' => $lastWeek,
            'delta_previous_day' => $this->delta($total['revenue'], $previous['revenue']),
            'delta_last_week' => $this->delta($total['revenue'], $lastWeek['revenue']),
            'stores' => $perStore,
            'top_products' => $this->topProducts($sales),
            'top_cashiers' => $sales->groupBy('cashier_id')->map(fn ($list, $id) => [
                'name' => trim(($cashiers[$id]->first_name ?? '').' '.($cashiers[$id]->last_name ?? '')) ?: 'Compte supprimé',
                'store' => $storeNames[$list->first()->store_id] ?? '',
                'revenue' => round((float) $list->sum('total')),
                'count' => $list->count(),
            ])->sortByDesc('revenue')->take(3)->values()->all(),
            'stock' => [
                'value' => $stock['value'],
                'out_count' => $stock['out']->count(),
                'low_count' => $stock['low']->count(),
                'out' => $stock['out']->take(15)->values()->all(),
                'low' => $stock['low']->take(15)->values()->all(),
            ],
            'reorder' => $this->reorder($day, $ids, $stock['rows']),
            'arrivals' => [
                'units' => (int) (clone $movements)->where('type', 'entry')->sum('quantity'),
                'lines' => (clone $movements)->where('type', 'entry')->count(),
            ],
            'transfers' => [
                'received' => DB::table('stock_transfers')->whereIn('dest_store_id', $ids)->where('status', 'received')
                    ->whereBetween('received_at', [$day, $day->copy()->endOfDay()])->count(),
                'in_transit' => DB::table('stock_transfers')->where('status', 'in_transit')
                    ->where(fn ($q) => $q->whereIn('dest_store_id', $ids)->orWhereIn('source_store_id', $ids))->count(),
            ],
            'warehouse' => $this->warehouse($day, $warehouseIds),
            'distributors' => $this->distributors($day, $warehouseIds),
            'adjustments' => (int) abs((clone $movements)->where('type', 'adjustment')->where('quantity', '<', 0)->sum('quantity')),
            // Corrections d'erreurs de saisie faites ce jour-là, à part des arrivages et des ventes
            'corrections' => [
                'count' => (clone $movements)->where('type', 'correction')->distinct()->count('correction_id'),
                'plus' => (int) (clone $movements)->where('type', 'correction')->where('quantity', '>', 0)->sum('quantity'),
                'minus' => (int) abs((clone $movements)->where('type', 'correction')->where('quantity', '<', 0)->sum('quantity')),
            ],
        ];
    }

    /** Texte court de la notification dans l'application. */
    public function headline(array $s): string
    {
        $t = $s['total'];
        $parts = [
            'CA '.self::money($t['revenue']).($s['previous_day']['revenue'] > 0 ? ' ('.self::signedPct($s['delta_previous_day']).' vs veille)' : ''),
            $t['count'].' vente(s)',
            $t['units'].' article(s) vendu(s)',
            'marge '.self::money($t['margin']),
            $s['stock']['out_count'].' rupture(s)',
            $s['stock']['low_count'].' stock(s) faible(s)',
        ];
        if ($s['reorder'] !== []) {
            $parts[] = count($s['reorder']).' produit(s) à réapprovisionner';
        }

        return implode(' · ', $parts).'.';
    }

    /** Variables {{1}}…{{8}} du modèle WhatsApp « mm_bilan_jour ». */
    public function whatsappParams(array $s, string $url): array
    {
        $t = $s['total'];

        return [
            Carbon::parse($s['date'])->format('d/m/Y'),
            $s['scope'],
            self::money($t['revenue']),
            (string) $t['count'],
            self::money($t['margin']),
            (string) $s['stock']['out_count'],
            (string) count($s['reorder']),
            $url,
        ];
    }

    public static function money(float|int $v): string
    {
        return number_format((float) $v, 0, ',', ' ').' XOF';
    }

    public static function signedPct(float $v): string
    {
        return ($v >= 0 ? '+' : '−').number_format(abs($v), 0, ',', ' ').' %';
    }

    /** @return Collection<int, Sale> */
    private function sales(Carbon $day, array $storeIds): Collection
    {
        return Sale::query()->with('items', 'payments')
            ->whereIn('store_id', $storeIds)->whereIn('status', Sale::COUNTED)
            ->whereBetween('created_at', [$day->copy()->startOfDay(), $day->copy()->endOfDay()])
            ->get();
    }

    /** @return Collection<int, SaleReturn> retours faits ce jour-là (ils comptent le jour du retour, pas celui de la vente) */
    private function returns(Carbon $day, array $storeIds): Collection
    {
        return SaleReturn::query()->with('items')->whereIn('store_id', $storeIds)
            ->whereBetween('created_at', [$day->copy()->startOfDay(), $day->copy()->endOfDay()])
            ->get();
    }

    /** @return array<string, mixed> */
    private function kpis(Collection $sales, ?Collection $returns = null): array
    {
        $returns ??= collect();
        $revenue = (float) $sales->sum('total');
        $tax = (float) $sales->sum('tax_amount');
        $margin = $sales->sum(fn (Sale $s) => $this->margin($s));
        $count = $sales->count();
        $payments = ['cash' => 0.0, 'mobile_money' => 0.0, 'card' => 0.0];
        foreach ($sales as $s) {
            foreach ($s->payments as $p) {
                $payments[$p->method] = ($payments[$p->method] ?? 0) + (float) $p->amount;
            }
        }

        // Retours : montant rendu en espèces, perte (non revendable, au prix d'achat) et effet sur la marge HT
        $lines = $returns->flatMap->items;
        $refunded = (float) $returns->sum('refund_amount');
        $losses = (float) $lines->where('restock', false)->sum(fn ($i) => $i->purchase_price * $i->quantity);
        $impact = (float) $lines->sum(fn ($i) => $i->refund_share * 100 / (100 + $i->vat_rate) - ($i->restock ? $i->purchase_price * $i->quantity : 0));

        return [
            'revenue' => round($revenue),
            'count' => $count,
            'basket' => $count ? round($revenue / $count) : 0,
            'units' => (int) $sales->sum(fn (Sale $s) => $s->items->sum('quantity')),
            'discounts' => round((float) $sales->sum('discount_amount')),
            'points_discounts' => round((float) $sales->sum('points_discount')),
            'margin' => round($margin),
            'margin_rate' => $revenue - $tax > 0 ? round($margin / ($revenue - $tax) * 100, 1) : 0,
            'payments' => [...array_map('round', $payments), 'cash_net' => round($payments['cash'] - $refunded)],
            'returns_count' => $returns->count(),
            'returns_amount' => round($refunded),
            'losses' => round($losses),
            'net_revenue' => round($revenue - $refunded),
            'net_margin' => round($margin - $impact),
        ];
    }

    /** Marge HT d'une vente, remise et réduction par points réparties au prorata (identique à saleMargin() du frontend). */
    private function margin(Sale $s): float
    {
        $subtotal = (float) $s->items->sum('line_total');
        $ratio = $subtotal > 0 ? ($subtotal - (float) $s->discount_amount - (float) $s->points_discount) / $subtotal : 0;

        return (float) $s->items->sum(fn ($i) => ((float) $i->line_total * $ratio) / (1 + (float) $i->vat_rate / 100) - (float) $i->purchase_price * $i->quantity);
    }

    private function delta(float $current, float $previous): float
    {
        if ($previous <= 0) {
            return $current > 0 ? 100 : 0;
        }

        return round(($current - $previous) / $previous * 100, 1);
    }

    /** @return array<int, array<string, mixed>> */
    private function topProducts(Collection $sales): array
    {
        $rows = [];
        foreach ($sales as $s) {
            $subtotal = (float) $s->items->sum('line_total');
            $ratio = $subtotal > 0 ? ($subtotal - (float) $s->discount_amount - (float) $s->points_discount) / $subtotal : 0;
            foreach ($s->items as $i) {
                $r = $rows[$i->product_id] ?? ['name' => $i->product_name, 'quantity' => 0, 'revenue' => 0.0];
                $r['quantity'] += $i->quantity;
                $r['revenue'] += (float) $i->line_total * $ratio;
                $rows[$i->product_id] = $r;
            }
        }
        usort($rows, fn ($a, $b) => $b['revenue'] <=> $a['revenue']);

        return array_map(fn ($r) => [...$r, 'revenue' => round($r['revenue'])], array_slice($rows, 0, 5));
    }

    /**
     * Distributeurs (dépôt-vente) des magasins du périmètre : argent versé ce jour-là (hors chiffre d'affaires des boutiques),
     * ventes déclarées, solde total encore dû et valeur de la marchandise en main. Opérations annulées exclues.
     */
    private function distributors(Carbon $day, array $warehouseIds): ?array
    {
        if (! $warehouseIds) {
            return null;
        }
        $ops = DB::table('distributor_operations')->whereIn('warehouse_id', $warehouseIds)->whereNull('cancelled_at');
        $today = (clone $ops)->whereBetween('created_at', [$day, $day->copy()->endOfDay()])->get();
        $paid = $today->where('amount_paid', '>', 0);
        $names = DB::table('users')->whereIn('id', $paid->pluck('created_by')->filter()->unique())->get()
            ->mapWithKeys(fn ($u) => [$u->id => trim("{$u->first_name} {$u->last_name}")]);
        $byUser = $paid->groupBy('created_by')->map(fn ($g, $uid) => ['name' => $names[$uid] ?? '—', 'amount' => round($g->sum('amount_paid'))])
            ->sortByDesc('amount')->values()->all();

        return [
            'paid' => round($paid->sum('amount_paid')),
            'paid_count' => $paid->count(),
            'by_method' => [
                'cash' => round($paid->where('payment_method', 'cash')->sum('amount_paid')),
                'mobile_money' => round($paid->where('payment_method', 'mobile_money')->sum('amount_paid')),
            ],
            'by_user' => $byUser,
            'declared_due' => round($today->sum('amount_due')),
            'total_balance' => round((float) (clone $ops)->sum('amount_due') - (float) (clone $ops)->sum('amount_paid')),
            'held_value' => round((float) DB::table('distributor_stock')->whereIn('warehouse_id', $warehouseIds)->sum(DB::raw('quantity * unit_net_price'))),
        ];
    }

    /** @return array{rows: Collection, out: Collection, low: Collection, value: float} */
    /** Magasin central : valeur, ruptures, stocks faibles et arrivages du jour ; null si aucun magasin dans le périmètre. */
    private function warehouse(Carbon $day, array $warehouseIds): ?array
    {
        if (! $warehouseIds) {
            return null;
        }
        $stock = $this->stock($warehouseIds);
        $entries = DB::table('stock_movements')->whereIn('store_id', $warehouseIds)->where('type', 'entry')
            ->whereBetween('created_at', [$day, $day->copy()->endOfDay()]);

        return [
            'value' => $stock['value'],
            'out_count' => $stock['out']->count(),
            'low_count' => $stock['low']->count(),
            'arrivals_units' => (int) (clone $entries)->sum('quantity'),
            'arrivals_lines' => (clone $entries)->count(),
        ];
    }

    private function stock(array $storeIds): array
    {
        $rows = DB::table('inventory as i')
            ->join('products as p', 'p.id', '=', 'i.product_id')
            ->join('stores as s', 's.id', '=', 'i.store_id')
            ->whereIn('i.store_id', $storeIds)->where('p.is_active', true)
            ->select('i.store_id', 'i.product_id', 'i.quantity', 'p.name', 'p.purchase_price', 's.name as store',
                DB::raw('COALESCE(i.min_stock_level, p.min_stock_level) as min_level'))
            ->orderBy('i.quantity')->orderBy('p.name')
            ->get()
            ->map(fn ($r) => (object) [...(array) $r, 'quantity' => (int) $r->quantity, 'min_level' => (int) $r->min_level]);

        $item = fn ($r) => ['store_id' => $r->store_id, 'store' => $r->store, 'name' => $r->name, 'quantity' => $r->quantity, 'min' => $r->min_level];

        return [
            'rows' => $rows,
            'out' => $rows->filter(fn ($r) => $r->quantity <= 0)->map($item)->values(),
            'low' => $rows->filter(fn ($r) => $r->quantity > 0 && $r->quantity <= $r->min_level)->map($item)->values(),
            'value' => round((float) $rows->sum(fn ($r) => max(0, $r->quantity) * (float) $r->purchase_price)),
        ];
    }

    /** Produits dont le stock couvre moins de REORDER_DAYS jours au rythme des PACE_DAYS derniers jours. */
    private function reorder(Carbon $day, array $storeIds, Collection $rows): array
    {
        $sold = DB::table('sale_items as si')->join('sales as sa', 'sa.id', '=', 'si.sale_id')
            ->whereIn('sa.store_id', $storeIds)->whereIn('sa.status', Sale::COUNTED)
            ->whereBetween('sa.created_at', [$day->copy()->subDays(self::PACE_DAYS - 1)->startOfDay(), $day->copy()->endOfDay()])
            ->groupBy('sa.store_id', 'si.product_id')
            ->select('sa.store_id', 'si.product_id', DB::raw('SUM(si.quantity) as qty'))
            ->get()->keyBy(fn ($r) => $r->store_id.'|'.$r->product_id);

        return $rows->map(function ($r) use ($sold) {
            $qty = (int) ($sold[$r->store_id.'|'.$r->product_id]->qty ?? 0);
            if ($qty === 0) {
                return null;
            }
            $perDay = $qty / self::PACE_DAYS;
            $cover = max(0, $r->quantity) / $perDay;

            return $cover < self::REORDER_DAYS ? [
                'name' => $r->name,
                'store' => $r->store,
                'quantity' => $r->quantity,
                'per_day' => round($perDay, 1),
                'cover_days' => round($cover, 1),
                'suggested' => (int) max(0, ceil($perDay * 14 - $r->quantity)),
            ] : null;
        })->filter()->sortBy('cover_days')->take(10)->values()->all();
    }
}
