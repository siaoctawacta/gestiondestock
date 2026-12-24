<?php

namespace Tests\Feature;

use App\Models\Customer;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use App\Services\StockService;
use Tests\TestCase;

/** Bip des opérations (événements de stock) et « Repartir à zéro ». */
class StockEventsResetTest extends TestCase
{
    use RefreshDatabase;

    private Store $agb;

    private Store $cac;

    private Product $p1;

    /** @var array<string, User> */
    private array $u = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(DemoCatalogSeeder::class);
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $this->cac = Store::where('code', 'BTQ-CAC')->firstOrFail();
        $this->p1 = Product::orderBy('sku')->firstOrFail();
        $mk = fn (string $key, string $role, ?Store $store) => $this->u[$key] = User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]);
        $mk('admin', 'super_admin', null);
        $mk('storeadmin', 'store_admin', $this->agb);
        $mk('caisseagb', 'cashier', $this->agb);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]->fresh());

        return $this;
    }

    private function entry(Store $s, int $qty, string $as = 'admin'): void
    {
        // Entrée en boutique d'avant le magasin central (historique) : écrite directement, l'API la refuse désormais
        $this->as($as);
        DB::transaction(fn () => app(StockService::class)->apply($s->id, $this->p1->id, $qty, 'entry', 'Réception marchandise', 'L', null, 'BL'));
    }

    /** Les mouvements ne sont annoncés qu'après quelques secondes (transactions validées). */
    private function poll(string $key, ?array $cursor = null): array
    {
        $this->travel(5)->seconds();

        return $this->as($key)->getJson('/api/stock-events'.($cursor ? '?'.http_build_query($cursor) : ''))->assertOk()->json();
    }

    private function sell(Store $s, int $qty): void
    {
        $p = $this->p1->fresh();
        $this->as('admin')->postJson('/api/sales', [
            'store_id' => $s->id, 'items' => [['product_id' => $p->id, 'quantity' => $qty]], 'discount_amount' => 0,
            'payments' => [['method' => 'cash', 'amount' => $p->selling_price * $qty, 'amount_received' => $p->selling_price * $qty]],
        ])->assertCreated();
    }

    public function test_first_call_returns_cursor_only(): void
    {
        $this->entry($this->agb, 5);
        $r = $this->poll('caisseagb');
        $this->assertSame([], $r['events']);
        $this->assertNotNull($r['cursor']['id']);
    }

    public function test_new_events_in_order_without_duplicates(): void
    {
        $cursor = $this->as('admin')->getJson('/api/stock-events')->json('cursor');
        $this->entry($this->agb, 7);
        $this->sell($this->agb, 2);
        $r = $this->poll('admin', $cursor);
        $this->assertSame(['entry', 'sale'], array_column($r['events'], 'type'));
        $this->assertSame([7, -2], array_column($r['events'], 'quantity'));
        $this->assertSame($this->p1->name, $r['events'][0]['product_name']);
        $this->assertSame($this->agb->name, $r['events'][0]['store_name']);
        $this->assertSame('Admin Test', $r['events'][0]['user_name']);
        $this->assertSame($this->u['admin']->id, $r['events'][0]['user_id']);
        $again = $this->poll('admin', $r['cursor']);
        $this->assertSame([], $again['events']);
    }

    public function test_events_follow_the_person_scope(): void
    {
        $cursor = $this->as('caisseagb')->getJson('/api/stock-events')->json('cursor');
        $this->entry($this->cac, 3);
        $this->entry($this->agb, 4);
        $r = $this->poll('caisseagb', $cursor);
        $this->assertSame([4], array_column($r['events'], 'quantity'));
    }

    public function test_same_second_events_are_not_lost(): void
    {
        $cursor = $this->as('admin')->getJson('/api/stock-events')->json('cursor');
        $this->entry($this->agb, 1);
        $first = $this->poll('admin', $cursor);
        $this->entry($this->agb, 2);
        $t = now()->subMinute()->format('Y-m-d H:i:s');
        DB::table('stock_movements')->update(['created_at' => $t]);
        $c = ['since' => $t, 'id' => $first['cursor']['id']];
        $r = $this->poll('admin', $c);
        $ids = DB::table('stock_movements')->orderBy('id')->pluck('id')->all();
        $expected = array_values(array_filter($ids, fn ($id) => strcmp($id, $first['cursor']['id']) > 0));
        $this->assertSame($expected, array_column($r['events'], 'id'));
    }

    public function test_an_earlier_movement_committed_late_is_not_lost(): void
    {
        $cursor = $this->as('admin')->getJson('/api/stock-events')->json('cursor');
        $this->entry($this->agb, 3);
        $first = $this->as('admin')->getJson('/api/stock-events?'.http_build_query($cursor))->json();
        // Une vente commencée avant l'entrée mais validée après : created_at plus ancien, id plus petit.
        $b = (array) DB::table('stock_movements')->orderByDesc('created_at')->orderByDesc('id')->first();
        $late = array_merge($b, ['id' => '00000000-0000-7000-8000-000000000001', 'created_at' => now()->subSecond()->format('Y-m-d H:i:s'), 'quantity' => -1, 'type' => 'sale']);
        DB::table('stock_movements')->insert($late);
        $this->travel(5)->seconds();
        $second = $this->as('admin')->getJson('/api/stock-events?'.http_build_query($first['cursor']))->json();
        $seen = array_merge(array_column($first['events'], 'id'), array_column($second['events'], 'id'));
        $this->assertContains($late['id'], $seen);
        $this->assertContains($b['id'], $seen);
        $this->assertSame(count($seen), count(array_unique($seen)));
    }

    public function test_reset_is_reserved_and_guarded(): void
    {
        $this->entry($this->agb, 5);
        $this->as('storeadmin')->postJson('/api/system/reset', ['password' => 'motdepasse', 'confirm' => 'REPARTIR A ZERO'])->assertForbidden();
        $this->as('admin')->postJson('/api/system/reset', ['password' => 'mauvais', 'confirm' => 'REPARTIR A ZERO'])->assertStatus(422);
        $this->as('admin')->postJson('/api/system/reset', ['password' => 'motdepasse', 'confirm' => 'oui'])->assertStatus(422);
        $this->assertGreaterThan(0, Product::count());
        $this->assertGreaterThan(0, DB::table('stock_movements')->count());
        $this->as('admin')->putJson("/api/users/{$this->u['storeadmin']->id}/permissions", ['overrides' => ['system.reset' => true]])->assertStatus(422);
    }

    public function test_reset_wipes_catalogue_stock_and_sales_and_keeps_the_rest(): void
    {
        $this->entry($this->agb, 5);
        $this->sell($this->agb, 1);
        $c = Customer::create(['phone' => '90000001', 'name' => 'Client', 'points' => 12]);
        $cats = DB::table('categories')->count();
        $sups = DB::table('suppliers')->count();
        $this->as('admin')->postJson('/api/system/reset', ['password' => 'motdepasse', 'confirm' => 'REPARTIR A ZERO'])
            ->assertOk()->assertJsonPath('result', 'reset');
        foreach (['products', 'inventory', 'stock_movements', 'sales', 'sale_items', 'payments', 'stock_transfers', 'daily_reports', 'app_notifications', 'counters', 'customer_points'] as $t) {
            $this->assertSame(0, DB::table($t)->count(), $t);
        }
        $this->assertSame($cats, DB::table('categories')->count());
        $this->assertSame($sups, DB::table('suppliers')->count());
        $this->assertSame(2, Store::whereIn('code', ['BTQ-AGB', 'BTQ-CAC'])->count());
        $this->assertSame(3, User::count());
        $this->assertSame(0, $c->fresh()->points);
        $this->assertTrue(DB::table('audit_logs')->where('action', 'RESET')->exists());

        $id = $this->as('admin')->postJson('/api/products', [
            'name' => 'Nouveau', 'category_id' => DB::table('categories')->value('id'), 'purchase_price' => 100, 'selling_price' => 200,
        ])->assertCreated()->json('id');
        $this->p1 = Product::findOrFail($id);
        $this->entry($this->agb, 3);
        $this->sell($this->agb, 1);
        $this->assertStringEndsWith('000001', DB::table('sales')->value('reference'));
    }
}
