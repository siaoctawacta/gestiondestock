<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/** Ligne rendue : remise en vente (retour en stock) ou non revendable (perte). */
class SaleReturnItem extends Model
{
    public $timestamps = false;

    protected $fillable = [
        'sale_return_id', 'product_id', 'product_name', 'quantity', 'unit_price', 'purchase_price', 'vat_rate', 'restock', 'refund_share',
    ];

    protected function casts(): array
    {
        return ['quantity' => 'int', 'unit_price' => 'float', 'purchase_price' => 'float', 'vat_rate' => 'float', 'restock' => 'bool', 'refund_share' => 'float'];
    }
}
