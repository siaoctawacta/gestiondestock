<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\File;
use Tests\TestCase;

/** php artisan mm:errors : dernières erreurs du journal, sans tail (absent du terminal LWS). */
class ErrorsCommandTest extends TestCase
{
    private string $dir;

    private array $saved = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir = storage_path('logs');
        File::ensureDirectoryExists($this->dir);
        foreach (File::glob($this->dir.'/*.log') as $f) {
            $this->saved[$f] = File::get($f);
            File::delete($f);
        }
    }

    protected function tearDown(): void
    {
        foreach (File::glob($this->dir.'/*.log') as $f) {
            File::delete($f);
        }
        foreach ($this->saved as $f => $content) {
            File::put($f, $content);
        }
        parent::tearDown();
    }

    public function test_sans_journal_le_dit_clairement(): void
    {
        $this->artisan('mm:errors')
            ->expectsOutputToContain('Aucune erreur enregistrée')
            ->assertSuccessful();
    }

    public function test_affiche_les_dernieres_erreurs_du_journal_le_plus_recent(): void
    {
        $old = $this->dir.'/laravel-2026-12-01.log';
        File::put($old, "[2026-12-01 10:00:00] production.ERROR: ancienne panne\n");
        touch($old, time() - 86400);
        File::put($this->dir.'/laravel-2026-12-18.log', implode("\n", [
            '[2026-12-18 09:00:00] production.ERROR: premiere erreur {"exception":"..."}',
            '#0 /htdocs/vendor/trace.php(12): appel()',
            '[2026-12-18 09:05:00] production.WARNING: simple avertissement',
            '[2026-12-18 09:10:00] production.ERROR: SQLSTATE[HY000] [2002] Connection refused',
        ])."\n");

        $this->artisan('mm:errors')
            ->expectsOutputToContain('laravel-2026-12-18.log')
            ->expectsOutputToContain('premiere erreur')
            ->expectsOutputToContain('Connection refused')
            ->doesntExpectOutputToContain('ancienne panne')
            ->doesntExpectOutputToContain('simple avertissement')
            ->assertSuccessful();
    }

    public function test_limite_le_nombre_d_erreurs_affichees(): void
    {
        File::put($this->dir.'/laravel.log', implode("\n", [
            '[2026-12-18 09:00:00] production.ERROR: erreur A',
            '[2026-12-18 09:01:00] production.ERROR: erreur B',
            '[2026-12-18 09:02:00] production.ERROR: erreur C',
        ])."\n");

        $this->artisan('mm:errors', ['--count' => 1])
            ->expectsOutputToContain('erreur C')
            ->doesntExpectOutputToContain('erreur A')
            ->assertSuccessful();
    }
}
