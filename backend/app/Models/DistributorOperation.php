<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/** Opération avec un distributeur : confié (consign), retour (return) ou versement (settlement). */
class DistributorOperation extends Model
{
    use HasUuids;

    const UPDATED_AT = null;

    protected $fillable = [
        'reference', 'distributor_id', 'warehouse_id', 'type', 'amount_due', 'amount_paid',
        'payment_method', 'payment_provider', 'notes', 'created_by', 'cancelled_at', 'cancelled_by',
    ];

    protected function casts(): array
    {
        return ['amount_due' => 'float', 'amount_paid' => 'float', 'cancelled_at' => 'datetime'];
    }

    public function items(): HasMany
    {
        return $this->hasMany(DistributorOperationItem::class, 'operation_id');
    }

    public function distributor(): BelongsTo
    {
        return $this->belongsTo(Distributor::class);
    }
}
