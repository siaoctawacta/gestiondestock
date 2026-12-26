<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\Sale;
use App\Models\Store;
use App\Models\User;
use App\Support\Permissions;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Chargé(e) de vente : ventes à valider par le Responsable Boutique. */
class SalesReviewTest extends TestCase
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
        $mk('adminagb', 'store_admin', $this->agb);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]);

        return $this;
    }

    /** Une vente de 1 × 5 000 dans la boutique du vendeur. */
    private function sell(string $key, ?Store $store = null): array
    {
        $p = Product::orderBy('sku')->first();
        $p->update(['selling_price' => 5000]);
        $store ??= $this->agb;

        return $this->as($key)->postJson('/api/sales', [
            'store_id' => $store->id,
            'items' => [['product_id' => $p->id, 'quantity' => 1]],
            'discount_amount' => 0,
            'payments' => [['method' => 'cash', 'amount' => 5000]],
        ])->assertCreated()->json();
    }

    public function test_vente_du_charge_de_vente_est_a_valider(): void
    {
        $sale = $this->sell('caisseagb');
        $this->assertSame('pending', $sale['review_status']);
        $n = DB::table('app_notifications')->where('type', 'sale_pending')->first();
        $this->assertNotNull($n);
        $this->assertSame($this->agb->id, $n->store_id);
        $roles = json_decode($n->target_roles, true);
        $this->assertContains('store_manager', $roles);
        $this->assertContains('store_admin', $roles);
        $this->assertStringContainsString($sale['reference'], $n->message);
        $this->assertStringContainsString('5 000 XOF', $n->message);
    }

    public function test_vente_du_responsable_na_pas_besoin_de_validation(): void
    {
        $sale = $this->sell('respagb');
        $this->assertNull($sale['review_status']);
        $this->assertSame(0, DB::table('app_notifications')->where('type', 'sale_pending')->count());
    }

    public function test_libelle_du_role(): void
    {
        $this->assertSame('Chargé(e) de vente', DB::table('roles')->where('id', 'cashier')->value('label'));
    }

    public function test_droits_par_defaut(): void
    {
        $this->assertSame(['super_admin', 'store_admin', 'store_manager'], Permissions::DEFAULTS['sales.validate']);
        $this->assertSame(['super_admin', 'store_admin', 'store_manager', 'cashier'], Permissions::DEFAULTS['returns.request']);
        $this->assertTrue(Permissions::can($this->u['respagb'], 'sales.validate'));
        $this->assertFalse(Permissions::can($this->u['caisseagb'], 'sales.validate'));
        $this->assertTrue(Permissions::can($this->u['caisseagb'], 'returns.request'));
    }
}
