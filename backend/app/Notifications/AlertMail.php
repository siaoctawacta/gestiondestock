<?php

namespace App\Notifications;

use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

/** Email d'alerte (rupture, stock faible, arrivage) : reprend la notification affichée dans l'application. */
class AlertMail extends Notification
{
    public function __construct(
        private string $title,
        private string $message,
        private string $severity,
        private ?string $link,
    ) {}

    public function via(object $notifiable): array
    {
        return ['mail'];
    }

    public function toMail(object $notifiable): MailMessage
    {
        $mail = (new MailMessage)
            ->subject("{$this->title} — MM Cosmétiques Stock Pro")
            ->greeting("Bonjour {$notifiable->first_name},")
            ->line($this->message);
        if ($this->severity === 'critical') {
            $mail->error();
        }
        if ($this->link) {
            $mail->action('Ouvrir dans Stock Pro', rtrim((string) config('mm.frontend_url'), '/').$this->link);
        }

        return $mail
            ->line('Vous recevez cet email en raison de votre rôle dans MM Cosmétiques Stock Pro.')
            ->salutation('MM Cosmétiques');
    }
}
