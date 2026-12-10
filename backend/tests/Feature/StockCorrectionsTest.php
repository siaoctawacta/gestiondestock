<?php

namespace Tests\Feature;

use App\Models\AppNotification;
use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\StockMovement;
use App\Models\Store;
use App\Models\User;
use App\Support\Permissions;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Corriger une entrée, modifier ou corriger un transfert, supprimer un produit créé par erreur. */
class StockCorrectionsTest extends TestCase
{
    use RefreshDatabase;

    private Store $agb;

    private Store $cac;

    private Store $ext;

    private Product $p1;

    private Product $p2;

    /** @var array<string, User> */
    private array $u = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(DemoCatalogSeeder::class);
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $this->cac = Store::where('code', 'BTQ-CAC')->firstOrFail();
        $this->ext = Store::create(['code' => 'BTQ-EXT', 'name' => 'Boutique Extérieure', 'is_active' => true]);
        [$this->p1, $this->p2] = Product::orderBy('sku')->take(2)->get()->all();

        $mk = fn (string $key, string $role, ?Store $store) => $this->u[$key] = User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]);
        $mk('admin', 'super_admin', null);
        $mk('respagb', 'store_manager', $this->agb);
        $mk('caisseagb', 'cashier', $this->agb);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]->fresh());

        return $this;
    }

    private function stock(Store $s, Product $p): int
    {
        return (int) InventoryItem::where('store_id', $s->id)->where('product_id', $p->id)->value('quantity');
    }

    /** Entrée saisie par le Super Admin ; renvoie le mouvement créé. */
    private function entry(Store $s, Product $p, int $qty): StockMovement
    {
        $this->as('admin')->postJson('/api/stock/entries', [
            'store_id' => $s->id, 'product_id' => $p->id, 'quantity' => $qty, 'lot_number' => 'LOT-1', 'reference' => 'BL-1',
        ])->assertCreated();

        return StockMovement::where('type', 'entry')->orderByDesc('created_at')->orderByDesc('id')->firstOrFail();
    }

    private function correct(StockMovement $m, array $over = [], string $as = 'admin'): TestResponse
    {
        return $this->as($as)->postJson("/api/stock/entries/{$m->id}/correct", $over + [
            'store_id' => $m->store_id, 'product_id' => $m->product_id, 'quantity' => $m->quantity,
            'lot_number' => 'LOT-1', 'reference' => 'BL-1', 'reason' => 'Erreur de saisie',
        ]);
    }

    private function sell(Store $s, Product $p, int $qty): void
    {
        $this->as('admin')->postJson('/api/sales', [
            'store_id' => $s->id, 'items' => [['product_id' => $p->id, 'quantity' => $qty]], 'discount_amount' => 0,
            'payments' => [['method' => 'cash', 'amount' => $p->selling_price * $qty, 'amount_received' => $p->selling_price * $qty]],
        ])->assertCreated();
    }

    /** Remet le stock d'un article à zéro dans une boutique (pour partir d'un état connu). */
    private function zero(Store $s, Product $p): void
    {
        InventoryItem::where('store_id', $s->id)->where('product_id', $p->id)->update(['quantity' => 0]);
    }

    public function test_stock_correct_right_defaults_to_super_admin_only(): void
    {
        $this->assertSame(['super_admin'], array_keys(array_filter(Permissions::defaultMatrix(), fn ($p) => in_array('stock.correct', $p, true))));
        $m = $this->entry($this->agb, $this->p1, 5);
        $this->correct($m, ['quantity' => 6], 'respagb')->assertForbidden();
    }

    public function test_entry_quantity_correction_applies_delta(): void
    {
        $this->zero($this->agb, $this->p1);
        $m = $this->entry($this->agb, $this->p1, 12);
        $res = $this->correct($m, ['quantity' => 21, 'reason' => '12 saisi au lieu de 21'])->assertOk()->json();

        $this->assertSame(21, $this->stock($this->agb, $this->p1));
        $c = StockMovement::where('type', 'correction')->get();
        $this->assertCount(1, $c);
        $this->assertSame(9, $c[0]->quantity);
        $this->assertSame('12 saisi au lieu de 21', $c[0]->reason);
        $this->assertNotNull($res['corrected_at']);
        $this->assertSame(21, $res['current']['quantity']);
        $this->assertSame(12, $res['quantity']);
        $this->assertDatabaseHas('audit_logs', ['action' => 'CORRECT', 'entity_id' => $m->id]);
    }

    public function test_entry_product_and_store_change_moves_stock(): void
    {
        $this->zero($this->agb, $this->p1);
        $this->zero($this->cac, $this->p2);
        $m = $this->entry($this->agb, $this->p1, 10);
        $this->correct($m, ['store_id' => $this->cac->id, 'product_id' => $this->p2->id])->assertOk();
        $this->assertSame(0, $this->stock($this->agb, $this->p1));
        $this->assertSame(10, $this->stock($this->cac, $this->p2));
    }

    public function test_entry_correction_refused_below_remaining_stock(): void
    {
        $this->zero($this->agb, $this->p1);
        $m = $this->entry($this->agb, $this->p1, 10);
        $this->sell($this->agb, $this->p1, 8);
        $this->correct($m, ['quantity' => 0])->assertStatus(422)
            ->assertJsonPath('message', "Stock insuffisant pour corriger « {$this->p1->name} » : 2 disponible(s) dans {$this->agb->name}");
        $this->assertSame(2, $this->stock($this->agb, $this->p1));
        $this->assertSame(0, StockMovement::where('type', 'correction')->count());
    }

    public function test_reserved_stock_counts_as_unavailable(): void
    {
        $this->zero($this->agb, $this->p1);
        $m = $this->entry($this->agb, $this->p1, 10);
        $this->as('admin')->postJson('/api/transfers', [
            'source_store_id' => $this->agb->id, 'dest_store_id' => $this->cac->id, 'items' => [['product_id' => $this->p1->id, 'quantity' => 6]],
        ])->assertCreated();
        $this->correct($m, ['quantity' => 2])->assertStatus(422)
            ->assertJsonPath('message', "Stock insuffisant pour corriger « {$this->p1->name} » : 4 disponible(s) dans {$this->agb->name}");
        $this->correct($m, ['quantity' => 6])->assertOk();
    }

    public function test_second_correction_starts_from_last_version(): void
    {
        $this->zero($this->agb, $this->p1);
        $m = $this->entry($this->agb, $this->p1, 12);
        $this->correct($m, ['quantity' => 21])->assertOk();
        $this->correct($m, ['quantity' => 15])->assertOk()->assertJsonPath('current.quantity', 15);
        $this->assertSame(15, $this->stock($this->agb, $this->p1));
        $this->assertSame(2, DB::table('stock_corrections')->where('movement_id', $m->id)->count());
    }

    public function test_correction_sends_no_arrival_notification(): void
    {
        $m = $this->entry($this->agb, $this->p1, 5);
        $before = AppNotification::where('type', 'stock_in')->count();
        $this->correct($m, ['quantity' => 9])->assertOk();
        $this->assertSame($before, AppNotification::where('type', 'stock_in')->count());
    }

    public function test_reason_required_and_only_entries_correctable(): void
    {
        $m = $this->entry($this->agb, $this->p1, 5);
        $this->correct($m, ['quantity' => 6, 'reason' => 'ab'])->assertStatus(422);
        $this->as('admin')->postJson('/api/stock/adjustments', [
            'store_id' => $this->agb->id, 'product_id' => $this->p1->id, 'quantity' => -1, 'reason' => 'breakage',
        ])->assertSuccessful();
        $adj = StockMovement::where('type', 'adjustment')->firstOrFail();
        $this->correct($adj, ['quantity' => 1])->assertStatus(422)
            ->assertJsonPath('message', 'Seules les entrées de marchandise se corrigent ici.');
    }

    public function test_delegate_correction_stays_in_scope(): void
    {
        $m = $this->entry($this->agb, $this->p1, 5);
        $this->as('admin')->putJson("/api/users/{$this->u['respagb']->id}/permissions", ['overrides' => ['stock.correct' => true]])->assertOk();
        $this->correct($m, ['store_id' => $this->cac->id], 'respagb')->assertForbidden()
            ->assertJsonPath('message', 'Cette boutique est hors de votre périmètre.');
        $this->correct($m, ['quantity' => 7], 'respagb')->assertOk();
    }
}
