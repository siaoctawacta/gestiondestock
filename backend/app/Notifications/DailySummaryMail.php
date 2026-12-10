<?php

namespace App\Notifications;

use App\Support\Xlsx;
use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

/** Email du bilan de fin de journée (gabarit resources/views/mail/daily-summary.blade.php). */
class DailySummaryMail extends Notification
{
    /**
     * @param  array<string, mixed>  $summary
     * @param  string|null  $xlsxPath  fichier Excel du bilan, joint à l'email
     */
    public function __construct(private array $summary, private string $link, private ?string $xlsxPath = null) {}

    public function via(object $notifiable): array
    {
        return ['mail'];
    }

    public function toMail(object $notifiable): MailMessage
    {
        $s = $this->summary;

        $mail = (new MailMessage)
            ->subject("Bilan du {$s['label']} — MM Cosmétiques")
            ->view('mail.daily-summary', [
                's' => $s,
                'user' => $notifiable,
                'url' => rtrim((string) config('mm.frontend_url'), '/').$this->link,
            ]);
        if ($this->xlsxPath !== null && is_readable($this->xlsxPath)) {
            $mail->attach($this->xlsxPath, ['as' => basename($this->xlsxPath), 'mime' => Xlsx::MIME]);
        }

        return $mail;
    }
}
