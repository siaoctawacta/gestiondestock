<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;

class Sale extends Model
{
    use HasUuids;

    const UPDATED_AT = null;

    /** Statuts comptés comme ventes de leur jour : une vente remboursée reste une vente, le retour compte à sa date. */
    public const COUNTED = ['completed', 'refunded'];

    protected $fillable = [
        'reference', 'store_id', 'cashier_id', 'supervisor_id', 'customer_id', 'subtotal', 'discount_amount', 'tax_amount', 'total', 'status',
        'points_used', 'points_discount', 'points_earned', 'review_status', 'reviewed_by', 'reviewed_at', 'review_note',
    ];

    protected function casts(): array
    {
        return ['subtotal' => 'float', 'discount_amount' => 'float', 'tax_amount' => 'float', 'total' => 'float',
            'points_used' => 'int', 'points_discount' => 'float', 'points_earned' => 'int', 'reviewed_at' => 'datetime'];
    }

    public function items(): HasMany
    {
        return $this->hasMany(SaleItem::class);
    }

    public function payments(): HasMany
    {
        return $this->hasMany(Payment::class);
    }

    public function returns(): HasMany
    {
        return $this->hasMany(SaleReturn::class)->orderBy('created_at');
    }

    /** Demande de retour en attente (au plus une par ticket). */
    public function pendingReturnRequest(): HasOne
    {
        return $this->hasOne(ReturnRequest::class)->where('status', 'pending');
    }

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Customer::class);
    }
}
