<?php

namespace App\Support;

use App\Models\AppNotification;
use App\Models\AuditLog;
use App\Models\Category;
use App\Models\Customer;
use App\Models\DailyReport;
use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\ReturnRequest;
use App\Models\Sale;
use App\Models\SaleReturn;
use App\Models\StockCorrection;
use App\Models\StockMovement;
use App\Models\StockTransfer;
use App\Models\Store;
use App\Models\Supplier;
use App\Models\User;
use DateTimeInterface;
use Illuminate\Support\Facades\Auth;

/**
 * Format JSON des réponses, identique aux types TypeScript du frontend
 * (frontend/src/types/index.ts) : snake_case, dates ISO 8601, montants numériques.
 */
final class Present
{
    public static function dt(?DateTimeInterface $d): ?string
    {
        return $d?->format('Y-m-d\TH:i:s.v\Z');
    }

    public static function user(User $u): array
    {
        $extra = $u->relationLoaded('extraStores') ? $u->extraStores : $u->extraStores()->get();

        return [
            'id' => $u->id,
            'first_name' => $u->first_name,
            'last_name' => $u->last_name,
            'email' => $u->email,
            'phone' => $u->phone,
            'whatsapp_notifications' => (bool) $u->whatsapp_notifications,
            'role' => $u->role_id,
            'permissions' => Permissions::effective($u),
            'permission_overrides' => (object) Permissions::overrides($u),
            'store_id' => $u->store_id,
            'store_ids' => $extra->pluck('id')->values()->all(),
            'is_active' => (bool) $u->is_active,
            'last_login_at' => self::dt($u->last_login_at),
            'created_at' => self::dt($u->created_at),
            'deleted_at' => self::dt($u->deleted_at),
        ];
    }

    public static function store(Store $s): array
    {
        return [
            'id' => $s->id,
            'code' => $s->code,
            'name' => $s->name,
            'kind' => $s->kind ?? 'shop',
            'address' => $s->address,
            'phone' => $s->phone,
            'email' => $s->email,
            'region' => $s->region,
            'manager_id' => $s->manager_id,
            'is_active' => (bool) $s->is_active,
            'created_at' => self::dt($s->created_at),
            'deleted_at' => self::dt($s->deleted_at),
        ];
    }

    public static function category(Category $c): array
    {
        return ['id' => $c->id, 'name' => $c->name, 'code' => $c->code, 'parent_id' => $c->parent_id, 'family' => $c->family ?? 'cosmetic'];
    }

    public static function supplier(Supplier $s): array
    {
        return [
            'id' => $s->id, 'name' => $s->name, 'contact_name' => $s->contact_name,
            'phone' => $s->phone, 'email' => $s->email, 'address' => $s->address,
        ];
    }

    public static function product(Product $p, ?bool $deletable = null): array
    {
        return [
            'id' => $p->id,
            'sku' => $p->sku,
            'barcode' => $p->barcode,
            'name' => $p->name,
            'brand' => $p->brand,
            'description' => $p->description ?? '',
            'packaging' => $p->packaging,
            'category_id' => $p->category_id,
            'supplier_id' => $p->supplier_id,
            'purchase_price' => (float) $p->purchase_price,
            'selling_price' => (float) $p->selling_price,
            'family' => $p->family(),
            'pack_size' => $p->pack_size,
            'pack_price' => $p->pack_price === null ? null : (float) $p->pack_price,
            'pack_barcode' => $p->pack_barcode,
            'vat_rate' => (float) $p->vat_rate,
            'min_stock_level' => (int) $p->min_stock_level,
            'image_url' => $p->image_url,
            'is_active' => (bool) $p->is_active,
            'created_at' => self::dt($p->created_at),
            'deletable' => $deletable ?? ! $p->hasHistory(),
        ];
    }

    public static function inventory(InventoryItem $i): array
    {
        return [
            'id' => $i->id,
            'store_id' => $i->store_id,
            'product_id' => $i->product_id,
            'quantity' => (int) $i->quantity,
            'min_stock_level' => $i->min_stock_level,
            'updated_at' => self::dt($i->updated_at),
        ];
    }

    /**
     * @param  StockCorrection|null|false  $last  dernière correction de l'entrée (false : à chercher)
     */
    public static function movement(StockMovement $m, StockCorrection|null|false $last = false): array
    {
        if ($last === false) {
            $last = $m->type === 'entry'
                ? StockCorrection::where('movement_id', $m->id)->orderByDesc('created_at')->orderByDesc('id')->first() : null;
        }

        return [
            'id' => $m->id,
            'product_id' => $m->product_id,
            'store_id' => $m->store_id,
            'user_id' => $m->user_id,
            'type' => $m->type,
            'quantity' => (int) $m->quantity,
            'reason' => $m->reason,
            'lot_number' => $m->lot_number,
            'expiry_date' => $m->expiry_date?->format('Y-m-d'),
            'reference' => $m->reference,
            'created_at' => self::dt($m->created_at),
            'correction_id' => $m->correction_id,
            'corrected_at' => self::dt($last?->created_at),
            'corrected_by' => $last?->user_id,
            'current' => $last?->after,
        ];
    }

    /**
     * Dernière correction de chaque entrée de la liste, en une requête.
     *
     * @param  iterable<StockMovement>  $rows
     * @return array<string, StockCorrection>
     */
    public static function lastCorrections(iterable $rows): array
    {
        $ids = collect($rows)->where('type', 'entry')->pluck('id')->all();
        $out = [];
        foreach (array_chunk($ids, 1000) as $chunk) {
            foreach (StockCorrection::whereIn('movement_id', $chunk)->orderBy('created_at')->orderBy('id')->get() as $c) {
                $out[$c->movement_id] = $c;
            }
        }

        return $out;
    }

    public static function transfer(StockTransfer $t): array
    {
        return [
            'id' => $t->id,
            'reference' => $t->reference,
            'source_store_id' => $t->source_store_id,
            'dest_store_id' => $t->dest_store_id,
            'status' => $t->status,
            'notes' => $t->notes,
            'created_by' => $t->created_by,
            'received_by' => $t->received_by,
            'created_at' => self::dt($t->created_at),
            'received_at' => self::dt($t->received_at),
            'edited_at' => self::dt($t->edited_at),
            'corrected_at' => self::dt($t->corrected_at),
            'corrected_by' => $t->corrected_by,
            'items' => $t->items->map(fn ($i) => ['product_id' => $i->product_id, 'quantity' => (int) $i->quantity])->values()->all(),
        ];
    }

    public static function sale(Sale $s): array
    {
        return [
            'id' => $s->id,
            'reference' => $s->reference,
            'store_id' => $s->store_id,
            'cashier_id' => $s->cashier_id,
            'subtotal' => (float) $s->subtotal,
            'discount_amount' => (float) $s->discount_amount,
            'tax_amount' => (float) $s->tax_amount,
            'total' => (float) $s->total,
            'status' => $s->status,
            'created_at' => self::dt($s->created_at),
            'customer' => self::saleCustomer($s->customer),
            'points_used' => (int) $s->points_used,
            'points_discount' => (float) $s->points_discount,
            'points_earned' => (int) $s->points_earned,
            'review_status' => $s->review_status,
            'reviewed_by' => $s->reviewed_by,
            'reviewed_at' => self::dt($s->reviewed_at),
            'review_note' => $s->review_note,
            'return_request_pending' => $s->relationLoaded('pendingReturnRequest') ? $s->pendingReturnRequest !== null
                : $s->pendingReturnRequest()->exists(),
            'returned_amount' => (float) $s->returns->sum('refund_amount'),
            'returns' => $s->returns->map(fn ($r) => [
                'id' => $r->id,
                'reference' => $r->reference,
                'created_at' => self::dt($r->created_at),
                'refund_amount' => (float) $r->refund_amount,
                'user_name' => $r->user ? trim($r->user->first_name.' '.$r->user->last_name) : null,
            ])->values()->all(),
            'items' => $s->items->map(fn ($i) => [
                'product_id' => $i->product_id,
                'product_name' => $i->product_name,
                'quantity' => (int) $i->quantity,
                'returned_quantity' => (int) $s->returns->flatMap->items->where('product_id', $i->product_id)->sum('quantity'),
                'unit_price' => (float) $i->unit_price,
                'purchase_price' => (float) $i->purchase_price,
                'vat_rate' => (float) $i->vat_rate,
                'line_total' => (float) $i->line_total,
                'pack_size' => (int) ($i->pack_size ?? 1),
                'packs' => $i->packs === null ? null : (int) $i->packs,
            ])->values()->all(),
            'payments' => $s->payments->map(fn ($p) => [
                'method' => $p->method,
                'provider' => $p->provider,
                'amount' => (float) $p->amount,
                'amount_received' => $p->amount_received === null ? null : (float) $p->amount_received,
                'change_given' => $p->change_given === null ? null : (float) $p->change_given,
                'reference' => $p->reference,
            ])->values()->all(),
        ];
    }

    /** Client d'une vente : téléphone masqué sans le droit de consulter les clients ; client effacé = vente anonyme. */
    private static function saleCustomer(?Customer $c): ?array
    {
        return $c && ! $c->erased_at ? [
            'id' => $c->id,
            'name' => $c->name,
            'phone' => Permissions::can(Auth::user(), 'customers.view') ? $c->phone : Phone::mask($c->phone),
            'points' => (int) $c->points,
        ] : null;
    }

    public static function returnRequest(ReturnRequest $r): array
    {
        $names = $r->sale?->items->pluck('product_name', 'product_id') ?? collect();
        $name = fn (?User $u) => $u ? trim($u->first_name.' '.$u->last_name) : null;

        return [
            'id' => $r->id,
            'sale_id' => $r->sale_id,
            'sale_reference' => $r->sale?->reference,
            'store_id' => $r->store_id,
            'requested_by' => $r->requested_by,
            'requester_name' => $name($r->requester),
            'items' => array_map(fn ($i) => [
                'product_id' => $i['product_id'],
                'product_name' => $names[$i['product_id']] ?? null,
                'quantity' => (int) $i['quantity'],
                'restock' => (bool) ($i['restock'] ?? true),
            ], $r->items ?? []),
            'reason' => $r->reason,
            'reason_note' => $r->reason_note,
            'status' => $r->status,
            'decided_by' => $r->decided_by,
            'decider_name' => $name($r->decider),
            'decided_at' => self::dt($r->decided_at),
            'decision_note' => $r->decision_note,
            'sale_return_id' => $r->sale_return_id,
            'created_at' => self::dt($r->created_at),
        ];
    }

    public static function saleReturn(SaleReturn $r): array
    {
        return [
            'id' => $r->id,
            'reference' => $r->reference,
            'sale_id' => $r->sale_id,
            'sale_reference' => $r->sale?->reference,
            'store_id' => $r->store_id,
            'user_id' => $r->user_id,
            'user_name' => $r->user ? trim($r->user->first_name.' '.$r->user->last_name) : null,
            'reason' => $r->reason,
            'reason_note' => $r->reason_note,
            'refund_amount' => (float) $r->refund_amount,
            'points_credited' => (int) $r->points_credited,
            'points_debited' => (int) $r->points_debited,
            'points_not_debited' => (int) $r->points_not_debited,
            'created_at' => self::dt($r->created_at),
            'customer' => self::saleCustomer($r->sale?->customer),
            'items' => $r->items->map(fn ($i) => [
                'product_id' => $i->product_id,
                'product_name' => $i->product_name,
                'quantity' => (int) $i->quantity,
                'unit_price' => (float) $i->unit_price,
                'purchase_price' => (float) $i->purchase_price,
                'vat_rate' => (float) $i->vat_rate,
                'restock' => (bool) $i->restock,
                'refund_share' => (float) $i->refund_share,
            ])->values()->all(),
        ];
    }

    public static function report(DailyReport $r): array
    {
        // Retours faits après l'envoi du rapport : le montant attendu reste figé, ils sont signalés à part.
        $late = $r->submitted_at && in_array($r->status, ['submitted', 'validated'], true)
            ? SaleReturn::where('store_id', $r->store_id)
                ->whereBetween('created_at', [$r->report_date->format('Y-m-d').' 00:00:00', $r->report_date->format('Y-m-d').' 23:59:59'])
                ->where('created_at', '>', $r->submitted_at)->orderBy('created_at')->get(['reference', 'refund_amount'])
            : collect();

        return [
            'id' => $r->id,
            'store_id' => $r->store_id,
            'user_id' => $r->user_id,
            'report_date' => $r->report_date->format('Y-m-d'),
            'theoretical_amount' => (float) $r->theoretical_amount,
            'declared_amount' => (float) $r->declared_amount,
            'expenses_total' => (float) $r->expenses_total,
            'variance' => (float) $r->variance,
            'variance_pct' => (float) $r->variance_pct,
            'status' => $r->status,
            'notes' => $r->notes,
            'rejection_reason' => $r->rejection_reason,
            'validated_by' => $r->validated_by,
            'validated_at' => self::dt($r->validated_at),
            'created_at' => self::dt($r->created_at),
            'submitted_at' => self::dt($r->submitted_at),
            'late_returns' => ['amount' => (float) $late->sum('refund_amount'), 'references' => $late->pluck('reference')->all()],
            'expenses' => $r->expenses->map(fn ($e) => [
                'id' => $e->id, 'label' => $e->label, 'category' => $e->category, 'amount' => (float) $e->amount,
            ])->values()->all(),
        ];
    }

    public static function notification(AppNotification $n, bool $read): array
    {
        return [
            'id' => $n->id,
            'user_id' => $n->user_id,
            'store_id' => $n->store_id,
            'target_roles' => $n->target_roles,
            'type' => $n->type,
            'title' => $n->title,
            'message' => $n->message,
            'severity' => $n->severity,
            'read' => $read,
            'created_at' => self::dt($n->created_at),
        ];
    }

    public static function audit(AuditLog $a): array
    {
        return [
            'id' => $a->id,
            'user_id' => $a->user_id,
            'action' => $a->action,
            'entity' => $a->entity,
            'entity_id' => $a->entity_id,
            'details' => $a->details,
            'created_at' => self::dt($a->created_at),
        ];
    }
}
