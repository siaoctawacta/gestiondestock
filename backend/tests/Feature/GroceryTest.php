<?php

namespace Tests\Feature;

use App\Http\Controllers\Api\CatalogController;
use App\Models\Category;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Alimentation générale : famille de catégorie, vente au carton (stock en unités), péremption obligatoire. */
class GroceryTest extends TestCase
{
    use RefreshDatabase;

    private Store $agb;

    /** @var array<string, User> */
    private array $u = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(DemoCatalogSeeder::class);
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $mk = fn (string $key, string $role, ?Store $store) => $this->u[$key] = User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]);
        $mk('admin', 'super_admin', null);
        $mk('respagb', 'store_manager', $this->agb);
        $mk('stock', 'stock_manager', null);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]);

        return $this;
    }

    private function boissons(): array
    {
        return $this->as('admin')->postJson('/api/categories', ['name' => 'Boissons', 'code' => 'BOI', 'family' => 'grocery'])->assertCreated()->json();
    }

    private function ean(string $base12): string
    {
        for ($k = 0; $k <= 9; $k++) {
            if (CatalogController::validEan13($base12.$k)) {
                return $base12.$k;
            }
        }

        return '';
    }

    /** @param  array<string, mixed>  $extra */
    private function coca(array $extra = []): TestResponse
    {
        $cat = Category::where('code', 'BOI')->first() ?? Category::find($this->boissons()['id']);

        return $this->as('admin')->postJson('/api/products', $extra + [
            'name' => 'Coca-Cola 33 cl', 'category_id' => $cat->id, 'purchase_price' => 200, 'selling_price' => 300,
            'pack_size' => 24, 'pack_price' => 7000,
        ]);
    }

    /* ------------------------------------------------------------ Task 6 : famille et carton */

    public function test_categorie_alimentation(): void
    {
        $cat = $this->boissons();
        $this->assertSame('grocery', $cat['family']);
        $this->assertSame('grocery', collect($this->getJson('/api/categories')->json())->firstWhere('code', 'BOI')['family']);
        $other = $this->postJson('/api/categories', ['name' => 'Divers', 'code' => 'XYZ'])->assertCreated()->json();
        $this->assertSame('cosmetic', $other['family']);
        $this->putJson("/api/categories/{$other['id']}", ['name' => 'Divers', 'family' => 'bazar'])->assertStatus(422);
    }

    public function test_produit_au_carton(): void
    {
        $p = $this->coca()->assertCreated()->json();
        $this->assertSame(24, $p['pack_size']);
        $this->assertEquals(7000, $p['pack_price']);
        $this->assertNull($p['pack_barcode']);
        $this->assertSame('grocery', $p['family']);
        $listed = collect($this->getJson('/api/products')->json())->firstWhere('id', $p['id']);
        $this->assertSame('grocery', $listed['family']);
        $cosm = collect($this->getJson('/api/products')->json())->firstWhere('id', '!=', $p['id']);
        $this->assertSame('cosmetic', $cosm['family']);
        $this->assertNull($cosm['pack_size']);
    }

    public function test_carton_mal_renseigne(): void
    {
        $this->coca(['pack_price' => null])->assertStatus(422);
        $this->coca(['pack_size' => 1])->assertStatus(422);
        $this->coca(['pack_size' => 1001])->assertStatus(422);
        $this->coca(['pack_price' => 0])->assertStatus(422);
    }

    public function test_code_barres_du_carton_unique(): void
    {
        $other = Product::whereNotNull('barcode')->firstOrFail();
        $this->coca(['pack_barcode' => $other->barcode])->assertStatus(422)
            ->assertJsonPath('message', 'Ce code-barres est déjà attribué.');
        $code = $this->ean('619000999001');
        $this->coca(['barcode' => $code, 'pack_barcode' => $code])->assertStatus(422);
        $p = $this->coca(['pack_barcode' => $code])->assertCreated()->json();
        $this->assertSame($code, $p['pack_barcode']);
        // Le code-barres d'un autre produit ne peut pas reprendre celui d'un carton
        $this->putJson("/api/products/{$other->id}", ['barcode' => $code])->assertStatus(422)
            ->assertJsonPath('message', 'Ce code-barres est déjà attribué.');
        $this->coca(['name' => 'Coca 2', 'pack_barcode' => $code])->assertStatus(422);
        $this->coca(['name' => 'Coca 3', 'pack_barcode' => '6190009990011'])->assertStatus(422);
    }

    public function test_enlever_le_carton(): void
    {
        $p = $this->coca()->assertCreated()->json();
        $this->putJson("/api/products/{$p['id']}", ['pack_size' => null, 'pack_price' => null])->assertOk()
            ->assertJsonPath('pack_size', null)->assertJsonPath('pack_price', null);
        $this->assertSame(1, DB::table('products')->where('id', $p['id'])->whereNull('pack_size')->count());
    }

    /* ------------------------------------------------------------ Task 7 : vente au carton, retours, livraisons */

    /** Coca 300 l'unité, carton de 24 à 7 000, 50 en stock à Agbalépédo. */
    private function stocked(): string
    {
        $id = $this->coca()->assertCreated()->json('id');
        DB::table('inventory')->where(['store_id' => $this->agb->id, 'product_id' => $id])->update(['quantity' => 50]);

        return $id;
    }

    private function stockOf(string $id): int
    {
        return (int) DB::table('inventory')->where(['store_id' => $this->agb->id, 'product_id' => $id])->value('quantity');
    }

    /** @param  list<array{0:int,1:string}>  $lines  [quantité, 'unit'|'pack'] */
    private function sellCoca(string $id, array $lines, float $discount = 0, ?float $pay = null): TestResponse
    {
        $items = array_map(fn ($l) => ['product_id' => $id, 'quantity' => $l[0], 'unit' => $l[1]], $lines);

        return $this->as('respagb')->postJson('/api/sales', [
            'store_id' => $this->agb->id, 'items' => $items, 'discount_amount' => $discount,
            'payments' => [['method' => 'cash', 'amount' => $pay ?? 0]],
        ]);
    }

    public function test_vente_dun_carton(): void
    {
        $id = $this->stocked();
        $sale = $this->sellCoca($id, [[1, 'pack'], [2, 'unit']], 0, 7600)->assertCreated()->json();
        $this->assertEquals(7600, $sale['subtotal']);
        $this->assertEquals(7600, $sale['total']);
        $this->assertSame(24, $this->stockOf($id));
        $pack = collect($sale['items'])->firstWhere('packs', 1);
        $this->assertSame(24, $pack['quantity']);
        $this->assertSame(24, $pack['pack_size']);
        $this->assertEquals(7000, $pack['line_total']);
        $this->assertEquals(291.67, $pack['unit_price']);
        $unit = collect($sale['items'])->firstWhere('packs', null);
        $this->assertSame(2, $unit['quantity']);
        $this->assertSame(1, $unit['pack_size']);
        $this->assertEquals(600, $unit['line_total']);
        // Un seul mouvement de stock par produit : 26 unités
        $this->assertSame(-26, (int) DB::table('stock_movements')->where(['product_id' => $id, 'type' => 'sale'])->sum('quantity'));
        $this->assertSame(1, DB::table('stock_movements')->where(['product_id' => $id, 'type' => 'sale'])->count());
    }

    public function test_unites_et_cartons_au_dela_du_stock(): void
    {
        $id = $this->stocked();
        $res = $this->sellCoca($id, [[2, 'pack'], [3, 'unit']], 0, 14900)->assertStatus(422);
        $this->assertStringContainsString('Stock insuffisant', $res->json('message'));
        $this->assertSame(50, $this->stockOf($id));
        $this->assertSame(0, DB::table('sales')->count());
    }

    public function test_carton_sur_produit_sans_carton(): void
    {
        $p = Product::whereNull('pack_size')->firstOrFail();
        $this->as('respagb')->postJson('/api/sales', [
            'store_id' => $this->agb->id, 'items' => [['product_id' => $p->id, 'quantity' => 1, 'unit' => 'pack']],
            'discount_amount' => 0, 'payments' => [['method' => 'cash', 'amount' => $p->selling_price]],
        ])->assertStatus(422)->assertJsonPath('message', 'Ce produit ne se vend pas au carton.');
    }

    public function test_retour_complet_en_deux_fois(): void
    {
        $id = $this->stocked();
        $sale = $this->sellCoca($id, [[1, 'pack'], [2, 'unit']], 601, 6999)->assertCreated()->json();
        $this->assertEquals(6999, $sale['total']);
        $give = fn (int $q) => $this->as('respagb')->postJson("/api/sales/{$sale['id']}/returns", [
            'items' => [['product_id' => $id, 'quantity' => $q, 'restock' => true]], 'reason' => 'defective',
        ]);
        $give(27)->assertStatus(422);
        $r1 = $give(10)->assertCreated()->json();
        $r2 = $give(16)->assertCreated()->json();
        $this->assertEquals(6999, $r1['refund_amount'] + $r2['refund_amount']);
        $this->assertSame('refunded', DB::table('sales')->where('id', $sale['id'])->value('status'));
        $this->assertSame(50, $this->stockOf($id));
    }

    public function test_livraison_alimentation(): void
    {
        $id = $this->coca()->assertCreated()->json('id');
        $mag = Store::where('code', 'MAG')->firstOrFail();
        $entry = fn (array $extra) => $this->as('stock')->postJson('/api/stock/entries', $extra + ['store_id' => $mag->id, 'product_id' => $id, 'quantity' => 48]);
        $entry(['lot_number' => 'L1'])->assertStatus(422)
            ->assertJsonPath('message', 'Date de péremption obligatoire pour l’alimentation générale.');
        $entry(['expiry_date' => now()->addYear()->format('Y-m-d')])->assertCreated();
        $cosm = Product::whereNull('pack_size')->where('id', '!=', $id)->firstOrFail();
        $this->postJson('/api/stock/entries', ['store_id' => $mag->id, 'product_id' => $cosm->id, 'quantity' => 5, 'expiry_date' => '2028-01-01'])
            ->assertStatus(422)->assertJsonPath('message', 'Le numéro de lot est obligatoire.');
    }
}
