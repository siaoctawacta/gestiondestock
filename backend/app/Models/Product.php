<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Facades\DB;

class Product extends Model
{
    use HasUuids;

    protected $attributes = ['is_active' => true, 'vat_rate' => 18, 'min_stock_level' => 5, 'brand' => '', 'packaging' => ''];

    protected $fillable = [
        'sku', 'barcode', 'name', 'brand', 'description', 'packaging', 'category_id', 'supplier_id',
        'purchase_price', 'selling_price', 'vat_rate', 'min_stock_level', 'image_url', 'is_active',
        'pack_size', 'pack_price', 'pack_barcode',
    ];

    protected function casts(): array
    {
        return [
            'purchase_price' => 'float',
            'selling_price' => 'float',
            'pack_size' => 'integer',
            'pack_price' => 'float',
            'vat_rate' => 'float',
            'min_stock_level' => 'integer',
            'is_active' => 'boolean',
        ];
    }

    /** Tables où un article laisse une trace : s'il y figure, on l'archive au lieu de le supprimer. */
    private const HISTORY = ['stock_movements', 'sale_items', 'transfer_items', 'sale_return_items'];

    /**
     * Articles qui ont un historique (mouvement, vente, transfert, retour) ou du stock.
     *
     * @param  list<string>|null  $ids  null : tous
     * @return array<string, true>
     */
    public static function withHistory(?array $ids = null): array
    {
        $out = [];
        foreach ([...self::HISTORY, 'inventory'] as $table) {
            $q = DB::table($table)->distinct()->when($ids !== null, fn ($w) => $w->whereIn('product_id', $ids));
            if ($table === 'inventory') {
                $q->where('quantity', '!=', 0);
            }
            foreach ($q->pluck('product_id') as $id) {
                $out[$id] = true;
            }
        }

        return $out;
    }

    public function category(): BelongsTo
    {
        return $this->belongsTo(Category::class);
    }

    /** Famille de la catégorie (cosmétique par défaut, y compris sans catégorie). */
    public function family(): string
    {
        return $this->category?->family ?? 'cosmetic';
    }

    public function hasHistory(): bool
    {
        return isset(self::withHistory([$this->id])[$this->id]);
    }
}
