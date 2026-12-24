<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class DistributorOperationItem extends Model
{
    use HasUuids;

    public $timestamps = false;

    protected $fillable = ['operation_id', 'product_id', 'quantity', 'unit_price', 'discount_rate', 'unit_net_price'];

    protected function casts(): array
    {
        return ['quantity' => 'integer', 'unit_price' => 'float', 'discount_rate' => 'float', 'unit_net_price' => 'float'];
    }
}
