<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

/** Client identifié par son téléphone normalisé (chiffres, indicatif compris). */
class Customer extends Model
{
    use HasUuids;

    protected $fillable = ['phone', 'name', 'contact_consent', 'consent_at', 'points', 'created_store_id', 'created_by', 'erased_at', 'do_not_call_at', 'do_not_call_by'];

    protected function casts(): array
    {
        return ['contact_consent' => 'bool', 'consent_at' => 'datetime', 'points' => 'int', 'erased_at' => 'datetime', 'do_not_call_at' => 'datetime'];
    }

    public function sales(): HasMany
    {
        return $this->hasMany(Sale::class);
    }

    /** Appels de relance, le plus récent d'abord. */
    public function contacts(): HasMany
    {
        return $this->hasMany(CustomerContact::class)->orderByDesc('created_at')->orderByDesc('id');
    }
}
