<?php

namespace Tests\Feature;

use App\Models\Store;
use App\Models\User;
use App\Support\Permissions;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** « Utilisateurs : créer, modifier, supprimer » donné à un autre rôle que Super Admin. */
class DelegatedUsersTest extends TestCase
{
    use RefreshDatabase;

    private Store $agb;

    private Store $cac;

    private Store $ext;

    /** @var array<string, User> */
    private array $u = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seed(DemoCatalogSeeder::class);
        $this->agb = Store::where('code', 'BTQ-AGB')->firstOrFail();
        $this->cac = Store::where('code', 'BTQ-CAC')->firstOrFail();
        $this->ext = Store::create(['code' => 'BTQ-EXT', 'name' => 'Boutique Extérieure', 'is_active' => true]);

        $mk = fn (string $key, string $role, ?Store $store, array $extra = []) => $this->u[$key] = tap(User::create([
            'first_name' => ucfirst($key), 'last_name' => 'Test', 'email' => "{$key}@test.tg",
            'password' => 'motdepasse', 'role_id' => $role, 'store_id' => $store?->id,
        ]), fn (User $user) => $user->extraStores()->sync(array_map(fn ($s) => $s->id, $extra)));

        $mk('admin', 'super_admin', null);
        $mk('admin2', 'super_admin', null);
        $mk('storeadmin', 'store_admin', $this->agb, [$this->agb, $this->cac]);
        $mk('pole', 'pole_chief', $this->agb, [$this->agb, $this->cac]);
        $mk('respcac', 'store_manager', $this->cac);
        $mk('caisseagb', 'cashier', $this->agb);
        $mk('stock', 'stock_manager', null);
        $mk('ext', 'store_manager', $this->ext);

        $this->grant('store_admin');
    }

    private function grant(string $role): void
    {
        Sanctum::actingAs($this->u['admin']->fresh());
        $this->putJson("/api/roles/{$role}/permissions", [
            'permissions' => [...Permissions::roleMatrix()[$role], 'users.manage'],
        ])->assertOk();
    }

    private function as(string $key): self
    {
        Sanctum::actingAs($this->u[$key]->fresh());

        return $this;
    }

    public function test_delegate_cannot_create_account(): void
    {
        $this->as('storeadmin')->postJson('/api/users', [
            'first_name' => 'Neuf', 'last_name' => 'Compte', 'email' => 'neuf@test.tg', 'password' => 'motdepasse',
            'role' => 'cashier', 'store_id' => $this->agb->id,
        ])->assertForbidden()->assertJsonPath('message', 'Seul le Super Admin crée des comptes');
        $this->assertDatabaseMissing('users', ['email' => 'neuf@test.tg']);
    }

    public function test_delegate_cannot_change_role(): void
    {
        $this->as('storeadmin')->putJson("/api/users/{$this->u['caisseagb']->id}", ['role' => 'store_manager', 'store_id' => $this->agb->id])
            ->assertForbidden()->assertJsonPath('message', 'Seul le Super Admin attribue les rôles');
        $this->assertSame('cashier', $this->u['caisseagb']->fresh()->role_id);
    }

    public function test_delegate_edits_account_in_scope_keeping_role_and_extra_stores(): void
    {
        $this->as('storeadmin')->putJson("/api/users/{$this->u['caisseagb']->id}", [
            'first_name' => 'Nouveau', 'role' => 'cashier', 'store_id' => $this->cac->id, 'store_ids' => [],
            'whatsapp_notifications' => true,
        ])->assertOk();
        $c = $this->u['caisseagb']->fresh();
        $this->assertSame('Nouveau', $c->first_name);
        $this->assertSame($this->cac->id, $c->store_id);
        $this->assertTrue($c->whatsapp_notifications);

        $peer = tap(User::create(['first_name' => 'Pair', 'last_name' => 'Test', 'email' => 'pair@test.tg', 'password' => 'motdepasse',
            'role_id' => 'store_admin', 'store_id' => $this->agb->id]), fn (User $x) => $x->extraStores()->sync([$this->agb->id, $this->cac->id]));
        $this->as('storeadmin')->putJson("/api/users/{$peer->id}", [
            'phone' => '+228 90 00 00 00', 'role' => 'store_admin', 'store_id' => $this->agb->id, 'store_ids' => [],
        ])->assertOk();
        $this->assertEqualsCanonicalizing([$this->agb->id, $this->cac->id], $peer->fresh()->extraStores()->pluck('stores.id')->all());

        // boutique seule, sans rôle : appliquée aussi
        $this->as('storeadmin')->putJson("/api/users/{$this->u['respcac']->id}", ['store_id' => $this->agb->id])->assertOk();
        $this->assertSame($this->agb->id, $this->u['respcac']->fresh()->store_id);
    }

    public function test_delegate_cannot_touch_super_admin(): void
    {
        $id = $this->u['admin2']->id;
        $msg = 'Seul le Super Admin modifie un compte Super Admin';
        $this->as('storeadmin')->putJson("/api/users/{$id}", ['first_name' => 'Pirate'])->assertForbidden()->assertJsonPath('message', $msg);
        $this->as('storeadmin')->patchJson("/api/users/{$id}/active", ['is_active' => false])->assertForbidden()->assertJsonPath('message', $msg);
        $this->as('storeadmin')->deleteJson("/api/users/{$id}")->assertForbidden()->assertJsonPath('message', $msg);
        $a = $this->u['admin2']->fresh();
        $this->assertSame('Admin2', $a->first_name);
        $this->assertTrue($a->is_active);
        $this->assertNull($a->deleted_at);
    }

    public function test_delegate_cannot_move_account_out_of_scope(): void
    {
        $this->as('storeadmin')->putJson("/api/users/{$this->u['caisseagb']->id}", ['role' => 'cashier', 'store_id' => $this->ext->id])
            ->assertForbidden()->assertJsonPath('message', 'Cet utilisateur est hors de votre périmètre');
        $this->assertSame($this->agb->id, $this->u['caisseagb']->fresh()->store_id);
    }

    public function test_delegate_scope_follows_store_scope(): void
    {
        $msg = 'Cet utilisateur est hors de votre périmètre';
        foreach (['ext', 'stock'] as $key) {
            $id = $this->u[$key]->id;
            $this->as('storeadmin')->putJson("/api/users/{$id}", ['first_name' => 'X'])->assertForbidden()->assertJsonPath('message', $msg);
            $this->as('storeadmin')->patchJson("/api/users/{$id}/active", ['is_active' => false])->assertForbidden()->assertJsonPath('message', $msg);
            $this->as('storeadmin')->deleteJson("/api/users/{$id}")->assertForbidden()->assertJsonPath('message', $msg);
        }

        // Gestionnaire Stock délégué : tout le réseau, sauf les Super Admin.
        $this->grant('stock_manager');
        $this->putJson("/api/users/{$this->u['stock']->id}/permissions", [
            'overrides' => array_fill_keys(Permissions::defaultMatrix()['store_manager'], true),
        ])->assertOk();
        $this->as('stock')->putJson("/api/users/{$this->u['ext']->id}", ['first_name' => 'Loin'])->assertOk();
        $this->assertSame('Loin', $this->u['ext']->fresh()->first_name);
        $this->as('stock')->putJson("/api/users/{$this->u['admin']->id}", ['first_name' => 'X'])
            ->assertForbidden()->assertJsonPath('message', 'Seul le Super Admin modifie un compte Super Admin');
    }

    public function test_delegate_activates_deactivates_and_deletes_in_scope(): void
    {
        $id = $this->u['respcac']->id;
        $this->as('storeadmin')->patchJson("/api/users/{$id}/active", ['is_active' => false])->assertNoContent();
        $this->assertFalse($this->u['respcac']->fresh()->is_active);
        $this->as('storeadmin')->patchJson("/api/users/{$id}/active", ['is_active' => true])->assertNoContent();
        $this->as('storeadmin')->deleteJson("/api/users/{$id}")->assertNoContent();
        $this->assertNotNull($this->u['respcac']->fresh()->deleted_at);
    }

    public function test_super_admin_unchanged(): void
    {
        $this->as('admin')->postJson('/api/users', [
            'first_name' => 'Neuf', 'last_name' => 'Compte', 'email' => 'neuf@test.tg', 'password' => 'motdepasse',
            'role' => 'cashier', 'store_id' => $this->ext->id,
        ])->assertCreated();
        $this->as('admin')->putJson("/api/users/{$this->u['caisseagb']->id}", ['role' => 'store_manager', 'store_id' => $this->agb->id])->assertOk();
        $this->as('admin')->putJson("/api/users/{$this->u['admin2']->id}", ['first_name' => 'Second'])->assertOk();
        $this->as('admin')->putJson("/api/users/{$this->u['pole']->id}", ['role' => 'pole_chief', 'store_id' => $this->agb->id, 'store_ids' => [$this->agb->id]])->assertOk();
        $this->assertSame([$this->agb->id], $this->u['pole']->fresh()->extraStores()->pluck('stores.id')->all());
    }

    public function test_delegate_cannot_touch_account_with_wider_scope(): void
    {
        $wide = User::create(['first_name' => 'Large', 'last_name' => 'Test', 'email' => 'large@test.tg', 'password' => 'motdepasse',
            'role_id' => 'store_admin', 'store_id' => $this->agb->id]);
        $wide->extraStores()->sync([$this->agb->id, $this->ext->id]);
        $msg = 'Cet utilisateur est hors de votre périmètre';
        $this->as('storeadmin')->putJson("/api/users/{$wide->id}", ['password' => 'nouveaumotdepasse'])->assertForbidden()->assertJsonPath('message', $msg);
        $this->as('storeadmin')->patchJson("/api/users/{$wide->id}/active", ['is_active' => false])->assertForbidden()->assertJsonPath('message', $msg);
        $this->as('storeadmin')->deleteJson("/api/users/{$wide->id}")->assertForbidden()->assertJsonPath('message', $msg);
        // même périmètre ou plus petit : autorisé
        $this->as('storeadmin')->putJson("/api/users/{$this->u['respcac']->id}", ['phone' => '+228 91'])->assertOk();
        // Chef de Pôle : « Déclarations : saisir » que l'Admin Boutique n'a pas par défaut
        $this->as('storeadmin')->putJson("/api/users/{$this->u['pole']->id}", ['phone' => '+228 91'])
            ->assertForbidden()->assertJsonPath('message', 'Ce compte a des droits que vous n’avez pas : seul le Super Admin peut le modifier');
    }

    public function test_delegated_stock_manager_lists_users(): void
    {
        $this->grant('stock_manager');
        $this->as('stock')->getJson('/api/users')->assertOk();
    }

    public function test_delegate_cannot_take_over_account_with_more_rights(): void
    {
        $msg = 'Ce compte a des droits que vous n’avez pas : seul le Super Admin peut le modifier';
        $id = $this->u['caisseagb']->id;
        Sanctum::actingAs($this->u['admin']->fresh());
        $this->putJson("/api/users/{$id}/permissions", ['overrides' => ['audit' => true]])->assertOk();

        $this->as('storeadmin')->putJson("/api/users/{$id}", ['password' => 'nouveaumotdepasse'])->assertForbidden()->assertJsonPath('message', $msg);
        $this->as('storeadmin')->patchJson("/api/users/{$id}/active", ['is_active' => false])->assertForbidden()->assertJsonPath('message', $msg);
        $this->as('storeadmin')->deleteJson("/api/users/{$id}")->assertForbidden()->assertJsonPath('message', $msg);

        // Le délégué qui a aussi ce droit peut le modifier.
        Sanctum::actingAs($this->u['admin']->fresh());
        $this->putJson("/api/users/{$this->u['storeadmin']->id}/permissions", ['overrides' => ['audit' => true]])->assertOk();
        $this->as('storeadmin')->putJson("/api/users/{$id}", ['phone' => '+228 93'])->assertOk();
    }
}
