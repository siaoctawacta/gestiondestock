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
    public function __construct(private array $summary, private string $link, ?string $xlsxPath = null)
    {
        // Contenu lu tout de suite : le fichier temporaire peut être supprimé avant la mise en forme de l'email
        if ($xlsxPath !== null && is_readable($xlsxPath)) {
            $this->xlsxName = basename($xlsxPath);
            $this->xlsxData = (string) file_get_contents($xlsxPath);
        }
    }

    private ?string $xlsxName = null;

    private ?string $xlsxData = null;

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
        if ($this->xlsxData !== null) {
            $mail->attachData($this->xlsxData, (string) $this->xlsxName, ['mime' => Xlsx::MIME]);
        }

        return $mail;
    }
}
