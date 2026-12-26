import { RETURN_REASON_LABEL, type Profile, type Sale, type SaleReturn, type SalesSettings, type Store } from '@/types'
import { formatMoney, formatDateTime } from './utils'
import { PAYMENT_LABELS } from '@/components/common/badges'
import { maskPhone, providerLabel } from '@/lib/salesSettings'
import { loadImage } from './brand'
import { saleLineQty } from '@/data/logic'

/** Ticket de caisse au format thermique 80 mm (PDF). */
export async function generateReceiptPdf(sale: Sale, store: Store | undefined, cashier: Profile | undefined, open = true, settings?: SalesSettings) {
  const { jsPDF } = await import('jspdf')
  const width = 80
  const lineH = 4.2
  const height = 128 + sale.items.length * 9 + sale.payments.length * 12 + (sale.customer ? 22 : 0) + ((sale.points_discount ?? 0) > 0 ? 5 : 0)
  const doc = new jsPDF({ unit: 'mm', format: [width, height] })
  const m = 5
  let y = 8

  const center = (text: string, size = 8, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size)
    doc.text(text, width / 2, y, { align: 'center' })
    y += lineH * (size / 8)
  }
  const row = (left: string, right: string, size = 8, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size)
    doc.text(left, m, y)
    doc.text(right, width - m, y, { align: 'right' })
    y += lineH * (size / 8)
  }
  const sep = () => {
    doc.setLineDashPattern([0.6, 0.6], 0).setDrawColor(150).line(m, y - 1.5, width - m, y - 1.5)
    y += 2
  }
  const money = (v: number) => formatMoney(v)

  // Logo MM Cosmétiques
  try {
    const logo = await loadImage('/logo.png')
    const w = 46
    const h = w / logo.ratio
    doc.addImage(logo.data, 'PNG', (width - w) / 2, y - 4, w, h)
    y += h + 2
  } catch {
    center('MM COSMÉTIQUES', 11, true)
  }
  center(store?.name ?? '', 8, true)
  if (store?.address) center(store.address, 7)
  if (store?.phone) center(`Tél. ${store.phone}`, 7)
  y += 2
  sep()
  row('Ticket', sale.reference, 7.5, true)
  row('Date', formatDateTime(sale.created_at), 7.5)
  row('Vendu par', cashier ? `${cashier.first_name} ${cashier.last_name[0]}.` : '—', 7.5)
  if (sale.customer) {
    row('Client', sale.customer.name || '—', 7.5)
    row('Téléphone', maskPhone(sale.customer.phone), 7.5)
  }
  sep()

  sale.items.forEach((i) => {
    doc.setFont('helvetica', 'normal').setFontSize(7.5)
    const name = doc.splitTextToSize(i.product_name, width - 2 * m)[0]
    doc.text(name, m, y)
    y += lineH
    row(`  ${saleLineQty(i, money)}`, money(i.line_total), 7.5)
  })
  sep()
  row('Sous-total', money(sale.subtotal))
  if (sale.discount_amount > 0) row('Remise', `- ${money(sale.discount_amount)}`)
  if ((sale.points_discount ?? 0) > 0) row(`Points utilisés (${sale.points_used})`, `- ${money(sale.points_discount ?? 0)}`)
  row('Dont TVA (18 %)', money(sale.tax_amount), 7)
  row('Total HT', money(sale.total - sale.tax_amount), 7)
  y += 1
  row('TOTAL TTC', money(sale.total), 11, true)
  y += 1
  sep()
  sale.payments.forEach((p) => {
    row(`${PAYMENT_LABELS[p.method]}${p.provider ? ` · ${providerLabel(p.provider, settings)}` : ''}`, money(p.amount), 7.5)
    if (p.reference) row('  Référence', p.reference, 7)
    if (p.method === 'cash' && p.amount_received !== null) {
      row('  Reçu', money(p.amount_received), 7.5)
      row('  Rendu', money(p.change_given ?? 0), 7.5, true)
    }
  })
  if (!sale.payments.length) row('Réglé en points', money(0), 7.5)
  if (sale.customer && ((sale.points_earned ?? 0) > 0 || settings?.loyalty.enabled)) {
    sep()
    center(`Points gagnés : ${sale.points_earned ?? 0} — solde : ${sale.customer.points}`, 7.5, true)
  }
  sep()
  y += 1
  center('Merci de votre visite !', 8, true)
  center('Les produits cosmétiques ouverts ne sont', 6.5)
  center('ni repris ni échangés.', 6.5)
  center(store?.email || 'MM Cosmétiques', 6.5)

  const blob = doc.output('blob')
  const url = URL.createObjectURL(blob)
  if (open) {
    const w = window.open(url, '_blank')
    if (!w) doc.save(`${sale.reference}.pdf`)
  }
  return url
}

/** Ticket de retour (80 mm) : produits rendus, état, montant rendu en espèces et points. */
export async function generateReturnReceiptPdf(ret: SaleReturn, store: Store | undefined, open = true) {
  const { jsPDF } = await import('jspdf')
  const width = 80
  const lineH = 4.2
  const points = ret.points_credited > 0 || ret.points_debited > 0
  const height = 118 + ret.items.length * 13 + (ret.customer ? 9 : 0) + (points ? 14 : 0) + (ret.reason_note ? 5 : 0)
  const doc = new jsPDF({ unit: 'mm', format: [width, height] })
  const m = 5
  let y = 8
  const center = (text: string, size = 8, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size)
    doc.text(text, width / 2, y, { align: 'center' })
    y += lineH * (size / 8)
  }
  const row = (left: string, right: string, size = 8, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size)
    doc.text(left, m, y)
    doc.text(right, width - m, y, { align: 'right' })
    y += lineH * (size / 8)
  }
  const sep = () => {
    doc.setLineDashPattern([0.6, 0.6], 0).setDrawColor(150).line(m, y - 1.5, width - m, y - 1.5)
    y += 2
  }
  try {
    const logo = await loadImage('/logo.png')
    const w = 46
    const h = w / logo.ratio
    doc.addImage(logo.data, 'PNG', (width - w) / 2, y - 4, w, h)
    y += h + 2
  } catch {
    center('MM COSMÉTIQUES', 11, true)
  }
  center(store?.name ?? '', 8, true)
  if (store?.phone) center(`Tél. ${store.phone}`, 7)
  y += 2
  center('RETOUR DE PRODUITS', 9, true)
  sep()
  row('Retour', ret.reference, 7.5, true)
  row('Ticket d’origine', ret.sale_reference ?? '—', 7.5)
  row('Date', formatDateTime(ret.created_at), 7.5)
  row('Fait par', ret.user_name ?? '—', 7.5)
  if (ret.customer) {
    row('Client', ret.customer.name || '—', 7.5)
    row('Téléphone', maskPhone(ret.customer.phone), 7.5)
  }
  row('Motif', RETURN_REASON_LABEL[ret.reason], 7.5)
  if (ret.reason_note) row('', doc.splitTextToSize(ret.reason_note, width - 2 * m)[0], 7)
  sep()
  ret.items.forEach((i) => {
    doc.setFont('helvetica', 'normal').setFontSize(7.5)
    doc.text(doc.splitTextToSize(i.product_name, width - 2 * m)[0], m, y)
    y += lineH
    row(`  ${i.quantity} x ${formatMoney(i.unit_price)}`, formatMoney(i.refund_share), 7.5)
    row(`  ${i.restock ? 'Remis en vente' : 'Non revendable'}`, '', 7)
  })
  sep()
  row('RENDU EN ESPÈCES', formatMoney(ret.refund_amount), 10, true)
  if (points) {
    sep()
    row('Points rendus', String(ret.points_credited), 7.5)
    row('Points repris', String(ret.points_debited), 7.5)
    if (ret.points_not_debited > 0) center(`${ret.points_not_debited} points non repris, déjà utilisés`, 6.5)
  }
  sep()
  y += 2
  center('Signature du client', 7)
  y += 8
  doc.setLineDashPattern([], 0).setDrawColor(150).line(m + 10, y, width - m - 10, y)

  const url = URL.createObjectURL(doc.output('blob'))
  if (open) {
    const w = window.open(url, '_blank')
    if (!w) doc.save(`${ret.reference}.pdf`)
  }
  return url
}
