<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/** Opérateur Mobile Money (Mixx by Yas, Moov Money…). Jamais supprimé : archivé (is_active = false). */
class PaymentProvider extends Model
{
    protected $primaryKey = 'code';

    public $incrementing = false;

    protected $keyType = 'string';

    protected $fillable = ['code', 'name', 'color', 'is_active', 'sort'];

    protected function casts(): array
    {
        return ['is_active' => 'boolean', 'sort' => 'integer'];
    }
}
