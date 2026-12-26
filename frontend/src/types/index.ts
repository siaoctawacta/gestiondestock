import type { Permission } from '@/lib/permissions'

export type Role =
  | 'super_admin'
  | 'store_admin'
  | 'store_manager'
  | 'pole_chief'
  | 'cashier'
  | 'stock_manager'

export interface Profile {
  id: string
  first_name: string
  last_name: string
  email: string
  phone: string | null
  /** Reçoit le bilan du soir (avec fichier Excel) et les ruptures sur WhatsApp. */
  whatsapp_notifications?: boolean
  role: Role
  /** Boutique principale (caissier, responsable). */
  store_id: string | null
  /** Boutiques supplémentaires (admin boutique, chef de pôle). */
  store_ids: string[]
  is_active: boolean
  last_login_at: string | null
  created_at: string
  /** Suppression logique : l'historique reste rattaché. */
  deleted_at?: string | null
  /** Droits effectifs (rôle + droits individuels), calculés par l'API. */
  permissions?: Permission[]
  /** Droits ajoutés (true) ou retirés (false) à cette personne. */
  permission_overrides?: Partial<Record<Permission, boolean>>
}

export interface Store {
  id: string
  code: string
  name: string
  address: string
  phone: string
  email: string
  region: string
  manager_id: string | null
  is_active: boolean
  created_at: string
  /** Suppression logique : ventes et mouvements conservés. */
  deleted_at?: string | null
  /** « warehouse » : magasin central (stock et livraisons, jamais de vente). Absent = boutique. */
  kind?: 'shop' | 'warehouse'
}

export interface Category {
  id: string
  name: string
  code: string
  parent_id: string | null
  /** Rayon : cosmétique ou alimentation générale (péremption obligatoire, vente au carton possible). */
  family?: ProductFamily
}

export type ProductFamily = 'cosmetic' | 'grocery'

export const FAMILY_LABEL: Record<ProductFamily, string> = { cosmetic: 'Cosmétique', grocery: 'Alimentation générale' }

export interface Supplier {
  id: string
  name: string
  contact_name: string
  phone: string
  email: string
  address: string
}

export interface Product {
  id: string
  sku: string
  barcode: string | null
  name: string
  brand: string
  description: string
  packaging: string
  category_id: string | null
  supplier_id: string | null
  purchase_price: number
  selling_price: number
  vat_rate: number
  min_stock_level: number
  image_url: string | null
  is_active: boolean
  created_at: string
  /** Famille de la catégorie (calculée par le serveur ; cosmétique par défaut). */
  family?: ProductFamily
  /** Unités par carton ; null = ne se vend pas au carton. Le stock reste compté en unités. */
  pack_size?: number | null
  pack_price?: number | null
  pack_barcode?: string | null
  /** Aucun mouvement, vente, transfert, retour ni stock : peut être supprimé (créé par erreur). */
  deletable?: boolean
}

export interface InventoryItem {
  id: string
  store_id: string
  product_id: string
  quantity: number
  min_stock_level: number | null
  updated_at: string
}

export type MovementType =
  | 'entry'
  | 'sale'
  | 'adjustment'
  | 'transfer_out'
  | 'transfer_in'
  | 'return'
  | 'correction'
  /** Sortie du magasin vers un distributeur (dépôt-vente). */
  | 'consign_out'
  /** Retour d'invendus d'un distributeur au magasin. */
  | 'consign_return'

/* ---------- Distributeurs (dépôt-vente) ---------- */
export interface Distributor {
  id: string
  name: string
  contact_name: string
  phone: string
  address: string
  /** Remise accordée sur le prix de vente, en % (0 à 90). */
  discount_rate: number
  is_active: boolean
  created_at: string
  /** Reste dû (négatif : avance versée). */
  balance: number
  held_units: number
  /** Marchandise en main au prix net (ce qu'elle rapportera une fois vendue). */
  held_value: number
  /** Marchandise en main au prix d'achat. */
  held_cost: number
}

export interface DistributorStockLine {
  warehouse_id: string
  product_id: string
  product_name: string
  quantity: number
  unit_net_price: number
}

export type DistributorOperationType = 'consign' | 'return' | 'settlement'

export interface DistributorOperationItem {
  product_id: string
  product_name: string
  quantity: number
  unit_price: number
  discount_rate: number
  unit_net_price: number
}

export interface DistributorOperation {
  id: string
  reference: string
  distributor_id: string
  warehouse_id: string
  type: DistributorOperationType
  amount_due: number
  amount_paid: number
  payment_method: 'cash' | 'mobile_money' | null
  payment_provider: string | null
  notes: string | null
  created_by_name: string | null
  created_at: string
  cancelled_at: string | null
  cancelled_by_name: string | null
  items: DistributorOperationItem[]
}

export interface DistributorDetail {
  distributor: Distributor
  stock: DistributorStockLine[]
  operations: DistributorOperation[]
}

export interface DistributorOperationInput {
  warehouse_id: string
  items: { product_id: string; quantity: number }[]
  notes?: string | null
  amount_paid?: number
  payment_method?: 'cash' | 'mobile_money' | null
  payment_provider?: string | null
}

export type AdjustmentReason = 'breakage' | 'theft' | 'expired' | 'tester' | 'inventory' | 'other'

export interface StockMovement {
  id: string
  product_id: string
  store_id: string
  user_id: string
  type: MovementType
  quantity: number
  reason: string | null
  lot_number: string | null
  expiry_date: string | null
  reference: string | null
  created_at: string
  /** Mouvement « correction » : la correction qui l'a créé. */
  correction_id?: string | null
  /** Entrée corrigée : date et auteur de la dernière correction, version en vigueur. */
  corrected_at?: string | null
  corrected_by?: string | null
  current?: EntryVersion | null
}

/** Opération de stock signalée par un bip (entrée, vente, ajustement, transfert, retour, correction). */
export interface StockEvent {
  id: string
  type: MovementType
  quantity: number
  product_name: string
  store_id: string
  store_name: string
  user_id: string | null
  user_name: string
  reference: string | null
  created_at: string
}

/** Position de lecture des événements : date et identifiant du dernier vu. */
export interface StockEventCursor {
  since: string
  id: string
}

/** Version en vigueur d'une entrée de marchandise (saisie d'origine ou dernière correction). */
export interface EntryVersion {
  product_id: string
  store_id: string
  quantity: number
  lot_number: string
  expiry_date: string | null
  reference: string | null
}

export type EntryCorrectionInput = EntryVersion & { reason: string }

/** Transfert modifié (en route) ou corrigé (reçu) : arrivée et quantités voulues, avec la raison. */
export interface TransferCorrectionInput {
  dest_store_id: string
  items: { product_id: string; quantity: number }[]
  reason: string
}

export type TransferStatus = 'in_transit' | 'received' | 'cancelled'

export interface TransferItem {
  product_id: string
  quantity: number
}

export interface Transfer {
  id: string
  reference: string
  source_store_id: string
  dest_store_id: string
  status: TransferStatus
  notes: string | null
  created_by: string
  received_by: string | null
  created_at: string
  received_at: string | null
  items: TransferItem[]
  /** Modifié en route / corrigé après réception (corrections de stock). */
  edited_at?: string | null
  corrected_at?: string | null
  corrected_by?: string | null
}

export type PaymentMethod = 'cash' | 'mobile_money' | 'card'
/** Code d'un opérateur Mobile Money (mixx, moov, ou un opérateur ajouté par le Super Admin). */
export type MobileProvider = string

/** Opérateur Mobile Money géré par le Super Admin (jamais supprimé : archivé). */
export interface PaymentProviderInfo {
  code: string
  name: string
  color: string
  is_active: boolean
  sort: number
}

/** Niveau d'une information saisie à la caisse. */
export type FieldLevel = 'hidden' | 'optional' | 'required'

export interface CashierFields {
  customer_phone: FieldLevel
  customer_name: FieldLevel
  mobile_money_reference: FieldLevel
}

/** Programme de fidélité : 1 point par xof_per_point payés, 1 point = point_value XOF de réduction. */
export interface LoyaltySettings {
  enabled: boolean
  xof_per_point: number
  point_value: number
  min_redeem: number
  /** Au-delà, un responsable valide (0 = toujours, null = jamais). */
  supervisor_points: number | null
}

/** Paramètres de la caisse (lisibles par tous, modifiables par le Super Admin). */
export interface SalesSettings {
  discount: { supervisor_threshold: number; max: number }
  methods: { cash: boolean; card: boolean }
  providers: PaymentProviderInfo[]
  /** Modes retirés par boutique : 'cash', 'card' ou code d'opérateur. */
  exclusions: Record<string, string[]>
  fields: CashierFields
  loyalty: LoyaltySettings
  /** Relance : un client est à rappeler après ce nombre de jours sans achat (15 à 365). */
  relance: { inactive_days: number; message: string }
}

export interface SalesSettingsInput {
  supervisor_threshold: number
  max: number
  cash: boolean
  card: boolean
  fields?: CashierFields
  loyalty?: LoyaltySettings
  relance?: { inactive_days: number; message?: string }
}

/** Client vu sur une vente : téléphone masqué pour qui n'a pas « Clients : consulter ». */
export interface SaleCustomer {
  id: string
  name: string | null
  phone: string
  /** Solde de points actuel. */
  points: number
}

export interface Customer {
  id: string
  name: string | null
  phone: string
  contact_consent: boolean
  consent_at: string | null
  /** Le client a demandé à ne plus être appelé (levé seulement par « Clients : modifier »). */
  do_not_call_at?: string | null
  points: number
  created_store_id: string | null
  created_at: string
  purchases: number
  total_spent: number
  last_purchase_at: string | null
}

export interface PointsEntry {
  delta: number
  balance_after: number
  reason: 'earn' | 'redeem' | 'adjust' | 'return_credit' | 'return_debit'
  note: string | null
  sale_reference: string | null
  user_name: string | null
  created_at: string
}

export interface CustomerDetail extends Customer {
  sales: Sale[]
  points_history: PointsEntry[]
  /** Appels de relance, du plus récent au plus ancien. */
  contacts: CustomerContact[]
  do_not_call_by_name: string | null
}

export type ContactResult = 'reached' | 'no_answer' | 'call_back' | 'do_not_call'

export const CONTACT_RESULT_LABEL: Record<ContactResult, string> = {
  reached: 'Joint',
  no_answer: 'Pas de réponse',
  call_back: 'À rappeler',
  do_not_call: 'Ne souhaite plus être appelé',
}

/** Appel de relance noté par un responsable. */
export interface CustomerContact {
  id: string
  customer_id: string
  /** Boutique de rattachement du client au moment de l'appel. */
  store_id: string
  user_id: string | null
  user_name: string | null
  result: ContactResult
  /** Date de rappel (AAAA-MM-JJ), seulement pour « À rappeler ». */
  call_back_on: string | null
  note: string | null
  created_at: string
}

export interface ContactInput {
  result: ContactResult
  note: string | null
  call_back_on: string | null
}

export type TopPeriod = '3m' | '6m' | '12m' | 'all'

/** Meilleur client : achats et montant net des retours sur la période. */
export interface TopCustomer extends Customer {
  rank: number
  /** Boutique de rattachement (dernier achat). */
  store_id: string
  period_purchases: number
  period_amount: number
  basket: number
}

/** Client qui ne revient plus, à rappeler. */
export interface CustomerToCall extends Customer {
  store_id: string
  days_since: number
  /** 1 : à rappeler (date venue), 2 : pas de réponse, 3 : les autres. */
  group: 1 | 2 | 3
  last_contact: CustomerContact | null
}

/** Appels des 30 derniers jours et clients revenus acheter dans les 30 jours suivant l'appel. */
export interface ToCallStats {
  calls: number
  reached: number
  returned: number
  returned_amount: number
  callable: number
  lost_without_consent: number
}

export interface ToCallList {
  customers: CustomerToCall[]
  stats: ToCallStats
}

export interface CustomerFilter {
  q?: string
  consent?: boolean
  store_id?: string
}

export interface CustomerInput {
  id?: string
  phone: string
  name: string | null
  contact_consent: boolean
}

/** Réponse réduite de la recherche de caisse. */
export interface CustomerLookup {
  found: boolean
  name?: string | null
  points?: number
  contact_consent?: boolean
  /** Le client a demandé à ne plus être appelé : la caisse ne peut pas cocher l'accord. */
  do_not_call?: boolean
}

export interface Payment {
  method: PaymentMethod
  provider: MobileProvider | null
  amount: number
  amount_received: number | null
  change_given: number | null
  /** Référence de la transaction Mobile Money (majuscules, sans espaces). */
  reference?: string | null
}

export interface SaleItem {
  /** Vide si le produit a été supprimé définitivement (le nom reste). */
  product_id: string | null
  product_name: string
  quantity: number
  unit_price: number
  purchase_price: number
  vat_rate: number
  line_total: number
  /** Unités par carton pour une ligne vendue au carton (1 à l'unité). */
  pack_size?: number
  /** Nombre de cartons ; null pour une ligne à l'unité. `quantity` reste en unités. */
  packs?: number | null
  /** Quantité déjà rendue (retours). */
  returned_quantity?: number
}

export type ReturnReason = 'defective' | 'wrong_product' | 'reaction' | 'other'

export const RETURN_REASON_LABEL: Record<ReturnReason, string> = {
  defective: 'Produit défectueux',
  wrong_product: 'Erreur de produit',
  reaction: 'Allergie / réaction',
  other: 'Autre',
}

export interface SaleReturnItem {
  product_id: string | null
  product_name: string
  quantity: number
  unit_price: number
  purchase_price: number
  vat_rate: number
  /** true : remis en vente (retour en stock) ; false : non revendable (perte). */
  restock: boolean
  /** Part du montant rendu sur cette ligne. */
  refund_share: number
}

/** Retour de produits sur un ticket, remboursé en espèces le jour où il est fait. */
export interface SaleReturn {
  id: string
  reference: string
  sale_id: string
  sale_reference: string | null
  store_id: string
  user_id: string | null
  user_name: string | null
  reason: ReturnReason
  reason_note: string | null
  refund_amount: number
  points_credited: number
  points_debited: number
  points_not_debited: number
  created_at: string
  customer: SaleCustomer | null
  items: SaleReturnItem[]
  /** Réponse à l'enregistrement : le rapport de caisse du jour de la boutique était déjà envoyé. */
  report_sent?: boolean
}

export interface SaleReturnSummary {
  id: string
  reference: string
  created_at: string
  refund_amount: number
  user_name: string | null
}

export interface CreateReturnInput {
  items: { product_id: string; quantity: number; restock: boolean }[]
  reason: ReturnReason
  reason_note?: string | null
}

export type ReturnRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled'

/** Demande de retour du Chargé(e) de vente : rien ne bouge avant la validation du Responsable Boutique. */
export interface ReturnRequest {
  id: string
  sale_id: string
  sale_reference: string | null
  store_id: string
  requested_by: string | null
  requester_name: string | null
  items: { product_id: string; product_name: string | null; quantity: number; restock: boolean }[]
  reason: ReturnReason
  reason_note: string | null
  status: ReturnRequestStatus
  decided_by: string | null
  decider_name: string | null
  decided_at: string | null
  decision_note: string | null
  sale_return_id: string | null
  created_at: string
}

/** Validation après coup d'une vente du personnel de vente : null = pas besoin de validation. */
export type SaleReviewStatus = 'pending' | 'validated' | 'flagged'

export interface ReturnsFilter {
  from?: string
  to?: string
  store_id?: string
  sale_id?: string
}

export interface Sale {
  id: string
  reference: string
  store_id: string
  cashier_id: string
  subtotal: number
  discount_amount: number
  tax_amount: number
  total: number
  status: 'completed' | 'refunded'
  created_at: string
  items: SaleItem[]
  payments: Payment[]
  customer?: SaleCustomer | null
  /** Mode démo seulement : client enregistré sur la vente. */
  customer_id?: string | null
  points_used?: number
  /** Réduction par points en XOF (distincte de la remise). */
  points_discount?: number
  points_earned?: number
  /** Total rendu en espèces par les retours de ce ticket. */
  returned_amount?: number
  returns?: SaleReturnSummary[]
  review_status?: SaleReviewStatus | null
  reviewed_by?: string | null
  reviewed_at?: string | null
  review_note?: string | null
  /** Une demande de retour attend la validation du responsable. */
  return_request_pending?: boolean
}

export type ReportStatus = 'draft' | 'submitted' | 'validated' | 'rejected'

export interface ReportExpense {
  id: string
  label: string
  category: string
  amount: number
}

export interface DailyReport {
  id: string
  store_id: string
  user_id: string
  report_date: string
  theoretical_amount: number
  declared_amount: number
  expenses_total: number
  variance: number
  variance_pct: number
  status: ReportStatus
  notes: string | null
  rejection_reason: string | null
  validated_by: string | null
  validated_at: string | null
  created_at: string
  expenses: ReportExpense[]
  submitted_at?: string | null
  /** Retours faits après l'envoi du rapport : signalés, le montant attendu reste figé. */
  late_returns?: { amount: number; references: string[] }
}

export type NotificationType =
  | 'low_stock'
  | 'distributor'
  | 'out_of_stock'
  | 'daily_report'
  | 'cash_variance'
  | 'transfer'
  | 'report_status'
  | 'stock_in'
  | 'daily_summary'
  | 'sale_pending'
  | 'sale_flagged'
  | 'return_request'
  | 'return_decided'

export interface AppNotification {
  id: string
  user_id: string | null
  store_id: string | null
  target_roles: Role[] | null
  type: NotificationType
  title: string
  message: string
  severity: 'info' | 'warning' | 'critical'
  read: boolean
  created_at: string
}

export interface AuditLog {
  id: string
  user_id: string | null
  action: string
  entity: string
  entity_id: string | null
  details: string | null
  created_at: string
}

/* ---------- Inputs ---------- */

export type SaleUnit = 'unit' | 'pack'

export interface CartLine {
  product_id: string
  /** En cartons si unit = 'pack', sinon en unités. */
  quantity: number
  unit?: SaleUnit
}

export interface CreateSaleInput {
  store_id: string
  items: CartLine[]
  discount_amount: number
  payments: Payment[]
  supervisor_id?: string | null
  customer?: { phone: string; name?: string | null; contact_consent?: boolean } | null
  points_used?: number
}

export interface StockEntryInput {
  store_id: string
  product_id: string
  quantity: number
  /** Obligatoire en cosmétique ; facultatif en alimentation générale. */
  lot_number: string
  /** Obligatoire en alimentation générale. */
  expiry_date: string | null
  reference: string | null
}

export interface AdjustmentInput {
  store_id: string
  product_id: string
  /** Quantité signée : négative pour une sortie. */
  quantity: number
  reason: AdjustmentReason
  note: string
}

export interface CreateTransferInput {
  source_store_id: string
  dest_store_id: string
  items: TransferItem[]
  notes: string | null
}

export interface DailyReportInput {
  id?: string
  store_id: string
  report_date: string
  declared_amount: number
  notes: string | null
  expenses: Omit<ReportExpense, 'id'>[]
}

export interface UserInput extends Partial<Profile> {
  password?: string
  /** Au changement de rôle : conserver les droits individuels. */
  keep_permissions?: boolean
}

export interface PermissionMatrix {
  catalog: { key: Permission; label: string; group: string; reserved: boolean; always: boolean }[]
  matrix: Record<Role, Permission[]>
  defaults: Record<Role, Permission[]>
}

export interface SalesFilter {
  from?: string
  to?: string
  store_id?: string
  cashier_id?: string
  review?: SaleReviewStatus
}
