<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\Sale;
use App\Models\SaleReturn;
use App\Models\Store;
use App\Models\User;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Demandes de retour du Chargé(e) de vente, validées par le Responsable Boutique. */
class ReturnRequestsTest extends TestCase
{
    use RefreshDatabase;

    private Store $agb;

    private Store $cac;

    /** @var array<string, User> */
    private array $u = [];

    private Product $p;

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
        $mk('caisseagb2', 'cashier', $this->agb);
        $mk('caissecac', 'cashier', $this->cac);
        $this->p = Product::orderBy('sku')->first();
        $this->p->update(['selling_price' => 5000]);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]);

        return $this;
    }

    private function sell(string $key, int $qty = 2, ?Store $store = null): array
    {
        $store ??= $this->agb;

        return $this->as($key)->postJson('/api/sales', [
            'store_id' => $store->id,
            'items' => [['product_id' => $this->p->id, 'quantity' => $qty]],
            'discount_amount' => 0,
            'payments' => [['method' => 'cash', 'amount' => 5000 * $qty]],
        ])->assertCreated()->json();
    }

    private function giveBack(string $saleId, int $qty = 1, string $reason = 'defective'): TestResponse
    {
        return $this->postJson("/api/sales/{$saleId}/returns", [
            'items' => [['product_id' => $this->p->id, 'quantity' => $qty, 'restock' => true]], 'reason' => $reason,
        ]);
    }

    private function stock(): int
    {
        return (int) DB::table('inventory')->where(['store_id' => $this->agb->id, 'product_id' => $this->p->id])->value('quantity');
    }

    public function test_le_charge_de_vente_cree_une_demande_sans_effet(): void
    {
        $sale = $this->sell('caisseagb');
        $before = $this->stock();
        $res = $this->as('caisseagb')->giveBack($sale['id'])->assertCreated()->json();
        $this->assertSame('pending', $res['request']['status']);
        $this->assertSame($sale['reference'], $res['request']['sale_reference']);
        $this->assertSame(1, $res['request']['items'][0]['quantity']);
        $this->assertSame($this->p->name, $res['request']['items'][0]['product_name']);
        $this->assertSame($before, $this->stock());
        $this->assertSame(0, SaleReturn::count());
        $n = DB::table('app_notifications')->where('type', 'return_request')->first();
        $this->assertNotNull($n);
        $this->assertEqualsCanonicalizing(['store_manager', 'store_admin'], json_decode($n->target_roles, true));
        $this->assertSame(1, DB::table('audit_logs')->where('action', 'RETURN_REQUEST')->count());
        // La vente porte le badge « Retour demandé »
        $row = collect($this->as('respagb')->getJson('/api/sales')->json())->firstWhere('id', $sale['id']);
        $this->assertTrue($row['return_request_pending']);
    }

    public function test_une_seule_demande_en_attente(): void
    {
        $sale = $this->sell('caisseagb');
        $this->as('caisseagb')->giveBack($sale['id'])->assertCreated();
        $this->giveBack($sale['id'])->assertStatus(422)
            ->assertJsonPath('message', 'Une demande de retour est déjà en attente pour ce ticket.');
    }

    public function test_la_demande_refait_les_controles_du_retour(): void
    {
        $sale = $this->sell('caisseagb');
        $this->as('caisseagb')->giveBack($sale['id'], 3)->assertStatus(422);
        $this->postJson("/api/sales/{$sale['id']}/returns", ['items' => [['product_id' => $this->p->id, 'quantity' => 1]]])
            ->assertStatus(422)->assertJsonPath('message', 'Motif du retour obligatoire');
    }

    public function test_ticket_dune_collegue(): void
    {
        $sale = $this->sell('respagb');
        $this->as('caisseagb')->getJson('/api/sales/lookup?reference='.strtolower($sale['reference']))
            ->assertOk()->assertJsonPath('id', $sale['id']);
        $this->getJson('/api/sales/lookup?reference=TK-INCONNU-000000')->assertNotFound();
        $cac = $this->sell('caissecac', 1, $this->cac);
        $this->as('caisseagb')->getJson('/api/sales/lookup?reference='.$cac['reference'])->assertForbidden();
        $mine = $this->getJson('/api/sales')->assertOk()->json();
        $this->assertNotContains($sale['id'], array_column($mine, 'id'));
        // Demande sur le ticket de la collègue
        $this->giveBack($sale['id'])->assertCreated();
    }

    public function test_le_responsable_approuve(): void
    {
        $sale = $this->sell('caisseagb');
        $before = $this->stock();
        $req = $this->as('caisseagb')->giveBack($sale['id'])->json('request');
        $this->assertCount(1, $this->as('respagb')->getJson('/api/return-requests?status=pending')->assertOk()->json());

        $ret = $this->postJson("/api/return-requests/{$req['id']}/approve")->assertOk()->json();
        $this->assertEquals(5000, $ret['refund_amount']);
        $this->assertSame($before + 1, $this->stock());
        $row = SaleReturn::firstOrFail();
        $this->assertSame($this->u['respagb']->id, $row->user_id);
        $this->assertSame($this->u['caisseagb']->id, $row->requested_by);
        $r = DB::table('return_requests')->find($req['id']);
        $this->assertSame('approved', $r->status);
        $this->assertSame($row->id, $r->sale_return_id);
        $this->assertSame($this->u['respagb']->id, $r->decided_by);
        $n = DB::table('app_notifications')->where('type', 'return_decided')->first();
        $this->assertSame($this->u['caisseagb']->id, $n->user_id);
        $this->postJson("/api/return-requests/{$req['id']}/approve")->assertStatus(422)
            ->assertJsonPath('message', "Cette demande n'est plus en attente.");
    }

    public function test_approbation_refait_les_controles(): void
    {
        $sale = $this->sell('caisseagb', 1);
        $req = $this->as('caisseagb')->giveBack($sale['id'])->json('request');
        $this->as('respagb')->giveBack($sale['id'])->assertCreated();
        $this->postJson("/api/return-requests/{$req['id']}/approve")->assertStatus(422);
        $this->assertSame('pending', DB::table('return_requests')->where('id', $req['id'])->value('status'));
        $this->assertSame(1, SaleReturn::count());
    }

    public function test_refus_et_annulation(): void
    {
        $sale = $this->sell('caisseagb');
        $req = $this->as('caisseagb')->giveBack($sale['id'])->json('request');
        $this->postJson("/api/return-requests/{$req['id']}/reject", ['note' => 'Non'])->assertForbidden();
        $this->as('respcac')->postJson("/api/return-requests/{$req['id']}/reject", ['note' => 'Produit ouvert'])->assertForbidden();
        $this->as('respagb')->postJson("/api/return-requests/{$req['id']}/reject", ['note' => 'no'])->assertStatus(422)
            ->assertJsonPath('message', 'Précisez le motif du refus (3 caractères au moins).');
        $this->postJson("/api/return-requests/{$req['id']}/reject", ['note' => 'Produit ouvert'])->assertOk()
            ->assertJsonPath('status', 'rejected')->assertJsonPath('decision_note', 'Produit ouvert');
        $this->assertSame(1, DB::table('app_notifications')->where(['type' => 'return_decided', 'user_id' => $this->u['caisseagb']->id])->count());
        $this->assertSame(1, DB::table('audit_logs')->where('action', 'RETURN_REJECT')->count());

        $req2 = $this->as('caisseagb')->giveBack($sale['id'])->json('request');
        $this->as('caisseagb2')->postJson("/api/return-requests/{$req2['id']}/cancel")->assertForbidden();
        $this->as('caisseagb')->postJson("/api/return-requests/{$req2['id']}/cancel")->assertOk()->assertJsonPath('status', 'cancelled');
        $this->assertSame(1, DB::table('audit_logs')->where('action', 'RETURN_CANCEL')->count());
        $this->assertSame(0, SaleReturn::count());
    }

    public function test_le_charge_de_vente_ne_voit_que_ses_demandes(): void
    {
        $a = $this->sell('caisseagb');
        $b = $this->sell('caisseagb2');
        $this->as('caisseagb')->giveBack($a['id'])->assertCreated();
        $this->as('caisseagb2')->giveBack($b['id'])->assertCreated();
        $this->assertCount(1, $this->as('caisseagb')->getJson('/api/return-requests')->json());
        $this->assertCount(2, $this->as('respagb')->getJson('/api/return-requests')->json());
        $this->assertCount(0, $this->as('respcac')->getJson('/api/return-requests')->json());
    }

    public function test_le_responsable_rend_directement(): void
    {
        $sale = $this->sell('caisseagb');
        $res = $this->as('respagb')->giveBack($sale['id'])->assertCreated()->json();
        $this->assertArrayNotHasKey('request', $res);
        $this->assertSame(1, SaleReturn::count());
        $this->assertNull(SaleReturn::first()->requested_by);
    }

    public function test_remise_a_zero_vide_les_demandes(): void
    {
        $this->assertContains('return_requests', \App\Http\Controllers\Api\SystemController::WIPE);
        $this->assertLessThan(array_search('sale_returns', \App\Http\Controllers\Api\SystemController::WIPE, true),
            array_search('return_requests', \App\Http\Controllers\Api\SystemController::WIPE, true));
    }
}
