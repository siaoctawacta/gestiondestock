<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class StockTransfer extends Model
{
    use HasUuids;

    const UPDATED_AT = null;

    protected $fillable = ['reference', 'source_store_id', 'dest_store_id', 'status', 'notes', 'created_by', 'received_by', 'received_at', 'edited_at', 'corrected_at', 'corrected_by'];

    protected function casts(): array
    {
        return ['received_at' => 'datetime', 'edited_at' => 'datetime', 'corrected_at' => 'datetime'];
    }

    public function items(): HasMany
    {
        return $this->hasMany(TransferItem::class, 'transfer_id');
    }
}
