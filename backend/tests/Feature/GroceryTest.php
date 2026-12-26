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
}
