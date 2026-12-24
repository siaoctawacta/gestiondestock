<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/** Marchandise en main d'un distributeur, par magasin d'origine et produit, au prix net moyen. */
class DistributorStock extends Model
{
    use HasUuids;

    const CREATED_AT = null;

    protected $table = 'distributor_stock';

    protected $fillable = ['distributor_id', 'warehouse_id', 'product_id', 'quantity', 'unit_net_price'];

    protected function casts(): array
    {
        return ['quantity' => 'integer', 'unit_net_price' => 'float'];
    }
}
