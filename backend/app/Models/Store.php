<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class Store extends Model
{
    use HasUuids;

    public const KIND_SHOP = 'shop';

    public const KIND_WAREHOUSE = 'warehouse';

    /** Message des refus de vente au magasin. */
    public const NO_SALES = 'Le magasin central ne fait pas de ventes.';

    protected $attributes = ['is_active' => true, 'kind' => self::KIND_SHOP];

    protected $fillable = ['code', 'name', 'kind', 'address', 'phone', 'email', 'region', 'manager_id', 'is_active', 'deleted_at'];

    protected function casts(): array
    {
        return ['is_active' => 'boolean', 'deleted_at' => 'datetime'];
    }

    public function isWarehouse(): bool
    {
        return $this->kind === self::KIND_WAREHOUSE;
    }

    /** Points de vente (boutiques). */
    public function scopeShops($query)
    {
        return $query->where('kind', self::KIND_SHOP);
    }

    /** Magasins (stock central). */
    public function scopeWarehouses($query)
    {
        return $query->where('kind', self::KIND_WAREHOUSE);
    }

    /** Le lieu est-il un magasin ? (identifiant inconnu : non) */
    public static function isWarehouseId(?string $id): bool
    {
        return $id !== null && self::whereKey($id)->value('kind') === self::KIND_WAREHOUSE;
    }
}
