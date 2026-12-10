<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** Appel noté par un responsable pour relancer un client. */
class CustomerContact extends Model
{
    public const RESULTS = ['reached', 'no_answer', 'call_back', 'do_not_call'];

    public const UPDATED_AT = null;

    protected $fillable = ['customer_id', 'store_id', 'user_id', 'result', 'call_back_on', 'note'];

    protected function casts(): array
    {
        return ['call_back_on' => 'date:Y-m-d', 'created_at' => 'datetime'];
    }

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Customer::class);
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
