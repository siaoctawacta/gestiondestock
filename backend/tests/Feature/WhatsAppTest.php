<?php

namespace Tests\Feature;

use App\Support\WhatsApp;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Request as HttpRequest;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Tests\TestCase;

/** Notifications WhatsApp (API Cloud de Meta). */
class WhatsAppTest extends TestCase
{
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
}
