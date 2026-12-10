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
        ]);
        $values = [
            'discount.supervisor_threshold' => $this->num($data['supervisor_threshold']),
            'discount.max' => $this->num($data['max']),
            'payment.cash_enabled' => (bool) $data['cash'],
            'payment.card_enabled' => (bool) $data['card'],
        ];
        $this->apply(function () use ($values) {
            foreach ($values as $key => $value) {
                SalesSettings::set($key, $value);
            }
            Audit::log('UPDATE', 'settings', null, sprintf(
                'Caisse : validation superviseur au-delà de %s %%, remise maximale %s %%, Espèces %s, Carte %s',
                SalesSettings::pct($values['discount.supervisor_threshold']), SalesSettings::pct($values['discount.max']),
                $values['payment.cash_enabled'] ? 'oui' : 'non', $values['payment.card_enabled'] ? 'oui' : 'non',
            ));
        });

        return response()->json(self::payload());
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
        $exclusions = [];
        foreach (SalesSettings::exclusions() as $storeId => $modes) {
            $exclusions[$storeId] = self::ordered($modes);
        }

        return [
            'discount' => ['supervisor_threshold' => SalesSettings::threshold(), 'max' => SalesSettings::max()],
            'methods' => ['cash' => SalesSettings::cashEnabled(), 'card' => SalesSettings::cardEnabled()],
            'providers' => SalesSettings::providers()->map(fn ($p) => self::provider($p))->values()->all(),
            'exclusions' => (object) $exclusions,
        ];
    }

    /** @return array<string, mixed> */
    private static function provider(PaymentProvider $p): array
    {
        return ['code' => $p->code, 'name' => $p->name, 'color' => $p->color, 'is_active' => (bool) $p->is_active, 'sort' => (int) $p->sort];
    }

    /** Ordre d'affichage : opérateurs (dans l'ordre de la caisse), puis Espèces, Carte. */
    private static function ordered(array $modes): array
    {
        $rank = array_flip(array_merge(SalesSettings::providers()->pluck('code')->all(), ['cash', 'card']));
        usort($modes, fn ($a, $b) => ($rank[$a] ?? 999) <=> ($rank[$b] ?? 999));

        return $modes;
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
