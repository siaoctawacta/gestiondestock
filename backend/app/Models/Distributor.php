<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

/** Distributeur en dépôt-vente : reçoit la marchandise du magasin, la vend, rapporte l'argent. */
class Distributor extends Model
{
    use HasUuids;

    protected $fillable = ['name', 'contact_name', 'phone', 'address', 'discount_rate', 'is_active'];

    protected $attributes = ['is_active' => true, 'contact_name' => '', 'phone' => '', 'address' => '', 'discount_rate' => 0];

    protected function casts(): array
    {
        return ['discount_rate' => 'float', 'is_active' => 'boolean'];
    }

    public function operations(): HasMany
    {
        return $this->hasMany(DistributorOperation::class);
    }

    public function stock(): HasMany
    {
        return $this->hasMany(DistributorStock::class);
    }
}
