<?php

namespace Tests\Feature;

use App\Models\AppNotification;
use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\StockMovement;
use App\Models\Store;
use App\Models\User;
use App\Notifications\DailySummaryMail;
use App\Services\DailySummaryExcel;
use App\Services\DailySummaryService;
use App\Support\Permissions;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use App\Services\StockService;
use Tests\TestCase;

/** Corriger une entrée, modifier ou corriger un transfert, supprimer un produit créé par erreur. */
class StockCorrectionsTest extends TestCase
{
    use RefreshDatabase;

    private Store $agb;

    private Store $cac;

    private Store $ext;

    private Product $p1;

    private Product $p2;

    /** @var array<string, User> */
    private array $u = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(DemoCatalogSeeder::class);
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $this->cac = Store::where('code', 'BTQ-CAC')->firstOrFail();
        $this->ext = Store::create(['code' => 'BTQ-EXT', 'name' => 'Boutique Extérieure', 'is_active' => true]);
        [$this->p1, $this->p2] = Product::orderBy('sku')->take(2)->get()->all();

        $mk = fn (string $key, string $role, ?Store $store) => $this->u[$key] = User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]);
        $mk('admin', 'super_admin', null);
        $mk('respagb', 'store_manager', $this->agb);
        $mk('caisseagb', 'cashier', $this->agb);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]->fresh());

        return $this;
    }

    private function stock(Store $s, Product $p): int
    {
        return (int) InventoryItem::where('store_id', $s->id)->where('product_id', $p->id)->value('quantity');
    }

    /** Entrée saisie par le Super Admin ; renvoie le mouvement créé. */
    private function entry(Store $s, Product $p, int $qty): StockMovement
    {
        // Entrée en boutique d'avant le magasin central (historique) : écrite directement, l'API la refuse désormais
        $this->as('admin');
        DB::transaction(fn () => app(StockService::class)->apply($s->id, $p->id, $qty, 'entry', 'Réception marchandise', 'LOT-1', null, 'BL-1'));

        return StockMovement::where('type', 'entry')->orderByDesc('created_at')->orderByDesc('id')->firstOrFail();
    }

    private function correct(StockMovement $m, array $over = [], string $as = 'admin'): TestResponse
    {
        return $this->as($as)->postJson("/api/stock/entries/{$m->id}/correct", $over + [
            'store_id' => $m->store_id, 'product_id' => $m->product_id, 'quantity' => $m->quantity,
            'lot_number' => 'LOT-1', 'reference' => 'BL-1', 'reason' => 'Erreur de saisie',
        ]);
    }

    private function sell(Store $s, Product $p, int $qty): void
    {
        $this->as('admin')->postJson('/api/sales', [
            'store_id' => $s->id, 'items' => [['product_id' => $p->id, 'quantity' => $qty]], 'discount_amount' => 0,
            'payments' => [['method' => 'cash', 'amount' => $p->selling_price * $qty, 'amount_received' => $p->selling_price * $qty]],
        ])->assertCreated();
    }

    /** Remet le stock d'un article à zéro dans une boutique (pour partir d'un état connu). */
    private function zero(Store $s, Product $p): void
    {
        InventoryItem::where('store_id', $s->id)->where('product_id', $p->id)->update(['quantity' => 0]);
    }

    public function test_stock_correct_right_defaults_to_super_admin_only(): void
    {
        $this->assertSame(['super_admin'], array_keys(array_filter(Permissions::defaultMatrix(), fn ($p) => in_array('stock.correct', $p, true))));
        $m = $this->entry($this->agb, $this->p1, 5);
        $this->correct($m, ['quantity' => 6], 'respagb')->assertForbidden();
    }

    public function test_entry_quantity_correction_applies_delta(): void
    {
        $this->zero($this->agb, $this->p1);
        $m = $this->entry($this->agb, $this->p1, 12);
        $res = $this->correct($m, ['quantity' => 21, 'reason' => '12 saisi au lieu de 21'])->assertOk()->json();

        $this->assertSame(21, $this->stock($this->agb, $this->p1));
        $c = StockMovement::where('type', 'correction')->get();
        $this->assertCount(1, $c);
        $this->assertSame(9, $c[0]->quantity);
        $this->assertSame('12 saisi au lieu de 21', $c[0]->reason);
        $this->assertNotNull($res['corrected_at']);
        $this->assertSame(21, $res['current']['quantity']);
        $this->assertSame(12, $res['quantity']);
        $this->assertDatabaseHas('audit_logs', ['action' => 'CORRECT', 'entity_id' => $m->id]);
    }

    public function test_entry_product_and_store_change_moves_stock(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->zero($this->cac, $this->p2);
        $m = $this->entry($this->agb, $this->p1, 10);
        $this->correct($m, ['store_id' => $this->cac->id, 'product_id' => $this->p2->id])->assertOk();
        $this->assertSame(0, $this->stock($this->agb, $this->p1));
        $this->assertSame(10, $this->stock($this->cac, $this->p2));
    }

    public function test_entry_correction_refused_below_remaining_stock(): void
    {
        $this->zero($this->agb, $this->p1);
        $m = $this->entry($this->agb, $this->p1, 10);
        $this->sell($this->agb, $this->p1, 8);
        $this->correct($m, ['quantity' => 0])->assertStatus(422)
            ->assertJsonPath('message', "Stock insuffisant pour corriger « {$this->p1->name} » : 2 disponible(s) dans {$this->agb->name}");
        $this->assertSame(2, $this->stock($this->agb, $this->p1));
        $this->assertSame(0, StockMovement::where('type', 'correction')->count());
    }

    public function test_reserved_stock_counts_as_unavailable(): void
    {
        $this->zero($this->agb, $this->p1);
        $m = $this->entry($this->agb, $this->p1, 10);
        $this->as('admin')->postJson('/api/transfers', [
            'source_store_id' => $this->agb->id, 'dest_store_id' => $this->cac->id, 'items' => [['product_id' => $this->p1->id, 'quantity' => 6]],
        ])->assertCreated();
        $this->correct($m, ['quantity' => 2])->assertStatus(422)
            ->assertJsonPath('message', "Stock insuffisant pour corriger « {$this->p1->name} » : 4 disponible(s) dans {$this->agb->name}");
        $this->correct($m, ['quantity' => 6])->assertOk();
    }

    public function test_second_correction_starts_from_last_version(): void
    {
        $this->zero($this->agb, $this->p1);
        $m = $this->entry($this->agb, $this->p1, 12);
        $this->correct($m, ['quantity' => 21])->assertOk();
        $this->correct($m, ['quantity' => 15])->assertOk()->assertJsonPath('current.quantity', 15);
        $this->assertSame(15, $this->stock($this->agb, $this->p1));
        $this->assertSame(2, DB::table('stock_corrections')->where('movement_id', $m->id)->count());
    }

    public function test_correction_sends_no_arrival_notification(): void
    {
        $m = $this->entry($this->agb, $this->p1, 5);
        $before = AppNotification::where('type', 'stock_in')->count();
        $this->correct($m, ['quantity' => 9])->assertOk();
        $this->assertSame($before, AppNotification::where('type', 'stock_in')->count());
    }

    public function test_reason_required_and_only_entries_correctable(): void
    {
        $m = $this->entry($this->agb, $this->p1, 5);
        $this->correct($m, ['quantity' => 6, 'reason' => 'ab'])->assertStatus(422);
        $this->as('admin')->postJson('/api/stock/adjustments', [
            'store_id' => $this->agb->id, 'product_id' => $this->p1->id, 'quantity' => -1, 'reason' => 'breakage',
        ])->assertSuccessful();
        $adj = StockMovement::where('type', 'adjustment')->firstOrFail();
        $this->correct($adj, ['quantity' => 1])->assertStatus(422)
            ->assertJsonPath('message', 'Seules les entrées de marchandise se corrigent ici.');
    }

    public function test_delegate_correction_stays_in_scope(): void
    {
        $m = $this->entry($this->agb, $this->p1, 5);
        $this->as('admin')->putJson("/api/users/{$this->u['respagb']->id}/permissions", ['overrides' => ['stock.correct' => true]])->assertOk();
        $this->correct($m, ['store_id' => $this->cac->id], 'respagb')->assertForbidden()
            ->assertJsonPath('message', 'Cette boutique est hors de votre périmètre.');
        $this->correct($m, ['quantity' => 7], 'respagb')->assertOk();
    }

    /** Transfert expédié par le Super Admin ; renvoie son id. */
    private function ship(Store $from, Store $to, array $items): string
    {
        return $this->as('admin')->postJson('/api/transfers', [
            'source_store_id' => $from->id, 'dest_store_id' => $to->id,
            'items' => array_map(fn ($p, $q) => ['product_id' => $p->id, 'quantity' => $q], array_column($items, 0), array_column($items, 1)),
        ])->assertCreated()->json('id');
    }

    private function receive(string $id): void
    {
        $this->as('admin')->postJson("/api/transfers/{$id}/receive")->assertNoContent();
    }

    public function test_in_transit_transfer_edit_changes_items_and_dest(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->zero($this->agb, $this->p2);
        $this->entry($this->agb, $this->p1, 9);
        $this->entry($this->agb, $this->p2, 2);
        $id = $this->ship($this->agb, $this->cac, [[$this->p1, 5]]);
        $moves = StockMovement::count();
        $r = $this->as('admin')->putJson("/api/transfers/{$id}", [
            'dest_store_id' => $this->ext->id, 'reason' => 'Mauvaise boutique',
            'items' => [['product_id' => $this->p1->id, 'quantity' => 3], ['product_id' => $this->p2->id, 'quantity' => 1]],
        ])->assertOk();
        $r->assertJsonPath('dest_store_id', $this->ext->id)->assertJsonPath('status', 'in_transit');
        $this->assertNotNull($r->json('edited_at'));
        $this->assertCount(2, $r->json('items'));
        $this->assertSame($moves, StockMovement::count());
        $this->assertSame(1, DB::table('stock_corrections')->where('transfer_id', $id)->where('kind', 'transfer')->count());
        $this->as('admin')->putJson("/api/transfers/{$id}", [
            'dest_store_id' => $this->ext->id, 'reason' => 'Tout le stock',
            'items' => [['product_id' => $this->p1->id, 'quantity' => 9]],
        ])->assertOk();
    }

    public function test_in_transit_edit_checks_available_excluding_itself(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->entry($this->agb, $this->p1, 10);
        $id = $this->ship($this->agb, $this->cac, [[$this->p1, 6]]);
        $this->ship($this->agb, $this->ext, [[$this->p1, 3]]);
        $body = fn (int $q) => ['dest_store_id' => $this->cac->id, 'reason' => 'Erreur', 'items' => [['product_id' => $this->p1->id, 'quantity' => $q]]];
        $this->as('admin')->putJson("/api/transfers/{$id}", $body(8))->assertStatus(422);
        $this->as('admin')->putJson("/api/transfers/{$id}", $body(7))->assertOk();
    }

    private function correctTransfer(string $id, Store $dest, array $items): TestResponse
    {
        return $this->as('admin')->postJson("/api/transfers/{$id}/correct", [
            'dest_store_id' => $dest->id, 'reason' => 'Erreur de saisie',
            'items' => array_map(fn ($it) => ['product_id' => $it[0]->id, 'quantity' => $it[1]], $items),
        ]);
    }

    public function test_received_transfer_quantity_correction_moves_both_stores(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->zero($this->cac, $this->p1);
        $this->entry($this->agb, $this->p1, 10);
        $id = $this->ship($this->agb, $this->cac, [[$this->p1, 10]]);
        $this->receive($id);
        $this->correctTransfer($id, $this->cac, [[$this->p1, 8]])->assertOk()->assertJsonPath('items.0.quantity', 8);
        $this->assertSame(2, $this->stock($this->agb, $this->p1));
        $this->assertSame(8, $this->stock($this->cac, $this->p1));
        $this->assertSame(2, StockMovement::where('type', 'correction')->count());
    }

    public function test_received_transfer_dest_change_moves_three_stores(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->zero($this->cac, $this->p1);
        $this->entry($this->agb, $this->p1, 10);
        $id = $this->ship($this->agb, $this->cac, [[$this->p1, 10]]);
        $this->receive($id);
        $this->correctTransfer($id, $this->ext, [[$this->p1, 10]])->assertOk()->assertJsonPath('dest_store_id', $this->ext->id);
        $this->assertSame(0, $this->stock($this->agb, $this->p1));
        $this->assertSame(0, $this->stock($this->cac, $this->p1));
        $this->assertSame(10, $this->stock($this->ext, $this->p1));
    }

    public function test_received_transfer_dest_change_refused_when_old_dest_sold(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->zero($this->cac, $this->p1);
        $this->entry($this->agb, $this->p1, 10);
        $id = $this->ship($this->agb, $this->cac, [[$this->p1, 10]]);
        $this->receive($id);
        $this->sell($this->cac, $this->p1, 4);
        $this->correctTransfer($id, $this->ext, [[$this->p1, 10]])->assertStatus(422)
            ->assertJsonPath('message', "Stock insuffisant pour corriger « {$this->p1->name} » : 6 disponible(s) dans {$this->cac->name}");
        $this->assertSame(6, $this->stock($this->cac, $this->p1));
        $this->assertSame(0, $this->stock($this->ext, $this->p1));
    }

    public function test_received_transfer_can_go_to_zero(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->zero($this->cac, $this->p1);
        $this->entry($this->agb, $this->p1, 10);
        $id = $this->ship($this->agb, $this->cac, [[$this->p1, 10]]);
        $this->receive($id);
        $r = $this->correctTransfer($id, $this->cac, [[$this->p1, 0]])->assertOk()
            ->assertJsonPath('status', 'received')->assertJsonPath('items.0.quantity', 0);
        $this->assertNotNull($r->json('corrected_at'));
        $this->assertSame($this->u['admin']->id, $r->json('corrected_by'));
        $this->assertSame(10, $this->stock($this->agb, $this->p1));
        $this->assertSame(0, $this->stock($this->cac, $this->p1));
    }

    public function test_cancelled_transfer_not_correctable(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->entry($this->agb, $this->p1, 10);
        $id = $this->ship($this->agb, $this->cac, [[$this->p1, 2]]);
        $this->as('admin')->postJson("/api/transfers/{$id}/cancel")->assertNoContent();
        $this->correctTransfer($id, $this->cac, [[$this->p1, 1]])->assertStatus(422)
            ->assertJsonPath('message', 'Seuls les transferts reçus se corrigent.');
        $id2 = $this->ship($this->agb, $this->cac, [[$this->p1, 2]]);
        $this->receive($id2);
        $this->as('admin')->putJson("/api/transfers/{$id2}", [
            'dest_store_id' => $this->cac->id, 'reason' => 'Erreur', 'items' => [['product_id' => $this->p1->id, 'quantity' => 1]],
        ])->assertStatus(422)->assertJsonPath('message', 'Seuls les transferts en transit se modifient.');
        $this->as('admin')->putJson("/api/transfers/{$id2}", ['dest_store_id' => $this->cac->id, 'items' => []])->assertStatus(422);
    }

    public function test_transfer_correction_needs_right(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->entry($this->agb, $this->p1, 10);
        $id = $this->ship($this->agb, $this->cac, [[$this->p1, 2]]);
        $this->as('respagb')->putJson("/api/transfers/{$id}", [
            'dest_store_id' => $this->cac->id, 'reason' => 'Erreur', 'items' => [['product_id' => $this->p1->id, 'quantity' => 1]],
        ])->assertForbidden();
    }

    public function test_product_without_history_can_be_deleted(): void
    {
        $id = $this->as('admin')->postJson('/api/products', [
            'name' => 'Créé par erreur', 'category_id' => $this->p1->category_id, 'purchase_price' => 100, 'selling_price' => 200,
        ])->assertSuccessful()->json('id');
        $row = collect($this->as('admin')->getJson('/api/products')->assertOk()->json())->firstWhere('id', $id);
        $this->assertTrue($row['deletable']);
        $this->as('admin')->deleteJson("/api/products/{$id}")->assertOk()->assertJsonPath('result', 'deleted');
        $this->assertNull(Product::find($id));
        $this->assertSame(0, InventoryItem::where('product_id', $id)->count());
    }

    public function test_product_with_history_is_removed_from_catalogue(): void
    {
        $this->entry($this->agb, $this->p1, 3);
        $row = collect($this->as('admin')->getJson('/api/products')->json())->firstWhere('id', $this->p1->id);
        $this->assertFalse($row['deletable']);
        $this->as('admin')->deleteJson("/api/products/{$this->p1->id}")->assertOk()->assertJsonPath('result', 'archived');
        $this->assertNotNull(Product::find($this->p1->id));
        $this->as('respagb')->deleteJson("/api/products/{$this->p2->id}")->assertForbidden();
    }

    public function test_daily_summary_counts_corrections(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->zero($this->agb, $this->p2);
        $this->zero($this->cac, $this->p2);
        $m = $this->entry($this->agb, $this->p1, 12);
        $this->correct($m, ['quantity' => 21])->assertOk();
        $this->entry($this->agb, $this->p2, 10);
        $id = $this->ship($this->agb, $this->cac, [[$this->p2, 10]]);
        $this->receive($id);
        $svc = app(DailySummaryService::class);
        $before = $svc->build(Carbon::today());
        $this->correctTransfer($id, $this->cac, [[$this->p2, 8]])->assertOk();

        $s = $svc->build(Carbon::today());
        $this->assertSame(['count' => 2, 'plus' => 11, 'minus' => 2], $s['corrections']);
        $this->assertSame($before['arrivals'], $s['arrivals']);
        $this->assertSame(22, $s['arrivals']['units']);
        $this->assertSame(['count' => 1, 'plus' => 0, 'minus' => 2], $svc->build(Carbon::today(), [$this->cac->id])['corrections']);
        $wa = $svc->whatsappParams($s, '/x');
        $this->assertCount(count($svc->whatsappParams($before, '/x')), $wa);
        $this->assertStringNotContainsString('orrection', implode(' ', $wa));

        $html = (string) (new DailySummaryMail($s, '/daily-summary'))->toMail($this->u['admin'])->render();
        $this->assertStringContainsString('Corrections de stock : <b>2</b> (+11 / −2 unités)', $html);
        $zip = new \ZipArchive;
        $zip->open(DailySummaryExcel::make($s));
        $strings = $zip->getFromName('xl/sharedStrings.xml').$zip->getFromName('xl/worksheets/sheet1.xml');
        $zip->close();
        $this->assertStringContainsString('Corrections de stock', $strings);
        $this->assertStringContainsString('2 (+11 / −2 unités)', $strings);
    }

    public function test_no_right_gives_403_before_validation(): void
    {
        $m = $this->entry($this->agb, $this->p1, 5);
        $id = $this->ship($this->agb, $this->cac, [[$this->p1, 1]]);
        $this->as('respagb')->postJson("/api/stock/entries/{$m->id}/correct", [])->assertForbidden();
        $this->as('respagb')->putJson("/api/transfers/{$id}", [])->assertForbidden();
        $this->as('respagb')->postJson("/api/transfers/{$id}/correct", [])->assertForbidden();
    }

    /** Deux corrections simultanées de la même entrée : la ligne est verrouillée avant de lire la dernière version. */
    public function test_entry_correction_locks_the_movement_row(): void
    {
        if (DB::getDriverName() !== 'mysql') {
            $this->markTestSkipped('Verrou de ligne vérifiable sous MySQL / MariaDB seulement.');
        }
        $m = $this->entry($this->agb, $this->p1, 10);
        DB::enableQueryLog();
        $this->correct($m, ['quantity' => 12])->assertOk();
        $locked = collect(DB::getQueryLog())->pluck('query')
            ->contains(fn ($q) => str_contains($q, 'from `stock_movements`') && str_contains($q, 'for update'));
        $this->assertTrue($locked, 'la lecture de l’entrée doit être verrouillée (for update)');
    }
}
