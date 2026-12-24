import type { Distributor, DistributorOperation, Store } from '@/types'
import { formatDateTime, formatMoney } from './utils'
import { loadImage } from './brand'

export const DISTRIBUTOR_OP_LABEL: Record<DistributorOperation['type'], string> = {
  consign: 'Marchandise confiée',
  return: 'Retour d’invendus',
  settlement: 'Versement',
}

const METHOD_LABEL = { cash: 'Espèces', mobile_money: 'Mobile money' } as const

/**
 * Reçu (80 mm) d'une opération distributeur : bon de dépôt, retour d'invendus ou versement.
 * Une opération annulée est réimprimée avec la mention « ANNULÉ ».
 */
export async function generateDistributorReceiptPdf(op: DistributorOperation, distributor: Distributor, warehouse: Store | undefined, balance: number | null, open = true) {
  const { jsPDF } = await import('jspdf')
  const width = 80
  const lineH = 4.2
  const height = 120 + op.items.length * 9 + (op.notes ? 6 : 0) + (op.cancelled_at ? 12 : 0)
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
  center(warehouse?.name ?? 'Magasin central', 8, true)
  if (warehouse?.phone) center(`Tél. ${warehouse.phone}`, 7)
  y += 2
  center(`DÉPÔT-VENTE — ${DISTRIBUTOR_OP_LABEL[op.type].toUpperCase()}`, 8.5, true)
  if (op.cancelled_at) {
    doc.setTextColor(200, 30, 30)
    center('ANNULÉ', 14, true)
    center(`le ${formatDateTime(op.cancelled_at)}${op.cancelled_by_name ? ` par ${op.cancelled_by_name}` : ''}`, 6.5)
    doc.setTextColor(0, 0, 0)
  }
  sep()
  row('Bon', op.reference, 7.5, true)
  row('Date', formatDateTime(op.created_at), 7.5)
  row('Fait par', op.created_by_name ?? '—', 7.5)
  row('Distributeur', distributor.name, 7.5)
  if (distributor.phone) row('Téléphone', distributor.phone, 7.5)
  row('Remise', `${distributor.discount_rate} %`, 7.5)
  if (op.items.length) {
    sep()
    op.items.forEach((i) => {
      doc.setFont('helvetica', 'normal').setFontSize(7.5)
      doc.text(doc.splitTextToSize(i.product_name, width - 2 * m)[0], m, y)
      y += lineH
      row(`  ${i.quantity} x ${formatMoney(i.unit_net_price)}`, formatMoney(Math.round(i.quantity * i.unit_net_price)), 7.5)
    })
    sep()
    const units = op.items.reduce((a, i) => a + i.quantity, 0)
    const value = Math.round(op.items.reduce((a, i) => a + i.quantity * i.unit_net_price, 0))
    if (op.type === 'settlement') row('VENTES DÉCLARÉES', formatMoney(op.amount_due), 9, true)
    else row(`${units} unité(s)`, formatMoney(value), 9, true)
  }
  if (op.type === 'settlement') {
    sep()
    row('VERSÉ', formatMoney(op.amount_paid), 10, true)
    if (op.payment_method) row('Mode', `${METHOD_LABEL[op.payment_method]}${op.payment_provider ? ` (${op.payment_provider})` : ''}`, 7.5)
  }
  if (balance !== null) {
    sep()
    row(balance >= 0 ? 'Reste dû' : 'Avance', formatMoney(Math.abs(balance)), 8.5, true)
  }
  if (op.notes) row('Note', doc.splitTextToSize(op.notes, width - 2 * m - 12)[0], 7)
  sep()
  y += 2
  center('Signature du distributeur', 7)
  y += 8
  doc.setLineDashPattern([], 0).setDrawColor(150).line(m + 10, y, width - m - 10, y)

  const url = URL.createObjectURL(doc.output('blob'))
  if (open) {
    const w = window.open(url, '_blank')
    if (!w) doc.save(`${op.reference}.pdf`)
  }
  return url
}
