<?php

namespace App\Support;

use Illuminate\Http\Client\PendingRequest;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Envoi de messages WhatsApp par l'API Cloud de Meta (modèles validés par Meta).
 * Tolérant aux pannes : ne lève jamais d'exception. Après une panne réseau ou une erreur 5xx,
 * les envois suivants de la même requête (ou commande) sont abandonnés : une vente n'attend pas Meta.
 * Instance unique par requête (singleton du conteneur).
 */
class WhatsApp
{
    private bool $tripped = false;

    public function enabled(): bool
    {
        return (string) config('mm.whatsapp.token') !== '' && (string) config('mm.whatsapp.phone_number_id') !== '';
    }

    public function tripped(): bool
    {
        return $this->tripped;
    }

    /** Numéro au format international en chiffres (ex. 22890123456), ou null s'il est inutilisable. */
    public static function normalize(?string $phone): ?string
    {
        $digits = preg_replace('/\D+/', '', (string) $phone) ?? '';
        if (str_starts_with($digits, '00')) {
            $digits = substr($digits, 2);
        }
        if (strlen($digits) === 8) {
            $digits = preg_replace('/\D+/', '', (string) config('mm.whatsapp.default_country', '228')).$digits;
        }

        return strlen($digits) >= 9 && strlen($digits) <= 15 ? $digits : null;
    }

    /** Variable de modèle : Meta refuse retours à la ligne, tabulations et longues suites d'espaces. */
    public static function clean(string $value): string
    {
        $v = trim(preg_replace('/\s+/u', ' ', $value) ?? '');

        return mb_substr($v, 0, 200);
    }

    /**
     * @param  array<int, string|int|float>  $params  variables {{1}}, {{2}}… du corps
     * @param  array<string, mixed>|null  $header  paramètre d'en-tête (ex. document)
     */
    public function sendTemplate(string $to, string $template, array $params, ?string $lang = null, ?array $header = null): bool
    {
        if (! $this->enabled() || $this->tripped) {
            return false;
        }
        $components = [];
        if ($header !== null) {
            $components[] = ['type' => 'header', 'parameters' => [$header]];
        }
        if ($params !== []) {
            $components[] = ['type' => 'body', 'parameters' => array_map(
                fn ($p) => ['type' => 'text', 'text' => self::clean((string) $p)], array_values($params))];
        }
        $payload = [
            'messaging_product' => 'whatsapp',
            'to' => $to,
            'type' => 'template',
            'template' => array_filter([
                'name' => $template,
                'language' => ['code' => $lang ?? (string) config('mm.whatsapp.lang', 'fr')],
                'components' => $components ?: null,
            ]),
        ];

        return $this->call(fn (PendingRequest $http) => $http->asJson()->post($this->url('messages'), $payload), "message {$template}") !== null;
    }

    /** Téléverse un fichier chez Meta (pièce jointe d'un modèle) ; renvoie l'identifiant du média, ou null. */
    public function uploadMedia(string $path, string $filename, string $mime): ?string
    {
        if (! $this->enabled() || $this->tripped || ! is_readable($path)) {
            return null;
        }
        $json = $this->call(fn (PendingRequest $http) => $http->timeout(20)
            ->attach('file', (string) file_get_contents($path), $filename, ['Content-Type' => $mime])
            ->post($this->url('media'), ['messaging_product' => 'whatsapp', 'type' => $mime]), "fichier {$filename}");

        return isset($json['id']) ? (string) $json['id'] : null;
    }

    /** Appel à Meta ; renvoie le JSON de la réponse, ou null en cas d'échec (journalisé sans le jeton). */
    protected function call(callable $send, string $what): ?array
    {
        try {
            $http = Http::withToken((string) config('mm.whatsapp.token'))->connectTimeout(3)->timeout(5);
            $response = $send($http);
            if ($response->successful()) {
                return (array) $response->json();
            }
            if ($response->serverError()) {
                $this->tripped = true;
            }
            $this->log("WhatsApp : échec de l'envoi ({$what}), HTTP {$response->status()} : ".(string) $response->json('error.message', ''));
        } catch (\Throwable $e) {
            $this->tripped = true;
            $this->log("WhatsApp : Meta injoignable ({$what}) : ".$e->getMessage());
        }

        return null;
    }

    protected function url(string $path): string
    {
        return sprintf('https://graph.facebook.com/%s/%s/%s', config('mm.whatsapp.version', 'v21.0'), config('mm.whatsapp.phone_number_id'), $path);
    }

    private function log(string $message): void
    {
        try {
            Log::warning(str_replace((string) config('mm.whatsapp.token'), '***', $message));
        } catch (\Throwable) {
            // Journal inaccessible : ne jamais faire échouer l'opération de l'utilisateur
        }
    }
}
