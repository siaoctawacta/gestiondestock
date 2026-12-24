<?php

namespace App\Services;

use App\Support\Xlsx;

/** Fichier Excel du bilan de fin de journée (mêmes onglets que l'export de la page Bilan du jour). */
final class DailySummaryExcel
{
    /**
     * Crée le fichier dans un dossier temporaire et renvoie son chemin (nom : Bilan-AAAA-MM-JJ.xlsx).
     * À supprimer après l'envoi avec cleanup().
     *
     * @param  array<string, mixed>  $s  bilan de DailySummaryService::build()
     */
    public static function make(array $s): string
    {
        $dir = sys_get_temp_dir().DIRECTORY_SEPARATOR.'mm-bilan-'.bin2hex(random_bytes(6));
        if (! is_dir($dir) && ! mkdir($dir, 0700, true) && ! is_dir($dir)) {
            throw new \RuntimeException('Dossier temporaire indisponible');
        }
        $path = $dir.DIRECTORY_SEPARATOR."Bilan-{$s['date']}.xlsx";
        $t = $s['total'];
        $pct = fn (float $v) => ($v > 0 ? '+' : '').number_format($v, 1, ',', ' ').' %';

        Xlsx::write($path, [
            'Résumé' => [
                ['Indicateur', 'Valeur'],
                ['Journée', $s['label']],
                ['Périmètre', $s['scope']],
                ["Chiffre d'affaires TTC (FCFA)", (int) $t['revenue']],
                ['Ventes', (int) $t['count']],
                ['Articles vendus', (int) $t['units']],
                ['Panier moyen (FCFA)', (int) $t['basket']],
                ['Marge HT (FCFA)', (int) $t['margin']],
                ['Taux de marge', $t['margin_rate'].' %'],
                ['Remises (FCFA)', (int) $t['discounts']],
                ['Retours (FCFA)', (int) $t['returns_amount']],
                ['Pertes non revendables (FCFA)', (int) $t['losses']],
                ['CA net des retours (FCFA)', (int) $t['net_revenue']],
                ['Marge nette des retours HT (FCFA)', (int) $t['net_margin']],
                ['Espèces (FCFA)', (int) ($t['payments']['cash'] ?? 0)],
                ['Espèces nettes des retours (FCFA)', (int) ($t['payments']['cash_net'] ?? 0)],
                ['Mobile Money (FCFA)', (int) ($t['payments']['mobile_money'] ?? 0)],
                ['Carte (FCFA)', (int) ($t['payments']['card'] ?? 0)],
                ['Évolution vs veille', $s['previous_day']['revenue'] > 0 ? $pct((float) $s['delta_previous_day']) : '—'],
                ['Évolution vs même jour semaine dernière', $s['last_week']['revenue'] > 0 ? $pct((float) $s['delta_last_week']) : '—'],
                ['Valeur du stock au prix d\'achat (FCFA)', (int) $s['stock']['value']],
                ['Ruptures', (int) $s['stock']['out_count']],
                ['Stocks faibles', (int) $s['stock']['low_count']],
                ...(($s['corrections']['count'] ?? 0) > 0 ? [['Corrections de stock',
                    "{$s['corrections']['count']} (+{$s['corrections']['plus']} / −{$s['corrections']['minus']} unités)"]] : []),
                ...(! empty($s['warehouse']) ? [
                    ['Magasin central : valeur du stock (FCFA)', (int) $s['warehouse']['value']],
                    ['Magasin central : livraisons du jour (unités)', (int) $s['warehouse']['arrivals_units']],
                    ['Magasin central : ruptures', (int) $s['warehouse']['out_count']],
                    ['Magasin central : stocks faibles', (int) $s['warehouse']['low_count']],
                ] : []),
                ...(! empty($s['distributors']) ? [
                    ['Distributeurs : versements du jour (FCFA)', (int) $s['distributors']['paid']],
                    ['Distributeurs : dont espèces (FCFA)', (int) $s['distributors']['by_method']['cash']],
                    ['Distributeurs : dont mobile money (FCFA)', (int) $s['distributors']['by_method']['mobile_money']],
                    ['Distributeurs : ventes déclarées du jour (FCFA)', (int) $s['distributors']['declared_due']],
                    ['Distributeurs : reste dû (FCFA)', (int) $s['distributors']['total_balance']],
                    ['Distributeurs : marchandise en main (FCFA)', (int) $s['distributors']['held_value']],
                ] : []),
            ],
            'Par boutique' => [
                ['Boutique', 'CA TTC', 'Ventes', 'Articles', 'Marge HT', 'Ruptures', 'Stocks faibles'],
                ...array_map(fn ($r) => [$r['name'], (int) $r['revenue'], (int) $r['count'], (int) $r['units'], (int) $r['margin'], (int) $r['out'], (int) $r['low']], $s['stores']),
            ],
            'Meilleures ventes' => [
                ['Produit', 'Quantité', 'CA TTC'],
                ...array_map(fn ($r) => [$r['name'], (int) $r['quantity'], (int) round((float) $r['revenue'])], $s['top_products']),
            ],
            'À réapprovisionner' => [
                ['Produit', 'Boutique', 'Stock', 'Ventes / jour', 'Couverture (j)', 'À commander'],
                ...array_map(fn ($r) => [$r['name'], $r['store'], (int) $r['quantity'], (float) $r['per_day'], (float) $r['cover_days'], (int) $r['suggested']], $s['reorder']),
            ],
            'Ruptures et stocks faibles' => [
                ['Produit', 'Boutique', 'Stock', 'Seuil', 'État'],
                ...array_map(fn ($r) => [$r['name'], $r['store'], (int) $r['quantity'], (int) $r['min'], 'Rupture'], $s['stock']['out']),
                ...array_map(fn ($r) => [$r['name'], $r['store'], (int) $r['quantity'], (int) $r['min'], 'Stock faible'], $s['stock']['low']),
            ],
        ]);

        return $path;
    }

    /** Supprime le fichier et son dossier temporaire. */
    public static function cleanup(?string $path): void
    {
        if ($path === null) {
            return;
        }
        @unlink($path);
        @rmdir(dirname($path));
    }
}
