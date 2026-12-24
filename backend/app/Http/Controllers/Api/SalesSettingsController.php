<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\PaymentProvider;
use App\Models\Store;
use App\Services\BusinessException;
use App\Support\Audit;
use App\Support\Permissions;
use App\Support\SalesSettings;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;

/** Paramètres de la caisse : lecture par tous, écriture par le Super Admin (settings.manage). */
class SalesSettingsController extends Controller
{
    public function show(): JsonResponse
    {
        return response()->json(self::payload());
    }

    public function update(Request $request): JsonResponse
    {
        Permissions::require($request->user(), 'settings.manage');
        $data = $request->validate([
            'max' => 'required|numeric|min:0|max:100',
            'supervisor_threshold' => 'required|numeric|min:0|lte:max',
            'cash' => 'required|boolean',
            'card' => 'required|boolean',
            'fields' => 'sometimes|array',
            'fields.customer_phone' => ['required_with:fields', Rule::in(SalesSettings::LEVELS)],
            'fields.customer_name' => ['required_with:fields', Rule::in(SalesSettings::LEVELS)],
            'fields.mobile_money_reference' => ['required_with:fields', Rule::in(SalesSettings::LEVELS)],
            'loyalty' => 'sometimes|array',
            'loyalty.enabled' => 'required_with:loyalty|boolean',
            'loyalty.xof_per_point' => 'required_with:loyalty|integer|min:1|max:10000000',
            'loyalty.point_value' => 'required_with:loyalty|integer|min:1|max:10000000',
            'loyalty.min_redeem' => 'required_with:loyalty|integer|min:0|max:10000000',
            'loyalty.supervisor_points' => 'present_with:loyalty|nullable|integer|min:0|max:10000000',
            'relance' => 'sometimes|array',
            'relance.inactive_days' => 'required_with:relance|integer',
            'relance.message' => 'sometimes|nullable|string',
        ]);
        if (isset($data['relance']) && ($data['relance']['inactive_days'] < 15 || $data['relance']['inactive_days'] > 365)) {
            throw new BusinessException('Délai avant relance : entre 15 et 365 jours');
        }
        $message = isset($data['relance']['message']) ? trim((string) $data['relance']['message']) : null;
        if ($message !== null && (mb_strlen($message) < 10 || mb_strlen($message) > 500)) {
            throw new BusinessException('Le message de relance doit faire entre 10 et 500 caractères.');
        }
        $fields = $data['fields'] ?? array_combine(SalesSettings::FIELDS, array_map(fn ($f) => SalesSettings::field($f), SalesSettings::FIELDS));
        $loyalty = $data['loyalty'] ?? SalesSettings::loyalty();
        if ($fields['customer_name'] === 'required' && $fields['customer_phone'] !== 'required') {
            throw new BusinessException('Le nom du client ne peut être obligatoire que si le téléphone l’est aussi');
        }
        if ($fields['customer_phone'] === 'hidden' && $fields['customer_name'] !== 'hidden') {
            throw new BusinessException('Le nom du client doit être masqué si le téléphone l’est');
        }
        if ($loyalty['enabled'] && $fields['customer_phone'] === 'hidden') {
            throw new BusinessException('La fidélité demande le téléphone du client : il ne peut pas être masqué');
        }
        $values = [
            'discount.supervisor_threshold' => $this->num($data['supervisor_threshold']),
            'discount.max' => $this->num($data['max']),
            'payment.cash_enabled' => (bool) $data['cash'],
            'payment.card_enabled' => (bool) $data['card'],
        ];
        $this->apply(function () use ($values, $data, $fields, $loyalty, $message) {
            foreach ($values as $key => $value) {
                SalesSettings::set($key, $value);
            }
            Audit::log('UPDATE', 'settings', null, sprintf(
                'Caisse : validation superviseur au-delà de %s %%, remise maximale %s %%, Espèces %s, Carte %s',
                SalesSettings::pct($values['discount.supervisor_threshold']), SalesSettings::pct($values['discount.max']),
                $values['payment.cash_enabled'] ? 'oui' : 'non', $values['payment.card_enabled'] ? 'oui' : 'non',
            ));
            if (isset($data['fields']) || isset($data['loyalty'])) {
                $this->applyCustomerSettings($fields, $loyalty);
            }
            if (isset($data['relance']) && (int) $data['relance']['inactive_days'] !== SalesSettings::inactiveDays()) {
                SalesSettings::set('customers.inactive_days', (int) $data['relance']['inactive_days']);
                Audit::log('UPDATE', 'settings', null, "Relance des clients : à rappeler après {$data['relance']['inactive_days']} jours sans achat");
            }
            if ($message !== null && $message !== SalesSettings::relanceMessage()) {
                SalesSettings::set('customers.relance_message', $message);
                Audit::log('UPDATE', 'settings', null, 'Relance des clients : message modifié');
            }
        });

        return response()->json(self::payload());
    }

    /**
     * @param  array<string, string>  $fields
     * @param  array<string, mixed>  $loyalty
     */
    private function applyCustomerSettings(array $fields, array $loyalty): void
    {
        $before = [SalesSettings::loyalty(), array_map(fn ($f) => SalesSettings::field($f), SalesSettings::FIELDS)];
        foreach (SalesSettings::FIELDS as $f) {
            SalesSettings::set("fields.$f", $fields[$f]);
        }
        $loyalty = [
            'enabled' => (bool) $loyalty['enabled'],
            'xof_per_point' => (int) $loyalty['xof_per_point'],
            'point_value' => (int) $loyalty['point_value'],
            'min_redeem' => (int) $loyalty['min_redeem'],
            'supervisor_points' => $loyalty['supervisor_points'] === null ? null : (int) $loyalty['supervisor_points'],
        ];
        foreach ($loyalty as $k => $v) {
            SalesSettings::set("loyalty.$k", $v);
        }
        $after = [SalesSettings::loyalty(), array_map(fn ($f) => SalesSettings::field($f), SalesSettings::FIELDS)];
        if ($before === $after) {
            return;
        }
        $label = ['hidden' => 'masqué', 'optional' => 'facultatif', 'required' => 'obligatoire'];
        Audit::log('UPDATE', 'settings', null, sprintf(
            'Caisse : téléphone client %s, nom client %s, référence Mobile Money %s ; fidélité %s (1 point pour %d XOF, point à %d XOF, minimum %d, validation au-delà de %s)',
            $label[$fields['customer_phone']], $label[$fields['customer_name']], $label[$fields['mobile_money_reference']],
            $loyalty['enabled'] ? 'active' : 'inactive', $loyalty['xof_per_point'], $loyalty['point_value'], $loyalty['min_redeem'],
            $loyalty['supervisor_points'] === null ? 'jamais' : $loyalty['supervisor_points'].' points',
        ));
    }

    public function storeProvider(Request $request): JsonResponse
    {
        Permissions::require($request->user(), 'settings.manage');
        $data = $request->validate([
            'name' => 'required|string|min:2|max:50',
            'color' => ['required', 'regex:/^#[0-9a-fA-F]{6}$/'],
        ]);
        $name = trim($data['name']);
        $code = mb_substr(Str::slug($name, '_'), 0, 30);
        if ($code === '' || in_array($code, SalesSettings::RESERVED_CODES, true)) {
            throw new BusinessException('Ce nom est réservé : choisissez-en un autre.');
        }
        $existing = PaymentProvider::where('code', $code)->first()
            ?? PaymentProvider::get()->first(fn ($p) => Str::slug($p->name, '_') === $code);
        if ($existing && ! $existing->is_active) {
            return response()->json([
                'message' => "L'opérateur {$existing->name} existe déjà, archivé : réactivez-le.",
                'archived_code' => $existing->code,
            ], 422);
        }
        if ($existing) {
            throw new BusinessException("L'opérateur {$existing->name} existe déjà.");
        }
        $provider = PaymentProvider::create([
            'code' => $code, 'name' => $name, 'color' => strtolower($data['color']), 'is_active' => true,
            'sort' => ((int) PaymentProvider::max('sort')) + 1,
        ]);
        SalesSettings::flush();
        Audit::log('INSERT', 'payment_providers', $code, "Opérateur Mobile Money ajouté : {$name}");

        return response()->json(self::provider($provider->fresh()), 201);
    }

    public function updateProvider(Request $request, string $code): JsonResponse
    {
        Permissions::require($request->user(), 'settings.manage');
        $provider = PaymentProvider::findOrFail($code);
        $data = $request->validate([
            'name' => 'sometimes|string|min:2|max:50',
            'color' => ['sometimes', 'regex:/^#[0-9a-fA-F]{6}$/'],
            'is_active' => 'sometimes|boolean',
            'sort' => 'sometimes|integer|min:0|max:999',
        ]);
        if (isset($data['name'])) {
            $data['name'] = trim($data['name']);
        }
        if (isset($data['color'])) {
            $data['color'] = strtolower($data['color']);
        }
        $this->apply(function () use ($provider, $data) {
            $provider->update($data);
            SalesSettings::flush();
            $what = match (true) {
                ($data['is_active'] ?? null) === false => 'archivé',
                ($data['is_active'] ?? null) === true => 'réactivé',
                default => 'modifié',
            };
            Audit::log('UPDATE', 'payment_providers', $provider->code, "Opérateur Mobile Money {$what} : {$provider->name}");
        });

        return response()->json(self::provider($provider->fresh()));
    }

    public function updateExclusions(Request $request, string $id): JsonResponse
    {
        Permissions::require($request->user(), 'settings.manage');
        $store = Store::whereKey($id)->whereNull('deleted_at')->firstOrFail();
        $known = array_merge(['cash', 'card'], PaymentProvider::pluck('code')->all());
        $data = $request->validate([
            'modes' => 'present|array',
            'modes.*' => ['string', 'distinct', Rule::in($known)],
        ]);
        $this->apply(function () use ($store, $data) {
            DB::table('store_payment_exclusions')->where('store_id', $store->id)->delete();
            DB::table('store_payment_exclusions')->insert(array_map(fn ($m) => ['store_id' => $store->id, 'mode' => $m], $data['modes']));
            SalesSettings::flush();
            Audit::log('UPDATE', 'store_payment_exclusions', $store->id, $data['modes']
                ? "Modes retirés à {$store->name} : ".implode(', ', $data['modes'])
                : "Tous les modes de paiement proposés à {$store->name}");
        });

        return response()->json(self::payload());
    }

    /** @return array<string, mixed> */
    public static function payload(): array
    {
        return [
            'discount' => ['supervisor_threshold' => SalesSettings::threshold(), 'max' => SalesSettings::max()],
            'methods' => ['cash' => SalesSettings::cashEnabled(), 'card' => SalesSettings::cardEnabled()],
            'providers' => SalesSettings::providers()->map(fn ($p) => self::provider($p))->values()->all(),
            'exclusions' => (object) SalesSettings::exclusions(),
            'fields' => array_combine(SalesSettings::FIELDS, array_map(fn ($f) => SalesSettings::field($f), SalesSettings::FIELDS)),
            'loyalty' => SalesSettings::loyalty(),
            'relance' => ['inactive_days' => SalesSettings::inactiveDays(), 'message' => SalesSettings::relanceMessage()],
        ];
    }

    /** @return array<string, mixed> */
    private static function provider(PaymentProvider $p): array
    {
        return ['code' => $p->code, 'name' => $p->name, 'color' => $p->color, 'is_active' => (bool) $p->is_active, 'sort' => (int) $p->sort];
    }

    /** Applique le changement puis vérifie que chaque boutique (ouverte ou fermée) garde un mode de paiement ; sinon tout est annulé. */
    private function apply(callable $change): void
    {
        try {
            DB::transaction(function () use ($change) {
                $change();
                SalesSettings::flush();
                // Boutiques fermées comprises : rouverte plus tard, elle doit avoir de quoi encaisser.
                foreach (Store::whereNull('deleted_at')->orderBy('name')->get() as $store) {
                    if (! SalesSettings::allowedModes($store->id)) {
                        throw new BusinessException("La boutique {$store->name} n'aurait plus aucun mode de paiement");
                    }
                }
            });
        } finally {
            SalesSettings::flush();
        }
    }

    private function num(mixed $v): float|int
    {
        $f = round((float) $v, 2);

        return floor($f) == $f ? (int) $f : $f;
    }
}
