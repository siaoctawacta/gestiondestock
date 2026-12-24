<?php

namespace Tests\Feature;

use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Magasin central : toutes les livraisons y arrivent, jamais de vente. */
class WarehouseTest extends TestCase
{
    use RefreshDatabase;

    private Store $mag;

    private Store $agb;

    private Product $p;

    /** @var array<string, User> */
    private array $u = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(DemoCatalogSeeder::class);
        $this->mag = Store::where('code', 'MAG')->firstOrFail();
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $this->p = Product::orderBy('sku')->firstOrFail();
        $mk = fn (string $key, string $role, ?Store $store) => $this->u[$key] = User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]);
        $mk('admin', 'super_admin', null);
        $mk('stock', 'stock_manager', $this->mag);
        $mk('respagb', 'store_manager', $this->agb);
        $mk('pole', 'pole_chief', null);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]->fresh());

        return $this;
    }

    private function stock(Store $s): int
    {
        return (int) InventoryItem::where('store_id', $s->id)->where('product_id', $this->p->id)->value('quantity');
    }

    private function entry(Store $s, int $qty = 5)
    {
        return $this->postJson('/api/stock/entries', [
            'store_id' => $s->id, 'product_id' => $this->p->id, 'quantity' => $qty, 'lot_number' => 'LOT-1', 'reference' => 'BL-1',
        ]);
    }

    public function test_migration_creates_central_warehouse(): void
    {
        $this->assertSame(1, Store::where('kind', 'warehouse')->count());
        $this->assertSame('Magasin central', $this->mag->name);
        $this->assertSame('warehouse', $this->mag->kind);
        $this->assertSame('shop', $this->agb->kind);
        $this->as('admin')->getJson('/api/stores')->assertOk()->assertJsonFragment(['code' => 'MAG', 'kind' => 'warehouse']);
    }

    public function test_entry_refused_in_shop(): void
    {
        $before = $this->stock($this->agb);
        $this->as('admin')->entry($this->agb)->assertStatus(422)
            ->assertJsonPath('message', 'Les livraisons se réceptionnent au magasin central.');
        $this->assertSame($before, $this->stock($this->agb));
    }

    public function test_entry_accepted_in_warehouse(): void
    {
        $before = $this->stock($this->mag);
        $this->as('stock')->entry($this->mag, 7)->assertCreated();
        $this->assertSame($before + 7, $this->stock($this->mag));
    }

    public function test_entry_refused_without_active_warehouse(): void
    {
        $this->mag->update(['is_active' => false]);
        $this->as('admin')->entry($this->agb)->assertStatus(422)
            ->assertJsonPath('message', "Créez d'abord le magasin central (Administration → Boutiques).");
        $this->as('admin')->entry($this->mag)->assertStatus(422)
            ->assertJsonPath('message', "Créez d'abord le magasin central (Administration → Boutiques).");
    }

    public function test_sale_refused_in_warehouse(): void
    {
        $this->as('admin')->postJson('/api/sales', [
            'store_id' => $this->mag->id, 'items' => [['product_id' => $this->p->id, 'quantity' => 1]],
            'discount_amount' => 0, 'payments' => [['method' => 'cash', 'amount' => $this->p->selling_price]],
        ])->assertStatus(422)->assertJsonPath('message', 'Le magasin central ne fait pas de ventes.');
    }

    public function test_daily_report_refused_in_warehouse(): void
    {
        $this->as('admin')->postJson('/api/daily-reports', [
            'store_id' => $this->mag->id, 'report_date' => now()->toDateString(), 'declared_amount' => 0,
        ])->assertStatus(422)->assertJsonPath('message', 'Le magasin central ne fait pas de ventes.');
    }

    public function test_transfer_warehouse_to_shop_and_back(): void
    {
        [$m, $a] = [$this->stock($this->mag), $this->stock($this->agb)];
        $t = $this->as('stock')->postJson('/api/transfers', [
            'source_store_id' => $this->mag->id, 'dest_store_id' => $this->agb->id,
            'items' => [['product_id' => $this->p->id, 'quantity' => 4]],
        ])->assertCreated()->json();
        $this->as('respagb')->postJson("/api/transfers/{$t['id']}/receive")->assertNoContent();
        $this->assertSame([$m - 4, $a + 4], [$this->stock($this->mag), $this->stock($this->agb)]);

        $back = $this->as('admin')->postJson('/api/transfers', [
            'source_store_id' => $this->agb->id, 'dest_store_id' => $this->mag->id,
            'items' => [['product_id' => $this->p->id, 'quantity' => 1]],
        ])->assertCreated()->json();
        $this->as('stock')->postJson("/api/transfers/{$back['id']}/receive")->assertNoContent();
        $this->assertSame([$m - 3, $a + 3], [$this->stock($this->mag), $this->stock($this->agb)]);
    }

    public function test_store_kind_editable_by_super_admin(): void
    {
        $this->as('admin')->putJson("/api/stores/{$this->agb->id}", [
            'code' => 'BTQ-AGB', 'name' => $this->agb->name, 'kind' => 'warehouse',
        ])->assertOk()->assertJsonPath('kind', 'warehouse');
        $this->as('admin')->postJson('/api/stores', ['code' => 'BTQ-NEW', 'name' => 'Nouvelle'])
            ->assertCreated()->assertJsonPath('kind', 'shop');
        $this->as('admin')->postJson('/api/stores', ['code' => 'X', 'name' => 'Y', 'kind' => 'depot'])->assertStatus(422);
    }

    /* ------------------------------------------------------------ Bilan du soir */

    public function test_summary_excludes_warehouse_from_sales_and_stores(): void
    {
        $this->as('admin')->postJson('/api/stock/adjustments', [
            'store_id' => $this->mag->id, 'product_id' => $this->p->id, 'quantity' => -$this->stock($this->mag), 'reason' => 'inventory',
        ])->assertCreated();
        $s = app(\App\Services\DailySummaryService::class)->build(now());
        $this->assertNotContains('MAG', array_column($s['stores'], 'code'));
        $this->assertSame(0, $s['stock']['out_count']); // la rupture du magasin n'est pas une rupture de boutique
        $this->assertSame(1, $s['warehouse']['out_count']);
        $this->assertSame('Tout le réseau', $s['scope']);
    }

    public function test_summary_warehouse_block(): void
    {
        $this->as('stock')->entry($this->mag, 6)->assertCreated();
        $value = round((float) \DB::table('inventory as i')->join('products as p', 'p.id', '=', 'i.product_id')
            ->where('i.store_id', $this->mag->id)->where('p.is_active', true)->sum(\DB::raw('i.quantity * p.purchase_price')));
        $s = app(\App\Services\DailySummaryService::class)->build(now());
        $this->assertEquals($value, $s['warehouse']['value']);
        $this->assertSame(6, $s['warehouse']['arrivals_units']);
        $this->assertSame(1, $s['warehouse']['arrivals_lines']);
        $this->assertSame(0, $s['arrivals']['units']); // aucune livraison en boutique
        $html = (new \App\Notifications\DailySummaryMail($s, 'https://stockpro.test'))->toMail($this->u['admin'])->render();
        $this->assertStringContainsString('Magasin central', (string) $html);
        $zip = new \ZipArchive;
        $zip->open(\App\Services\DailySummaryExcel::make($s));
        $strings = $zip->getFromName('xl/sharedStrings.xml').$zip->getFromName('xl/worksheets/sheet1.xml');
        $zip->close();
        $this->assertStringContainsString('Magasin central : valeur du stock (FCFA)', $strings);
        $this->assertGreaterThan(0, $s['stock']['value']);
    }

    public function test_summary_without_warehouse_in_scope_has_null_block(): void
    {
        $s = app(\App\Services\DailySummaryService::class)->build(now(), [$this->agb->id]);
        $this->assertNull($s['warehouse']);
        $this->assertNotNull(app(\App\Services\DailySummaryService::class)->build(now(), [$this->agb->id, $this->mag->id])['warehouse']);
    }
}
