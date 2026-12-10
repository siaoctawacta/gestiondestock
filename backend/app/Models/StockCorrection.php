<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/** Correction d'une erreur de saisie (entrée ou transfert) : valeurs avant et après, raison, auteur. */
class StockCorrection extends Model
{
    use HasUuids;

    const UPDATED_AT = null;

    protected $fillable = ['kind', 'movement_id', 'transfer_id', 'user_id', 'reason', 'before', 'after'];

    protected function casts(): array
    {
        return ['before' => 'array', 'after' => 'array'];
    }
}
