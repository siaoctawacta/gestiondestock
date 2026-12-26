<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** Demande de retour préparée par le Chargé(e) de vente ; appliquée seulement à la validation. */
class ReturnRequest extends Model
{
    use HasUuids;

    const UPDATED_AT = null;

    protected $fillable = [
        'sale_id', 'store_id', 'requested_by', 'items', 'reason', 'reason_note', 'status',
        'decided_by', 'decided_at', 'decision_note', 'sale_return_id',
    ];

    protected function casts(): array
    {
        return ['items' => 'array', 'decided_at' => 'datetime'];
    }

    public function sale(): BelongsTo
    {
        return $this->belongsTo(Sale::class);
    }

    public function requester(): BelongsTo
    {
        return $this->belongsTo(User::class, 'requested_by');
    }

    public function decider(): BelongsTo
    {
        return $this->belongsTo(User::class, 'decided_by');
    }
}
