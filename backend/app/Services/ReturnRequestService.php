<?php

namespace App\Services;

use App\Models\ReturnRequest;
use App\Models\Sale;
use App\Models\SaleReturn;
use App\Models\User;
use App\Support\Audit;
use App\Support\Notify;
use App\Support\Permissions;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Support\Facades\DB;

/**
 * Demandes de retour : le Chargé(e) de vente prépare, le Responsable Boutique valide ou refuse.
 * Une demande ne touche ni le stock, ni la caisse, ni les points ; la validation applique le retour ce jour-là.
 */
class ReturnRequestService
{
    public function __construct(private ReturnService $returns) {}

    /**
     * @param  array<int, array{product_id: string, quantity: int, restock?: bool}>  $items
     */
    public function request(User $user, string $saleId, array $items, ?string $reason, ?string $note): ReturnRequest
    {
        Permissions::require($user, 'returns.request');
        $note = ReturnService::reasonNote($reason, $note);

        return DB::transaction(function () use ($user, $saleId, $items, $reason, $note) {
            $sale = Sale::whereKey($saleId)->lockForUpdate()->firstOrFail();
            Permissions::requireStore($user, $sale->store_id);
            if (ReturnRequest::where(['sale_id' => $sale->id, 'status' => 'pending'])->exists()) {
                throw new BusinessException('Une demande de retour est déjà en attente pour ce ticket.');
            }
            $lines = ReturnService::lines($sale, $items)['lines'];

            $req = ReturnRequest::create([
                'sale_id' => $sale->id, 'store_id' => $sale->store_id, 'requested_by' => $user->id,
                'items' => array_map(fn ($l) => ['product_id' => $l['line']->product_id, 'quantity' => $l['quantity'], 'restock' => $l['restock']], $lines),
                'reason' => $reason, 'reason_note' => $note, 'status' => 'pending',
            ]);
            $count = array_sum(array_column($lines, 'quantity'));
            Notify::send('return_request', 'info', 'Demande de retour',
                sprintf('%s · %d article(s) · par %s', $sale->reference, $count, self::short($user)),
                $sale->store_id, ['store_manager', 'store_admin'], link: '/sales?returns=pending');
            Audit::log('RETURN_REQUEST', 'sales', $sale->id, sprintf('Demande de retour sur %s : %d article(s)', $sale->reference, $count));

            return $this->fresh($req);
        });
    }

    /** Valide la demande : le retour est appliqué par le responsable ; en cas d'échec la demande reste en attente. */
    public function approve(User $user, string $id): SaleReturn
    {
        Permissions::require($user, 'returns.create');

        return DB::transaction(function () use ($user, $id) {
            $req = $this->pending($user, $id);
            $ret = $this->returns->create($user, $req->sale_id, $req->items, $req->reason, $req->reason_note, $req->requester);
            $req->update(['status' => 'approved', 'decided_by' => $user->id, 'decided_at' => now(), 'sale_return_id' => $ret->id]);
            $this->tell($req, 'Retour validé', sprintf('%s · %s XOF rendus · validé par %s', $ret->sale->reference,
                number_format($ret->refund_amount, 0, ',', ' '), self::short($user)));

            return $ret;
        });
    }

    public function reject(User $user, string $id, string $note): ReturnRequest
    {
        Permissions::require($user, 'returns.create');
        $note = trim(preg_replace('/\s+/u', ' ', $note) ?? '');
        if (mb_strlen($note) < 3) {
            throw new BusinessException('Précisez le motif du refus (3 caractères au moins).');
        }
        $note = mb_substr($note, 0, 255);

        return DB::transaction(function () use ($user, $id, $note) {
            $req = $this->pending($user, $id);
            $req->update(['status' => 'rejected', 'decided_by' => $user->id, 'decided_at' => now(), 'decision_note' => $note]);
            $this->tell($req, 'Retour refusé', sprintf('%s · %s · par %s', $req->sale->reference, $note, self::short($user)));
            Audit::log('RETURN_REJECT', 'sales', $req->sale_id, "Demande de retour sur {$req->sale->reference} refusée : {$note}");

            return $this->fresh($req);
        });
    }

    /** Le demandeur retire sa demande tant qu'elle est en attente. */
    public function cancel(User $user, string $id): ReturnRequest
    {
        return DB::transaction(function () use ($user, $id) {
            $req = ReturnRequest::whereKey($id)->lockForUpdate()->firstOrFail();
            if ($req->requested_by !== $user->id) {
                throw new AuthorizationException('Seul le demandeur peut annuler sa demande.');
            }
            if ($req->status !== 'pending') {
                throw new BusinessException("Cette demande n'est plus en attente.");
            }
            $req->update(['status' => 'cancelled', 'decided_by' => $user->id, 'decided_at' => now()]);
            Audit::log('RETURN_CANCEL', 'sales', $req->sale_id, "Demande de retour sur {$req->sale->reference} annulée");

            return $this->fresh($req);
        });
    }

    private function pending(User $user, string $id): ReturnRequest
    {
        $req = ReturnRequest::whereKey($id)->lockForUpdate()->firstOrFail();
        Permissions::requireStore($user, $req->store_id);
        if ($req->status !== 'pending') {
            throw new BusinessException("Cette demande n'est plus en attente.");
        }

        return $req;
    }

    private function tell(ReturnRequest $req, string $title, string $message): void
    {
        if ($req->requested_by) {
            Notify::send('return_decided', $req->status === 'approved' ? 'info' : 'warning', $title, $message,
                $req->store_id, null, $req->requested_by, link: '/sales');
        }
    }

    private function fresh(ReturnRequest $req): ReturnRequest
    {
        return $req->fresh(['sale.items', 'requester', 'decider']);
    }

    private static function short(User $u): string
    {
        return trim($u->first_name.' '.mb_substr((string) $u->last_name, 0, 1)).'.';
    }
}
