import { Copy, MessageCircle, MessageSquareText } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useSalesSettings } from '@/hooks/queries'
import { relanceLinks, relanceMessage, type RelanceData } from '@/lib/relanceMessage'
import { DEFAULT_SALES_SETTINGS } from '@/lib/salesSettings'

/**
 * WhatsApp et SMS préremplis avec le message de relance, et copie du texte.
 * N'afficher que pour un client qui a accepté d'être recontacté : rien n'est envoyé sans le geste du vendeur.
 */
export function RelanceButtons({ phone, data, compact = false }: { phone: string; data: RelanceData; compact?: boolean }) {
  const settings = useSalesSettings().data ?? DEFAULT_SALES_SETTINGS
  const text = relanceMessage(settings.relance.message, data)
  const links = relanceLinks(phone, text)
  const stop = (e: React.MouseEvent) => e.stopPropagation()
  const copy = async (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      await navigator.clipboard.writeText(text)
      toast.success('Message copié')
    } catch {
      toast.error('Copie impossible : sélectionnez le texte du message')
    }
  }
  return (
    <>
      <Button asChild variant="outline" size="sm" title={text}>
        <a href={links.whatsapp} target="_blank" rel="noreferrer" onClick={stop}>
          <MessageCircle /> {compact ? <span className="sr-only">WhatsApp</span> : 'WhatsApp'}
        </a>
      </Button>
      <Button asChild variant="outline" size="sm" title={text}>
        <a href={links.sms} onClick={stop}>
          <MessageSquareText /> {compact ? <span className="sr-only">SMS</span> : 'SMS'}
        </a>
      </Button>
      <Button variant="ghost" size="sm" onClick={(e) => void copy(e)} title="Copier le message de relance">
        <Copy /> {compact ? <span className="sr-only">Copier le message</span> : 'Copier le message'}
      </Button>
    </>
  )
}
