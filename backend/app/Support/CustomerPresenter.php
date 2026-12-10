<?php

namespace App\Support;

use App\Models\Customer;
use App\Models\CustomerContact;
use Carbon\Carbon;

/** Forme JSON d'un client et de ses appels de relance. */
class CustomerPresenter
{
    public const RESULT_LABELS = [
        'reached' => 'Joint',
        'no_answer' => 'Pas de réponse',
        'call_back' => 'À rappeler',
        'do_not_call' => 'Ne souhaite plus être appelé',
    ];

    /** @return array<string, mixed> */
    public static function present(Customer $c, array $extra = []): array
    {
        return [
            'id' => $c->id,
            'name' => $c->name,
            'phone' => $c->phone,
            'contact_consent' => (bool) $c->contact_consent,
            'consent_at' => $c->consent_at ? Present::dt($c->consent_at) : null,
            'do_not_call_at' => $c->do_not_call_at ? Present::dt($c->do_not_call_at) : null,
            'points' => (int) $c->points,
            'created_store_id' => $c->created_store_id,
            'created_at' => Present::dt($c->created_at),
            ...$extra,
        ];
    }

    /** Date SQL (chaîne) au format de l'API. */
    public static function dt(?string $value): ?string
    {
        return $value ? Present::dt(Carbon::parse($value)) : null;
    }

    /** @return array<string, mixed> */
    public static function contact(CustomerContact $k): array
    {
        return [
            'id' => (string) $k->id,
            'customer_id' => $k->customer_id,
            'store_id' => $k->store_id,
            'user_id' => $k->user_id,
            'user_name' => $k->user ? trim($k->user->first_name.' '.$k->user->last_name) : null,
            'result' => $k->result,
            'call_back_on' => $k->call_back_on?->format('Y-m-d'),
            'note' => $k->note,
            'created_at' => Present::dt($k->created_at),
        ];
    }
}
