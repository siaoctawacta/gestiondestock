<?php

namespace Tests\Feature;

use App\Models\User;
use App\Notifications\DailySummaryMail;
use App\Services\DailySummaryExcel;
use App\Services\DailySummaryService;
use App\Support\WhatsApp;
use App\Support\Xlsx;
use Database\Seeders\DemoCatalogSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Request as HttpRequest;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Tests\TestCase;

/** Notifications WhatsApp (API Cloud de Meta). */
class WhatsAppTest extends TestCase
{
    use RefreshDatabase;

    private function configure(): void
    {
        config([
            'mm.whatsapp.token' => 'TOKEN-SECRET',
            'mm.whatsapp.phone_number_id' => 'PNID',
        ]);
    }

    private function wa(): WhatsApp
    {
        return app(WhatsApp::class);
    }

    public function test_normalizes_phone_numbers(): void
    {
        $this->assertSame('22890123456', WhatsApp::normalize('+228 90 12 34 56'));
        $this->assertSame('22890123456', WhatsApp::normalize('90123456'));
        $this->assertSame('22890123456', WhatsApp::normalize('0022890123456'));
        $this->assertNull(WhatsApp::normalize('123'));
        $this->assertNull(WhatsApp::normalize(null));
        $this->assertNull(WhatsApp::normalize('1234567890123456'));
    }

    public function test_cleans_template_variables(): void
    {
        $this->assertSame('a b c d', WhatsApp::clean("a\nb\t c   d"));
        $this->assertSame(200, mb_strlen(WhatsApp::clean(str_repeat('é', 300))));
    }

    public function test_disabled_without_token_sends_nothing(): void
    {
        Http::fake();
        $this->assertFalse($this->wa()->enabled());
        $this->assertFalse($this->wa()->sendTemplate('22890123456', 'mm_rupture_stock', ['x']));
        Http::assertNothingSent();
    }

    public function test_sends_template_payload(): void
    {
        $this->configure();
        Http::fake(['graph.facebook.com/*' => Http::response(['messages' => [['id' => 'wamid.1']]])]);

        $this->assertTrue($this->wa()->sendTemplate('22890123456', 'mm_rupture_stock', ["Crème\nX", 'Agbalépédo']));

        Http::assertSent(function (HttpRequest $r) {
            $body = $r->data();

            return $r->url() === 'https://graph.facebook.com/v21.0/PNID/messages'
                && $r->hasHeader('Authorization', 'Bearer TOKEN-SECRET')
                && $body['messaging_product'] === 'whatsapp'
                && $body['to'] === '22890123456'
                && $body['type'] === 'template'
                && $body['template']['name'] === 'mm_rupture_stock'
                && $body['template']['language']['code'] === 'fr'
                && $body['template']['components'][0]['type'] === 'body'
                && $body['template']['components'][0]['parameters'][0] === ['type' => 'text', 'text' => 'Crème X'];
        });
    }

    public function test_header_document_component_is_sent_first(): void
    {
        $this->configure();
        Http::fake(['graph.facebook.com/*' => Http::response(['messages' => [['id' => 'wamid.1']]])]);

        $this->wa()->sendTemplate('22890123456', 'mm_bilan_jour', ['a'], null, ['type' => 'document', 'document' => ['id' => 'MEDIA1', 'filename' => 'Bilan.xlsx']]);

        Http::assertSent(fn (HttpRequest $r) => $r->data()['template']['components'][0] === [
            'type' => 'header',
            'parameters' => [['type' => 'document', 'document' => ['id' => 'MEDIA1', 'filename' => 'Bilan.xlsx']]],
        ]);
    }

    public function test_failure_trips_breaker_and_hides_token(): void
    {
        $this->configure();
        Log::spy();
        Http::fake(['graph.facebook.com/*' => Http::response(['error' => ['message' => 'boom']], 500)]);

        $this->assertFalse($this->wa()->sendTemplate('22890123456', 'mm_rupture_stock', ['x']));
        $this->assertTrue($this->wa()->tripped());
        $this->assertFalse($this->wa()->sendTemplate('22890123456', 'mm_rupture_stock', ['y']));

        Http::assertSentCount(1);
        Log::shouldHaveReceived('warning')->withArgs(fn ($msg) => ! str_contains((string) $msg, 'TOKEN-SECRET'));
        Log::shouldNotHaveReceived('warning', [\Mockery::on(fn ($m) => str_contains((string) $m, 'TOKEN-SECRET'))]);
    }

    public function test_connection_error_trips_breaker(): void
    {
        $this->configure();
        Http::fake(fn () => throw new ConnectionException('timeout'));

        $this->assertFalse($this->wa()->sendTemplate('22890123456', 'mm_rupture_stock', ['x']));
        $this->assertTrue($this->wa()->tripped());
    }

    public function test_client_error_does_not_trip_breaker(): void
    {
        $this->configure();
        Http::fake(['graph.facebook.com/*' => Http::response(['error' => ['message' => 'bad number']], 400)]);

        $this->assertFalse($this->wa()->sendTemplate('22890123456', 'mm_rupture_stock', ['x']));
        $this->assertFalse($this->wa()->tripped());
        $this->wa()->sendTemplate('22890123456', 'mm_rupture_stock', ['y']);
        Http::assertSentCount(2);
    }

    /** @return array<string, string> contenu XML du classeur, par chemin interne */
    private function unzip(string $path): array
    {
        $zip = new \ZipArchive;
        $this->assertTrue($zip->open($path) === true, 'Fichier XLSX illisible');
        $files = [];
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $files[$zip->getNameIndex($i)] = (string) $zip->getFromIndex($i);
        }
        $zip->close();

        return $files;
    }

    public function test_xlsx_writer_produces_a_valid_workbook(): void
    {
        $path = tempnam(sys_get_temp_dir(), 'x').'.xlsx';
        Xlsx::write($path, [
            'Première' => [['Nom', 'Montant'], ['A & B <C>', 1234.5], ['Vide', null]],
            'Seconde' => [['X']],
        ]);
        $f = $this->unzip($path);
        @unlink($path);

        foreach (['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml'] as $part) {
            $this->assertArrayHasKey($part, $f);
            $this->assertNotFalse(simplexml_load_string($f[$part]), "XML invalide : {$part}");
        }
        $this->assertMatchesRegularExpression('/name="Première".*name="Seconde"/s', $f['xl/workbook.xml']);
        $this->assertStringContainsString('t="inlineStr"><is><t xml:space="preserve">A &amp; B &lt;C&gt;</t>', $f['xl/worksheets/sheet1.xml']);
        $this->assertStringContainsString('<v>1234.5</v>', $f['xl/worksheets/sheet1.xml']);
    }

    public function test_daily_summary_excel_has_five_sheets(): void
    {
        $this->seed(DemoCatalogSeeder::class);
        $summary = app(DailySummaryService::class)->build(now());
        $path = DailySummaryExcel::make($summary);

        $this->assertSame('Bilan-'.now()->toDateString().'.xlsx', basename($path));
        $f = $this->unzip($path);
        @unlink($path);
        preg_match_all('/<sheet name="([^"]+)"/', $f['xl/workbook.xml'], $m);
        $this->assertSame(['Résumé', 'Par boutique', 'Meilleures ventes', 'À réapprovisionner', 'Ruptures et stocks faibles'], $m[1]);
        $this->assertStringContainsString('Chiffre d&apos;affaires TTC', str_replace("'", '&apos;', $f['xl/worksheets/sheet1.xml']));
    }

    public function test_upload_media_returns_id(): void
    {
        $this->configure();
        Http::fake(['graph.facebook.com/*' => Http::response(['id' => 'MEDIA1'])]);
        $path = tempnam(sys_get_temp_dir(), 'x');
        file_put_contents($path, 'contenu');

        $this->assertSame('MEDIA1', $this->wa()->uploadMedia($path, 'Bilan-2026-12-10.xlsx', Xlsx::MIME));
        @unlink($path);

        Http::assertSent(fn (HttpRequest $r) => $r->url() === 'https://graph.facebook.com/v21.0/PNID/media'
            && $r->isMultipart()
            && collect($r->data())->contains(fn ($part) => $part['name'] === 'messaging_product' && $part['contents'] === 'whatsapp'));
    }

    public function test_daily_summary_mail_has_attachment(): void
    {
        $this->seed(DemoCatalogSeeder::class);
        $summary = app(DailySummaryService::class)->build(now());
        $path = DailySummaryExcel::make($summary);

        $mail = (new DailySummaryMail($summary, '/daily-summary', $path))->toMail(new User(['first_name' => 'A']));
        $this->assertCount(1, $mail->rawAttachments === [] ? $mail->attachments : $mail->rawAttachments);
        $att = ($mail->attachments[0] ?? $mail->rawAttachments[0]);
        $this->assertSame(basename($path), $att['options']['as'] ?? $att['name']);
        @unlink($path);
    }
}
