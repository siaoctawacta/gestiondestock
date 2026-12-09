<?php

namespace App\Notifications;

use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

/** Email du bilan de fin de journée (gabarit resources/views/mail/daily-summary.blade.php). */
class DailySummaryMail extends Notification
{
    /** @param array<string, mixed> $summary */
    public function __construct(private array $summary, private string $link) {}

    public function via(object $notifiable): array
    {
        return ['mail'];
    }

    public function toMail(object $notifiable): MailMessage
    {
        $s = $this->summary;

        return (new MailMessage)
            ->subject("Bilan du {$s['label']} — MM Cosmétiques")
            ->view('mail.daily-summary', [
                's' => $s,
                'user' => $notifiable,
                'url' => rtrim((string) config('mm.frontend_url'), '/').$this->link,
            ]);
    }
}
