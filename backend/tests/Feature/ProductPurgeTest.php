<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use App\Services\DailySummaryService;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use App\Services\StockService;
use Tests\TestCase;

/** Suppression définitive d'un produit archivé : tout son stock disparaît, ses ventes passées restent justes. */
class ProductPurgeTest extends TestCase
{
    use RefreshDatabase;

    private Store $agb;

    private Store $cac;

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
        [$this->p1, $this->p2] = Product::orderBy('sku')->take(2)->get()->all();
        $mk = fn (string $key, string $role, ?Store $store) => $this->u[$key] = User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]);
        $mk('admin', 'super_admin', null);
        $mk('storeadmin', 'store_admin', $this->agb);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]->fresh());

        return $this;
    }

    private function purge(Product $p, string $confirm, string $as = 'admin')
    {
        return $this->as($as)->deleteJson("/api/products/{$p->id}/purge", ['confirm' => $confirm]);
    }

    /** Historique complet : entrée corrigée, vente, retour, transfert seul et transfert partagé avec un autre produit. */
    private function history(): array
    {
        // Entrée en boutique d'avant le magasin central (historique) : écrite directement, l'API la refuse désormais
        $this->as('admin');
        DB::transaction(fn () => app(StockService::class)->apply($this->agb->id, $this->p1->id, 30, 'entry', 'Réception marchandise', 'L', null, 'BL'));
        $entry = DB::table('stock_movements')->where('product_id', $this->p1->id)->where('type', 'entry')->orderByDesc('created_at')->first();
        $this->as('admin')->postJson("/api/stock/entries/{$entry->id}/correct", [
            'store_id' => $this->agb->id, 'product_id' => $this->p1->id, 'quantity' => 31, 'lot_number' => 'L', 'reference' => 'BL', 'reason' => 'Erreur de saisie',
        ])->assertOk();
        $price = (float) $this->p1->selling_price;
        $sale = $this->as('admin')->postJson('/api/sales', [
            'store_id' => $this->agb->id, 'items' => [['product_id' => $this->p1->id, 'quantity' => 2]], 'discount_amount' => 0,
            'payments' => [['method' => 'cash', 'amount' => $price * 2, 'amount_received' => $price * 2]],
        ])->assertCreated()->json();
        $this->as('admin')->postJson("/api/sales/{$sale['id']}/returns", [
            'items' => [['product_id' => $this->p1->id, 'quantity' => 1, 'restock' => true]], 'reason' => 'defective', 'refund_method' => 'cash',
        ])->assertCreated();
        $alone = $this->as('admin')->postJson('/api/transfers', [
            'source_store_id' => $this->agb->id, 'dest_store_id' => $this->cac->id, 'items' => [['product_id' => $this->p1->id, 'quantity' => 3]],
        ])->assertCreated()->json('id');
        $this->as('admin')->postJson("/api/transfers/{$alone}/receive")->assertNoContent();
        $shared = $this->as('admin')->postJson('/api/transfers', [
            'source_store_id' => $this->agb->id, 'dest_store_id' => $this->cac->id,
            'items' => [['product_id' => $this->p1->id, 'quantity' => 1], ['product_id' => $this->p2->id, 'quantity' => 1]],
        ])->assertCreated()->json('id');
        $this->as('admin')->deleteJson("/api/products/{$this->p1->id}")->assertOk()->assertJsonPath('result', 'archived');

        return ['sale' => $sale, 'alone' => $alone, 'shared' => $shared];
    }

    public function test_purge_is_guarded(): void
    {
        $this->purge($this->p1, $this->p1->name)->assertStatus(422)
            ->assertJsonPath('message', 'Retirez d’abord le produit du catalogue (Supprimer), puis supprimez-le définitivement.');
        $this->history();
        $this->purge($this->p1, $this->p1->name, 'storeadmin')->assertForbidden();
        $this->purge($this->p1, 'autre chose')->assertStatus(422)
            ->assertJsonPath('message', "Tapez exactement le nom du produit « {$this->p1->name} » pour confirmer : rien n’a été effacé.");
        $this->assertNotNull(Product::find($this->p1->id));
        $this->assertGreaterThan(0, DB::table('stock_movements')->where('product_id', $this->p1->id)->count());
    }

    public function test_purge_erases_the_product_and_keeps_past_sales(): void
    {
        $h = $this->history();
        $saleTotal = DB::table('sales')->where('id', $h['sale']['id'])->value('total');
        $this->assertNotNull($saleTotal);
        $p2Moves = DB::table('stock_movements')->where('product_id', $this->p2->id)->count();

        $this->purge($this->p1, '  '.mb_strtoupper($this->p1->name).' ')->assertOk()->assertJsonPath('result', 'purged');

        $this->assertNull(Product::find($this->p1->id));
        foreach (['stock_movements', 'inventory', 'transfer_items'] as $t) {
            $this->assertSame(0, DB::table($t)->where('product_id', $this->p1->id)->count(), $t);
        }
        $this->assertNull(DB::table('stock_transfers')->find($h['alone']), 'transfert devenu vide supprimé');
        $this->assertSame([$this->p2->id], DB::table('transfer_items')->where('transfer_id', $h['shared'])->pluck('product_id')->all());
        $this->assertSame($p2Moves, DB::table('stock_movements')->where('product_id', $this->p2->id)->count());
        $this->assertSame(0, DB::table('stock_corrections')->count());

        $line = DB::table('sale_items')->where('sale_id', $h['sale']['id'])->first();
        $this->assertNull($line->product_id);
        $this->assertSame($this->p1->name, $line->product_name);
        $this->assertEquals($saleTotal, DB::table('sales')->where('id', $h['sale']['id'])->value('total'));
        $this->assertSame(1, DB::table('sale_return_items')->whereNull('product_id')->where('product_name', $this->p1->name)->count());
        $this->assertSame(1, DB::table('audit_logs')->where('action', 'PURGE')->count());

        $this->as('admin')->getJson('/api/sales')->assertOk();
        $this->as('admin')->getJson('/api/movements')->assertOk();
        $this->as('admin')->getJson('/api/transfers')->assertOk();
        $summary = app(DailySummaryService::class)->build(now());
        $this->assertIsArray($summary);
    }
}
