<?php

namespace Tests\Feature;

use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\StockMovement;
use App\Models\Store;
use App\Models\User;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Distributeurs en dépôt-vente : marchandise confiée depuis le magasin, retours, versements, solde. */
class DistributorsTest extends TestCase
{
    use RefreshDatabase;

    private Store $mag;

    private Store $agb;

    private Product $p;

    /** @var array<string, User> */
    private array $u = [];

    private string $d;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(DemoCatalogSeeder::class);
        $this->mag = Store::where('code', 'MAG')->firstOrFail();
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $this->p = Product::orderBy('sku')->firstOrFail();
        $this->p->update(['selling_price' => 1000]);
        InventoryItem::updateOrCreate(['store_id' => $this->mag->id, 'product_id' => $this->p->id], ['quantity' => 50]);
        $mk = fn (string $key, string $role, ?Store $store) => $this->u[$key] = User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]);
        $mk('admin', 'super_admin', null);
        $mk('stock', 'stock_manager', $this->mag);
        $mk('adminagb', 'store_admin', $this->agb);
        $mk('caisse', 'cashier', $this->agb);
        $this->d = $this->as('admin')->postJson('/api/distributors', [
            'name' => 'Distribution Kara', 'contact_name' => 'Kodjo', 'phone' => '+228 90 00 00 01', 'address' => 'Kara', 'discount_rate' => 20,
        ])->assertCreated()->json('id');
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]->fresh());

        return $this;
    }

    private function magStock(): int
    {
        return (int) InventoryItem::where('store_id', $this->mag->id)->where('product_id', $this->p->id)->value('quantity');
    }

    private function op(string $kind, int $qty, array $extra = [], ?Store $warehouse = null)
    {
        return $this->postJson("/api/distributors/{$this->d}/{$kind}", [
            'warehouse_id' => ($warehouse ?? $this->mag)->id,
            'items' => $qty > 0 ? [['product_id' => $this->p->id, 'quantity' => $qty]] : [],
            ...$extra,
        ]);
    }

    private function detail(): array
    {
        return $this->getJson("/api/distributors/{$this->d}")->assertOk()->json();
    }

    private function held(): array
    {
        $row = collect($this->detail()['stock'])->firstWhere('product_id', $this->p->id);

        return $row ? [(int) $row['quantity'], (float) $row['unit_net_price']] : [0, 0.0];
    }

    /** 10 à 800 puis, prix catalogue à 1 500, 10 de plus à 1 200 → 20 à 1 000. */
    private function twoConsignments(): void
    {
        $this->as('stock')->op('consign', 10)->assertCreated();
        $this->p->update(['selling_price' => 1500]);
        $this->op('consign', 10)->assertCreated();
    }

    public function test_consign_moves_stock_and_fixes_net_price(): void
    {
        $r = $this->as('stock')->op('consign', 10)->assertCreated();
        $r->assertJsonPath('reference', 'DST-000001')->assertJsonPath('type', 'consign')
            ->assertJsonPath('items.0.unit_price', 1000)->assertJsonPath('items.0.discount_rate', 20)->assertJsonPath('items.0.unit_net_price', 800);
        $this->assertSame(40, $this->magStock());
        $m = StockMovement::where('store_id', $this->mag->id)->where('type', 'consign_out')->sole();
        $this->assertSame(-10, (int) $m->quantity);
        $this->assertSame('DST-000001', $m->reference);
        $this->assertSame([10, 800.0], $this->held());
        $d = $this->detail()['distributor'];
        $this->assertEquals(0, $d['balance']);
        $this->assertSame(10, $d['held_units']);
        $this->assertEquals(8000, $d['held_value']);
    }

    public function test_weighted_net_price(): void
    {
        $this->twoConsignments();
        $this->assertSame([20, 1000.0], $this->held());
        $this->assertSame(30, $this->magStock());
    }

    public function test_settlement_computes_due_and_balance(): void
    {
        $this->twoConsignments();
        $moves = StockMovement::count();
        $r = $this->op('settlements', 5, ['amount_paid' => 3000, 'payment_method' => 'cash'])->assertCreated();
        $r->assertJsonPath('amount_due', 5000)->assertJsonPath('amount_paid', 3000)->assertJsonPath('payment_method', 'cash');
        $this->assertSame(15, $this->held()[0]);
        $this->assertEquals(2000, $this->detail()['distributor']['balance']);
        $this->assertSame($moves, StockMovement::count());
        $this->assertSame(30, $this->magStock());
        // Versement seul : le solde baisse
        $this->op('settlements', 0, ['amount_paid' => 2000, 'payment_method' => 'mobile_money', 'payment_provider' => 'mixx'])->assertCreated();
        $this->assertEquals(0, $this->detail()['distributor']['balance']);
    }

    public function test_return_goes_back_to_origin_warehouse(): void
    {
        $this->as('stock')->op('consign', 10)->assertCreated();
        $this->op('returns', 3)->assertCreated()->assertJsonPath('type', 'return');
        $this->assertSame(43, $this->magStock());
        $this->assertSame(3, (int) StockMovement::where('store_id', $this->mag->id)->where('type', 'consign_return')->sum('quantity'));
        $this->assertSame([7, 800.0], $this->held());
        $other = Store::create(['code' => 'MAG-2', 'name' => 'Magasin Nord', 'kind' => 'warehouse', 'is_active' => true]);
        $this->op('returns', 1, [], $other)->assertStatus(422);
        $this->op('returns', 1, [], $this->agb)->assertStatus(422);
    }

    public function test_cannot_return_or_declare_more_than_held(): void
    {
        $this->as('stock')->op('consign', 4)->assertCreated();
        $msg = "Le distributeur n'a que 4 unité(s) de « {$this->p->name} ».";
        $this->op('returns', 5)->assertStatus(422)->assertJsonPath('message', $msg);
        $this->op('settlements', 5, ['amount_paid' => 0])->assertStatus(422)->assertJsonPath('message', $msg);
        $this->op('consign', 51)->assertStatus(422);
        $this->assertSame(46, $this->magStock());
    }

    public function test_settlement_requires_items_or_amount(): void
    {
        $this->as('stock')->op('consign', 4)->assertCreated();
        $this->op('settlements', 0, ['amount_paid' => 0])->assertStatus(422)->assertJsonPath('message', 'Indiquez les produits vendus ou le montant versé.');
        $this->op('settlements', 0, [])->assertStatus(422);
        $this->op('settlements', 0, ['amount_paid' => -500, 'payment_method' => 'cash'])->assertStatus(422);
        $this->op('settlements', 0, ['amount_paid' => 500])->assertStatus(422)->assertJsonPath('message', 'Choisissez le mode de paiement.');
        $this->op('consign', 0)->assertStatus(422);
        $this->assertSame(1, DB::table('distributor_operations')->count());
    }

    public function test_concurrent_safety_lock(): void
    {
        $this->as('stock')->op('consign', 10)->assertCreated();
        $this->op('settlements', 10, ['amount_paid' => 0])->assertCreated();
        $this->op('settlements', 10, ['amount_paid' => 0])->assertStatus(422);
        $this->assertSame(0, $this->held()[0]);
        $this->assertSame(0, (int) DB::table('distributor_stock')->where('quantity', '<', 0)->count());
    }

    public function test_cancel_last_then_previous(): void
    {
        $this->as('stock')->op('consign', 10)->assertCreated();
        $settle = $this->op('settlements', 5, ['amount_paid' => 3000, 'payment_method' => 'cash'])->assertCreated()->json('id');
        $consign = DB::table('distributor_operations')->where('type', 'consign')->value('id');

        $this->postJson("/api/distributor-operations/{$settle}/cancel")->assertForbidden();
        $this->as('admin')->postJson("/api/distributor-operations/{$consign}/cancel")->assertStatus(422)
            ->assertJsonPath('message', 'Seule la dernière opération peut être annulée.');
        $this->postJson("/api/distributor-operations/{$settle}/cancel")->assertOk()->assertJsonPath('cancelled_by_name', 'Admin Test');
        $this->assertSame([10, 800.0], $this->held());
        $this->assertEquals(0, $this->detail()['distributor']['balance']);
        $this->postJson("/api/distributor-operations/{$settle}/cancel")->assertStatus(422)
            ->assertJsonPath('message', 'Opération déjà annulée.');
        $this->postJson("/api/distributor-operations/{$consign}/cancel")->assertOk();
        $this->assertSame(0, $this->held()[0]);
        $this->assertSame(50, $this->magStock());
        $this->assertEquals(0, $this->detail()['distributor']['balance']);
        $this->assertSame(2, DB::table('distributor_operations')->whereNotNull('cancelled_at')->count());
        $this->assertSame(0, (int) StockMovement::where('store_id', $this->mag->id)->whereIn('type', ['consign_out', 'consign_return'])->sum('quantity'));
    }

    public function test_scope_and_rights(): void
    {
        foreach (['adminagb', 'caisse'] as $who) {
            $this->as($who)->getJson("/api/distributors/{$this->d}")->assertForbidden();
            $this->op('consign', 1)->assertForbidden();
        }
        $this->as('caisse')->getJson('/api/distributors')->assertForbidden();
        $this->as('stock')->getJson("/api/distributors/{$this->d}")->assertOk();
        $this->getJson('/api/distributors')->assertOk()->assertJsonPath('0.name', 'Distribution Kara');
        $this->as('stock')->postJson('/api/distributors', ['name' => 'X', 'discount_rate' => 10])->assertForbidden();
        $this->assertTrue(\App\Support\Permissions::can($this->u['stock']->fresh(), 'distributors.manage'));
    }

    public function test_delete_archives_when_used(): void
    {
        $other = $this->as('admin')->postJson('/api/distributors', ['name' => 'Afi Commerce', 'discount_rate' => 15])->assertCreated()->json('id');
        $this->deleteJson("/api/distributors/{$other}")->assertOk()->assertJsonPath('result', 'deleted');
        $this->assertDatabaseMissing('distributors', ['id' => $other]);
        $this->op('consign', 2)->assertCreated();
        $this->deleteJson("/api/distributors/{$this->d}")->assertOk()->assertJsonPath('result', 'archived');
        $this->op('consign', 1)->assertStatus(422)->assertJsonPath('message', 'Distributeur archivé.');
        $this->getJson('/api/distributors')->assertOk()->assertJsonPath('0.is_active', false);
    }

    public function test_discount_rate_bounds(): void
    {
        $this->as('admin')->postJson('/api/distributors', ['name' => 'Trop', 'discount_rate' => 95])->assertStatus(422)
            ->assertJsonPath('errors.discount_rate.0', 'La remise doit être comprise entre 0 et 90 %.');
        $this->putJson("/api/distributors/{$this->d}", ['name' => 'Distribution Kara', 'discount_rate' => -1])->assertStatus(422);
        $this->putJson("/api/distributors/{$this->d}", ['name' => 'Distribution Kara', 'discount_rate' => 90])->assertOk()->assertJsonPath('discount_rate', 90);
    }

    public function test_summary_distributors_block(): void
    {
        $svc = app(\App\Services\DailySummaryService::class);
        $this->assertNull($svc->build(now(), [$this->agb->id])['distributors']);
        $before = $svc->build(now())['total']['revenue'];
        $this->as('stock')->op('consign', 10)->assertCreated();
        $this->op('settlements', 5, ['amount_paid' => 3000, 'payment_method' => 'cash'])->assertCreated();
        $this->op('settlements', 0, ['amount_paid' => 500, 'payment_method' => 'mobile_money', 'payment_provider' => 'mixx'])->assertCreated();
        $this->as('admin')->postJson('/api/distributor-operations/'.DB::table('distributor_operations')->orderByDesc('reference')->value('id').'/cancel')->assertOk();
        $s = $svc->build(now());
        $this->assertEquals($before, $s['total']['revenue']);
        $d = $s['distributors'];
        $this->assertEquals(3000, $d['paid']);
        $this->assertSame(1, $d['paid_count']);
        $this->assertEquals(['cash' => 3000, 'mobile_money' => 0], $d['by_method']);
        $this->assertEquals([['name' => 'Stock Test', 'amount' => 3000]], $d['by_user']);
        $this->assertEquals(4000, $d['declared_due']);
        $this->assertEquals(1000, $d['total_balance']);
        $this->assertEquals(4000, $d['held_value']);
        $html = (string) (new \App\Notifications\DailySummaryMail($s, 'https://stockpro.test'))->toMail($this->u['admin'])->render();
        $this->assertStringContainsString('Distributeurs', $html);
        $zip = new \ZipArchive;
        $zip->open(\App\Services\DailySummaryExcel::make($s));
        $strings = $zip->getFromName('xl/sharedStrings.xml').$zip->getFromName('xl/worksheets/sheet1.xml');
        $zip->close();
        $this->assertStringContainsString('Distributeurs : versements du jour (FCFA)', $strings);
    }

    public function test_cancel_return_respects_in_transit_reservation(): void
    {
        $this->as('stock')->op('consign', 50)->assertCreated();
        $ret = $this->op('returns', 10)->assertCreated()->json('id');
        $this->postJson('/api/transfers', ['source_store_id' => $this->mag->id, 'dest_store_id' => $this->agb->id,
            'items' => [['product_id' => $this->p->id, 'quantity' => 10]]])->assertCreated();
        $this->as('admin')->postJson("/api/distributor-operations/{$ret}/cancel")->assertStatus(422)
            ->assertJsonPath('message', "Stock disponible insuffisant pour « {$this->p->name} » (0).");
        $this->assertSame(10, $this->magStock());
    }

    public function test_warehouse_with_distributor_goods_cannot_be_deleted_or_retyped(): void
    {
        $this->as('stock')->op('consign', 2)->assertCreated();
        $msg = "Des distributeurs ont encore de la marchandise ou un solde sur ce magasin : faites les retours et versements d'abord.";
        $this->as('admin')->putJson("/api/stores/{$this->mag->id}", ['kind' => 'shop'])->assertStatus(422)->assertJsonPath('message', $msg);
        User::where('store_id', $this->mag->id)->update(['store_id' => null]);
        $this->deleteJson("/api/stores/{$this->mag->id}")->assertStatus(422)->assertJsonPath('message', $msg);
        $this->as('stock')->op('returns', 2)->assertCreated();
        $this->as('admin')->putJson("/api/stores/{$this->mag->id}", ['name' => 'Magasin central'])->assertOk();
        $this->deleteJson("/api/stores/{$this->mag->id}")->assertNoContent();
    }

    public function test_reset_clears_distributor_tables(): void
    {
        $this->as('stock')->op('consign', 2)->assertCreated();
        $this->as('admin')->postJson('/api/system/reset', ['password' => 'motdepasse', 'confirm' => 'REPARTIR A ZERO'])->assertOk();
        foreach (['distributor_operation_items', 'distributor_operations', 'distributor_stock'] as $t) {
            $this->assertSame(0, DB::table($t)->count(), $t);
        }
        $this->assertSame(1, DB::table('distributors')->count());
    }
}
