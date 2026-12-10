<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\Sale;
use App\Models\User;
use App\Services\BusinessException;
use App\Services\CustomerInsights;
use App\Support\Audit;
use App\Support\CustomerPresenter;
use App\Support\Permissions;
use App\Support\Phone;
use App\Support\Present;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Fichier clients. Un client est visible s'il a acheté dans une boutique du périmètre
 * de la personne, ou s'il y a été créé. La caisse n'a que la recherche par numéro (lookup).
 */
class CustomerController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'customers.view');
        $f = $request->validate([
            'q' => 'nullable|string|max:100',
            'consent' => 'nullable|boolean',
            'store_id' => 'nullable|uuid',
        ]);
        if (! empty($f['store_id'])) {
            Permissions::requireStore($user, $f['store_id']);
        }
        $scope = Permissions::storeScope($user);
        $salesIn = fn ($q) => $q->whereIn('status', Sale::COUNTED)->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope));

        $rows = $this->visible($user)
            ->when($f['q'] ?? null, function (Builder $q, string $v) {
                $digits = preg_replace('/\D+/', '', $v);
                $q->where(fn ($w) => $w->where('name', 'like', '%'.$v.'%')
                    ->when(strlen($digits) >= 2, fn ($w) => $w->orWhere('phone', 'like', '%'.$digits.'%')));
            })
            ->when(isset($f['consent']) && $f['consent'] !== null, fn ($q) => $q->where('contact_consent', (bool) $f['consent']))
            ->when($f['store_id'] ?? null, fn ($q, $v) => $q->whereHas('sales', fn ($s) => $s->where('store_id', $v)))
            ->withCount(['sales as purchases' => $salesIn])
            ->withSum(['sales as total_spent' => $salesIn], 'total')
            ->withMax(['sales as last_purchase_at' => $salesIn], 'created_at')
            ->orderBy('name')->limit(5000)->get();

        $rows = $rows->sortByDesc(fn ($c) => (string) $c->last_purchase_at)->values();
        // Total dépensé net des retours (montants rendus sur les ventes du périmètre)
        $refunds = DB::table('sale_returns as r')->join('sales as s', 's.id', '=', 'r.sale_id')
            ->whereIn('s.customer_id', $rows->pluck('id'))->whereIn('s.status', Sale::COUNTED)
            ->when($scope !== null, fn ($q) => $q->whereIn('s.store_id', $scope))
            ->groupBy('s.customer_id')->select('s.customer_id', DB::raw('SUM(r.refund_amount) as amount'))->pluck('amount', 'customer_id');

        return response()->json($rows->map(fn (Customer $c) => self::present($c, [
            'purchases' => (int) $c->purchases,
            'total_spent' => (float) ($c->total_spent ?? 0) - (float) ($refunds[$c->id] ?? 0),
            'last_purchase_at' => $c->last_purchase_at ? Present::dt(Carbon::parse($c->last_purchase_at)) : null,
        ])));
    }

    public function show(Request $request, string $id): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'customers.view');
        $c = $this->visible($user)->whereKey($id)->firstOrFail();
        $scope = Permissions::storeScope($user);
        $sales = Sale::with('items', 'payments', 'customer', 'returns.items', 'returns.user')->where('customer_id', $c->id)
            ->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope))
            ->orderByDesc('created_at')->limit(500)->get();
        $history = DB::table('customer_points as cp')
            ->leftJoin('sales as s', 's.id', '=', 'cp.sale_id')
            ->leftJoin('users as u', 'u.id', '=', 'cp.user_id')
            ->where('cp.customer_id', $c->id)
            ->where(fn ($q) => $q->whereNull('cp.sale_id')->when($scope !== null, fn ($q) => $q->orWhereIn('s.store_id', $scope), fn ($q) => $q->orWhereNotNull('cp.sale_id')))
            ->orderByDesc('cp.created_at')->orderByDesc('cp.id')->limit(500)
            ->get(['cp.delta', 'cp.balance_after', 'cp.reason', 'cp.note', 'cp.created_at', 's.reference as sale_reference', 'u.first_name', 'u.last_name']);

        return response()->json(self::present($c, [
            'purchases' => $sales->whereIn('status', Sale::COUNTED)->count(),
            'total_spent' => (float) $sales->whereIn('status', Sale::COUNTED)->sum(fn ($s) => $s->total - $s->returns->sum('refund_amount')),
            'last_purchase_at' => $sales->first() ? Present::dt($sales->first()->created_at) : null,
            'sales' => $sales->map(fn ($s) => Present::sale($s))->values()->all(),
            'contacts' => $c->contacts()->with('user')->when(Permissions::storeScope($user) !== null, fn ($q) => $q->whereIn('store_id', Permissions::storeScope($user)))->limit(200)->get()->map(fn ($k) => CustomerPresenter::contact($k))->values()->all(),
            'do_not_call_by_name' => $c->do_not_call_by ? User::whereKey($c->do_not_call_by)->get()->map(fn ($u) => trim($u->first_name.' '.$u->last_name))->first() : null,
            'points_history' => $history->map(fn ($h) => [
                'delta' => (int) $h->delta,
                'balance_after' => (int) $h->balance_after,
                'reason' => $h->reason,
                'note' => $h->note,
                'sale_reference' => $h->sale_reference,
                'user_name' => $h->first_name ? trim($h->first_name.' '.$h->last_name) : null,
                'created_at' => Present::dt(Carbon::parse($h->created_at)),
            ])->values()->all(),
        ]));
    }

    /** Meilleurs clients : montant net des retours sur la période, clients rattachés au périmètre. */
    public function top(Request $request, CustomerInsights $insights): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'customers.view');
        $f = $request->validate(['period' => 'nullable|in:3m,6m,12m,all', 'store_id' => 'nullable|uuid']);
        if (! empty($f['store_id'])) {
            Permissions::requireStore($user, $f['store_id']);
        }

        return response()->json($insights->top($user, $f['period'] ?? '12m', $f['store_id'] ?? null));
    }

    /** Clients qui ne reviennent plus, à rappeler, et chiffres des appels. */
    public function toCall(Request $request, CustomerInsights $insights): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'customers.view');
        $f = $request->validate(['store_id' => 'nullable|uuid']);
        if (! empty($f['store_id'])) {
            Permissions::requireStore($user, $f['store_id']);
        }

        return response()->json($insights->toCall($user, $f['store_id'] ?? null));
    }

    /** Note un appel de relance. */
    public function addContact(Request $request, string $id, CustomerInsights $insights): JsonResponse
    {
        $f = $request->validate([
            'result' => 'nullable|string|max:20',
            'call_back_on' => 'nullable|date_format:Y-m-d',
            'note' => 'nullable|string|max:255',
        ]);
        $k = $insights->addContact($request->user(), $id, $f['result'] ?? null, $f['call_back_on'] ?? null, $f['note'] ?? null);

        return response()->json(CustomerPresenter::contact($k), 201);
    }

    /** Recherche de la caisse : nom, solde et accord du numéro saisi, rien de plus. */
    public function lookup(Request $request): JsonResponse
    {
        Permissions::require($request->user(), 'pos');
        $phone = Phone::normalize((string) $request->query('phone', ''));
        if ($phone === null) {
            throw new BusinessException('Numéro de téléphone invalide');
        }
        $c = Customer::where('phone', $phone)->whereNull('erased_at')->first();

        return response()->json($c
            ? ['found' => true, 'name' => $c->name, 'points' => (int) $c->points, 'contact_consent' => (bool) $c->contact_consent, 'do_not_call' => $c->do_not_call_at !== null]
            : ['found' => false]);
    }

    public function store(Request $request): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'customers.edit');
        $data = $this->validated($request);
        $c = Customer::create([
            ...$data, 'points' => 0, 'consent_at' => $data['contact_consent'] ? now() : null,
            'created_store_id' => $user->store_id, 'created_by' => $user->id,
        ]);
        Audit::log('INSERT', 'customers', $c->id, 'Client ajouté : '.($c->name ?: Phone::mask($c->phone)));

        return response()->json(self::present($c->fresh(), ['purchases' => 0, 'total_spent' => 0.0, 'last_purchase_at' => null]), 201);
    }

    public function update(Request $request, string $id): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'customers.edit');
        $c = $this->visible($user)->whereKey($id)->firstOrFail();
        $data = $this->validated($request, $c->id);
        if ($data['contact_consent'] && $c->do_not_call_at) {
            throw new BusinessException('Ce client a demandé à ne plus être appelé');
        }
        if ($data['contact_consent'] !== $c->contact_consent) {
            $data['consent_at'] = $data['contact_consent'] ? now() : null;
        }
        $c->update($data);
        Audit::log('UPDATE', 'customers', $c->id, 'Fiche client modifiée : '.($c->name ?: Phone::mask($c->phone))
            .($c->wasChanged('contact_consent') ? ($c->contact_consent ? ' (accord donné)' : ' (accord retiré)') : ''));

        return response()->json(self::present($c->fresh()));
    }

    /** Lève le refus d'être appelé (« Clients : modifier ») et remet l'accord de recontact. */
    public function allowContact(Request $request, string $id): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'customers.edit');
        $c = $this->visible($user)->whereKey($id)->whereNull('erased_at')->firstOrFail();
        $c->update(['do_not_call_at' => null, 'do_not_call_by' => null, 'contact_consent' => true, 'consent_at' => now()]);
        Audit::log('CUSTOMER_ALLOW_CONTACT', 'customers', $c->id, 'Refus d’être appelé levé : '.($c->name ?: Phone::mask($c->phone)));

        return response()->json(self::present($c->fresh()));
    }

    /** Ajustement manuel du solde par le Super Admin, motif obligatoire. */
    public function adjustPoints(Request $request, string $id): JsonResponse
    {
        $user = $request->user();
        Permissions::require($user, 'settings.manage');
        $data = $request->validate([
            'delta' => 'required|integer|not_in:0|min:-100000000|max:100000000',
            'note' => 'required|string|min:3|max:255',
        ]);
        $c = DB::transaction(function () use ($id, $data, $user) {
            $c = Customer::whereKey($id)->whereNull('erased_at')->lockForUpdate()->firstOrFail();
            $balance = $c->points + (int) $data['delta'];
            if ($balance < 0) {
                throw new BusinessException('Le solde de points ne peut pas devenir négatif');
            }
            $c->update(['points' => $balance]);
            DB::table('customer_points')->insert([
                'customer_id' => $c->id, 'sale_id' => null, 'delta' => (int) $data['delta'], 'balance_after' => $balance,
                'reason' => 'adjust', 'note' => trim($data['note']), 'user_id' => $user->id, 'created_at' => now(),
            ]);
            Audit::log('POINTS', 'customers', $c->id, sprintf('Ajustement de %+d points (solde %d) pour %s : %s',
                $data['delta'], $balance, $c->name ?: Phone::mask($c->phone), trim($data['note'])));

            return $c;
        });

        return response()->json(self::present($c->fresh()));
    }

    /** Effacement des données personnelles (loi 2019-014) : la fiche reste, anonyme, avec ses ventes. */
    public function erase(Request $request, string $id): JsonResponse
    {
        Permissions::require($request->user(), 'settings.manage');
        $c = Customer::whereKey($id)->whereNull('erased_at')->firstOrFail();
        $label = $c->name ?: Phone::mask($c->phone);
        $c->update([
            'name' => null, 'phone' => 'X'.Str::lower(Str::random(19)), 'contact_consent' => false, 'consent_at' => null,
            'points' => 0, 'erased_at' => now(),
        ]);
        DB::table('customer_points')->where('customer_id', $c->id)->update(['note' => null]);
        DB::table('customer_contacts')->where('customer_id', $c->id)->update(['note' => null]);
        Audit::log('ERASE', 'customers', $c->id, "Données personnelles effacées : {$label}");

        return response()->json(['ok' => true]);
    }

    /** @return Builder<Customer> clients visibles par la personne (effacés exclus) */
    private function visible(User $user): Builder
    {
        $scope = Permissions::storeScope($user);

        return Customer::query()->whereNull('erased_at')
            ->when($scope !== null, fn ($q) => $q->where(fn ($w) => $w->whereIn('created_store_id', $scope)
                ->orWhereHas('sales', fn ($s) => $s->whereIn('store_id', $scope))));
    }

    /** @return array{phone: string, name: ?string, contact_consent: bool} */
    private function validated(Request $request, ?string $ignoreId = null): array
    {
        $data = $request->validate([
            'phone' => 'required|string|max:30',
            'name' => 'nullable|string|max:150',
            'contact_consent' => 'nullable|boolean',
        ]);
        $phone = Phone::normalize($data['phone']);
        if ($phone === null) {
            throw new BusinessException('Numéro de téléphone invalide');
        }
        if (Customer::where('phone', $phone)->when($ignoreId, fn ($q) => $q->whereKeyNot($ignoreId))->exists()) {
            throw new BusinessException('Ce numéro appartient déjà à un client');
        }
        $name = trim(preg_replace('/\s+/u', ' ', (string) ($data['name'] ?? '')) ?? '');
        if ($name !== '' && mb_strlen($name) < 2) {
            throw new BusinessException('Nom du client : 2 caractères au moins');
        }

        return ['phone' => $phone, 'name' => $name === '' ? null : mb_substr($name, 0, 100), 'contact_consent' => (bool) ($data['contact_consent'] ?? false)];
    }

    /**
     * @param  array<string, mixed>  $extra
     * @return array<string, mixed>
     */
    private static function present(Customer $c, array $extra = []): array
    {
        return CustomerPresenter::present($c, $extra);
    }
}
