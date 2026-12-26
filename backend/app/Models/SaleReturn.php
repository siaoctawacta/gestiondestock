<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/** Retour de produits sur un ticket : remboursé en espèces le jour où il est fait. */
class SaleReturn extends Model
{
    use HasUuids;

    const UPDATED_AT = null;

    protected $fillable = [
        'reference', 'sale_id', 'store_id', 'user_id', 'reason', 'reason_note', 'refund_amount',
        'points_credited', 'points_debited', 'points_not_debited', 'requested_by',
    ];

    protected function casts(): array
    {
        return ['refund_amount' => 'float', 'points_credited' => 'int', 'points_debited' => 'int', 'points_not_debited' => 'int'];
    }

    public function items(): HasMany
    {
        return $this->hasMany(SaleReturnItem::class);
    }

    public function sale(): BelongsTo
    {
        return $this->belongsTo(Sale::class);
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
