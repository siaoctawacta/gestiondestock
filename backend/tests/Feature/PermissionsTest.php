<?php

namespace Tests\Feature;

use App\Models\Store;
use App\Models\User;
use App\Support\Permissions;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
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
}
