<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;

/**
 * Affiche les dernières erreurs du journal Laravel le plus récent.
 *   php artisan mm:errors            (3 dernières erreurs)
 *   php artisan mm:errors --count=10
 * Utile sur LWS, dont le terminal n'a ni tail ni head.
 */
class ShowErrors extends Command
{
    protected $signature = 'mm:errors {--count=3}';

    protected $description = 'Affiche les dernières erreurs enregistrées dans storage/logs';

    public function handle(): int
    {
        $files = glob(storage_path('logs/*.log')) ?: [];
        if ($files === []) {
            $this->info('Aucune erreur enregistrée (aucun journal dans storage/logs).');

            return self::SUCCESS;
        }

        usort($files, fn ($a, $b) => filemtime($b) <=> filemtime($a));
        $latest = $files[0];

        $errors = [];
        $handle = fopen($latest, 'r');
        while ($handle && ($line = fgets($handle)) !== false) {
            if (str_contains($line, '.ERROR:') || str_contains($line, '.CRITICAL:') || str_contains($line, '.EMERGENCY:')) {
                $errors[] = rtrim($line);
            }
        }
        $handle && fclose($handle);

        $this->line('Journal : '.basename($latest));
        if ($errors === []) {
            $this->info('Aucune erreur enregistrée dans ce journal.');

            return self::SUCCESS;
        }

        $count = max(1, (int) $this->option('count'));
        foreach (array_slice($errors, -$count) as $error) {
            $this->line('');
            $this->line(mb_strlen($error) > 700 ? mb_substr($error, 0, 700).' […]' : $error);
        }

        return self::SUCCESS;
    }
}
