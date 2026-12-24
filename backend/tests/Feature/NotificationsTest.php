<?php

namespace Tests\Feature;

use App\Models\AppNotification;
use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use App\Notifications\AlertMail;
use App\Notifications\DailySummaryMail;
use App\Services\DailySummaryService;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Notification;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Alertes de stock (à toute l'équipe, emails à la direction), arrivages et bilan de fin de journée. */
class NotificationsTest extends TestCase
{
    use RefreshDatabase;

    private Store $agb;

    private Store $cac;

    /** @var array<string, User> */
    private array $u = [];

    protected function setUp(): void
    {
        parent::setUp();
        Notification::fake();
        $this->seed(DemoCatalogSeeder::class);
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $this->cac = Store::where('code', 'BTQ-CAC')->firstOrFail();

        $mk = fn (string $key, string $role, ?Store $store, array $extra = []) => $this->u[$key] = tap(User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]), fn (User $user) => $user->extraStores()->sync(array_map(fn ($s) => $s->id, $extra)));

        $mk('admin', 'super_admin', null);
        $mk('storeadmin', 'store_admin', $this->agb, [$this->agb, $this->cac]);
        $mk('adminagb', 'store_admin', $this->agb);
        $mk('respagb', 'store_manager', $this->agb);
        $mk('pole', 'pole_chief', $this->agb, [$this->agb, $this->cac]);
        $mk('polecac', 'pole_chief', $this->cac);
        $mk('caisseagb', 'cashier', $this->agb);
        $mk('caissecac', 'cashier', $this->cac);
        $mk('stock', 'stock_manager', null);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]);

        return $this;
    }

    private function product(int $i = 0): Product
    {
        return Product::orderBy('sku')->skip($i)->firstOrFail();
    }

    private function types(string $key): array
    {
        return collect($this->as($key)->getJson('/api/notifications')->json())->pluck('type')->all();
    }

    private function sell(Store $s, Product $p, int $q = 1): void
    {
        $total = $p->selling_price * $q;
        $this->postJson('/api/sales', [
            'store_id' => $s->id, 'items' => [['product_id' => $p->id, 'quantity' => $q]], 'discount_amount' => 0,
            'payments' => [['method' => 'cash', 'amount' => $total, 'amount_received' => $total, 'change_given' => 0]],
        ])->assertCreated();
    }

    public function test_stock_alerts_reach_the_whole_store_team_and_management_by_email(): void
    {
        $p = $this->product(4);
        $this->as('stock')->postJson('/api/stock/adjustments', ['store_id' => $this->agb->id, 'product_id' => $p->id, 'quantity' => -46, 'reason' => 'inventory'])->assertCreated();
        $this->postJson('/api/stock/adjustments', ['store_id' => $this->agb->id, 'product_id' => $p->id, 'quantity' => -4, 'reason' => 'inventory'])->assertCreated();

        // Toute l'équipe de la boutique, Chef de Pôle et caissier compris
        foreach (['admin', 'storeadmin', 'respagb', 'pole', 'caisseagb', 'stock'] as $who) {
            $this->assertContains('out_of_stock', $this->types($who), $who);
            $this->assertContains('low_stock', $this->types($who), $who);
        }
        // Mais pas les autres boutiques
        $this->assertNotContains('out_of_stock', $this->types('caissecac'));
        $this->assertNotContains('out_of_stock', $this->types('polecac'));

        // Emails : direction et encadrement de la boutique uniquement
        foreach (['admin', 'storeadmin', 'adminagb', 'pole'] as $who) {
            Notification::assertSentTo($this->u[$who], AlertMail::class);
        }
        foreach (['respagb', 'caisseagb', 'stock', 'polecac', 'caissecac'] as $who) {
            Notification::assertNotSentTo($this->u[$who], AlertMail::class);
        }
        Notification::assertSentToTimes($this->u['admin'], AlertMail::class, 2); // stock faible puis rupture
    }

    public function test_failed_operation_sends_no_email_and_mail_can_be_disabled(): void
    {
        $p = $this->product(4);
        // Vente impossible (stock insuffisant) : transaction annulée, aucun email
        $this->as('caisseagb')->postJson('/api/sales', [
            'store_id' => $this->agb->id, 'items' => [['product_id' => $p->id, 'quantity' => 999]], 'discount_amount' => 0,
            'payments' => [['method' => 'cash', 'amount' => $p->selling_price * 999]],
        ])->assertStatus(422);
        Notification::assertNothingSent();

        config(['mm.alert_mail_types' => []]);
        $this->as('stock')->postJson('/api/stock/adjustments', ['store_id' => $this->agb->id, 'product_id' => $p->id, 'quantity' => -50, 'reason' => 'inventory'])->assertCreated();
        $this->assertContains('out_of_stock', $this->types('caisseagb'));
        Notification::assertNothingSent();
    }

    public function test_stock_entry_and_transfer_reception_announce_arrivals(): void
    {
        $p = $this->product(3);
        $mag = Store::where('code', 'MAG')->firstOrFail();
        $this->as('stock')->postJson('/api/stock/adjustments', ['store_id' => $mag->id, 'product_id' => $p->id, 'quantity' => -50, 'reason' => 'inventory'])->assertCreated();
        // Toutes les livraisons arrivent au magasin central
        $this->postJson('/api/stock/entries', [
            'store_id' => $mag->id, 'product_id' => $p->id, 'quantity' => 24, 'lot_number' => 'LOT-7', 'reference' => 'BR-12',
        ])->assertCreated();

        $n = AppNotification::where('type', 'stock_in')->latest('created_at')->firstOrFail();
        $this->assertSame('Retour en stock', $n->title);
        $this->assertStringContainsString('24 × '.$p->name.' reçu(s) à Magasin central', $n->message);
        $this->assertStringContainsString('LOT-7', $n->message);
        $this->assertContains('stock_in', $this->types('stock'));
        $this->assertNotContains('stock_in', $this->types('caissecac'));
        $this->assertNotContains('stock_in', $this->types('caisseagb'));
        Notification::assertSentTo($this->u['admin'], AlertMail::class);

        $t = $this->as('stock')->postJson('/api/transfers', [
            'source_store_id' => $this->agb->id, 'dest_store_id' => $this->cac->id, 'items' => [['product_id' => $p->id, 'quantity' => 5]],
        ])->assertCreated()->json();
        $this->postJson("/api/transfers/{$t['id']}/receive")->assertNoContent();
        $this->assertSame(1, AppNotification::where('type', 'stock_in')->where('title', 'Transfert réceptionné')->count());
        $this->assertStringContainsString('5 unité(s)', AppNotification::where('title', 'Transfert réceptionné')->value('message'));
    }

    public function test_daily_summary_reaches_management_once_with_the_right_figures(): void
    {
        $p = $this->product(6);
        $this->as('caisseagb')->sell($this->agb, $p, 3);
        $this->as('caissecac')->sell($this->cac, $p, 1);

        $this->artisan('mm:daily-summary')->assertSuccessful();

        // Super Admin : bilan du réseau ; Admin Boutique : un bilan par boutique de son périmètre
        $net = AppNotification::where('type', 'daily_summary')->whereNull('store_id')->firstOrFail();
        $this->assertSame(['super_admin'], $net->target_roles);
        $this->assertStringContainsString('2 vente(s)', $net->message);
        $this->assertStringContainsString('4 article(s) vendu(s)', $net->message);
        $this->assertContains('daily_summary', $this->types('admin'));
        $this->assertContains('daily_summary', $this->types('adminagb'));
        $this->assertNotContains('daily_summary', $this->types('caisseagb'));
        $this->assertNotContains('daily_summary', $this->types('pole'));
        $agbTitles = collect($this->as('adminagb')->getJson('/api/notifications')->json())->where('type', 'daily_summary')->pluck('title');
        $this->assertCount(1, $agbTitles); // pas le bilan de Cacaveli ni celui du réseau

        Notification::assertSentTo($this->u['admin'], DailySummaryMail::class);
        Notification::assertSentTo($this->u['adminagb'], DailySummaryMail::class);
        Notification::assertNotSentTo($this->u['pole'], DailySummaryMail::class);

        // Une seule fois par jour, sauf --force
        $this->artisan('mm:daily-summary')->assertSuccessful();
        $this->assertSame(1, AppNotification::where('type', 'daily_summary')->whereNull('store_id')->count());
        $this->artisan('mm:daily-summary', ['--force' => true, '--no-mail' => true])->assertSuccessful();
        $this->assertSame(2, AppNotification::where('type', 'daily_summary')->whereNull('store_id')->count());
    }

    public function test_daily_summary_figures_and_email_rendering(): void
    {
        $p = $this->product(6);
        $q = $this->product(7);
        $this->as('caisseagb')->sell($this->agb, $p, 3);
        $this->sell($this->agb, $q, 49); // 1 restant : stock faible, et à réapprovisionner
        InventoryItem::where('store_id', $this->cac->id)->where('product_id', $q->id)->update(['quantity' => 0]);

        $s = app(DailySummaryService::class)->build(now());
        $this->assertEquals(round($p->selling_price * 3 + $q->selling_price * 49), $s['total']['revenue']);
        $this->assertSame(2, $s['total']['count']);
        $this->assertSame(52, $s['total']['units']);
        $this->assertGreaterThan(0, $s['total']['margin']);
        $this->assertSame($q->name, $s['top_products'][0]['name']);
        $this->assertSame(1, $s['stock']['out_count']);
        $this->assertSame($q->name, $s['reorder'][0]['name']);
        $this->assertSame('MM Cosmétiques Agbalépédo', $s['reorder'][0]['store']);
        $this->assertCount(2, $s['stores']);

        $agbOnly = app(DailySummaryService::class)->build(now(), [$this->agb->id]);
        $this->assertSame(0, $agbOnly['stock']['out_count']);

        $html = (new DailySummaryMail($s, '/daily-summary?date='.now()->toDateString()))->toMail($this->u['admin'])->render();
        $this->assertStringContainsString('Bilan de fin de journée', (string) $html);
        $this->assertStringContainsString($q->name, (string) $html);
        $this->assertStringContainsString('/daily-summary?date=', (string) $html);
    }

    public function test_cron_url_requires_the_secret_key(): void
    {
        $this->getJson('/api/cron/daily-summary?key=x')->assertNotFound();
        config(['mm.cron_key' => str_repeat('k', 40)]);
        $this->getJson('/api/cron/daily-summary?key=mauvaise')->assertNotFound();
        $this->getJson('/api/cron/daily-summary?key='.str_repeat('k', 40))->assertOk()->assertJsonPath('status', 'ok');
        $this->assertSame(1, AppNotification::where('type', 'daily_summary')->whereNull('store_id')->count());
    }
}
