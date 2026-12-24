<?php

namespace Tests\Feature;

use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use App\Notifications\DailySummaryMail;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Request as HttpRequest;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Notification;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Envoi WhatsApp des ruptures de stock et du bilan du soir (avec le fichier Excel). */
class WhatsAppDeliveryTest extends TestCase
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
        $this->withoutDefer();
        config(['mm.whatsapp.token' => 'TOKEN-SECRET', 'mm.whatsapp.phone_number_id' => 'PNID', 'mm.frontend_url' => 'https://stockpro.test']);
        $this->seed(DemoCatalogSeeder::class);
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $this->cac = Store::where('code', 'BTQ-CAC')->firstOrFail();

        $mk = fn (string $key, string $role, ?Store $store, ?string $phone, bool $wa, array $extra = []) => $this->u[$key] = tap(User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg", 'phone' => $phone,
            'whatsapp_notifications' => $wa, 'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]), fn (User $user) => $user->extraStores()->sync(array_map(fn ($s) => $s->id, $extra)));

        $mk('admin', 'super_admin', null, '+228 90 00 00 01', true);
        $mk('storeadmin', 'store_admin', $this->agb, '90000002', true, [$this->agb, $this->cac]);
        $mk('adminagb', 'store_admin', $this->agb, '90000003', false);
        $mk('polecac', 'pole_chief', $this->cac, '90000004', true);
        $mk('nophone', 'store_manager', $this->agb, null, true);
        $mk('caisseagb', 'cashier', $this->agb, '90000005', false);
        $mk('caissecac', 'cashier', $this->cac, '90000006', false);
    }

    private function fakeMeta(): void
    {
        Http::fake([
            'graph.facebook.com/*/media' => Http::response(['id' => 'MEDIA1']),
            'graph.facebook.com/*' => Http::response(['messages' => [['id' => 'wamid.1']]]),
        ]);
    }

    /** @return array<int, array<string, mixed>> corps des messages envoyés */
    private function messages(?string $template = null): array
    {
        return Http::recorded()->map(fn ($pair) => $pair[0])
            ->filter(fn (HttpRequest $r) => str_ends_with($r->url(), '/messages'))
            ->map(fn (HttpRequest $r) => $r->data())
            ->filter(fn ($d) => $template === null || $d['template']['name'] === $template)
            ->values()->all();
    }

    private function stockOf(Product $p, Store $s): int
    {
        return (int) InventoryItem::where('product_id', $p->id)->where('store_id', $s->id)->value('quantity');
    }

    /** Vend tout le stock des produits donnés à Agbalépédo. */
    private function sellAll(Product ...$products): TestResponse
    {
        Sanctum::actingAs($this->u['caisseagb']);
        $items = [];
        $total = 0;
        foreach ($products as $p) {
            $q = $this->stockOf($p, $this->agb);
            $items[] = ['product_id' => $p->id, 'quantity' => $q];
            $total += $p->selling_price * $q;
        }

        return $this->postJson('/api/sales', [
            'store_id' => $this->agb->id, 'items' => $items, 'discount_amount' => 0,
            'payments' => [['method' => 'cash', 'amount' => $total, 'amount_received' => $total, 'change_given' => 0]],
        ]);
    }

    private function product(int $i): Product
    {
        return Product::orderBy('sku')->skip($i)->firstOrFail();
    }

    public function test_out_of_stock_goes_to_opted_in_people_in_scope(): void
    {
        $this->fakeMeta();
        $p = $this->product(4);
        $this->sellAll($p)->assertCreated();

        $sent = $this->messages('mm_rupture_stock');
        $this->assertEqualsCanonicalizing(['22890000001', '22890000002'], array_column($sent, 'to'));
        $params = array_column($sent[0]['template']['components'][0]['parameters'], 'text');
        $this->assertSame([$p->name, $this->agb->name, 'https://stockpro.test/inventory?filter=out'], $params);
    }

    public function test_warehouse_out_of_stock_sends_no_whatsapp(): void
    {
        $this->fakeMeta();
        $p = $this->product(4);
        $mag = Store::where('code', 'MAG')->firstOrFail();
        Sanctum::actingAs($this->u['admin']);
        $this->postJson('/api/stock/adjustments', ['store_id' => $mag->id, 'product_id' => $p->id, 'quantity' => -$this->stockOf($p, $mag), 'reason' => 'inventory'])->assertCreated();

        $this->assertSame([], $this->messages());
        $this->assertDatabaseHas('app_notifications', ['type' => 'out_of_stock', 'store_id' => $mag->id]);
    }

    public function test_low_stock_sends_no_whatsapp(): void
    {
        $this->fakeMeta();
        $p = $this->product(4);
        Sanctum::actingAs($this->u['admin']);
        $this->postJson('/api/stock/adjustments', ['store_id' => $this->agb->id, 'product_id' => $p->id, 'quantity' => -($this->stockOf($p, $this->agb) - 1), 'reason' => 'inventory'])->assertCreated();

        $this->assertSame([], $this->messages());
    }

    public function test_whatsapp_is_independent_from_mail_settings(): void
    {
        $this->fakeMeta();
        config(['mm.alert_mail_types' => []]);
        $this->sellAll($this->product(4))->assertCreated();

        $this->assertCount(2, $this->messages('mm_rupture_stock'));
    }

    public function test_meta_down_does_not_break_a_sale(): void
    {
        $calls = 0;
        Http::fake(function () use (&$calls) {
            $calls++;
            throw new ConnectionException('timeout');
        });
        $this->sellAll($this->product(4), $this->product(5))->assertCreated();

        $this->assertSame(1, $calls, 'Après la première panne, plus aucun essai');
    }

    public function test_daily_summary_sends_whatsapp_with_excel_after_mail(): void
    {
        $this->fakeMeta();
        $this->sellAll($this->product(4))->assertCreated();
        Http::fake([
            'graph.facebook.com/*/media' => Http::response(['id' => 'MEDIA1']),
            'graph.facebook.com/*' => Http::response(['messages' => [['id' => 'wamid.1']]]),
        ]);
        $day = now()->toDateString();

        $this->artisan('mm:daily-summary')->expectsOutputToContain('WhatsApp : 3')->assertSuccessful();

        $sent = collect($this->messages('mm_bilan_jour'))->keyBy('to');
        $this->assertEqualsCanonicalizing(['22890000001', '22890000002', '22890000004'], $sent->keys()->all());
        $header = $sent['22890000001']['template']['components'][0];
        $this->assertSame(['type' => 'header', 'parameters' => [['type' => 'document', 'document' => ['id' => 'MEDIA1', 'filename' => "Bilan-{$day}.xlsx"]]]], $header);
        $body = array_column($sent['22890000001']['template']['components'][1]['parameters'], 'text');
        $this->assertCount(8, $body);
        $this->assertSame(now()->format('d/m/Y'), $body[0]);
        $this->assertSame('Tout le réseau', $body[1]);
        $this->assertSame("https://stockpro.test/daily-summary?date={$day}", $body[7]);
        $this->assertStringContainsString($this->agb->name, $sent['22890000002']['template']['components'][1]['parameters'][1]['text']);
        $this->assertSame($this->cac->name, $sent['22890000004']['template']['components'][1]['parameters'][1]['text']);

        // Un téléversement par périmètre (réseau ; AGB+CAC ; CAC)
        $uploads = Http::recorded()->filter(fn ($pair) => str_ends_with($pair[0]->url(), '/media'))->count();
        $this->assertSame(3, $uploads);

        // L'email du bilan porte le fichier Excel
        Notification::assertSentTo($this->u['admin'], DailySummaryMail::class, function (DailySummaryMail $n) use ($day) {
            $mail = $n->toMail($this->u['admin']);

            return count($mail->rawAttachments) === 1 && $mail->rawAttachments[0]['name'] === "Bilan-{$day}.xlsx"
                && str_starts_with($mail->rawAttachments[0]['data'], 'PK');
        });
    }

    public function test_daily_summary_mail_survives_whatsapp_failures(): void
    {
        Http::fake(['graph.facebook.com/*/media' => Http::response(['error' => ['message' => 'bad']], 400),
            'graph.facebook.com/*' => Http::response(['messages' => [['id' => 'x']]])]);
        $this->artisan('mm:daily-summary')->expectsOutputToContain('WhatsApp : 0')->assertSuccessful();
        $this->assertSame([], $this->messages('mm_bilan_jour'));
        Notification::assertSentTo($this->u['admin'], DailySummaryMail::class);

        Http::fake(fn () => throw new ConnectionException('timeout'));
        $this->artisan('mm:daily-summary', ['--force' => true])->assertSuccessful();
        Notification::assertSentToTimes($this->u['admin'], DailySummaryMail::class, 2);
    }

    public function test_no_whatsapp_option(): void
    {
        $this->fakeMeta();
        $this->artisan('mm:daily-summary', ['--no-whatsapp' => true])->assertSuccessful();
        Http::assertNothingSent();
    }

    public function test_invalid_numbers_are_logged_not_silently_dropped(): void
    {
        $this->fakeMeta();
        Log::spy();
        $this->u['admin']->update(['phone' => '123']);
        $this->sellAll($this->product(4))->assertCreated();

        $this->assertSame(['22890000002'], array_column($this->messages('mm_rupture_stock'), 'to'));
        Log::shouldHaveReceived('warning')->withArgs(fn ($m) => str_contains((string) $m, $this->u['admin']->id)
            && str_contains((string) $m, 'numéro') && ! str_contains((string) $m, '123'));
    }
}
