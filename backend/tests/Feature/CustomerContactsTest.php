<?php

namespace Tests\Feature;

use App\Models\Customer;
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
}
