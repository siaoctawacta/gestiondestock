<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use App\Support\Permissions;
use App\Support\SalesSettings;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Clients, fidélité et informations saisies à la caisse. */
class CustomersTest extends TestCase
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
        $mk = fn (string $key, string $role, ?Store $store, array $extra = []) => $this->u[$key] = tap(User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]), fn (User $user) => $user->extraStores()->sync(array_map(fn ($s) => $s->id, $extra)));
        $mk('admin', 'super_admin', null);
        $mk('storeadmin', 'store_admin', $this->agb, [$this->agb]);
        $mk('respagb', 'store_manager', $this->agb);
        $mk('caisseagb', 'cashier', $this->agb);
        $mk('caissecac', 'cashier', $this->cac);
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

    /** @return array<string, mixed> réglages complets valides, modifiables */
    private function settings(array $fields = [], array $loyalty = []): array
    {
        return [
            'supervisor_threshold' => 15, 'max' => 100, 'cash' => true, 'card' => true,
            'fields' => array_merge(['customer_phone' => 'optional', 'customer_name' => 'optional', 'mobile_money_reference' => 'optional'], $fields),
            'loyalty' => array_merge(['enabled' => false, 'xof_per_point' => 1000, 'point_value' => 10, 'min_redeem' => 100, 'supervisor_points' => 500], $loyalty),
        ];
    }

    private function setSettings(array $fields = [], array $loyalty = []): void
    {
        foreach ($fields as $k => $v) {
            SalesSettings::set("fields.$k", $v);
        }
        foreach ($loyalty as $k => $v) {
            SalesSettings::set("loyalty.$k", $v);
        }
    }

    /* ------------------------------------------------------------ Task 1 : réglages et droits */

    public function test_settings_defaults_and_coherence(): void
    {
        $s = $this->as('caisseagb')->getJson('/api/sales-settings')->assertOk()->json();
        $this->assertSame(['customer_phone' => 'optional', 'customer_name' => 'optional', 'mobile_money_reference' => 'optional'], $s['fields']);
        $this->assertSame(['enabled' => false, 'xof_per_point' => 1000, 'point_value' => 10, 'min_redeem' => 100, 'supervisor_points' => 500], $s['loyalty']);

        $this->as('admin');
        $this->putJson('/api/sales-settings', $this->settings(['customer_name' => 'required']))
            ->assertStatus(422)->assertJsonPath('message', 'Le nom du client ne peut être obligatoire que si le téléphone l’est aussi');
        $this->putJson('/api/sales-settings', $this->settings(['customer_phone' => 'hidden']))
            ->assertStatus(422)->assertJsonPath('message', 'Le nom du client doit être masqué si le téléphone l’est');
        $this->putJson('/api/sales-settings', $this->settings(['customer_phone' => 'hidden', 'customer_name' => 'hidden'], ['enabled' => true]))
            ->assertStatus(422)->assertJsonPath('message', 'La fidélité demande le téléphone du client : il ne peut pas être masqué');
        $this->putJson('/api/sales-settings', $this->settings([], ['xof_per_point' => 0]))->assertStatus(422);
        $this->putJson('/api/sales-settings', $this->settings(['customer_phone' => 'bizarre']))->assertStatus(422);

        $ok = $this->putJson('/api/sales-settings', $this->settings(
            ['customer_phone' => 'required', 'customer_name' => 'required', 'mobile_money_reference' => 'hidden'],
            ['enabled' => true, 'xof_per_point' => 500, 'point_value' => 5, 'min_redeem' => 50, 'supervisor_points' => null],
        ))->assertOk()->json();
        $this->assertSame('required', $ok['fields']['customer_name']);
        $this->assertSame(['enabled' => true, 'xof_per_point' => 500, 'point_value' => 5, 'min_redeem' => 50, 'supervisor_points' => null], $ok['loyalty']);
        $this->assertSame('required', SalesSettings::field('customer_phone'));
        $this->assertNull(SalesSettings::loyalty()['supervisor_points']);
        $this->assertTrue(DB::table('audit_logs')->where('entity', 'settings')->where('details', 'like', '%fidélité%')->exists());

        // Ancien format sans fields ni loyalty : toujours accepté, ne touche pas aux nouveaux réglages.
        $this->putJson('/api/sales-settings', ['supervisor_threshold' => 10, 'max' => 50, 'cash' => true, 'card' => true])->assertOk()
            ->assertJsonPath('loyalty.enabled', true);
    }

    public function test_customer_permissions_in_catalog(): void
    {
        $this->assertSame(['super_admin', 'store_admin', 'store_manager', 'pole_chief'], Permissions::DEFAULTS['customers.view']);
        $this->assertSame(['super_admin', 'store_admin'], Permissions::DEFAULTS['customers.edit']);
        $this->assertNotContains('customers.view', Permissions::RESERVED);
        $this->assertTrue(Permissions::can($this->u['respagb'], 'customers.view'));
        $this->assertFalse(Permissions::can($this->u['respagb'], 'customers.edit'));
        $this->assertTrue(Permissions::can($this->u['storeadmin'], 'customers.edit'));
        $this->assertFalse(Permissions::can($this->u['caisseagb'], 'customers.view'));
    }
}
