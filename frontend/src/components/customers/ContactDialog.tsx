import { useState } from 'react'
import { addDays, format } from 'date-fns'
import { PhoneCall } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useAction } from '@/hooks/queries'
import { api } from '@/data'
import { formatPhone } from '@/lib/salesSettings'
import { CONTACT_RESULT_LABEL, type ContactResult } from '@/types'

const RESULTS: ContactResult[] = ['reached', 'no_answer', 'call_back', 'do_not_call']

/** Fenêtre « Noter l’appel » : résultat, date de rappel éventuelle et note. */
export function ContactDialog({
  customer,
  open,
  onOpenChange,
}: {
  customer: { id: string; name: string | null; phone: string }
  open: boolean
  onOpenChange: (v: boolean) => void
}) {
  const [result, setResult] = useState<ContactResult | ''>('')
  const [on, setOn] = useState('')
  const [note, setNote] = useState('')
  const tomorrow = format(addDays(new Date(), 1), 'yyyy-MM-dd')
  const reset = () => {
    setResult('')
    setOn('')
    setNote('')
  }
  const save = useAction(
    () => api.addCustomerContact(customer.id, { result: result as ContactResult, note: note.trim() || null, call_back_on: result === 'call_back' && on ? on : null }),
    {
      success: 'Appel enregistré',
      tables: ['customer_contacts', 'customers'],
      onSuccess: () => {
        reset()
        onOpenChange(false)
      },
    },
  )
  const dateError = result === 'call_back' && on && on < tomorrow ? 'Choisissez une date à partir de demain' : null
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) reset(); onOpenChange(v) }}>
      <DialogContent size="sm" title="Noter l’appel" description={`${customer.name || 'Client sans nom'} · ${formatPhone(customer.phone)}`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (result && !dateError) save.mutate(undefined)
          }}
        >
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium">Résultat de l’appel</legend>
            {RESULTS.map((r) => (
              <label key={r} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                <input type="radio" name="contact-result" className="size-4 accent-primary" checked={result === r} onChange={() => setResult(r)} />
                {CONTACT_RESULT_LABEL[r]}
              </label>
            ))}
          </fieldset>
          {result === 'call_back' && (
            <Field label="Rappeler le (facultatif)" error={dateError ?? undefined}>
              <Input type="date" min={tomorrow} value={on} onChange={(e) => setOn(e.target.value)} />
            </Field>
          )}
          {result === 'do_not_call' && (
            <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
              Son accord sera retiré : il ne sera plus proposé à l’appel et la caisse ne pourra plus le redonner.
            </p>
          )}
          <Field label="Note (facultatif)">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={255} rows={2} placeholder="Ex. passera samedi" />
          </Field>
          <DialogFooter>
            <Button type="submit" loading={save.isPending} disabled={!result || !!dateError}>
              <PhoneCall /> Enregistrer l’appel
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
