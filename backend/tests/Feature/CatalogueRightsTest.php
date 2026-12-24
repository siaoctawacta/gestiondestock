<?php

namespace Tests\Feature;

use App\Models\InventoryItem;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use App\Support\Permissions;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use App\Services\StockService;
use Tests\TestCase;

/** Catalogue : créer, modifier, supprimer ou retirer un produit = Super Admin, ou personne à qui il l'a accordé. */
class CatalogueRightsTest extends TestCase
{
    use RefreshDatabase;

    private Store $agb;

    private Product $p1;

    /** @var array<string, User> */
    private array $u = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(DemoCatalogSeeder::class);
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $this->p1 = Product::orderBy('sku')->firstOrFail();
        $mk = fn (string $key, string $role, ?Store $store) => $this->u[$key] = User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]);
        $mk('admin', 'super_admin', null);
        $mk('storeadmin', 'store_admin', $this->agb);
        $mk('stock', 'stock_manager', null);
    }

    private function as(string $key): self
    {
        Permissions::flush();
        Sanctum::actingAs($this->u[$key]->fresh());

        return $this;
    }

    private function newProduct(string $as = 'admin'): string
    {
        return $this->as($as)->postJson('/api/products', [
            'name' => 'Créé par erreur', 'category_id' => $this->p1->category_id, 'purchase_price' => 100, 'selling_price' => 200,
        ])->assertCreated()->json('id');
    }

    private function grant(string $key, array $overrides): void
    {
        $this->as('admin')->putJson("/api/users/{$this->u[$key]->id}/permissions", ['overrides' => $overrides])->assertOk();
    }

    private function entry(Product $p, int $qty): void
    {
        // Entrée en boutique d'avant le magasin central (historique) : écrite directement, l'API la refuse désormais
        $this->as('admin');
        DB::transaction(fn () => app(StockService::class)->apply($this->agb->id, $p->id, $qty, 'entry', 'Réception marchandise', 'LOT-1', null, 'BL-1'));
    }

    public function test_only_super_admin_manages_products_by_default(): void
    {
        $this->assertSame(['super_admin'], Permissions::DEFAULTS['products.edit']);
        $this->assertSame(['super_admin'], Permissions::DEFAULTS['products.delete']);
        $this->assertSame(['Catalogue : supprimer ou retirer un produit', 'Catalogue'], Permissions::LABELS['products.delete']);
        foreach (['storeadmin', 'stock'] as $key) {
            $this->assertNotContains('products.edit', Permissions::effective($this->u[$key]));
            $this->as($key)->postJson('/api/products', [
                'name' => 'X', 'category_id' => $this->p1->category_id, 'purchase_price' => 1, 'selling_price' => 2,
            ])->assertForbidden();
            $this->as($key)->putJson("/api/products/{$this->p1->id}", ['name' => 'Renommé'])->assertForbidden();
            $this->as($key)->deleteJson("/api/products/{$this->p1->id}")->assertForbidden();
        }
        $this->newProduct('admin');
    }

    public function test_migration_removes_product_rights_from_roles_and_down_restores_them(): void
    {
        $migration = require database_path('migrations/2026_12_10_001000_catalogue_super_admin.php');
        $migration->down();
        foreach (['store_admin', 'stock_manager'] as $role) {
            $this->assertTrue(DB::table('role_permissions')->where(['role_id' => $role, 'permission' => 'products.edit'])->exists());
        }
        $migration->up();
        $this->assertFalse(DB::table('role_permissions')->where('permission', 'products.edit')->exists());
        $this->assertFalse(DB::table('role_permissions')->where('permission', 'products.delete')->exists());
        $this->assertTrue(DB::table('role_permissions')->where(['role_id' => 'store_admin', 'permission' => 'inventory.move'])->exists());
    }

    public function test_migration_keeps_rights_granted_to_a_person(): void
    {
        $migration = require database_path('migrations/2026_12_10_001000_catalogue_super_admin.php');
        $migration->down();
        DB::table('user_permissions')->insert(['user_id' => $this->u['stock']->id, 'permission' => 'products.edit', 'granted' => true]);
        $migration->up();
        Permissions::flush();
        $this->assertContains('products.edit', Permissions::effective($this->u['stock']->fresh()));
    }

    public function test_granted_person_can_create_edit_and_delete(): void
    {
        $this->grant('storeadmin', ['products.edit' => true, 'products.delete' => true]);
        $id = $this->newProduct('storeadmin');
        $this->as('storeadmin')->putJson("/api/products/{$id}", ['name' => 'Renommé'])->assertOk();
        $this->as('storeadmin')->deleteJson("/api/products/{$id}")->assertOk()->assertJsonPath('result', 'deleted');
        $this->assertNull(Product::find($id));
    }

    public function test_delete_right_alone_is_enough_to_delete(): void
    {
        $this->grant('stock', ['products.delete' => true]);
        $id = $this->newProduct('admin');
        $this->assertNotContains('stock.correct', Permissions::effective($this->u['stock']->fresh()));
        $this->as('stock')->deleteJson("/api/products/{$id}")->assertOk()->assertJsonPath('result', 'deleted');
    }

    public function test_delete_without_history_deletes_for_good(): void
    {
        $id = $this->newProduct();
        $this->as('admin')->deleteJson("/api/products/{$id}")->assertOk()->assertJsonPath('result', 'deleted');
        $this->assertNull(Product::find($id));
        $this->assertSame(0, InventoryItem::where('product_id', $id)->count());
        $this->assertTrue(DB::table('audit_logs')->where(['action' => 'DELETE', 'entity_id' => $id])->exists());
    }

    public function test_delete_with_history_removes_from_catalogue(): void
    {
        $this->entry($this->p1, 3);
        $this->as('admin')->deleteJson("/api/products/{$this->p1->id}")->assertOk()->assertJsonPath('result', 'archived');
        $p = Product::findOrFail($this->p1->id);
        $this->assertFalse((bool) $p->is_active);
        $this->assertTrue(DB::table('stock_movements')->where('product_id', $p->id)->exists());
        $this->assertTrue(DB::table('audit_logs')->where(['action' => 'ARCHIVE', 'entity_id' => $p->id])->exists());
    }

    public function test_delete_of_archived_product_with_history_is_refused(): void
    {
        $this->entry($this->p1, 3);
        $this->as('admin')->deleteJson("/api/products/{$this->p1->id}")->assertOk();
        $this->as('admin')->deleteJson("/api/products/{$this->p1->id}")->assertStatus(422)
            ->assertJsonPath('message', 'Ce produit est déjà retiré du catalogue.');
    }

    public function test_delete_of_archived_product_without_history_deletes(): void
    {
        $id = $this->newProduct();
        $this->as('admin')->putJson("/api/products/{$id}", ['is_active' => false])->assertOk();
        $this->as('admin')->deleteJson("/api/products/{$id}")->assertOk()->assertJsonPath('result', 'deleted');
        $this->assertNull(Product::find($id));
    }

    public function test_only_super_admin_manages_categories_and_suppliers_by_default(): void
    {
        $this->assertSame(['super_admin'], Permissions::DEFAULTS['catalog.settings']);
        $this->assertSame(['Catégories, fournisseurs et distributeurs : créer, modifier, supprimer', 'Catalogue'], Permissions::LABELS['catalog.settings']);
        $cat = $this->p1->category_id;
        foreach (['storeadmin', 'stock'] as $key) {
            $this->assertNotContains('catalog.settings', Permissions::effective($this->u[$key]));
            $this->as($key)->postJson('/api/categories', ['name' => 'Test', 'code' => 'TST'])->assertForbidden();
            $this->as($key)->putJson("/api/categories/{$cat}", ['name' => 'Renommée'])->assertForbidden();
            $this->as($key)->deleteJson("/api/categories/{$cat}")->assertForbidden();
            $this->as($key)->postJson('/api/suppliers', ['name' => 'Fournisseur X'])->assertForbidden();
        }
        $this->as('admin')->postJson('/api/categories', ['name' => 'Test', 'code' => 'TST'])->assertCreated();
    }

    public function test_granted_person_manages_categories_and_suppliers(): void
    {
        $this->grant('stock', ['catalog.settings' => true]);
        $cat = $this->as('stock')->postJson('/api/categories', ['name' => 'Test', 'code' => 'TST'])->assertCreated()->json('id');
        $this->as('stock')->deleteJson("/api/categories/{$cat}")->assertNoContent();
        $sup = $this->as('stock')->postJson('/api/suppliers', ['name' => 'Fournisseur X'])->assertCreated()->json('id');
        $this->as('stock')->putJson("/api/suppliers/{$sup}", ['name' => 'Fournisseur Y'])->assertOk();
        $this->as('stock')->deleteJson("/api/suppliers/{$sup}")->assertNoContent();
        $this->as('stock')->deleteJson("/api/categories/{$this->p1->category_id}")->assertStatus(422)
            ->assertJsonPath('message', 'Catégorie utilisée par des produits.');
        $this->as('storeadmin')->postJson('/api/suppliers', ['name' => 'Z'])->assertForbidden();
    }

    public function test_migration_removes_category_rights_from_roles_and_keeps_personal_grants(): void
    {
        $migration = require database_path('migrations/2026_12_10_001100_categories_super_admin.php');
        $migration->down();
        foreach (['store_admin', 'stock_manager'] as $role) {
            $this->assertTrue(DB::table('role_permissions')->where(['role_id' => $role, 'permission' => 'catalog.settings'])->exists());
        }
        DB::table('user_permissions')->insert(['user_id' => $this->u['storeadmin']->id, 'permission' => 'catalog.settings', 'granted' => true]);
        $migration->up();
        $this->assertFalse(DB::table('role_permissions')->where('permission', 'catalog.settings')->exists());
        Permissions::flush();
        $this->assertContains('catalog.settings', Permissions::effective($this->u['storeadmin']->fresh()));
        $this->assertNotContains('catalog.settings', Permissions::effective($this->u['stock']->fresh()));
    }
}
