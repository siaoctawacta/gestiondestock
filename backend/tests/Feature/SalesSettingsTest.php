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

    /* ------------------------------------------------------------ API des réglages */

    public function test_everyone_reads_settings(): void
    {
        $this->as('caisseagb')->getJson('/api/sales-settings')->assertOk()
            ->assertJsonPath('discount.supervisor_threshold', 15)
            ->assertJsonPath('discount.max', 100)
            ->assertJsonPath('methods.cash', true)
            ->assertJsonPath('methods.card', true)
            ->assertJsonPath('providers.0.code', 'mixx')
            ->assertJsonPath('providers.0.name', 'Mixx by Yas')
            ->assertJsonPath('providers.0.is_active', true)
            ->assertJsonPath('providers.2.code', 'wave')
            ->assertJsonPath('providers.2.is_active', false)
            ->assertJsonCount(5, 'providers');
    }

    public function test_only_super_admin_writes(): void
    {
        $this->as('storeadmin');
        $this->putJson('/api/sales-settings', ['supervisor_threshold' => 10, 'max' => 50, 'cash' => true, 'card' => true])->assertForbidden();
        $this->postJson('/api/payment-providers', ['name' => 'Flooz', 'color' => '#22c55e'])->assertForbidden();
        $this->putJson('/api/payment-providers/mixx', ['is_active' => false])->assertForbidden();
        $this->putJson("/api/stores/{$this->agb->id}/payment-exclusions", ['modes' => ['card']])->assertForbidden();
        $this->assertSame(15.0, SalesSettings::threshold());
    }

    public function test_validation(): void
    {
        $this->as('admin');
        $this->putJson('/api/sales-settings', ['supervisor_threshold' => 40, 'max' => 30, 'cash' => true, 'card' => true])->assertStatus(422);
        $this->putJson('/api/sales-settings', ['supervisor_threshold' => 10, 'max' => 120, 'cash' => true, 'card' => true])->assertStatus(422);
        $this->postJson('/api/payment-providers', ['name' => 'Flooz', 'color' => 'vert'])->assertStatus(422);
        $this->postJson('/api/payment-providers', ['name' => 'Card', 'color' => '#22c55e'])->assertStatus(422);
        $this->postJson('/api/payment-providers', ['name' => 'Mixx by Yas', 'color' => '#22c55e'])->assertStatus(422);
        $this->postJson('/api/payment-providers', ['name' => 'wave', 'color' => '#22c55e'])->assertStatus(422)
            ->assertJsonPath('archived_code', 'wave');
        $this->putJson("/api/stores/{$this->agb->id}/payment-exclusions", ['modes' => ['inconnu']])->assertStatus(422);

        $this->putJson('/api/sales-settings', ['supervisor_threshold' => 12.5, 'max' => 40, 'cash' => true, 'card' => false])->assertOk()
            ->assertJsonPath('discount.supervisor_threshold', 12.5)->assertJsonPath('methods.card', false);
        $this->assertSame(40.0, SalesSettings::max());
    }

    public function test_provider_lifecycle(): void
    {
        $this->as('admin');
        $this->postJson('/api/payment-providers', ['name' => 'T-Money', 'color' => '#22c55e'])->assertCreated()
            ->assertJsonPath('code', 't_money')->assertJsonPath('is_active', true)->assertJsonPath('sort', 5);
        $this->as('caisseagb')->pay($this->agb, 'mobile_money', 't_money')->assertCreated();

        $this->as('admin')->putJson('/api/payment-providers/t_money', ['name' => 'Togocom Money', 'color' => '#16a34a'])->assertOk()
            ->assertJsonPath('code', 't_money')->assertJsonPath('name', 'Togocom Money');
        $this->putJson('/api/payment-providers/t_money', ['is_active' => false])->assertOk();
        $this->as('caisseagb')->pay($this->agb, 'mobile_money', 't_money')->assertStatus(422);

        $this->as('admin')->putJson('/api/payment-providers/wave', ['is_active' => true])->assertOk();
        $this->as('caisseagb')->pay($this->agb, 'mobile_money', 'wave')->assertCreated();
        $this->as('admin')->putJson('/api/payment-providers/inconnu', ['is_active' => true])->assertNotFound();
    }

    public function test_never_leave_a_store_without_mode(): void
    {
        $this->as('admin');
        $this->putJson("/api/stores/{$this->agb->id}/payment-exclusions", ['modes' => ['mixx', 'moov', 'card']])->assertOk()
            ->assertJsonPath("exclusions.{$this->agb->id}", ['mixx', 'moov', 'card']);
        $this->putJson('/api/sales-settings', ['supervisor_threshold' => 15, 'max' => 100, 'cash' => false, 'card' => true])
            ->assertStatus(422)->assertJsonPath('message', "La boutique {$this->agb->name} n'aurait plus aucun mode de paiement");
        $this->assertTrue(SalesSettings::cashEnabled());

        $this->putJson("/api/stores/{$this->agb->id}/payment-exclusions", ['modes' => ['cash', 'card', 'mixx', 'moov']])
            ->assertStatus(422)->assertJsonPath('message', "La boutique {$this->agb->name} n'aurait plus aucun mode de paiement");
        $this->assertSame(['mixx', 'moov', 'card'], SalesSettings::exclusions()[$this->agb->id]);

        $this->putJson('/api/sales-settings', ['supervisor_threshold' => 15, 'max' => 100, 'cash' => true, 'card' => false])->assertOk();
        $this->putJson('/api/payment-providers/mixx', ['is_active' => false])->assertOk();
        $this->putJson('/api/sales-settings', ['supervisor_threshold' => 15, 'max' => 100, 'cash' => false, 'card' => false])->assertStatus(422);
        $this->putJson("/api/stores/{$this->agb->id}/payment-exclusions", ['modes' => []])->assertOk()
            ->assertJsonPath("exclusions.{$this->agb->id}", null);
    }

    public function test_changes_are_audited(): void
    {
        $this->as('admin');
        $this->putJson('/api/sales-settings', ['supervisor_threshold' => 10, 'max' => 50, 'cash' => true, 'card' => true])->assertOk();
        $this->postJson('/api/payment-providers', ['name' => 'Flooz', 'color' => '#22c55e'])->assertCreated();
        $this->putJson('/api/payment-providers/flooz', ['is_active' => false])->assertOk();
        $this->putJson("/api/stores/{$this->agb->id}/payment-exclusions", ['modes' => ['card']])->assertOk();
        $this->assertSame(
            ['settings', 'payment_providers', 'payment_providers', 'store_payment_exclusions'],
            DB::table('audit_logs')->orderBy('created_at')->orderBy('id')->pluck('entity')->filter(fn ($e) => $e !== 'sales')->values()->all(),
        );
        $this->assertStringContainsString('10 %', DB::table('audit_logs')->where('entity', 'settings')->value('details'));
    }

    public function test_closed_store_cannot_be_reopened_without_mode(): void
    {
        $this->as('admin');
        $this->putJson("/api/stores/{$this->cac->id}/payment-exclusions", ['modes' => ['card', 'mixx', 'moov']])->assertOk();
        $this->cac->update(['is_active' => false]);
        $this->putJson('/api/sales-settings', ['supervisor_threshold' => 15, 'max' => 100, 'cash' => false, 'card' => true])
            ->assertStatus(422)->assertJsonPath('message', "La boutique {$this->cac->name} n'aurait plus aucun mode de paiement");
        $this->assertTrue(SalesSettings::cashEnabled());
    }

    public function test_relance_message_saved_and_readable_by_cashier(): void
    {
        $this->as('caisseagb')->getJson('/api/sales-settings')->assertOk()
            ->assertJsonPath('relance.message', SalesSettings::DEFAULT_RELANCE_MESSAGE);
        $this->as('admin')->putJson('/api/sales-settings', [
            'supervisor_threshold' => 15, 'max' => 100, 'cash' => true, 'card' => true,
            'relance' => ['inactive_days' => 60, 'message' => '  Bonjour {nom}, revenez !  '],
        ])->assertOk()->assertJsonPath('relance.message', 'Bonjour {nom}, revenez !');
        $this->as('caisseagb')->getJson('/api/sales-settings')->assertJsonPath('relance.message', 'Bonjour {nom}, revenez !');
        $this->assertDatabaseHas('audit_logs', ['details' => 'Relance des clients : message modifié']);

        // Changer le délai seul garde le message
        $this->as('admin')->putJson('/api/sales-settings', [
            'supervisor_threshold' => 15, 'max' => 100, 'cash' => true, 'card' => true, 'relance' => ['inactive_days' => 30],
        ])->assertOk()->assertJsonPath('relance.message', 'Bonjour {nom}, revenez !')->assertJsonPath('relance.inactive_days', 30);
    }

    public function test_relance_message_length_checked(): void
    {
        $this->as('admin');
        foreach (['Trop cour', str_repeat('x', 501)] as $message) {
            $this->putJson('/api/sales-settings', [
                'supervisor_threshold' => 15, 'max' => 100, 'cash' => true, 'card' => true,
                'relance' => ['inactive_days' => 60, 'message' => $message],
            ])->assertStatus(422)->assertJsonPath('message', 'Le message de relance doit faire entre 10 et 500 caractères.');
        }
    }
}
