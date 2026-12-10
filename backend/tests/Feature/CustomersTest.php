<?php

namespace Tests\Feature;

use App\Models\Customer;
use App\Models\Product;
use App\Models\Sale;
use App\Models\Store;
use App\Models\User;
use App\Services\DailySummaryService;
use App\Support\Permissions;
use App\Support\SalesSettings;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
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

    /**
     * Vente d'un article (quantité q) réglée en un paiement.
     *
     * @param  array<string, mixed>  $opts  customer, points_used, method, provider, reference, supervisor_id, store, q
     */
    private function sell(array $opts = []): TestResponse
    {
        $p = $this->product();
        $q = $opts['q'] ?? 1;
        $store = $opts['store'] ?? $this->agb;
        $points = $opts['points_used'] ?? 0;
        $total = $p->selling_price * $q - $points * SalesSettings::loyalty()['point_value'];
        $method = $opts['method'] ?? 'cash';
        $payments = $total > 0 ? [[
            'method' => $method, 'provider' => $method === 'mobile_money' ? ($opts['provider'] ?? 'mixx') : null,
            'reference' => $opts['reference'] ?? null, 'amount' => $total,
        ]] : [];

        return $this->postJson('/api/sales', array_filter([
            'store_id' => $store->id, 'items' => [['product_id' => $p->id, 'quantity' => $q]],
            'discount_amount' => 0, 'supervisor_id' => $opts['supervisor_id'] ?? null,
            'customer' => $opts['customer'] ?? null, 'points_used' => $points ?: null,
            'payments' => $payments,
        ], fn ($v) => $v !== null));
    }

    /** Quantité de l'article pour atteindre au moins un montant. */
    private function qtyFor(float $amount): int
    {
        return (int) ceil($amount / $this->product()->selling_price);
    }

    private function customer(string $phone): ?Customer
    {
        return Customer::where('phone', $phone)->first();
    }

    private function loyaltyOn(array $extra = []): void
    {
        $this->setSettings([], array_merge(['enabled' => true, 'xof_per_point' => 1000, 'point_value' => 10, 'min_redeem' => 100, 'supervisor_points' => 500], $extra));
    }

    private function setBalance(string $phone, int $points): void
    {
        Customer::where('phone', $phone)->update(['points' => $points]);
    }

    /* ------------------------------------------------------------ Task 2 : la vente */

    public function test_required_fields_enforced(): void
    {
        $this->setSettings(['customer_phone' => 'required', 'mobile_money_reference' => 'required']);
        $this->as('caisseagb');
        $this->sell()->assertStatus(422)->assertJsonPath('message', 'Téléphone du client obligatoire');
        $this->sell(['customer' => ['phone' => '90 11']])->assertStatus(422)->assertJsonPath('message', 'Numéro de téléphone invalide');
        $this->sell(['customer' => ['phone' => '90112233'], 'method' => 'mobile_money'])
            ->assertStatus(422)->assertJsonPath('message', 'Référence Mobile Money obligatoire');
        $this->sell(['customer' => ['phone' => '90112233'], 'method' => 'mobile_money', 'reference' => 'x!'])
            ->assertStatus(422)->assertJsonPath('message', 'Référence Mobile Money invalide : 4 à 40 lettres, chiffres, tirets ou points');
        $this->sell(['customer' => ['phone' => '90112233']])->assertCreated();

        $this->setSettings(['customer_name' => 'required']);
        $this->sell(['customer' => ['phone' => '91000000']])->assertStatus(422)->assertJsonPath('message', 'Nom du client obligatoire');
        $this->sell(['customer' => ['phone' => '91000000', 'name' => 'Afi']])->assertCreated();
        // Client déjà nommé : le nom n'est pas redemandé
        $this->sell(['customer' => ['phone' => '91000000']])->assertCreated();

        // Téléphone masqué : ce qui est envoyé est ignoré
        $this->setSettings(['customer_name' => 'hidden', 'customer_phone' => 'hidden', 'mobile_money_reference' => 'hidden']);
        $sale = $this->sell(['customer' => ['phone' => '92000000'], 'method' => 'mobile_money', 'reference' => 'ABCD'])->assertCreated()->json();
        $this->assertNull($sale['customer']);
        $this->assertNull($sale['payments'][0]['reference']);
        $this->assertNull($this->customer('22892000000'));
    }

    public function test_customer_created_then_found_without_overwrite(): void
    {
        $this->as('caisseagb');
        $sale = $this->sell(['customer' => ['phone' => '90 11 22 33', 'name' => ' Kossi  Mensah ']])->assertCreated()->json();
        $c = $this->customer('22890112233');
        $this->assertNotNull($c);
        $this->assertSame('Kossi Mensah', $c->name);
        $this->assertFalse($c->contact_consent);
        $this->assertSame($this->agb->id, $c->created_store_id);
        $this->assertSame($this->u['caisseagb']->id, $c->created_by);
        $this->assertSame($c->id, $sale['customer']['id']);

        $this->sell(['customer' => ['phone' => '+228 90112233', 'name' => 'Autre', 'contact_consent' => false]])->assertCreated();
        $c->refresh();
        $this->assertSame('Kossi Mensah', $c->name);
        $this->assertFalse($c->contact_consent);
        $this->assertSame(1, Customer::count());

        $this->sell(['customer' => ['phone' => '0022890112233', 'contact_consent' => true]])->assertCreated();
        $c->refresh();
        $this->assertTrue($c->contact_consent);
        $this->assertNotNull($c->consent_at);
        $this->assertSame(3, $c->sales()->count());

        // Le nom tapé complète un nom vide
        $this->sell(['customer' => ['phone' => '93000000']])->assertCreated();
        $this->sell(['customer' => ['phone' => '93000000', 'name' => 'Ama']])->assertCreated();
        $this->assertSame('Ama', $this->customer('22893000000')->name);
    }

    public function test_reference_saved_and_duplicates_refused(): void
    {
        $this->as('caisseagb');
        $sale = $this->sell(['method' => 'mobile_money', 'provider' => 'mixx', 'reference' => ' mp 2611-ab '])->assertCreated()->json();
        $this->assertSame('MP2611-AB', $sale['payments'][0]['reference']);
        $this->as('caissecac')->sell(['store' => $this->cac, 'method' => 'mobile_money', 'provider' => 'mixx', 'reference' => 'MP2611-ab'])
            ->assertStatus(422)->assertJsonPath('message', 'Référence déjà utilisée sur le ticket '.$sale['reference']);
        $this->sell(['store' => $this->cac, 'method' => 'mobile_money', 'provider' => 'moov', 'reference' => 'MP2611-AB'])->assertCreated();
        // Référence ignorée pour un paiement en espèces
        $cash = $this->sell(['store' => $this->cac, 'reference' => 'MP2611-AB'])->assertCreated()->json();
        $this->assertNull($cash['payments'][0]['reference']);
    }

    public function test_points_earned_and_redeemed(): void
    {
        $this->loyaltyOn();
        $this->as('caisseagb');
        $price = $this->product()->selling_price;
        $q = $this->qtyFor(15500);
        $sale = $this->sell(['q' => $q, 'customer' => ['phone' => '90112233']])->assertCreated()->json();
        $earned = (int) floor($price * $q / 1000);
        $this->assertSame($earned, $sale['points_earned']);
        $this->assertSame($earned, $this->customer('22890112233')->points);

        $this->setBalance('22890112233', 300);
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 50])
            ->assertStatus(422)->assertJsonPath('message', 'Minimum 100 points pour les utiliser');
        $sale = $this->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 200])->assertCreated()->json();
        $this->assertSame(200, $sale['points_used']);
        $this->assertEquals(2000, $sale['points_discount']);
        $this->assertEquals(0, $sale['discount_amount']);
        $this->assertEquals($price * $q - 2000, $sale['total']);
        $gain = (int) floor(($price * $q - 2000) / 1000);
        $this->assertSame($gain, $sale['points_earned']);
        $this->assertSame(300 - 200 + $gain, $this->customer('22890112233')->points);
        $this->assertSame(300 - 200 + $gain, $sale['customer']['points']);

        $ledger = DB::table('customer_points')->where('sale_id', $sale['id'])->orderBy('id')->get();
        $this->assertSame(['redeem', 'earn'], $ledger->pluck('reason')->all());
        $this->assertSame([-200, $gain], $ledger->pluck('delta')->map(fn ($v) => (int) $v)->all());
        $this->assertSame(300 - 200 + $gain, (int) $ledger->last()->balance_after);

        // Sans client : pas de points
        $this->assertSame(0, $this->sell(['q' => $q])->assertCreated()->json('points_earned'));
        // Points sans client : refus
        $this->sell(['points_used' => 100])->assertStatus(422)->assertJsonPath('message', 'Téléphone du client obligatoire pour utiliser des points');
    }

    public function test_points_supervisor_threshold(): void
    {
        $this->loyaltyOn();
        $this->as('caisseagb');
        $q = $this->qtyFor(10000);
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233']])->assertCreated();
        $this->setBalance('22890112233', 1000);
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 600])
            ->assertStatus(422)->assertJsonPath('message', "Plus de 500 points : validation d'un responsable requise");
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 600, 'supervisor_id' => $this->u['caissecac']->id])
            ->assertStatus(422);
        $sale = $this->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 600, 'supervisor_id' => $this->u['respagb']->id])
            ->assertCreated()->json();
        $this->assertSame($this->u['respagb']->id, Sale::find($sale['id'])->supervisor_id);
        $this->assertTrue(DB::table('audit_logs')->where('action', 'POINTS')->where('entity_id', $sale['id'])->exists());
        // 500 pile : pas de validation
        $this->setBalance('22890112233', 1000);
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 500])->assertCreated();
        // Le responsable lui-même n'en a pas besoin
        $this->setBalance('22890112233', 1000);
        $this->as('respagb')->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 600])->assertCreated();
        // 0 = toujours
        $this->loyaltyOn(['supervisor_points' => 0]);
        $this->setBalance('22890112233', 1000);
        $this->as('caisseagb')->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 100])
            ->assertStatus(422)->assertJsonPath('message', "Plus de 0 points : validation d'un responsable requise");
        // null = jamais
        $this->loyaltyOn(['supervisor_points' => null]);
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 900])->assertCreated();
    }

    public function test_points_cover_whole_total(): void
    {
        $this->loyaltyOn(['point_value' => 1]);
        $this->as('caisseagb');
        $price = (int) $this->product()->selling_price;
        $this->sell(['customer' => ['phone' => '90112233']])->assertCreated();
        $this->setBalance('22890112233', $price + 50);
        $this->loyaltyOn(['point_value' => 1, 'min_redeem' => 0, 'supervisor_points' => null]);
        $sale = $this->sell(['customer' => ['phone' => '90112233'], 'points_used' => $price])->assertCreated()->json();
        $this->assertEquals(0, $sale['total']);
        $this->assertEquals(0, $sale['tax_amount']);
        $this->assertSame([], $sale['payments']);
        $this->assertSame(0, $sale['points_earned']);
        $this->setBalance('22890112233', $price + 50);
        $this->sell(['customer' => ['phone' => '90112233'], 'points_used' => $price + 1])
            ->assertStatus(422)->assertJsonPath('message', 'La réduction par points dépasse le montant à payer');
        // Total positif sans paiement : refus
        $p = $this->product();
        $this->postJson('/api/sales', ['store_id' => $this->agb->id, 'items' => [['product_id' => $p->id, 'quantity' => 1]], 'payments' => []])
            ->assertStatus(422);
    }

    public function test_points_disabled_or_insufficient(): void
    {
        $this->as('caisseagb');
        $q = $this->qtyFor(5000);
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233']])->assertCreated();
        $this->assertSame(0, $this->customer('22890112233')->points);
        $this->setBalance('22890112233', 400);
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 100])
            ->assertStatus(422)->assertJsonPath('message', 'Programme de fidélité inactif');
        $this->loyaltyOn();
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 450])
            ->assertStatus(422)->assertJsonPath('message', 'Solde de points insuffisant');
        $this->sell(['q' => $q, 'customer' => ['phone' => '99999999'], 'points_used' => 100])
            ->assertStatus(422)->assertJsonPath('message', 'Solde de points insuffisant');
        $this->assertNull($this->customer('22899999999'));
    }

    public function test_cashier_sees_masked_phone(): void
    {
        $this->as('caisseagb');
        $sale = $this->sell(['customer' => ['phone' => '90112233', 'name' => 'Kossi']])->assertCreated()->json();
        $this->assertSame('90 •• •• 33', $sale['customer']['phone']);
        $this->assertSame('Kossi', $sale['customer']['name']);
        $this->assertSame('90 •• •• 33', $this->getJson('/api/sales')->assertOk()->json('0.customer.phone'));
        $this->as('respagb')->getJson('/api/sales')->assertOk()->assertJsonPath('0.customer.phone', '22890112233');
    }

    public function test_concurrent_redeem_never_negative(): void
    {
        $this->loyaltyOn(['supervisor_points' => null]);
        $this->as('caisseagb');
        $q = $this->qtyFor(5000);
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233']])->assertCreated();
        $this->setBalance('22890112233', 300);
        $this->sell(['q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 300])->assertCreated();
        $left = $this->customer('22890112233')->points;
        $this->as('caissecac')->sell(['store' => $this->cac, 'q' => $q, 'customer' => ['phone' => '90112233'], 'points_used' => 300])
            ->assertStatus(422)->assertJsonPath('message', 'Solde de points insuffisant');
        $this->assertGreaterThanOrEqual(0, $this->customer('22890112233')->points);
        $this->assertSame($left, $this->customer('22890112233')->points);
    }

    public function test_daily_summary_counts_points_apart(): void
    {
        $this->loyaltyOn(['supervisor_points' => null]);
        $this->as('caisseagb');
        $p = $this->product();
        $this->sell(['customer' => ['phone' => '90112233']])->assertCreated();
        $this->setBalance('22890112233', 500);
        $this->sell(['customer' => ['phone' => '90112233'], 'points_used' => 500])->assertCreated();
        $s = app(DailySummaryService::class)->build(now());
        $this->assertEquals(round($p->selling_price * 2 - 5000), $s['total']['revenue']);
        $this->assertEquals(0, $s['total']['discounts']);
        $this->assertEquals(5000, $s['total']['points_discounts']);
        $net = ($p->selling_price * 2 - 5000) / (1 + $p->vat_rate / 100);
        $this->assertEquals(round($net - $p->purchase_price * 2), $s['total']['margin']);
    }

    /* ------------------------------------------------------------ Task 3 : API Clients */

    /** Deux clients : Kossi achète à AGB (2 fois), Afi seulement à CAC ; Yao est créé à AGB sans achat. */
    private function threeCustomers(): array
    {
        $this->as('caisseagb');
        $this->sell(['customer' => ['phone' => '90112233', 'name' => 'Kossi', 'contact_consent' => true]])->assertCreated();
        $this->sell(['customer' => ['phone' => '90112233'], 'q' => 2])->assertCreated();
        $this->as('caissecac')->sell(['store' => $this->cac, 'customer' => ['phone' => '91000000', 'name' => 'Afi']])->assertCreated();
        $this->as('storeadmin')->postJson('/api/customers', ['phone' => '92 00 00 00', 'name' => 'Yao'])->assertCreated();

        return [$this->customer('22890112233'), $this->customer('22891000000'), $this->customer('22892000000')];
    }

    public function test_customer_list_scope_and_aggregates(): void
    {
        [$kossi, $afi, $yao] = $this->threeCustomers();
        $price = $this->product()->selling_price;

        $rows = collect($this->as('respagb')->getJson('/api/customers')->assertOk()->json());
        $this->assertEqualsCanonicalizing(['Kossi', 'Yao'], $rows->pluck('name')->all());
        $k = $rows->firstWhere('name', 'Kossi');
        $this->assertSame('22890112233', $k['phone']);
        $this->assertSame(2, $k['purchases']);
        $this->assertEquals($price * 3, $k['total_spent']);
        $this->assertNotNull($k['last_purchase_at']);
        $this->assertTrue($k['contact_consent']);
        $this->assertSame(0, $rows->firstWhere('name', 'Yao')['purchases']);

        $all = collect($this->as('admin')->getJson('/api/customers')->assertOk()->json());
        $this->assertCount(3, $all);
        $this->assertSame(['Kossi'], collect($this->getJson('/api/customers?consent=1')->json())->pluck('name')->all());
        $this->assertSame(['Afi'], collect($this->getJson('/api/customers?store_id='.$this->cac->id)->json())->pluck('name')->all());
        $this->assertSame(['Kossi'], collect($this->getJson('/api/customers?q=9011')->json())->pluck('name')->all());
        $this->assertSame(['Afi'], collect($this->getJson('/api/customers?q=af')->json())->pluck('name')->all());

        // Fiche : ventes du périmètre seulement
        $this->as('respagb')->getJson('/api/customers/'.$afi->id)->assertNotFound();
        $this->getJson('/api/customers?store_id='.$this->cac->id)->assertForbidden();
        $fiche = $this->getJson('/api/customers/'.$kossi->id)->assertOk()->json();
        $this->assertCount(2, $fiche['sales']);
        $this->assertSame('22890112233', $fiche['sales'][0]['customer']['phone']);
        $this->assertSame([], $fiche['points_history']);
    }

    public function test_cashier_only_gets_lookup(): void
    {
        [$kossi] = $this->threeCustomers();
        $this->as('caisseagb');
        $this->getJson('/api/customers')->assertForbidden();
        $this->getJson('/api/customers/'.$kossi->id)->assertForbidden();
        $this->postJson('/api/customers', ['phone' => '93000000'])->assertForbidden();
        $this->getJson('/api/customers/lookup?phone=90 11 22 33')->assertOk()
            ->assertExactJson(['found' => true, 'name' => 'Kossi', 'points' => 0, 'contact_consent' => true, 'do_not_call' => false]);
        // Client d'une autre boutique : trouvé aussi (la caisse sert tout le réseau)
        $this->getJson('/api/customers/lookup?phone=91000000')->assertOk()->assertJsonPath('found', true);
        $this->getJson('/api/customers/lookup?phone=98000000')->assertOk()->assertExactJson(['found' => false]);
        $this->getJson('/api/customers/lookup?phone=12')->assertStatus(422);
        $this->as('respagb')->getJson('/api/customers/lookup?phone=90112233')->assertOk();
    }

    public function test_edit_and_duplicates(): void
    {
        [$kossi, $afi] = $this->threeCustomers();
        $this->as('storeadmin');
        $this->putJson('/api/customers/'.$kossi->id, ['phone' => '90112233', 'name' => 'Kossi Mensah', 'contact_consent' => false])->assertOk()
            ->assertJsonPath('name', 'Kossi Mensah')->assertJsonPath('contact_consent', false)->assertJsonPath('consent_at', null);
        $this->putJson('/api/customers/'.$kossi->id, ['phone' => '92000000', 'name' => 'Kossi', 'contact_consent' => false])
            ->assertStatus(422)->assertJsonPath('message', 'Ce numéro appartient déjà à un client');
        $this->postJson('/api/customers', ['phone' => '+228 92 00 00 00'])
            ->assertStatus(422)->assertJsonPath('message', 'Ce numéro appartient déjà à un client');
        $this->postJson('/api/customers', ['phone' => '12'])->assertStatus(422)->assertJsonPath('message', 'Numéro de téléphone invalide');
        $this->putJson('/api/customers/'.$afi->id, ['phone' => '91000000', 'name' => 'X1', 'contact_consent' => true])->assertNotFound();
        $this->as('respagb')->putJson('/api/customers/'.$kossi->id, ['phone' => '90112233', 'name' => 'Z', 'contact_consent' => true])->assertForbidden();
        $this->assertTrue(DB::table('audit_logs')->where('entity', 'customers')->where('entity_id', $kossi->id)->exists());
    }

    public function test_points_adjustment(): void
    {
        [$kossi] = $this->threeCustomers();
        $this->as('storeadmin')->postJson("/api/customers/{$kossi->id}/points", ['delta' => 100, 'note' => 'Geste'])->assertForbidden();
        $this->as('admin');
        $this->postJson("/api/customers/{$kossi->id}/points", ['delta' => 100])->assertStatus(422);
        $this->postJson("/api/customers/{$kossi->id}/points", ['delta' => 100, 'note' => 'Geste commercial'])->assertOk()->assertJsonPath('points', 100);
        $this->postJson("/api/customers/{$kossi->id}/points", ['delta' => -1000, 'note' => 'Correction'])
            ->assertStatus(422)->assertJsonPath('message', 'Le solde de points ne peut pas devenir négatif');
        $fiche = $this->getJson('/api/customers/'.$kossi->id)->assertOk()->json();
        $this->assertSame(100, $fiche['points']);
        $this->assertSame(100, $fiche['points_history'][0]['delta']);
        $this->assertSame('adjust', $fiche['points_history'][0]['reason']);
        $this->assertSame('Geste commercial', $fiche['points_history'][0]['note']);
        $this->assertSame('Admin Test', $fiche['points_history'][0]['user_name']);
        $this->assertTrue(DB::table('audit_logs')->where('action', 'POINTS')->where('entity_id', $kossi->id)->exists());
    }

    public function test_erase_personal_data(): void
    {
        [$kossi] = $this->threeCustomers();
        $this->as('storeadmin')->postJson("/api/customers/{$kossi->id}/erase")->assertForbidden();
        $this->as('admin')->postJson("/api/customers/{$kossi->id}/erase")->assertOk();
        $kossi->refresh();
        $this->assertNull($kossi->name);
        $this->assertNotSame('22890112233', $kossi->phone);
        $this->assertFalse($kossi->contact_consent);
        $this->assertSame(0, $kossi->points);
        $this->assertNotNull($kossi->erased_at);
        $this->assertSame(2, Sale::where('customer_id', $kossi->id)->count());
        $this->assertCount(2, collect($this->getJson('/api/customers')->json()));
        $this->postJson("/api/customers/{$kossi->id}/erase")->assertNotFound();
        $this->assertTrue(DB::table('audit_logs')->where('action', 'ERASE')->where('entity_id', $kossi->id)->exists());

        $this->as('caisseagb')->getJson('/api/customers/lookup?phone=90112233')->assertExactJson(['found' => false]);
        $sale = $this->sell(['customer' => ['phone' => '90112233']])->assertCreated()->json();
        $this->assertNotSame($kossi->id, $sale['customer']['id']);
        $this->assertNull($sale['customer']['name']);

        // Les anciennes ventes du client effacé redeviennent anonymes
        $old = collect($this->as('admin')->getJson('/api/sales')->assertOk()->json())
            ->filter(fn ($s) => Sale::find($s['id'])->customer_id === $kossi->id);
        $this->assertCount(2, $old);
        $old->each(fn ($s) => $this->assertNull($s['customer']));
    }
}
