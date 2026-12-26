<?php

namespace App\Services;

use App\Models\Sale;
use App\Models\User;
use App\Support\Audit;
use App\Support\Notify;
use App\Support\Permissions;
use Illuminate\Support\Facades\DB;

/**
 * Validation après coup des ventes du personnel de vente par le Responsable Boutique.
 * La vente est déjà encaissée : valider ou signaler ne touche ni la caisse ni le stock.
 */
class SaleReviewService
{
    /**
     * Valide les ventes à valider du périmètre ; les autres sont ignorées et comptées.
     *
     * @param  list<string>  $ids
     * @return array{validated: int, skipped: int}
     */
    public function validate(User $user, array $ids): array
    {
        Permissions::require($user, 'sales.validate');
        $ids = array_values(array_unique($ids));

        return DB::transaction(function () use ($user, $ids) {
            $rows = Sale::whereIn('id', $ids)->lockForUpdate()->get();
            $ok = $rows->filter(fn (Sale $s) => $s->review_status === 'pending' && Permissions::inScope($user, $s->store_id));
            if ($ok->isNotEmpty()) {
                Sale::whereIn('id', $ok->pluck('id'))->update(['review_status' => 'validated', 'reviewed_by' => $user->id, 'reviewed_at' => now()]);
                Audit::log('SALE_VALIDATE', 'sales', $ok->count() === 1 ? $ok->first()->id : null,
                    'Ventes validées : '.$ok->pluck('reference')->sort()->implode(', '));
            }

            return ['validated' => $ok->count(), 'skipped' => count($ids) - $ok->count()];
        });
    }

    public function flag(User $user, string $id, string $note): Sale
    {
        Permissions::require($user, 'sales.validate');
        $note = trim(preg_replace('/\s+/u', ' ', $note) ?? '');
        if (mb_strlen($note) < 3) {
            throw new BusinessException('Précisez le problème (3 caractères au moins).');
        }
        $note = mb_substr($note, 0, 255);

        return DB::transaction(function () use ($user, $id, $note) {
            $sale = Sale::whereKey($id)->lockForUpdate()->firstOrFail();
            Permissions::requireStore($user, $sale->store_id);
            if ($sale->review_status !== 'pending') {
                throw new BusinessException("Cette vente n'est plus à valider.");
            }
            $sale->update(['review_status' => 'flagged', 'reviewed_by' => $user->id, 'reviewed_at' => now(), 'review_note' => $note]);
            $by = trim($user->first_name.' '.mb_substr((string) $user->last_name, 0, 1)).'.';
            Notify::send('sale_flagged', 'warning', 'Vente signalée', "{$sale->reference} · {$note} · par {$by}",
                $sale->store_id, ['store_admin', 'super_admin'], link: '/sales?review=flagged');
            Audit::log('SALE_FLAG', 'sales', $sale->id, "Vente {$sale->reference} signalée : {$note}");

            return $sale->load('items', 'payments', 'customer', 'returns.items', 'returns.user');
        });
    }

    /** Ventes à valider dans le périmètre ; 0 sans le droit de valider. */
    public function pendingCount(User $user): int
    {
        if (! Permissions::can($user, 'sales.validate')) {
            return 0;
        }
        $scope = Permissions::storeScope($user);

        return Sale::where('review_status', 'pending')->when($scope !== null, fn ($q) => $q->whereIn('store_id', $scope))->count();
    }
}
