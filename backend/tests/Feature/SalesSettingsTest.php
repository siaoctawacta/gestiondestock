<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use App\Support\SalesSettings;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Paramètres de la caisse : remises, modes de paiement, opérateurs Mobile Money, exceptions par boutique. */
class SalesSettingsTest extends TestCase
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
        $mk('storeadmin', 'store_admin', $this->agb, [$this->agb, $this->cac]);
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

    /** Vente d'un article avec une remise exprimée en % du prix. */
    private function pay(Store $store, string $method = 'cash', ?string $provider = null, float $pct = 0, ?string $supervisor = null): TestResponse
    {
        $p = $this->product();
        $discount = floor($p->selling_price * $pct / 100);
        $total = $p->selling_price - $discount;

        return $this->postJson('/api/sales', [
            'store_id' => $store->id, 'items' => [['product_id' => $p->id, 'quantity' => 1]],
            'discount_amount' => $discount, 'supervisor_id' => $supervisor,
            'payments' => [['method' => $method, 'provider' => $provider, 'amount' => $total]],
        ]);
    }

    private function exclude(Store $store, string $mode): void
    {
        DB::table('store_payment_exclusions')->insert(['store_id' => $store->id, 'mode' => $mode]);
        SalesSettings::flush();
    }

    /* ------------------------------------------------------------ Règles appliquées aux ventes */

    public function test_defaults_match_previous_behaviour(): void
    {
        $this->as('caisseagb');
        $this->pay($this->agb, 'cash', null, 15)->assertCreated();
        $this->pay($this->agb, 'cash', null, 16)->assertStatus(422)
            ->assertJsonPath('message', 'Remise supérieure à 15 % : validation superviseur requise.');
        $this->pay($this->agb, 'card')->assertCreated();
        $this->pay($this->agb, 'mobile_money', 'mixx')->assertCreated()->assertJsonPath('payments.0.provider', 'mixx');
        $this->pay($this->agb, 'mobile_money', 'moov')->assertCreated();
        foreach (['wave', 'orange_money', 'mtn', 'inconnu'] as $code) {
            $this->pay($this->agb, 'mobile_money', $code)->assertStatus(422);
        }
        $this->pay($this->agb, 'mobile_money', null)->assertStatus(422);
    }

    public function test_threshold_and_max_apply_to_everyone(): void
    {
        SalesSettings::set('discount.supervisor_threshold', 10);
        SalesSettings::set('discount.max', 30);

        $this->as('caisseagb');
        $this->pay($this->agb, 'cash', null, 12)->assertStatus(422)
            ->assertJsonPath('message', 'Remise supérieure à 10 % : validation superviseur requise.');
        $this->pay($this->agb, 'cash', null, 12, $this->u['respagb']->id)->assertCreated();

        $this->as('admin');
        $this->pay($this->agb, 'cash', null, 30)->assertCreated();
        $this->pay($this->agb, 'cash', null, 35)->assertStatus(422)
            ->assertJsonPath('message', 'Remise maximale autorisée : 30 %');
    }

    public function test_card_disabled_network_or_store(): void
    {
        $this->exclude($this->agb, 'card');
        $this->as('caisseagb')->pay($this->agb, 'card')->assertStatus(422)
            ->assertJsonPath('message', 'Mode de paiement non proposé dans cette boutique');
        $this->as('caissecac')->pay($this->cac, 'card')->assertCreated();

        SalesSettings::set('payment.card_enabled', false);
        $this->as('caissecac')->pay($this->cac, 'card')->assertStatus(422);
        $this->pay($this->cac, 'cash')->assertCreated();
    }

    public function test_provider_must_be_active_and_allowed(): void
    {
        DB::table('payment_providers')->where('code', 'wave')->update(['is_active' => true]);
        DB::table('payment_providers')->where('code', 'moov')->update(['is_active' => false]);
        SalesSettings::flush();
        $this->as('caisseagb');
        $this->pay($this->agb, 'mobile_money', 'wave')->assertCreated();
        $this->pay($this->agb, 'mobile_money', 'moov')->assertStatus(422)
            ->assertJsonPath('message', 'Opérateur Mobile Money inconnu ou archivé');

        $this->exclude($this->agb, 'mixx');
        $this->pay($this->agb, 'mobile_money', 'mixx')->assertStatus(422)
            ->assertJsonPath('message', 'Mode de paiement non proposé dans cette boutique');
        $this->as('caissecac')->pay($this->cac, 'mobile_money', 'mixx')->assertCreated();
    }

    public function test_old_sales_keep_their_provider(): void
    {
        $sale = $this->as('caisseagb')->pay($this->agb, 'mobile_money', 'mixx')->assertCreated()->json();
        DB::table('payments')->where('sale_id', $sale['id'])->update(['provider' => 'wave']);
        $this->getJson('/api/sales')->assertOk()->assertJsonPath('0.payments.0.provider', 'wave');
    }
}
