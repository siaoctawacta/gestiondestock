<?php

namespace Tests\Feature;

use App\Models\Customer;
use App\Models\DailyReport;
use App\Models\Product;
use App\Models\Sale;
use App\Models\Store;
use App\Models\User;
use App\Notifications\DailySummaryMail;
use App\Services\DailySummaryExcel;
use App\Services\DailySummaryService;
use App\Services\SaleService;
use App\Support\Permissions;
use App\Support\SalesSettings;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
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

    /* ------------------------------------------------------------ Task 2 : enregistrer un retour */

    /** @param  array<int, array{0: int, 1: int, 2?: bool}>  $lines  [index produit, quantité, remis en vente] */
    private function giveBack(string $saleId, array $lines, string $reason = 'defective', ?string $note = null): TestResponse
    {
        $p = Product::orderBy('sku')->take(2)->get()->all();

        return $this->postJson("/api/sales/{$saleId}/returns", array_filter([
            'items' => array_map(fn ($l) => ['product_id' => $p[$l[0]]->id, 'quantity' => $l[1], 'restock' => $l[2] ?? true], $lines),
            'reason' => $reason, 'reason_note' => $note,
        ], fn ($v) => $v !== null));
    }

    private function loyaltyOn(array $extra = []): void
    {
        foreach (array_merge(['enabled' => true, 'xof_per_point' => 1000, 'point_value' => 10, 'min_redeem' => 100, 'supervisor_points' => 500], $extra) as $k => $v) {
            SalesSettings::set("loyalty.$k", $v);
        }
    }

    private function stockOf(int $i): int
    {
        $p = Product::orderBy('sku')->take(2)->get()->all();

        return (int) DB::table('inventory')->where('store_id', $this->agb->id)->where('product_id', $p[$i]->id)->value('quantity');
    }

    public function test_return_partial_then_rest(): void
    {
        $sale = $this->ticket();
        $r1 = $this->as('respagb')->giveBack($sale['id'], [[0, 1]])->assertCreated()->json();
        $this->assertSame(4500.0, (float) $r1['refund_amount']);
        $this->assertMatchesRegularExpression('/^RT-AGB-\d{6}$/', $r1['reference']);
        $this->assertSame($sale['reference'], $r1['sale_reference']);
        $this->assertSame('completed', Sale::find($sale['id'])->status);

        $r2 = $this->giveBack($sale['id'], [[0, 1], [1, 1]])->assertCreated()->json();
        $this->assertSame(7200.0, (float) $r2['refund_amount']);
        $this->assertSame([4500.0, 2700.0], array_map(fn ($i) => (float) $i['refund_share'], $r2['items']));
        $this->assertSame('refunded', Sale::find($sale['id'])->status);
        $this->giveBack($sale['id'], [[1, 1]])->assertStatus(422)->assertJsonPath('message', 'Vente déjà entièrement remboursée');
    }

    public function test_return_quantity_limits(): void
    {
        $sale = $this->ticket();
        $name = Product::orderBy('sku')->first()->name;
        $this->as('respagb')->giveBack($sale['id'], [[0, 3]])->assertStatus(422)
            ->assertJsonPath('message', "Quantité rendue trop élevée pour {$name} : 2 au plus");
        $this->giveBack($sale['id'], [[0, 0]])->assertStatus(422)->assertJsonPath('message', 'Choisissez au moins un produit à rendre');
        $other = Product::orderBy('sku')->skip(5)->first();
        $this->postJson("/api/sales/{$sale['id']}/returns", ['items' => [['product_id' => $other->id, 'quantity' => 1, 'restock' => true]], 'reason' => 'defective'])
            ->assertStatus(422)->assertJsonPath('message', 'Produit absent de ce ticket');
    }

    public function test_return_reason_rules(): void
    {
        $sale = $this->ticket();
        $this->as('respagb');
        $p = Product::orderBy('sku')->first();
        $this->postJson("/api/sales/{$sale['id']}/returns", ['items' => [['product_id' => $p->id, 'quantity' => 1, 'restock' => true]]])
            ->assertStatus(422)->assertJsonPath('message', 'Motif du retour obligatoire');
        $this->giveBack($sale['id'], [[0, 1]], 'other', ' x ')->assertStatus(422)->assertJsonPath('message', 'Précisez le motif du retour');
        $this->giveBack($sale['id'], [[0, 1]], 'other', 'Cadeau en double')->assertCreated()->assertJsonPath('reason_note', 'Cadeau en double');
    }

    public function test_return_restock_or_loss(): void
    {
        $sale = $this->ticket();
        $a = $this->stockOf(0);
        $b = $this->stockOf(1);
        $r = $this->as('respagb')->giveBack($sale['id'], [[0, 1, true], [1, 1, false]])->assertCreated()->json();
        $this->assertSame($a + 1, $this->stockOf(0));
        $this->assertSame($b, $this->stockOf(1));
        $this->assertTrue(DB::table('stock_movements')->where('type', 'return')->where('reference', $r['reference'])->where('quantity', 1)->exists());
        $this->assertSame(1, DB::table('stock_movements')->where('reference', $r['reference'])->count());
        $this->assertSame([true, false], array_map(fn ($i) => $i['restock'], $r['items']));
    }

    public function test_return_points_credit_then_debit(): void
    {
        $this->loyaltyOn();
        $this->ticket(['customer' => ['phone' => '90112233', 'name' => 'Kossi']]);
        Customer::where('phone', '22890112233')->update(['points' => 300]);
        $sale = $this->ticket(['customer' => ['phone' => '90112233'], 'points_used' => 200]);
        $this->assertSame(9, $sale['points_earned']);
        $this->assertSame(109, Customer::where('phone', '22890112233')->value('points'));

        $r = $this->as('respagb')->giveBack($sale['id'], [[0, 2], [1, 1]])->assertCreated()->json();
        $this->assertSame([200, 9, 0], [$r['points_credited'], $r['points_debited'], $r['points_not_debited']]);
        $this->assertSame(9700.0, (float) $r['refund_amount']);
        $this->assertSame(300, Customer::where('phone', '22890112233')->value('points'));
        $this->assertSame(['return_credit', 'return_debit'], DB::table('customer_points')->where('sale_id', $sale['id'])
            ->whereIn('reason', ['return_credit', 'return_debit'])->orderBy('id')->pluck('reason')->all());
    }

    public function test_return_points_never_negative(): void
    {
        $this->loyaltyOn();
        $sale = $this->ticket(['customer' => ['phone' => '90112233', 'name' => 'Kossi']]);
        $this->assertSame(11, $sale['points_earned']);
        Customer::where('phone', '22890112233')->update(['points' => 5]);
        $r = $this->as('respagb')->giveBack($sale['id'], [[0, 2], [1, 1]])->assertCreated()->json();
        $this->assertSame([0, 5, 6], [$r['points_credited'], $r['points_debited'], $r['points_not_debited']]);
        $this->assertSame(0, Customer::where('phone', '22890112233')->value('points'));
        $this->assertSame("{$r['reference']} · 6 points non repris, déjà utilisés", DB::table('customer_points')->where('reason', 'return_debit')->value('note'));
    }

    public function test_return_erased_customer_and_paid_by_points(): void
    {
        $this->loyaltyOn(['supervisor_points' => null]);
        $this->ticket(['customer' => ['phone' => '90112233', 'name' => 'Kossi']]);
        Customer::where('phone', '22890112233')->update(['points' => 2000]);
        $sale = $this->ticket(['customer' => ['phone' => '90112233'], 'points_used' => 1170]);
        $this->assertSame(0.0, (float) $sale['total']);
        $r = $this->as('respagb')->giveBack($sale['id'], [[0, 2], [1, 1]])->assertCreated()->json();
        $this->assertSame(0.0, (float) $r['refund_amount']);
        $this->assertSame(1170, $r['points_credited']);

        $other = $this->ticket(['customer' => ['phone' => '90112233']]);
        $id = Customer::where('phone', '22890112233')->value('id');
        $this->as('admin')->postJson("/api/customers/{$id}/erase")->assertOk();
        $r = $this->as('respagb')->giveBack($other['id'], [[0, 1]])->assertCreated()->json();
        $this->assertSame([0, 0], [$r['points_credited'], $r['points_debited']]);
        $this->assertNull($r['customer']);
        $this->assertFalse(DB::table('customer_points')->where('sale_id', $other['id'])->where('reason', 'like', 'return%')->exists());
    }

    public function test_return_permissions_and_scope(): void
    {
        $sale = $this->ticket();
        // Sans « demander » ni « valider » un retour : refusé (avec « demander » seul, c'est une demande : voir ReturnRequestsTest)
        DB::table('role_permissions')->where(['role_id' => 'cashier', 'permission' => 'returns.request'])->delete();
        Permissions::flush();
        $this->as('caisseagb')->giveBack($sale['id'], [[0, 1]])->assertForbidden();
        $this->as('respcac')->giveBack($sale['id'], [[0, 1]])->assertForbidden();
        DB::table('role_permissions')->insert(['role_id' => 'cashier', 'permission' => 'returns.create']);
        Permissions::flush();
        $this->as('caisseagb')->giveBack($sale['id'], [[0, 1]])->assertCreated();
    }

    public function test_cash_day_total_and_late_returns(): void
    {
        $sale = $this->ticket();
        $today = now()->format('Y-m-d');
        $this->as('respagb')->giveBack($sale['id'], [[0, 1]])->assertCreated();
        $this->assertEquals(7200, SaleService::dayTotal($this->agb->id, $today));

        $id = $this->as('pole')->postJson('/api/daily-reports', ['store_id' => $this->agb->id, 'report_date' => $today, 'declared_amount' => 7200])->assertSuccessful()->json('id');
        $this->assertEquals(7200, DailyReport::find($id)->theoretical_amount);
        $this->postJson("/api/daily-reports/{$id}/submit")->assertSuccessful();
        $this->travel(1)->minutes();
        $late = $this->as('respagb')->giveBack($sale['id'], [[1, 1]])->assertCreated()->json();
        $this->assertSame(2700.0, (float) $late['refund_amount']);

        $report = collect($this->as('pole')->getJson('/api/daily-reports')->assertOk()->json())->firstWhere('id', $id);
        $this->assertEquals(7200, $report['theoretical_amount']);
        $this->assertEquals(2700, $report['late_returns']['amount']);
        $this->assertSame([$late['reference']], $report['late_returns']['references']);

        $listed = collect($this->getJson('/api/sales')->assertOk()->json())->firstWhere('id', $sale['id']);
        $this->assertEquals(7200, $listed['returned_amount']);
        $this->assertSame([1, 1], array_map(fn ($i) => $i['returned_quantity'], $listed['items']));
        $this->assertCount(2, $listed['returns']);
        $this->assertCount(2, $this->getJson("/api/returns?sale_id={$sale['id']}")->assertOk()->json());
        $this->assertCount(2, $this->getJson("/api/returns?from={$today}&to={$today}")->assertOk()->json());
        $this->assertTrue(DB::table('audit_logs')->where('action', 'RETURN')->where('entity_id', $sale['id'])->exists());
    }

    public function test_two_returns_in_sequence_never_exceed(): void
    {
        $sale = $this->ticket();
        $this->as('respagb')->giveBack($sale['id'], [[0, 2]])->assertCreated();
        $name = Product::orderBy('sku')->first()->name;
        $this->giveBack($sale['id'], [[0, 2]])->assertStatus(422)->assertJsonPath('message', "Quantité rendue trop élevée pour {$name} : 0 au plus");
    }

    public function test_customer_total_spent_net_of_returns(): void
    {
        $sale = $this->ticket(['customer' => ['phone' => '90112233', 'name' => 'Kossi']]);
        $this->as('respagb')->giveBack($sale['id'], [[0, 1]])->assertCreated();
        $c = collect($this->as('admin')->getJson('/api/customers')->assertOk()->json())->firstWhere('name', 'Kossi');
        $this->assertEquals(7200, $c['total_spent']);
        $this->assertEquals(7200, $this->getJson("/api/customers/{$c['id']}")->assertOk()->json('total_spent'));
    }

    /* ------------------------------------------------------------ Task 3 : bilan du jour */

    public function test_daily_summary_counts_returns_on_return_day(): void
    {
        $this->travelTo(Carbon::yesterday()->setTime(10, 0));
        $sale = $this->ticket();
        $this->travelBack();
        $svc = app(DailySummaryService::class);
        $yesterday = $svc->build(Carbon::yesterday(), [$this->agb->id])['total'];

        // 1 × 5 000 (TVA 18 %, achat 3 000) remis en vente ; 1 × 3 000 (TVA 0, achat 1 000) non revendable
        $r = $this->as('respagb')->giveBack($sale['id'], [[0, 1, true], [1, 1, false]])->assertCreated()->json();
        $this->assertSame(7200.0, (float) $r['refund_amount']);
        [$shareA, $shareB] = array_map(fn ($i) => (float) $i['refund_share'], $r['items']);

        $this->assertSame($yesterday, $svc->build(Carbon::yesterday(), [$this->agb->id])['total']);
        $t = $svc->build(Carbon::today(), [$this->agb->id])['total'];
        $this->assertSame(0.0, (float) $t['revenue']);
        $this->assertSame(1, $t['returns_count']);
        $this->assertEquals(7200, $t['returns_amount']);
        $this->assertEquals(1000, $t['losses']);
        $this->assertEquals(-7200, $t['net_revenue']);
        $impact = ($shareA * 100 / 118 - 3000) + ($shareB * 100 / 100);
        $this->assertEquals(round(-$impact), $t['net_margin']);
        $this->assertEquals(-7200, $t['payments']['cash_net']);
        $this->assertEquals(7200, $svc->build(Carbon::today(), [$this->agb->id])['stores'][0]['returns_amount']);

        $s = $svc->build(Carbon::today(), [$this->agb->id]);
        $html = (string) (new DailySummaryMail($s, '/daily-summary'))->toMail($this->u['admin'])->render();
        $this->assertStringContainsString('Retours : <b>1</b> (7 200 XOF rendus en espèces)', $html);
        $this->assertStringContainsString('Pertes (non revendable) : <b>1 000 XOF</b>', $html);
        $xlsx = DailySummaryExcel::make($s);
        $zip = new \ZipArchive;
        $zip->open($xlsx);
        $strings = $zip->getFromName('xl/sharedStrings.xml').$zip->getFromName('xl/worksheets/sheet1.xml');
        $zip->close();
        $this->assertStringContainsString('Retours (FCFA)', $strings);
        $this->assertStringContainsString('Pertes non revendables (FCFA)', $strings);
    }

    /* ------------------------------------------------------------ Revue finale */

    public function test_points_moves_carry_return_reference(): void
    {
        $this->loyaltyOn();
        $this->ticket(['customer' => ['phone' => '90112233', 'name' => 'Kossi']]);
        Customer::where('phone', '22890112233')->update(['points' => 300]);
        $sale = $this->ticket(['customer' => ['phone' => '90112233'], 'points_used' => 200]);
        $first = $this->as('respagb')->giveBack($sale['id'], [[0, 1]])->assertCreated()->json();
        $second = $this->giveBack($sale['id'], [[0, 1], [1, 1]])->assertCreated()->json();
        $notes = DB::table('customer_points')->where('sale_id', $sale['id'])->whereIn('reason', ['return_credit', 'return_debit'])
            ->orderBy('id')->pluck('note')->all();
        $this->assertSame([$first['reference'], $first['reference'], $second['reference'], $second['reference']], $notes);
    }

    public function test_cashier_lists_only_returns_of_own_tickets(): void
    {
        $own = $this->ticket();
        [$a] = $this->products();
        $other = $this->as('admin')->postJson('/api/sales', [
            'store_id' => $this->agb->id, 'items' => [['product_id' => $a->id, 'quantity' => 1]],
            'payments' => [['method' => 'cash', 'amount' => 5000]],
        ])->assertCreated()->json();
        $this->as('respagb')->giveBack($own['id'], [[0, 1]])->assertCreated();
        $this->giveBack($other['id'], [[0, 1]])->assertCreated();
        $this->assertCount(2, $this->getJson('/api/returns')->assertOk()->json());

        $mine = $this->as('caisseagb')->getJson('/api/returns')->assertOk()->json();
        $this->assertSame([$own['id']], array_column($mine, 'sale_id'));
        $this->assertSame([], $this->getJson("/api/returns?sale_id={$other['id']}")->assertOk()->json());
    }

    public function test_return_response_says_report_already_sent(): void
    {
        $sale = $this->ticket();
        $today = now()->format('Y-m-d');
        $this->assertFalse($this->as('respagb')->giveBack($sale['id'], [[0, 1]])->assertCreated()->json('report_sent'));
        $id = $this->as('pole')->postJson('/api/daily-reports', ['store_id' => $this->agb->id, 'report_date' => $today, 'declared_amount' => 7200])->json('id');
        $this->postJson("/api/daily-reports/{$id}/submit")->assertSuccessful();
        $this->travel(1)->minutes();
        $this->assertTrue($this->as('respagb')->giveBack($sale['id'], [[1, 1]])->assertCreated()->json('report_sent'));
    }
}
