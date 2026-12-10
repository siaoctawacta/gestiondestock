<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\BusinessException;
use App\Support\Permissions;
use App\Support\WhatsApp;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/** WhatsApp : état de la configuration et message de test (droit Utilisateurs : créer, modifier, supprimer). */
class WhatsAppController extends Controller
{
    public function status(Request $request, WhatsApp $wa): JsonResponse
    {
        Permissions::require($request->user(), 'users.manage');

        return response()->json(['enabled' => $wa->enabled()]);
    }

    /** Envoie le modèle de test au téléphone de la personne connectée. */
    public function test(Request $request, WhatsApp $wa): JsonResponse
    {
        $me = $request->user();
        Permissions::require($me, 'users.manage');
        if (! $wa->enabled()) {
            throw new BusinessException("WhatsApp n'est pas configuré sur le serveur.");
        }
        $to = WhatsApp::normalize($me->phone);
        if ($to === null) {
            throw new BusinessException("Votre fiche n'a pas de numéro de téléphone valide.");
        }
        $ok = $wa->sendTemplate($to, (string) config('mm.whatsapp.templates.test'), [], (string) config('mm.whatsapp.templates.test_lang'));
        if (! $ok) {
            return response()->json(['message' => 'Meta a refusé l’envoi. Détail dans le journal du serveur (storage/logs).'], 502);
        }

        return response()->json(['sent_to' => "+{$to}"]);
    }
}
