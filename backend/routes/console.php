<?php

use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

// Bilan de fin de journée, chaque soir à l'heure MM_DAILY_SUMMARY_TIME (21:00 par défaut).
// Nécessite une tâche planifiée « php artisan schedule:run » chaque minute, ou bien
// « php artisan mm:daily-summary » directement à l'heure voulue (voir le Guide technique).
Schedule::command('mm:daily-summary')->dailyAt((string) config('mm.daily_summary.time', '21:00'))->withoutOverlapping();
