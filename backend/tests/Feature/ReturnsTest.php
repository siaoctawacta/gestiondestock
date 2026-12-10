<?php

namespace Tests\Feature;

use App\Models\Customer;
use App\Models\DailyReport;
use App\Models\Product;
use App\Models\Sale;
use App\Models\Store;
use App\Models\User;
use App\Services\DailySummaryService;
use App\Services\SaleService;
use App\Support\Permissions;
use App\Support\SalesSettings;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Retours de produits et reprise des points. */
class ReturnsTest extends TestCase
{
    use RefreshDatabase;

    private Store $agb;

    private Store $cac;

    /** @var array<string, User> */
    private array $u = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(DemoCatalogSeeder::class);
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $this->cac = Store::where('code', 'BTQ-CAC')->firstOrFail();
        $mk = fn (string $key, string $role, ?Store $store) => $this->u[$key] = User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]);
        $mk('admin', 'super_admin', null);
        $mk('respagb', 'store_manager', $this->agb);
        $mk('respcac', 'store_manager', $this->cac);
        $mk('caisseagb', 'cashier', $this->agb);
        $mk('pole', 'pole_chief', $this->agb);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]);

        return $this;
    }

    /** @return array<int, Product> deux produits du catalogue, prix fixés pour des calculs lisibles */
    private function products(): array
    {
        $p = Product::orderBy('sku')->take(2)->get()->all();
        $p[0]->update(['selling_price' => 5000, 'purchase_price' => 3000, 'vat_rate' => 18]);
        $p[1]->update(['selling_price' => 3000, 'purchase_price' => 1000, 'vat_rate' => 0]);

        return $p;
    }

    /**
     * Ticket 2 × 5 000 + 1 × 3 000, remise 1 300 → total 11 700, payé en espèces par le caissier.
     *
     * @param  array<string, mixed>  $opts  customer, points_used, discount
     */
    private function ticket(array $opts = []): array
    {
        [$a, $b] = $this->products();
        $discount = $opts['discount'] ?? 1300;
        $points = $opts['points_used'] ?? 0;
        $total = 13000 - $discount - $points * SalesSettings::loyalty()['point_value'];
        $this->as('caisseagb');

        return $this->postJson('/api/sales', array_filter([
            'store_id' => $this->agb->id,
            'items' => [['product_id' => $a->id, 'quantity' => 2], ['product_id' => $b->id, 'quantity' => 1]],
            'discount_amount' => $discount, 'customer' => $opts['customer'] ?? null, 'points_used' => $points ?: null,
            'supervisor_id' => $opts['supervisor_id'] ?? null,
            'payments' => $total > 0 ? [['method' => 'cash', 'amount' => $total]] : [],
        ], fn ($v) => $v !== null))->assertCreated()->json();
    }

    /* ------------------------------------------------------------ Task 1 : schéma, droit, ventes comptées */

    public function test_returns_permission_in_catalog(): void
    {
        $this->assertSame(['super_admin', 'store_admin', 'store_manager'], Permissions::DEFAULTS['returns.create']);
        $this->assertNotContains('returns.create', Permissions::RESERVED);
        $this->assertTrue(Permissions::can($this->u['respagb'], 'returns.create'));
        $this->assertFalse(Permissions::can($this->u['caisseagb'], 'returns.create'));
        $this->assertContains('returns.create', collect($this->as('admin')->getJson('/api/permissions')->assertOk()->json('catalog'))->pluck('key')->all());
    }

    public function test_refunded_sale_still_counts_on_its_day(): void
    {
        $sale = $this->ticket(['customer' => ['phone' => '90112233', 'name' => 'Kossi']]);
        $today = now()->format('Y-m-d');
        $before = SaleService::dayTotal($this->agb->id, $today);
        $summary = app(DailySummaryService::class)->build(Carbon::today(), [$this->agb->id]);
        Sale::whereKey($sale['id'])->update(['status' => 'refunded']);

        $this->assertEquals($before, SaleService::dayTotal($this->agb->id, $today));
        $after = app(DailySummaryService::class)->build(Carbon::today(), [$this->agb->id]);
        $this->assertSame($summary['total']['revenue'], $after['total']['revenue']);
        $this->assertSame($summary['total']['count'], $after['total']['count']);
        $c = collect($this->as('admin')->getJson('/api/customers')->assertOk()->json())->firstWhere('name', 'Kossi');
        $this->assertSame(1, $c['purchases']);
    }

    public function test_submit_sets_submitted_at(): void
    {
        $today = now()->format('Y-m-d');
        $id = $this->as('pole')->postJson('/api/daily-reports', ['store_id' => $this->agb->id, 'report_date' => $today, 'declared_amount' => 0])->assertSuccessful()->json('id');
        $this->assertNull(DailyReport::find($id)->submitted_at);
        $this->postJson("/api/daily-reports/{$id}/submit")->assertSuccessful();
        $this->assertNotNull(DailyReport::find($id)->submitted_at);
    }
}
