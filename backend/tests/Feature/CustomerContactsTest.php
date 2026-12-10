<?php

namespace Tests\Feature;

use App\Models\Customer;
use App\Models\CustomerContact;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use App\Support\Permissions;
use App\Support\SalesSettings;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Meilleurs clients, relance des clients qui ne reviennent plus, refus d'être appelé. */
class CustomerContactsTest extends TestCase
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
        $mk('caissecac', 'cashier', $this->cac);
        $mk('pole', 'pole_chief', $this->agb);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]);

        return $this;
    }

    private function product(): Product
    {
        return Product::orderBy('sku')->firstOrFail();
    }

    /** Vente de q articles par le caissier de la boutique, avec client facultatif. */
    private function sell(?array $customer = null, ?Store $store = null, int $q = 1): TestResponse
    {
        $store ??= $this->agb;
        $p = $this->product();
        $this->as($store->is($this->agb) ? 'caisseagb' : 'caissecac');

        return $this->postJson('/api/sales', array_filter([
            'store_id' => $store->id, 'items' => [['product_id' => $p->id, 'quantity' => $q]],
            'customer' => $customer, 'payments' => [['method' => 'cash', 'amount' => $p->selling_price * $q]],
        ], fn ($v) => $v !== null))->assertCreated();
    }

    private function settings(array $relance = []): array
    {
        return [
            'supervisor_threshold' => 15, 'max' => 100, 'cash' => true, 'card' => true,
            'relance' => array_merge(['inactive_days' => 60], $relance),
        ];
    }

    /* ------------------------------------------------------------ Task 1 : schéma, droit, délai, refus */

    public function test_contact_permission_in_catalog(): void
    {
        $this->assertSame(['super_admin', 'store_admin', 'store_manager'], Permissions::DEFAULTS['customers.contact']);
        $this->assertNotContains('customers.contact', Permissions::RESERVED);
        $this->assertTrue(Permissions::can($this->u['respagb'], 'customers.contact'));
        $this->assertFalse(Permissions::can($this->u['pole'], 'customers.contact'));
        $this->assertFalse(Permissions::can($this->u['caisseagb'], 'customers.contact'));
        $this->assertContains('customers.contact', collect($this->as('admin')->getJson('/api/permissions')->assertOk()->json('catalog'))->pluck('key')->all());
    }

    public function test_inactive_days_setting(): void
    {
        $this->assertSame(60, $this->as('admin')->getJson('/api/sales-settings')->assertOk()->json('relance.inactive_days'));
        $this->putJson('/api/sales-settings', $this->settings(['inactive_days' => 90]))->assertOk()->assertJsonPath('relance.inactive_days', 90);
        $this->assertSame(90, SalesSettings::inactiveDays());
        foreach ([14, 366] as $bad) {
            $this->putJson('/api/sales-settings', $this->settings(['inactive_days' => $bad]))
                ->assertStatus(422)->assertJsonPath('message', 'Délai avant relance : entre 15 et 365 jours');
        }
        $this->assertSame(90, SalesSettings::inactiveDays());
        $this->as('respagb')->putJson('/api/sales-settings', $this->settings())->assertForbidden();
    }

    public function test_refused_customer_never_gets_consent_back_at_till(): void
    {
        $this->sell(['phone' => '90112233', 'name' => 'Kossi', 'contact_consent' => true]);
        Customer::where('phone', '22890112233')->update(['contact_consent' => false, 'consent_at' => null, 'do_not_call_at' => now(), 'do_not_call_by' => $this->u['respagb']->id]);
        $this->assertTrue($this->as('caisseagb')->getJson('/api/customers/lookup?phone=90112233')->assertOk()->json('do_not_call'));
        $this->assertFalse($this->getJson('/api/customers/lookup?phone=90999999')->assertOk()->json('do_not_call') ?? false);
        $this->sell(['phone' => '90112233', 'contact_consent' => true]);
        $this->assertFalse((bool) Customer::where('phone', '22890112233')->value('contact_consent'));
    }

    public function test_update_cannot_tick_consent_while_refused(): void
    {
        $this->sell(['phone' => '90112233', 'name' => 'Kossi']);
        $c = Customer::where('phone', '22890112233')->firstOrFail();
        $c->update(['do_not_call_at' => now()]);
        $this->as('admin')->putJson("/api/customers/{$c->id}", ['name' => 'Kossi', 'phone' => '90112233', 'contact_consent' => true])
            ->assertStatus(422)->assertJsonPath('message', 'Ce client a demandé à ne plus être appelé');
        $this->putJson("/api/customers/{$c->id}", ['name' => 'Kossi A.', 'phone' => '90112233', 'contact_consent' => false])->assertOk();
        $this->assertNotNull($this->getJson("/api/customers/{$c->id}")->assertOk()->json('do_not_call_at'));
    }

    public function test_allow_contact_lifts_refusal(): void
    {
        $this->sell(['phone' => '90112233', 'name' => 'Kossi']);
        $c = Customer::where('phone', '22890112233')->firstOrFail();
        $c->update(['do_not_call_at' => now(), 'do_not_call_by' => $this->u['respagb']->id]);
        $this->as('respagb')->postJson("/api/customers/{$c->id}/allow-contact")->assertForbidden();
        $r = $this->as('admin')->postJson("/api/customers/{$c->id}/allow-contact")->assertOk()->json();
        $this->assertTrue($r['contact_consent']);
        $this->assertNull($r['do_not_call_at']);
        $this->assertNotNull(Customer::find($c->id)->consent_at);
        $this->assertTrue(DB::table('audit_logs')->where('action', 'CUSTOMER_ALLOW_CONTACT')->where('entity_id', $c->id)->exists());
    }

    /* ------------------------------------------------------------ Task 2 : classement, liste à rappeler, appels */

    /** Achat de q articles il y a $days jours (client avec accord par défaut). */
    private function buy(string $phone, int $days, ?Store $store = null, int $q = 1, bool $consent = true, ?string $name = null): array
    {
        $base = now();
        $this->travelTo($base->copy()->subDays($days));
        $sale = $this->sell(['phone' => $phone, 'name' => $name ?? "Client {$phone}", 'contact_consent' => $consent], $store, $q)->json();
        $this->travelTo($base);

        return $sale;
    }

    private function price(): float
    {
        return (float) $this->product()->selling_price;
    }

    private function cid(string $phone): string
    {
        return Customer::where('phone', '228'.$phone)->value('id');
    }

    /** @return array<string, array<string, mixed>> liste « à rappeler » indexée par nom */
    private function toCall(string $as, string $query = ''): array
    {
        $r = $this->as($as)->getJson('/api/customers/to-call'.$query)->assertOk()->json();

        return collect($r['customers'])->keyBy('name')->all() + ['_stats' => $r['stats']];
    }

    private function phone(string $as, string $phone, string $result, ?string $on = null, int $daysAgo = 0): TestResponse
    {
        $base = now();
        $this->travelTo($base->copy()->subDays($daysAgo));
        $r = $this->as($as)->postJson('/api/customers/'.$this->cid($phone).'/contacts', array_filter(['result' => $result, 'call_back_on' => $on, 'note' => 'Note'], fn ($v) => $v !== null));
        $this->travelTo($base);

        return $r;
    }

    public function test_top_customers_by_net_amount_and_period(): void
    {
        $p = $this->price();
        foreach ([10, 20, 30] as $d) {
            $this->buy('90000001', $d, name: 'Kossi');
        }
        $ama = $this->buy('90000002', 5, q: 5, name: 'Ama');
        $this->buy('90000003', 150, q: 2, name: 'Yao');
        $this->buy('90000004', 2, q: 10, name: 'Efi');
        $this->as('respagb')->postJson("/api/sales/{$ama['id']}/returns", ['items' => [['product_id' => $this->product()->id, 'quantity' => 1, 'restock' => true]], 'reason' => 'defective'])->assertCreated();
        $this->as('admin')->postJson('/api/customers/'.$this->cid('90000004').'/erase')->assertOk();

        $top = $this->as('admin')->getJson('/api/customers/top?period=12m')->assertOk()->json();
        $this->assertSame(['Ama', 'Kossi', 'Yao'], array_column($top, 'name'));
        $this->assertSame([1, 2, 3], array_column($top, 'rank'));
        $this->assertEquals([4 * $p, 3 * $p, 2 * $p], array_column($top, 'period_amount'));
        $this->assertSame(1, $top[0]['period_purchases']);
        $this->assertEquals(4 * $p, $top[0]['basket']);
        $this->assertSame($this->agb->id, $top[0]['store_id']);
        $this->assertSame(['Ama', 'Kossi'], array_column($this->getJson('/api/customers/top?period=3m')->json(), 'name'));
        $this->assertSame(['Ama', 'Kossi', 'Yao'], array_column($this->as('respagb')->getJson('/api/customers/top')->json(), 'name'));
        $this->assertSame([], $this->as('respcac')->getJson('/api/customers/top')->json());
        $this->as('caisseagb')->getJson('/api/customers/top')->assertForbidden();
    }

    public function test_to_call_rules(): void
    {
        $this->buy('90000001', 90, name: 'Un achat');
        foreach ([100, 61] as $d) {
            $this->buy('90000002', $d, name: 'Inactif');
        }
        foreach ([100, 59] as $d) {
            $this->buy('90000003', $d, name: 'Récent');
        }
        foreach ([100, 70] as $d) {
            $this->buy('90000004', $d, consent: false, name: 'Sans accord');
        }
        $list = $this->toCall('respagb');
        $stats = $list['_stats'];
        unset($list['_stats']);
        $this->assertSame(['Inactif'], array_keys($list));
        $this->assertSame(61, $list['Inactif']['days_since']);
        $this->assertSame(3, $list['Inactif']['group']);
        $this->assertSame(2, $list['Inactif']['purchases']);
        $this->assertNull($list['Inactif']['last_contact']);
        $this->assertSame(1, $stats['callable']);
        $this->assertSame(1, $stats['lost_without_consent']);

        SalesSettings::set('customers.inactive_days', 90);
        $this->assertArrayNotHasKey('Inactif', $this->toCall('respagb'));
    }

    public function test_attached_store_follows_last_purchase(): void
    {
        $this->buy('90000001', 100, name: 'Mobile');
        $this->buy('90000001', 80);
        $this->assertArrayHasKey('Mobile', $this->toCall('respagb'));
        $this->assertArrayNotHasKey('Mobile', $this->toCall('respcac'));
        $this->buy('90000001', 70, $this->cac);
        $this->assertArrayNotHasKey('Mobile', $this->toCall('respagb'));
        $this->assertArrayHasKey('Mobile', $this->toCall('respcac'));
        $this->assertSame($this->cac->id, $this->toCall('admin')['Mobile']['store_id']);
        $this->assertArrayHasKey('Mobile', $this->toCall('admin', '?store_id='.$this->cac->id));
        $this->assertArrayNotHasKey('Mobile', $this->toCall('admin', '?store_id='.$this->agb->id));
        $this->phone('respagb', '90000001', 'reached')->assertStatus(422)->assertJsonPath('message', 'Ce client n’est pas rattaché à vos boutiques');
    }

    public function test_refunded_sale_still_counts(): void
    {
        $this->buy('90000001', 100, name: 'Rendu');
        $last = $this->buy('90000001', 70);
        $this->as('respagb')->postJson("/api/sales/{$last['id']}/returns", ['items' => [['product_id' => $this->product()->id, 'quantity' => 1, 'restock' => true]], 'reason' => 'defective'])->assertCreated();
        $row = $this->toCall('respagb')['Rendu'];
        $this->assertSame(2, $row['purchases']);
        $this->assertSame(70, $row['days_since']);
        $this->assertEquals($this->price(), $row['total_spent']);
    }

    public function test_contact_results_and_pause(): void
    {
        foreach (['Gag' => '90000001', 'Hah' => '90000002', 'Iai' => '90000003', 'Jaj' => '90000004', 'Kak' => '90000005'] as $name => $phone) {
            $this->buy($phone, 100, name: $name);
            $this->buy($phone, 70);
        }
        $this->phone('respagb', '90000001', 'reached')->assertCreated();
        $this->phone('respagb', '90000002', 'call_back', now()->addDays(5)->format('Y-m-d'))->assertCreated();
        $this->phone('respagb', '90000003', 'no_answer')->assertCreated();
        $this->phone('respagb', '90000004', 'call_back')->assertCreated();
        $k = $this->phone('respagb', '90000005', 'do_not_call')->assertCreated()->json();
        $this->assertSame('do_not_call', $k['result']);

        $list = $this->toCall('respagb');
        $this->assertSame(['Jaj', 'Iai'], array_values(array_filter(array_keys($list), fn ($n) => $n !== '_stats')));
        $this->assertSame([1, 2], [$list['Jaj']['group'], $list['Iai']['group']]);
        $this->assertSame('no_answer', $list['Iai']['last_contact']['result']);
        $this->assertSame('Respagb Test', $list['Iai']['last_contact']['user_name']);
        $this->assertSame(1, $list['_stats']['lost_without_consent']);
        $kc = Customer::find($this->cid('90000005'));
        $this->assertFalse($kc->contact_consent);
        $this->assertNotNull($kc->do_not_call_at);
        $this->assertSame($this->u['respagb']->id, $kc->do_not_call_by);
        $this->assertTrue(DB::table('audit_logs')->where('action', 'CUSTOMER_DO_NOT_CALL')->where('entity_id', $kc->id)->exists());

        $this->travel(6)->days();
        $list = $this->toCall('respagb');
        $this->assertSame(1, $list['Hah']['group']);
        $this->assertArrayNotHasKey('Gag', $list);
        $this->travel(25)->days();
        $this->assertSame(3, $this->toCall('respagb')['Gag']['group']);
    }

    public function test_purchase_after_call_cancels_pause(): void
    {
        $this->buy('90000001', 200, name: 'Revenu');
        $this->buy('90000001', 150);
        $this->phone('respagb', '90000001', 'reached', daysAgo: 140)->assertCreated();
        $this->buy('90000001', 130);
        $row = $this->toCall('respagb')['Revenu'];
        $this->assertSame(3, $row['group']);
        $this->assertSame(3, $row['purchases']);
    }

    public function test_contact_permissions_and_scope(): void
    {
        $this->buy('90000001', 100, name: 'Mam');
        $this->buy('90000001', 70);
        $this->phone('pole', '90000001', 'reached')->assertForbidden();
        $this->phone('caisseagb', '90000001', 'reached')->assertForbidden();
        $this->phone('respcac', '90000001', 'reached')->assertStatus(422)->assertJsonPath('message', 'Ce client n’est pas rattaché à vos boutiques');
        $this->phone('respagb', '90000001', 'foo')->assertStatus(422)->assertJsonPath('message', 'Résultat de l’appel obligatoire');
        $this->phone('respagb', '90000001', 'call_back', now()->subDay()->format('Y-m-d'))->assertStatus(422)->assertJsonPath('message', 'Date de rappel invalide');
        $this->phone('respagb', '90000001', 'call_back', now()->format('Y-m-d'))->assertStatus(422)->assertJsonPath('message', 'Date de rappel invalide');
        $this->phone('respagb', '90000001', 'no_answer', now()->addDay()->format('Y-m-d'))->assertStatus(422)->assertJsonPath('message', 'Date de rappel invalide');
        $r = $this->phone('respagb', '90000001', 'reached')->assertCreated()->json();
        $this->assertSame([$this->agb->id, 'Respagb Test', 'Note'], [$r['store_id'], $r['user_name'], $r['note']]);
        $this->assertTrue(DB::table('audit_logs')->where('action', 'CUSTOMER_CONTACT')->where('entity_id', $this->cid('90000001'))->exists());
        $this->as('pole')->getJson('/api/customers/to-call')->assertOk();
    }

    public function test_returned_after_call_stats(): void
    {
        foreach (['Nan' => '90000001', 'Oao' => '90000002', 'Rar' => '90000003'] as $name => $phone) {
            $this->buy($phone, 100, name: $name);
            $this->buy($phone, 70);
        }
        $this->phone('respagb', '90000001', 'reached', daysAgo: 20)->assertCreated();
        $this->buy('90000001', 10, q: 2);
        $this->phone('respagb', '90000002', 'call_back', daysAgo: 25)->assertCreated();
        $this->phone('respagb', '90000003', 'reached', daysAgo: 45)->assertCreated();
        $this->buy('90000003', 5);
        $stats = $this->toCall('respagb')['_stats'];
        $this->assertSame(2, $stats['calls']);
        $this->assertSame(1, $stats['reached']);
        $this->assertSame(1, $stats['returned']);
        $this->assertEquals(2 * $this->price(), $stats['returned_amount']);
        $this->assertSame(0, $this->toCall('respcac')['_stats']['calls']);
    }

    public function test_show_lists_contacts(): void
    {
        $this->buy('90000001', 100, name: 'Sas');
        $this->buy('90000001', 70);
        $this->phone('respagb', '90000001', 'no_answer', daysAgo: 2)->assertCreated();
        $this->phone('respagb', '90000001', 'do_not_call')->assertCreated();
        $c = $this->as('admin')->getJson('/api/customers/'.$this->cid('90000001'))->assertOk()->json();
        $this->assertSame(['do_not_call', 'no_answer'], array_column($c['contacts'], 'result'));
        $this->assertSame('Respagb Test', $c['do_not_call_by_name']);
        $this->assertNotNull($c['do_not_call_at']);
    }

    public function test_erase_clears_call_notes(): void
    {
        $this->buy('90000001', 100, name: 'Sas');
        $this->buy('90000001', 70);
        $this->phone('respagb', '90000001', 'no_answer')->assertCreated();
        $id = $this->cid('90000001');
        $this->as('admin')->postJson("/api/customers/{$id}/erase")->assertOk();
        $this->assertSame([null], CustomerContact::where('customer_id', $id)->pluck('note')->all());
    }

    public function test_show_lists_only_calls_of_stores_in_scope(): void
    {
        $this->buy('90000001', 100, name: 'Sas');
        $this->buy('90000001', 90, $this->cac);
        $this->phone('respcac', '90000001', 'no_answer')->assertCreated();
        $id = $this->cid('90000001');
        $this->assertSame([], $this->as('respagb')->getJson("/api/customers/{$id}")->assertOk()->json('contacts'));
        $this->assertCount(1, $this->as('respcac')->getJson("/api/customers/{$id}")->assertOk()->json('contacts'));
        $this->assertCount(1, $this->as('admin')->getJson("/api/customers/{$id}")->assertOk()->json('contacts'));
    }
}
