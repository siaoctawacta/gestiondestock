<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\Product;
use App\Models\Store;
use App\Models\User;
use App\Support\Permissions;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Droits configurables : tableau par rôle et droits individuels. */
class PermissionsTest extends TestCase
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
        $mk('admin2', 'super_admin', null);
        $mk('storeadmin', 'store_admin', $this->agb, [$this->agb, $this->cac]);
        $mk('respagb', 'store_manager', $this->agb);
        $mk('pole', 'pole_chief', $this->agb, [$this->agb, $this->cac]);
        $mk('caisseagb', 'cashier', $this->agb);
        $mk('stock', 'stock_manager', null);
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]->fresh());

        return $this;
    }

    public function test_default_rights_match_previous_matrix(): void
    {
        foreach (Permissions::ROLES as $role) {
            $expected = $role === 'super_admin'
                ? array_keys(Permissions::DEFAULTS)
                : array_keys(array_filter(Permissions::DEFAULTS, fn ($roles) => in_array($role, $roles, true)));
            $user = collect($this->u)->first(fn (User $u) => $u->role_id === $role);
            $this->assertEqualsCanonicalizing($expected, Permissions::effective($user), $role);
        }
        $this->assertContains('roles.manage', array_keys(Permissions::DEFAULTS));
        $this->assertSame(['super_admin'], Permissions::DEFAULTS['roles.manage']);
    }

    public function test_me_returns_effective_permissions(): void
    {
        $me = $this->as('caisseagb')->getJson('/api/auth/me')->assertOk()->json();
        $this->assertContains('pos', $me['permissions']);
        $this->assertNotContains('inventory.view', $me['permissions']);
        $this->assertSame([], (array) $me['permission_overrides']);
    }

    private function product(): Product
    {
        return Product::orderBy('sku')->firstOrFail();
    }

    private function sale(): TestResponse
    {
        $p = $this->product();

        return $this->postJson('/api/sales', [
            'store_id' => $this->agb->id, 'items' => [['product_id' => $p->id, 'quantity' => 1]], 'discount_amount' => 0,
            'payments' => [['method' => 'cash', 'amount' => $p->selling_price, 'amount_received' => $p->selling_price]],
        ]);
    }

    private function entry(Store $store): TestResponse
    {
        return $this->postJson('/api/stock/entries', [
            'store_id' => $store->id, 'product_id' => $this->product()->id, 'quantity' => 3, 'lot_number' => 'LOT-T',
        ]);
    }

    private function setRole(string $role, array $perms): TestResponse
    {
        return $this->as('admin')->putJson("/api/roles/{$role}/permissions", ['permissions' => $perms]);
    }

    private function roleWithout(string $role, string $perm): array
    {
        return array_values(array_diff(Permissions::roleMatrix()[$role], [$perm]));
    }

    public function test_only_super_admin_manages_rights(): void
    {
        $this->as('storeadmin');
        $this->getJson('/api/permissions')->assertForbidden();
        $this->putJson('/api/roles/cashier/permissions', ['permissions' => ['pos']])->assertForbidden();
        $this->postJson('/api/roles/cashier/permissions/reset')->assertForbidden();
        $this->putJson("/api/users/{$this->u['caisseagb']->id}/permissions", ['overrides' => ['inventory.view' => true]])->assertForbidden();

        $res = $this->as('admin')->getJson('/api/permissions')->assertOk()->json();
        $this->assertCount(count(Permissions::DEFAULTS), $res['catalog']);
        $this->assertContains('pos', $res['matrix']['cashier']);
        $this->assertSame($res['matrix'], $res['defaults']);
        $this->assertTrue(collect($res['catalog'])->firstWhere('key', 'roles.manage')['reserved']);
        $this->assertFalse(collect($res['catalog'])->firstWhere('key', 'audit')['reserved']);
        $this->assertFalse(collect($res['catalog'])->firstWhere('key', 'dashboard')['always']);
    }

    public function test_role_matrix_update_applies_immediately(): void
    {
        $this->as('caisseagb')->sale()->assertCreated();
        $this->setRole('cashier', $this->roleWithout('cashier', 'pos'))->assertOk();
        $this->as('caisseagb')->sale()->assertForbidden();

        $this->as('admin')->postJson('/api/roles/cashier/permissions/reset')->assertOk();
        $this->as('caisseagb')->sale()->assertCreated();
    }

    public function test_only_roles_manage_stays_reserved(): void
    {
        $this->setRole('cashier', [...Permissions::roleMatrix()['cashier'], 'roles.manage'])->assertStatus(422);
        $this->setRole('super_admin', ['dashboard'])->assertStatus(422);
        $this->setRole('inconnu', ['dashboard'])->assertStatus(422);
        $this->setRole('cashier', [...Permissions::roleMatrix()['cashier'], 'nimporte.quoi'])->assertStatus(422);
        $id = $this->u['caisseagb']->id;
        $this->as('admin')->putJson("/api/users/{$id}/permissions", ['overrides' => ['roles.manage' => true]])->assertStatus(422);
    }

    public function test_former_reserved_rights_can_be_granted(): void
    {
        $this->as('storeadmin')->getJson('/api/audit-logs')->assertForbidden();
        $this->setRole('store_admin', [...Permissions::roleMatrix()['store_admin'], 'audit', 'stores.edit'])->assertOk();
        $this->as('storeadmin')->getJson('/api/audit-logs')->assertOk();

        $res = $this->as('admin')->putJson("/api/users/{$this->u['respagb']->id}/permissions", [
            'overrides' => ['settings.manage' => true, 'users.manage' => true],
        ])->assertOk()->json();
        $this->assertContains('settings.manage', $res['permissions']);
        $this->assertContains('users.manage', $res['permissions']);
    }

    public function test_dashboard_and_catalogue_can_be_removed(): void
    {
        $this->setRole('cashier', array_values(array_diff(Permissions::roleMatrix()['cashier'], ['dashboard', 'products.view'])))->assertOk();
        $perms = $this->as('caisseagb')->getJson('/api/auth/me')->assertOk()->json('permissions');
        $this->assertNotContains('dashboard', $perms);
        $this->assertNotContains('products.view', $perms);
        $this->as('caisseagb')->getJson('/api/products')->assertOk();

        $res = $this->as('admin')->putJson("/api/users/{$this->u['respagb']->id}/permissions", ['overrides' => ['dashboard' => false]])->assertOk()->json();
        $this->assertNotContains('dashboard', $res['permissions']);
    }

    public function test_user_grant_gives_access(): void
    {
        $this->as('caisseagb')->getJson('/api/movements')->assertForbidden();
        $this->entry($this->agb)->assertForbidden();

        $res = $this->as('admin')->putJson("/api/users/{$this->u['caisseagb']->id}/permissions", [
            'overrides' => ['inventory.view' => true, 'inventory.move' => true],
        ])->assertOk()->json();
        $this->assertContains('inventory.move', $res['permissions']);
        $this->assertEquals(['inventory.view' => true, 'inventory.move' => true], (array) $res['permission_overrides']);

        $this->as('caisseagb')->getJson('/api/movements')->assertOk();
        // Le droit est accordé : la demande passe le contrôle des droits et bute sur la règle du magasin central
        $this->entry($this->agb)->assertStatus(422)->assertJsonPath('message', 'Les livraisons se réceptionnent au magasin central.');
        // Les autres caissiers ne sont pas concernés.
        $other = User::create(['first_name' => 'B', 'last_name' => 'T', 'email' => 'b@test.tg', 'password' => 'motdepasse', 'role_id' => 'cashier', 'store_id' => $this->agb->id]);
        Sanctum::actingAs($other);
        $this->entry($this->agb)->assertForbidden();
    }

    public function test_granted_right_stays_in_store_scope(): void
    {
        $this->as('admin')->putJson("/api/users/{$this->u['caisseagb']->id}/permissions", ['overrides' => ['inventory.move' => true]])->assertOk();
        $this->as('caisseagb')->entry($this->cac)->assertForbidden();
    }

    public function test_user_revoke_removes_access(): void
    {
        $this->as('caisseagb')->postJson('/api/auth/verify-supervisor', ['email' => 'respagb@test.tg', 'password' => 'motdepasse'])->assertOk();
        $this->as('admin')->putJson("/api/users/{$this->u['respagb']->id}/permissions", ['overrides' => ['discount.approve' => false]])->assertOk();
        $this->as('caisseagb')->postJson('/api/auth/verify-supervisor', ['email' => 'respagb@test.tg', 'password' => 'motdepasse'])->assertStatus(422);
    }

    public function test_overrides_are_normalised_against_role(): void
    {
        $res = $this->as('admin')->putJson("/api/users/{$this->u['caisseagb']->id}/permissions", [
            'overrides' => ['pos' => true, 'sales.view' => true, 'transfers.view' => false],
        ])->assertOk()->json();
        $this->assertEquals([], (array) $res['permission_overrides']);

        $this->as('admin')->putJson("/api/users/{$this->u['respagb']->id}/permissions", ['overrides' => ['transfers.view' => false]])->assertOk();
        $this->setRole('store_manager', $this->roleWithout('store_manager', 'transfers.view'))->assertOk();
        $this->assertSame([], Permissions::overrides($this->u['respagb']));
    }

    public function test_super_admin_overrides_rejected(): void
    {
        $this->as('admin')->putJson("/api/users/{$this->u['admin2']->id}/permissions", ['overrides' => ['audit' => false]])->assertStatus(422);
        $this->as('admin')->putJson("/api/users/{$this->u['admin']->id}/permissions", ['overrides' => ['pos' => false]])->assertStatus(422);
    }

    public function test_role_change_clears_overrides_unless_kept(): void
    {
        $id = $this->u['caisseagb']->id;
        $this->as('admin')->putJson("/api/users/{$id}/permissions", ['overrides' => ['inventory.view' => true]])->assertOk();
        $this->putJson("/api/users/{$id}", ['role' => 'store_manager', 'store_id' => $this->agb->id, 'keep_permissions' => true])->assertOk();
        $this->assertSame([], Permissions::overrides($this->u['caisseagb']), 'inventory.view est hérité du rôle Responsable : rien à conserver');

        $this->putJson("/api/users/{$id}/permissions", ['overrides' => ['discount.approve' => false]])->assertOk();
        $this->putJson("/api/users/{$id}", ['role' => 'store_admin', 'store_id' => $this->agb->id, 'keep_permissions' => true])->assertOk();
        $this->assertSame(['discount.approve' => false], Permissions::overrides($this->u['caisseagb']));

        $this->putJson("/api/users/{$id}", ['role' => 'cashier', 'store_id' => $this->agb->id])->assertOk();
        $this->assertSame([], Permissions::overrides($this->u['caisseagb']));
    }

    public function test_cashier_inventory_read_through_pos(): void
    {
        $this->as('caisseagb')->getJson('/api/inventory')->assertOk();
        $this->getJson('/api/movements')->assertForbidden();
        $this->as('pole')->getJson('/api/movements')->assertOk();
    }

    public function test_revoked_right_applies_immediately(): void
    {
        $mag = Store::where('code', 'MAG')->firstOrFail();
        $this->as('stock')->entry($mag)->assertCreated();
        $this->as('admin')->putJson("/api/users/{$this->u['stock']->id}/permissions", ['overrides' => ['inventory.move' => false]])->assertOk();
        $this->as('stock')->entry($mag)->assertForbidden();
    }

    public function test_rights_changes_are_audited(): void
    {
        $this->setRole('cashier', [...Permissions::roleMatrix()['cashier'], 'inventory.view'])->assertOk();
        $this->as('admin')->putJson("/api/users/{$this->u['respagb']->id}/permissions", ['overrides' => ['discount.approve' => false]])->assertOk();
        $logs = AuditLog::orderBy('created_at')->get();
        $this->assertTrue($logs->contains(fn ($l) => $l->entity === 'role_permissions' && str_contains($l->details, 'Chargé(e) de vente') && str_contains($l->details, '+ Stock : consulter')));
        $this->assertTrue($logs->contains(fn ($l) => $l->entity === 'user_permissions' && str_contains($l->details, '− Autoriser les remises')));
    }
}
