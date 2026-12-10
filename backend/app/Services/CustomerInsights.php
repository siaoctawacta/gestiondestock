<?php

namespace App\Services;

use App\Models\Customer;
use App\Models\CustomerContact;
use App\Models\Sale;
use App\Models\User;
use App\Support\Audit;
use App\Support\CustomerPresenter;
use App\Support\Permissions;
use App\Support\Phone;
use App\Support\SalesSettings;
use Carbon\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Meilleurs clients et relance des clients qui ne reviennent plus.
 * Un client est rattaché à la boutique de sa dernière vente comptée (toutes boutiques) :
 * un seul responsable l'appelle. Tout est calculé en requêtes groupées.
 */
class CustomerInsights
{
    public const PAUSE_DAYS = 30;

    public const RETURN_WINDOW_DAYS = 30;

    public const MIN_PURCHASES = 2;

    public const TOP_LIMIT = 1000;

    public const PERIODS = ['3m' => 3, '6m' => 6, '12m' => 12, 'all' => null];

    private const CHUNK = 5000;

    /**
     * Dernière vente comptée de chaque client (toutes boutiques).
     *
     * @return Collection<string, object{store_id: string, last_at: string, purchases: int}>
     */
    public function attachments(): Collection
    {
        $last = DB::table('sales')->whereIn('status', Sale::COUNTED)->whereNotNull('customer_id')->groupBy('customer_id')
            ->select('customer_id', DB::raw('MAX(created_at) as last_at'), DB::raw('COUNT(*) as purchases'));

        return DB::table('sales as s')
            ->joinSub($last, 'l', fn ($j) => $j->on('l.customer_id', '=', 's.customer_id')->on('l.last_at', '=', 's.created_at'))
            ->whereIn('s.status', Sale::COUNTED)
            ->orderBy('s.store_id')
            ->get(['s.customer_id', 's.store_id', 'l.last_at', 'l.purchases'])
            ->unique('customer_id')
            ->mapWithKeys(fn ($r) => [$r->customer_id => (object) ['store_id' => $r->store_id, 'last_at' => $r->last_at, 'purchases' => (int) $r->purchases]]);
    }

    /** Boutique de rattachement d'un client (null s'il n'a aucune vente comptée). */
    public function attachedStore(string $customerId): ?string
    {
        return Sale::where('customer_id', $customerId)->whereIn('status', Sale::COUNTED)
            ->orderByDesc('created_at')->orderBy('store_id')->value('store_id');
    }

    /**
     * Achats et montants nets des retours, ventes du périmètre seulement (toute la période et depuis $since).
     *
     * @param  list<string>  $ids
     * @param  list<string>|null  $scope
     * @return Collection<string, object{purchases: int, amount: float, period_purchases: int, period_amount: float}>
     */
    private function amounts(array $ids, ?array $scope, ?Carbon $since = null): Collection
    {
        // Par paquets : MySQL limite le nombre de paramètres d'une requête.
        if (count($ids) > self::CHUNK) {
            return collect(array_chunk($ids, self::CHUNK))->flatMap(fn ($part) => $this->amounts($part, $scope, $since));
        }
        $since ??= Carbon::create(1970);
        $sales = DB::table('sales')->whereIn('customer_id', $ids)->whereIn('status', Sale::COUNTED)
            ->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope))
            ->groupBy('customer_id')
            ->select('customer_id', DB::raw('COUNT(*) as n'), DB::raw('SUM(total) as amount'),
                DB::raw('SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) as pn'), DB::raw('SUM(CASE WHEN created_at >= ? THEN total ELSE 0 END) as pamount'))
            ->addBinding([$since, $since], 'select')
            ->get()->keyBy('customer_id');
        $refunds = DB::table('sale_returns as r')->join('sales as s', 's.id', '=', 'r.sale_id')
            ->whereIn('s.customer_id', $ids)->whereIn('s.status', Sale::COUNTED)
            ->when($scope !== null, fn ($q) => $q->whereIn('s.store_id', $scope))
            ->groupBy('s.customer_id')
            ->select('s.customer_id', DB::raw('SUM(r.refund_amount) as amount'), DB::raw('SUM(CASE WHEN s.created_at >= ? THEN r.refund_amount ELSE 0 END) as pamount'))
            ->addBinding([$since], 'select')
            ->get()->keyBy('customer_id');

        return collect($ids)->mapWithKeys(fn ($id) => [$id => (object) [
            'purchases' => (int) ($sales[$id]->n ?? 0),
            'amount' => (float) ($sales[$id]->amount ?? 0) - (float) ($refunds[$id]->amount ?? 0),
            'period_purchases' => (int) ($sales[$id]->pn ?? 0),
            'period_amount' => (float) ($sales[$id]->pamount ?? 0) - (float) ($refunds[$id]->pamount ?? 0),
        ]]);
    }

    /**
     * Clients rattachés au périmètre (ou à la boutique filtrée), non effacés.
     *
     * @return array{0: Collection<string, Customer>, 1: Collection<string, object>}
     */
    private function attachedCustomers(User $user, ?string $storeId): array
    {
        $scope = Permissions::storeScope($user);
        $att = $this->attachments()->filter(fn ($a) => ($scope === null || in_array($a->store_id, $scope, true)) && (! $storeId || $a->store_id === $storeId));
        $customers = $att->keys()->chunk(self::CHUNK)
            ->flatMap(fn ($part) => Customer::whereIn('id', $part->values())->whereNull('erased_at')->get())->keyBy('id');

        return [$customers, $att];
    }

    /** @return list<array<string, mixed>> */
    public function top(User $user, string $period, ?string $storeId): array
    {
        [$customers, $att] = $this->attachedCustomers($user, $storeId);
        $months = self::PERIODS[$period];
        $since = $months === null ? null : now()->subMonths($months);
        $amounts = $this->amounts($customers->keys()->all(), Permissions::storeScope($user), $since);

        $rows = $customers->filter(fn ($c) => $amounts[$c->id]->period_purchases > 0)
            ->sort(fn ($a, $b) => [$amounts[$b->id]->period_amount, (string) $a->name] <=> [$amounts[$a->id]->period_amount, (string) $b->name])
            ->take(self::TOP_LIMIT)->values();

        return $rows->map(function (Customer $c, int $i) use ($amounts, $att) {
            $a = $amounts[$c->id];

            return CustomerPresenter::present($c, [
                'purchases' => $a->purchases,
                'total_spent' => $a->amount,
                'last_purchase_at' => CustomerPresenter::dt($att[$c->id]->last_at),
                'rank' => $i + 1,
                'store_id' => $att[$c->id]->store_id,
                'period_purchases' => $a->period_purchases,
                'period_amount' => $a->period_amount,
                'basket' => round($a->period_amount / $a->period_purchases),
            ]);
        })->all();
    }

    /**
     * Groupe d'un client inactif : null s'il est en pause, sinon 1 (à rappeler échu), 2 (pas de réponse), 3 (le reste).
     * Seul un appel postérieur au dernier achat compte.
     */
    public static function group(?CustomerContact $last, string $lastPurchaseAt, Carbon $now): ?int
    {
        if (! $last || $last->created_at->lte(Carbon::parse($lastPurchaseAt))) {
            return 3;
        }
        $today = $now->copy()->startOfDay();

        return match ($last->result) {
            'reached' => $last->created_at->gt($now->copy()->subDays(self::PAUSE_DAYS)) ? null : 3,
            'call_back' => $last->call_back_on && $last->call_back_on->gt($today) ? null : 1,
            'no_answer' => 2,
            default => 3,
        };
    }

    /** @return array{customers: list<array<string, mixed>>, stats: array<string, int|float>} */
    public function toCall(User $user, ?string $storeId): array
    {
        $now = now();
        [$customers, $att] = $this->attachedCustomers($user, $storeId);
        $limit = $now->copy()->subDays(SalesSettings::inactiveDays());
        $inactive = $customers->filter(fn ($c) => $att[$c->id]->purchases >= self::MIN_PURCHASES && Carbon::parse($att[$c->id]->last_at)->lt($limit));
        $lastContacts = $inactive->keys()->chunk(self::CHUNK)->flatMap(function ($part) {
            $lastIds = CustomerContact::whereIn('customer_id', $part->values())->groupBy('customer_id')->selectRaw('MAX(id) as id')->pluck('id');

            return CustomerContact::with('user')->whereIn('id', $lastIds)->get();
        })->keyBy('customer_id');
        $amounts = $this->amounts($inactive->keys()->all(), Permissions::storeScope($user));

        $lost = 0;
        $rows = [];
        foreach ($inactive as $c) {
            if (! $c->contact_consent || $c->do_not_call_at) {
                $lost++;

                continue;
            }
            $last = $lastContacts[$c->id] ?? null;
            $group = self::group($last, $att[$c->id]->last_at, $now);
            if ($group === null) {
                continue;
            }
            $rows[] = ['c' => $c, 'group' => $group, 'last' => $last];
        }
        usort($rows, fn ($a, $b) => [$a['group'], $amounts[$b['c']->id]->amount, $att[$a['c']->id]->last_at]
            <=> [$b['group'], $amounts[$a['c']->id]->amount, $att[$b['c']->id]->last_at]);

        return [
            'customers' => array_map(fn ($r) => CustomerPresenter::present($r['c'], [
                'purchases' => $att[$r['c']->id]->purchases,
                'total_spent' => $amounts[$r['c']->id]->amount,
                'last_purchase_at' => CustomerPresenter::dt($att[$r['c']->id]->last_at),
                'store_id' => $att[$r['c']->id]->store_id,
                'days_since' => (int) Carbon::parse($att[$r['c']->id]->last_at)->startOfDay()->diffInDays($now->copy()->startOfDay()),
                'group' => $r['group'],
                'last_contact' => $r['last'] ? CustomerPresenter::contact($r['last']) : null,
            ]), $rows),
            'stats' => $this->stats($user, $storeId, $now) + ['callable' => count($rows), 'lost_without_consent' => $lost],
        ];
    }

    /** Appels des 30 derniers jours (boutique de l'appel dans le périmètre) et clients revenus acheter. */
    private function stats(User $user, ?string $storeId, Carbon $now): array
    {
        $scope = Permissions::storeScope($user);
        $calls = CustomerContact::where('created_at', '>=', $now->copy()->subDays(self::RETURN_WINDOW_DAYS))
            ->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope))
            ->when($storeId, fn ($q, $v) => $q->where('store_id', $v))
            ->orderBy('created_at')->orderBy('id')->get();
        $useful = $calls->whereIn('result', ['reached', 'call_back']);
        $sales = $useful->isEmpty() ? collect() : Sale::with('returns')->whereIn('customer_id', $useful->pluck('customer_id')->unique())
            ->whereIn('status', Sale::COUNTED)->where('created_at', '>', $useful->min('created_at'))->get();

        $returned = 0;
        $amount = 0.0;
        foreach ($useful->groupBy('customer_id') as $customerId => $list) {
            $own = $sales->where('customer_id', $customerId);
            foreach ($list as $call) {
                $end = $call->created_at->copy()->addDays(self::RETURN_WINDOW_DAYS);
                $in = $own->filter(fn ($s) => $s->created_at->gt($call->created_at) && $s->created_at->lte($end));
                if ($in->isNotEmpty()) {
                    $returned++;
                    $amount += $in->sum(fn ($s) => (float) $s->total - (float) $s->returns->sum('refund_amount'));

                    break;
                }
            }
        }

        return [
            'calls' => $calls->count(),
            'reached' => $calls->where('result', 'reached')->pluck('customer_id')->unique()->count(),
            'returned' => $returned,
            'returned_amount' => $amount,
        ];
    }

    /** Note un appel ; « Ne souhaite plus être appelé » retire l'accord et pose le refus. */
    public function addContact(User $user, string $customerId, ?string $result, ?string $callBackOn, ?string $note): CustomerContact
    {
        Permissions::require($user, 'customers.view');
        Permissions::require($user, 'customers.contact');
        if (! in_array($result, CustomerContact::RESULTS, true)) {
            throw new BusinessException('Résultat de l’appel obligatoire');
        }
        if ($callBackOn !== null && ($result !== 'call_back' || ! Carbon::parse($callBackOn)->startOfDay()->gt(now()->startOfDay()))) {
            throw new BusinessException('Date de rappel invalide');
        }
        $note = $note === null ? null : (trim(preg_replace('/\s+/u', ' ', $note)) ?: null);

        return DB::transaction(function () use ($user, $customerId, $result, $callBackOn, $note) {
            $c = Customer::whereKey($customerId)->whereNull('erased_at')->lockForUpdate()->firstOrFail();
            $store = $this->attachedStore($c->id);
            if (! $store || ! Permissions::inScope($user, $store)) {
                throw new BusinessException('Ce client n’est pas rattaché à vos boutiques');
            }
            $contact = CustomerContact::create([
                'customer_id' => $c->id, 'store_id' => $store, 'user_id' => $user->id,
                'result' => $result, 'call_back_on' => $callBackOn, 'note' => $note,
            ]);
            $label = $c->name ?: Phone::mask($c->phone);
            if ($result === 'do_not_call') {
                $c->update(['contact_consent' => false, 'consent_at' => null, 'do_not_call_at' => now(), 'do_not_call_by' => $user->id]);
                Audit::log('CUSTOMER_DO_NOT_CALL', 'customers', $c->id, "Ne souhaite plus être appelé : {$label}");
            }
            Audit::log('CUSTOMER_CONTACT', 'customers', $c->id, sprintf('Appel de relance (%s) : %s', CustomerPresenter::RESULT_LABELS[$result], $label));

            return $contact->load('user');
        });
    }
}
