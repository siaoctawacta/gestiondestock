<?php

namespace App\Providers;

use App\Support\WhatsApp;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        // Une instance par requête/commande : le disjoncteur WhatsApp ne survit pas d'une requête à l'autre
        $this->app->scoped(WhatsApp::class);
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        //
    }
}
