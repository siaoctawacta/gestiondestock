<?php

namespace App\Support;

use App\Models\PaymentProvider;
use App\Services\BusinessException;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Paramètres de la caisse fixés par le Super Admin : seuil et plafond de remise,
 * Espèces et Carte, opérateurs Mobile Money, modes retirés à une boutique.
 * Lus une fois par requête (mémorisés dans le conteneur), relus après flush().
 */
final class SalesSettings
{
    public const DEFAULTS = [
        'discount.supervisor_threshold' => 15,
        'discount.max' => 100,
        'payment.cash_enabled' => true,
        'payment.card_enabled' => true,
    ];

    /** Codes de mode réservés : jamais utilisés comme code d'opérateur. */
    public const RESERVED_CODES = ['cash', 'card', 'mobile_money'];

    private const MEMO = 'mm.sales-settings';

    public static function get(string $key): mixed
    {
        $memo = self::memo();

        return array_key_exists($key, $memo['settings']) ? $memo['settings'][$key] : self::DEFAULTS[$key] ?? null;
    }

    public static function threshold(): float
    {
        return (float) self::get('discount.supervisor_threshold');
    }

    public static function max(): float
    {
        return (float) self::get('discount.max');
    }

    public static function cashEnabled(): bool
    {
        return (bool) self::get('payment.cash_enabled');
    }

    public static function cardEnabled(): bool
    {
        return (bool) self::get('payment.card_enabled');
    }

    /** @return Collection<int, PaymentProvider> opérateurs triés (ordre puis nom) */
    public static function providers(bool $activeOnly = false): Collection
    {
        $all = self::memo()['providers'];

        return $activeOnly ? $all->where('is_active', true)->values() : $all;
    }

    /** @return array<string, list<string>> modes retirés, par boutique (opérateurs dans l'ordre de la caisse, puis cash, card) */
    public static function exclusions(): array
    {
        return self::memo()['exclusions'];
    }

    /** @return list<string> modes utilisables dans la boutique : cash, card et codes d'opérateurs actifs */
    public static function allowedModes(string $storeId): array
    {
        $excluded = self::exclusions()[$storeId] ?? [];
        $modes = [];
        if (self::cashEnabled()) {
            $modes[] = 'cash';
        }
        if (self::cardEnabled()) {
            $modes[] = 'card';
        }
        foreach (self::providers(true) as $p) {
            $modes[] = $p->code;
        }

        return array_values(array_diff($modes, $excluded));
    }

    /**
     * @param  array<string, mixed>  $payment
     *
     * @throws BusinessException
     */
    public static function assertPayment(string $storeId, array $payment): void
    {
        $method = $payment['method'] ?? null;
        $mode = $method;
        if ($method === 'mobile_money') {
            $code = $payment['provider'] ?? null;
            if (! $code || ! self::providers(true)->contains('code', $code)) {
                throw new BusinessException('Opérateur Mobile Money inconnu ou archivé');
            }
            $mode = $code;
        }
        if (! in_array($mode, self::allowedModes($storeId), true)) {
            throw new BusinessException('Mode de paiement non proposé dans cette boutique');
        }
    }

    public static function set(string $key, mixed $value): void
    {
        DB::table('settings')->updateOrInsert(['key' => $key], ['value' => json_encode($value), 'updated_at' => now()]);
        self::flush();
    }

    /** Pourcentage écrit à la française, sans décimale inutile : 15, 12,5. */
    public static function pct(float $value): string
    {
        return rtrim(rtrim(number_format($value, 2, ',', ' '), '0'), ',');
    }

    public static function flush(): void
    {
        app()->forgetInstance(self::MEMO);
    }

    /** @return array{settings: array<string, mixed>, providers: Collection<int, PaymentProvider>, exclusions: array<string, list<string>>} */
    private static function memo(): array
    {
        if (app()->bound(self::MEMO)) {
            return app(self::MEMO);
        }
        $providers = PaymentProvider::orderBy('sort')->orderBy('name')->get();
        // Ordre stable quelle que soit la base : opérateurs (ordre de la caisse), puis Espèces, Carte
        $rank = array_flip(array_merge($providers->pluck('code')->all(), ['cash', 'card']));
        $exclusions = [];
        foreach (DB::table('store_payment_exclusions')->get() as $row) {
            $exclusions[$row->store_id][] = $row->mode;
        }
        foreach ($exclusions as &$modes) {
            usort($modes, fn ($a, $b) => ($rank[$a] ?? 999) <=> ($rank[$b] ?? 999) ?: strcmp($a, $b));
        }
        unset($modes);
        $memo = [
            'settings' => DB::table('settings')->pluck('value', 'key')->map(fn ($v) => json_decode($v, true))->all(),
            'providers' => $providers,
            'exclusions' => $exclusions,
        ];
        app()->instance(self::MEMO, $memo);

        return $memo;
    }
}
