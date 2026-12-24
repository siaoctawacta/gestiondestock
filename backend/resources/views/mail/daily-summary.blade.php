@php
    use App\Services\DailySummaryService as D;
    $t = $s['total'];
    $money = fn ($v) => D::money($v);
    $deltaColor = fn ($v) => $v >= 0 ? '#2c6b36' : '#b42318';
    $statusLabel = ['draft' => 'Brouillon', 'submitted' => 'Envoyée', 'validated' => 'Validée', 'rejected' => 'Rejetée'];
    $th = 'text-align:left;padding:6px 8px;font-size:12px;color:#5d6b5c;border-bottom:1px solid #dfe6d8;font-weight:600;';
    $td = 'padding:6px 8px;font-size:13px;border-bottom:1px solid #eef2ea;color:#1f2a1f;';
    $num = 'text-align:right;white-space:nowrap;';
    $h2 = 'font-size:15px;color:#184620;margin:24px 0 8px;';
@endphp
<!doctype html>
<html lang="fr">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Bilan du {{ $s['label'] }}</title></head>
<body style="margin:0;padding:0;background:#f3f6ef;font-family:Arial,Helvetica,sans-serif;color:#1f2a1f;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f6ef;padding:16px 0;">
<tr><td align="center">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;">
  <tr><td style="background:#184620;padding:20px 24px;color:#ffffff;">
    <div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#b2cd8a;">Bilan de fin de journée</div>
    <div style="font-size:22px;font-weight:bold;margin-top:4px;">{{ $s['label'] }}</div>
    <div style="font-size:13px;color:#dfe9d3;margin-top:4px;">{{ $s['scope'] }}</div>
  </td></tr>
  <tr><td style="padding:20px 24px;">
    <p style="margin:0 0 16px;font-size:14px;">Bonjour {{ $user->first_name }}, voici l'activité de la journée.</p>

    {{-- Chiffres clés --}}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr>
        @foreach ([
            ['Chiffre d\'affaires TTC', $money($t['revenue'])],
            ['Ventes', $t['count'].' tickets'],
            ['Articles vendus', $t['units']],
            ['Marge brute HT', $money($t['margin']).' ('.number_format($t['margin_rate'], 1, ',', ' ').' %)'],
        ] as [$label, $value])
        <td width="25%" style="padding:4px;vertical-align:top;">
          <div style="background:#f1f6ea;border-radius:8px;padding:10px;">
            <div style="font-size:11px;color:#5d6b5c;">{{ $label }}</div>
            <div style="font-size:15px;font-weight:bold;color:#184620;margin-top:4px;">{{ $value }}</div>
          </div>
        </td>
        @endforeach
      </tr>
    </table>
    <p style="font-size:13px;margin:10px 4px 0;">
      Panier moyen : <b>{{ $money($t['basket']) }}</b> · Remises : <b>{{ $money($t['discounts']) }}</b><br>
      @if ($t['returns_count'] > 0)
      Retours : <b>{{ $t['returns_count'] }}</b> ({{ $money($t['returns_amount']) }} rendus en espèces) · CA net des retours : <b>{{ $money($t['net_revenue']) }}</b> · Marge nette des retours HT : <b>{{ $money($t['net_margin']) }}</b><br>
      @if ($t['losses'] > 0)Pertes (non revendable) : <b>{{ $money($t['losses']) }}</b><br>@endif
      @endif
      Par rapport à la veille ({{ $money($s['previous_day']['revenue']) }}) :
      <b style="color:{{ $deltaColor($s['delta_previous_day']) }}">{{ D::signedPct($s['delta_previous_day']) }}</b>
      · même jour la semaine dernière ({{ $money($s['last_week']['revenue']) }}) :
      <b style="color:{{ $deltaColor($s['delta_last_week']) }}">{{ D::signedPct($s['delta_last_week']) }}</b>
    </p>
    <p style="font-size:13px;margin:6px 4px 0;">
      Encaissements : espèces <b>{{ $money($t['payments']['cash']) }}</b>
      · Mobile Money <b>{{ $money($t['payments']['mobile_money']) }}</b>
      · carte <b>{{ $money($t['payments']['card']) }}</b>
    </p>

    {{-- Par boutique --}}
    @if (count($s['stores']) > 1)
    <h2 style="{{ $h2 }}">Par boutique</h2>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr><th style="{{ $th }}">Boutique</th><th style="{{ $th }}{{ $num }}">CA TTC</th><th style="{{ $th }}{{ $num }}">Ventes</th><th style="{{ $th }}{{ $num }}">Articles</th><th style="{{ $th }}{{ $num }}">Ruptures</th><th style="{{ $th }}">Déclaration</th></tr>
      @foreach ($s['stores'] as $st)
      <tr>
        <td style="{{ $td }}">{{ $st['name'] }}</td>
        <td style="{{ $td }}{{ $num }}">{{ $money($st['revenue']) }}</td>
        <td style="{{ $td }}{{ $num }}">{{ $st['count'] }}</td>
        <td style="{{ $td }}{{ $num }}">{{ $st['units'] }}</td>
        <td style="{{ $td }}{{ $num }}">{{ $st['out'] }}</td>
        <td style="{{ $td }}">
          @if ($st['report'])
            {{ $statusLabel[$st['report']['status']] ?? $st['report']['status'] }}
            @if ($st['report']['status'] !== 'draft') ({{ number_format($st['report']['variance_pct'], 1, ',', ' ') }} %) @endif
          @else
            <span style="color:#b54708;">Non saisie</span>
          @endif
        </td>
      </tr>
      @endforeach
    </table>
    @elseif (count($s['stores']) === 1)
      @php $st = $s['stores'][0]; @endphp
      <p style="font-size:13px;margin:6px 4px 0;">Déclaration de caisse :
        @if ($st['report']) <b>{{ $statusLabel[$st['report']['status']] ?? $st['report']['status'] }}</b>
          @if ($st['report']['status'] !== 'draft') (écart {{ number_format($st['report']['variance_pct'], 1, ',', ' ') }} %) @endif
        @else <b style="color:#b54708;">non saisie</b> @endif
      </p>
    @endif

    {{-- Meilleures ventes --}}
    <h2 style="{{ $h2 }}">Meilleures ventes du jour</h2>
    @if ($s['top_products'])
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr><th style="{{ $th }}">Produit</th><th style="{{ $th }}{{ $num }}">Quantité</th><th style="{{ $th }}{{ $num }}">CA TTC</th></tr>
      @foreach ($s['top_products'] as $p)
      <tr><td style="{{ $td }}">{{ $p['name'] }}</td><td style="{{ $td }}{{ $num }}">{{ $p['quantity'] }}</td><td style="{{ $td }}{{ $num }}">{{ $money($p['revenue']) }}</td></tr>
      @endforeach
    </table>
    @else
      <p style="font-size:13px;color:#5d6b5c;">Aucune vente enregistrée.</p>
    @endif
    @if ($s['top_cashiers'])
    <p style="font-size:13px;margin:8px 4px 0;">Vendeurs :
      @foreach ($s['top_cashiers'] as $c){{ $loop->first ? '' : ' · ' }}<b>{{ $c['name'] }}</b> {{ $money($c['revenue']) }} ({{ $c['count'] }})@endforeach
    </p>
    @endif

    {{-- Stock --}}
    <h2 style="{{ $h2 }}">Stock</h2>
    <p style="font-size:13px;margin:0 4px 8px;">
      Valeur du stock (prix d'achat HT) : <b>{{ $money($s['stock']['value']) }}</b><br>
      Arrivages du jour : <b>{{ $s['arrivals']['units'] }}</b> unité(s) en {{ $s['arrivals']['lines'] }} réception(s)
      · transferts reçus : <b>{{ $s['transfers']['received'] }}</b> · en transit : <b>{{ $s['transfers']['in_transit'] }}</b>
      @if ($s['adjustments'] > 0) · sorties par ajustement (casse, perte…) : <b>{{ $s['adjustments'] }}</b> @endif
      @if (($s['corrections']['count'] ?? 0) > 0)
        <br>Corrections de stock : <b>{{ $s['corrections']['count'] }}</b> (+{{ $s['corrections']['plus'] }} / −{{ $s['corrections']['minus'] }} unités)
      @endif
      @if (! empty($s['warehouse']))
        <br><b>Magasin central</b> : stock de <b>{{ $money($s['warehouse']['value']) }}</b> (prix d'achat HT)
        · livraisons du jour : <b>{{ $s['warehouse']['arrivals_units'] }}</b> unité(s) en {{ $s['warehouse']['arrivals_lines'] }} réception(s)
        · ruptures : <b>{{ $s['warehouse']['out_count'] }}</b> · stocks faibles : <b>{{ $s['warehouse']['low_count'] }}</b>
      @endif
      @if (! empty($s['distributors']))
        <br><b>Distributeurs</b> : versé aujourd'hui <b>{{ $money($s['distributors']['paid']) }}</b> ({{ $s['distributors']['paid_count'] }} versement(s) ; espèces {{ $money($s['distributors']['by_method']['cash']) }}, mobile money {{ $money($s['distributors']['by_method']['mobile_money']) }})
        · ventes déclarées : <b>{{ $money($s['distributors']['declared_due']) }}</b>
        · reste dû : <b>{{ $money($s['distributors']['total_balance']) }}</b>
        · marchandise en main : <b>{{ $money($s['distributors']['held_value']) }}</b>
      @endif
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px;">
      <tr>
        <td width="50%" style="padding:4px;vertical-align:top;">
          <div style="border:1px solid #f4c7c3;background:#fef3f2;border-radius:8px;padding:10px;">
            <div style="font-size:13px;font-weight:bold;color:#b42318;">Ruptures : {{ $s['stock']['out_count'] }}</div>
            @foreach ($s['stock']['out'] as $r)
              <div style="font-size:12px;margin-top:4px;">{{ $r['name'] }} <span style="color:#5d6b5c;">— {{ $r['store'] }}</span></div>
            @endforeach
            @if ($s['stock']['out_count'] > count($s['stock']['out']))<div style="font-size:12px;color:#5d6b5c;margin-top:4px;">… et {{ $s['stock']['out_count'] - count($s['stock']['out']) }} autre(s)</div>@endif
          </div>
        </td>
        <td width="50%" style="padding:4px;vertical-align:top;">
          <div style="border:1px solid #fedf89;background:#fffaeb;border-radius:8px;padding:10px;">
            <div style="font-size:13px;font-weight:bold;color:#b54708;">Stocks faibles : {{ $s['stock']['low_count'] }}</div>
            @foreach ($s['stock']['low'] as $r)
              <div style="font-size:12px;margin-top:4px;">{{ $r['name'] }} : {{ $r['quantity'] }} / {{ $r['min'] }} <span style="color:#5d6b5c;">— {{ $r['store'] }}</span></div>
            @endforeach
            @if ($s['stock']['low_count'] > count($s['stock']['low']))<div style="font-size:12px;color:#5d6b5c;margin-top:4px;">… et {{ $s['stock']['low_count'] - count($s['stock']['low']) }} autre(s)</div>@endif
          </div>
        </td>
      </tr>
    </table>

    {{-- Réapprovisionnement --}}
    <h2 style="{{ $h2 }}">À réapprovisionner en priorité</h2>
    @if ($s['reorder'])
    <p style="font-size:12px;color:#5d6b5c;margin:0 4px 6px;">Produits dont le stock couvre moins de {{ D::REORDER_DAYS }} jours de ventes, au rythme des {{ D::PACE_DAYS }} derniers jours. Quantité conseillée : de quoi tenir 14 jours.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr><th style="{{ $th }}">Produit</th><th style="{{ $th }}">Boutique</th><th style="{{ $th }}{{ $num }}">Stock</th><th style="{{ $th }}{{ $num }}">Ventes / jour</th><th style="{{ $th }}{{ $num }}">Couverture</th><th style="{{ $th }}{{ $num }}">À commander</th></tr>
      @foreach ($s['reorder'] as $r)
      <tr>
        <td style="{{ $td }}">{{ $r['name'] }}</td><td style="{{ $td }}">{{ $r['store'] }}</td>
        <td style="{{ $td }}{{ $num }}">{{ $r['quantity'] }}</td>
        <td style="{{ $td }}{{ $num }}">{{ number_format($r['per_day'], 1, ',', ' ') }}</td>
        <td style="{{ $td }}{{ $num }}">{{ number_format($r['cover_days'], 1, ',', ' ') }} j</td>
        <td style="{{ $td }}{{ $num }}"><b>{{ $r['suggested'] }}</b></td>
      </tr>
      @endforeach
    </table>
    @else
      <p style="font-size:13px;color:#5d6b5c;">Aucun produit sous {{ D::REORDER_DAYS }} jours de couverture.</p>
    @endif

    <p style="text-align:center;margin:28px 0 8px;">
      <a href="{{ $url }}" style="background:#2c6b36;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-size:14px;font-weight:bold;display:inline-block;">Voir le bilan détaillé</a>
    </p>
  </td></tr>
  <tr><td style="background:#f1f6ea;padding:12px 24px;font-size:11px;color:#5d6b5c;">
    MM Cosmétiques Stock Pro — email envoyé automatiquement chaque soir à la direction. Montants en francs CFA (XOF).
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>
