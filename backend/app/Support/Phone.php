<?php

namespace App\Support;

/** Numéros de téléphone : forme normalisée (chiffres, indicatif compris) et affichage masqué. */
final class Phone
{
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

    /** Numéro masqué pour un ticket ou un caissier : 22890112233 → « 90 •• •• 33 ». */
    public static function mask(?string $phone): ?string
    {
        if ($phone === null || ! ctype_digit($phone)) {
            return $phone === null ? null : '•• •• •• ••';
        }
        $local = substr($phone, -8);

        return substr($local, 0, 2).' •• •• '.substr($local, -2);
    }
}
