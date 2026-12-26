import type {
  Distributor,
  DistributorDetail,
  DistributorOperation,
  DistributorOperationInput,
  StockEvent,
  StockEventCursor,
  CreateReturnInput,
  ReturnsFilter,
  SaleReturn,
  ReturnRequest,
  ReturnRequestStatus,
  AdjustmentInput,
  AppNotification,
  AuditLog,
  Customer,
  CustomerDetail,
  CustomerFilter,
  CustomerInput,
  CustomerLookup,
  ContactInput,
  CustomerContact,
  ToCallList,
  TopCustomer,
  TopPeriod,
  Category,
  CreateSaleInput,
  CreateTransferInput,
  DailyReport,
  DailyReportInput,
  InventoryItem,
  PaymentProviderInfo,
  PermissionMatrix,
  Product,
  Profile,
  Role,
  Sale,
  SalesFilter,
  SalesSettings,
  SalesSettingsInput,
  StockEntryInput,
  StockMovement,
  EntryCorrectionInput,
  TransferCorrectionInput,
  Store,
  Supplier,
  Transfer,
  UserInput,
} from '@/types'
import type { Permission } from '@/lib/permissions'

/**
 * Contrat d'accès aux données. Trois implémentations :
 *  - `laravelApi`  : production sur l'API Laravel + MySQL (dossier backend/)
 *  - `supabaseApi` : production sur Supabase (dossier backend-supabase/)
 *  - `demoApi`     : mode démo hors-ligne (localStorage, droits émulés)
 */
export interface DataApi {
  mode: 'laravel' | 'supabase' | 'demo'

  // Auth
  signIn(email: string, password: string): Promise<Profile>
  signOut(): Promise<void>
  currentUser(): Promise<Profile | null>
  requestPasswordReset(email: string): Promise<void>
  updatePassword(password: string): Promise<void>
  /** Nouveau mot de passe depuis le lien reçu par email (jeton + email dans l'URL). */
  resetPasswordWithToken(token: string, email: string, password: string): Promise<void>
  verifySupervisor(email: string, password: string): Promise<Profile>
  updateOwnProfile(input: Pick<Profile, 'first_name' | 'last_name' | 'phone'>): Promise<Profile>

  // Référentiels
  listStores(): Promise<Store[]>
  saveStore(input: Partial<Store>): Promise<Store>
  /** Suppression logique, Super Admin uniquement. */
  deleteStore(id: string): Promise<void>
  listUsers(): Promise<Profile[]>
  saveUser(input: UserInput): Promise<Profile>
  setUserActive(id: string, active: boolean): Promise<void>
  /** Suppression logique + blocage de connexion, Super Admin uniquement. */
  deleteUser(id: string): Promise<void>

  // Rôles et droits (Super Admin)
  getPermissions(): Promise<PermissionMatrix>
  /** Liste complète des droits du rôle. */
  saveRolePermissions(role: Role, permissions: Permission[]): Promise<void>
  resetRolePermissions(role: Role): Promise<void>
  /** Droits ajoutés (true) ou retirés (false) à une personne ; remplace les précédents. */
  saveUserPermissions(id: string, overrides: Partial<Record<Permission, boolean>>): Promise<Profile>
  /** WhatsApp (Super Admin) : configuré sur le serveur ? */
  getWhatsAppStatus(): Promise<{ enabled: boolean }>
  /** Envoie un message WhatsApp de test au téléphone du Super Admin connecté. */
  sendWhatsAppTest(): Promise<{ sent_to: string }>
  /** Paramètres de la caisse : lisibles par tous. */
  getSalesSettings(): Promise<SalesSettings>
  /** Seuil, plafond de remise, Espèces et Carte (Super Admin). */
  saveSalesSettings(input: SalesSettingsInput): Promise<SalesSettings>
  /** Ajoute un opérateur Mobile Money ; son code est tiré du nom (Super Admin). */
  addPaymentProvider(input: { name: string; color: string }): Promise<PaymentProviderInfo>
  /** Renomme, recolore, archive ou réactive un opérateur (Super Admin). */
  updatePaymentProvider(code: string, patch: Partial<Pick<PaymentProviderInfo, 'name' | 'color' | 'is_active' | 'sort'>>): Promise<PaymentProviderInfo>
  /** Modes retirés à une boutique ('cash', 'card', codes d'opérateurs) ; remplace les précédents (Super Admin). */
  saveStoreExclusions(storeId: string, modes: string[]): Promise<SalesSettings>
  listCategories(): Promise<Category[]>
  saveCategory(input: Partial<Category>): Promise<Category>
  deleteCategory(id: string): Promise<void>
  listSuppliers(): Promise<Supplier[]>
  saveSupplier(input: Partial<Supplier>): Promise<Supplier>
  deleteSupplier(id: string): Promise<void>

  // Catalogue
  listProducts(): Promise<Product[]>
  saveProduct(input: Partial<Product>): Promise<Product>
  uploadProductImage(file: File): Promise<string>
  /** Supprime un produit jamais utilisé, sinon le retire du catalogue (archivé). */
  deleteProduct(id: string): Promise<'deleted' | 'archived'>
  /** Suppression définitive d'un produit archivé (confirmation : son nom). Les ventes passées gardent le nom du produit. */
  purgeProduct(id: string, confirm: string): Promise<void>

  // Stock
  listInventory(): Promise<InventoryItem[]>
  setStoreMinLevel(storeId: string, productId: string, min: number | null): Promise<void>
  listMovements(limit?: number): Promise<StockMovement[]>
  /** Bip des opérations : sans curseur, renvoie seulement le curseur actuel. */
  listStockEvents(cursor?: StockEventCursor): Promise<{ cursor: StockEventCursor; events: StockEvent[] }>
  /** Repartir à zéro (Super Admin) : efface catalogue, stock, ventes, transferts. */
  resetSystem(password: string, confirm: string): Promise<void>
  stockEntry(input: StockEntryInput): Promise<void>
  adjustStock(input: AdjustmentInput): Promise<void>
  listTransfers(): Promise<Transfer[]>
  createTransfer(input: CreateTransferInput): Promise<Transfer>
  receiveTransfer(id: string): Promise<void>
  cancelTransfer(id: string): Promise<void>
  /** Corrige une entrée de marchandise en gardant la trace (seul l'écart bouge le stock). */
  correctEntry(id: string, input: EntryCorrectionInput): Promise<StockMovement>
  /** Modifie un transfert encore en route (aucun mouvement de stock). */
  editTransfer(id: string, input: TransferCorrectionInput): Promise<Transfer>
  /** Corrige un transfert déjà reçu (quantités jusqu'à 0, boutique d'arrivée). */
  correctTransfer(id: string, input: TransferCorrectionInput): Promise<Transfer>

  // Distributeurs (dépôt-vente)
  listDistributors(): Promise<Distributor[]>
  saveDistributor(input: Partial<Distributor>): Promise<Distributor>
  /** Supprimé s'il n'a aucune opération, sinon archivé. */
  deleteDistributor(id: string): Promise<'deleted' | 'archived'>
  getDistributor(id: string): Promise<DistributorDetail>
  consignToDistributor(id: string, input: DistributorOperationInput): Promise<DistributorOperation>
  returnFromDistributor(id: string, input: DistributorOperationInput): Promise<DistributorOperation>
  settleDistributor(id: string, input: DistributorOperationInput): Promise<DistributorOperation>
  /** Annule la dernière opération non annulée (Super Admin). */
  cancelDistributorOperation(operationId: string): Promise<void>

  // Ventes
  listSales(filter?: SalesFilter): Promise<Sale[]>
  createSale(input: CreateSaleInput): Promise<Sale>
  /** Valide les ventes à valider du périmètre (« Ventes : valider et signaler ») ; les autres sont ignorées. */
  validateSales(ids: string[]): Promise<{ validated: number; skipped: number }>
  /** Signale une vente à valider, avec le problème constaté. */
  flagSale(id: string, note: string): Promise<Sale>
  /** Nombre de ventes à valider du périmètre (0 sans le droit). */
  salesReviewCount(): Promise<{ pending: number }>
  /** Ticket de la boutique par sa référence, même vendu par un(e) collègue (« Retours : préparer une demande »). */
  lookupSale(reference: string): Promise<Sale>

  // Retours
  /** Retour de produits sur un ticket, remboursé en espèces (« Faire un retour »). */
  createReturn(saleId: string, input: CreateReturnInput): Promise<SaleReturn | { request: ReturnRequest }>
  /** Demandes de retour : toutes pour qui valide, les siennes pour le Chargé(e) de vente. */
  listReturnRequests(status?: ReturnRequestStatus): Promise<ReturnRequest[]>
  /** Valide la demande : le retour est appliqué et remboursé ce jour-là. */
  approveReturnRequest(id: string): Promise<SaleReturn>
  rejectReturnRequest(id: string, note: string): Promise<ReturnRequest>
  /** Le demandeur retire sa demande en attente. */
  cancelReturnRequest(id: string): Promise<ReturnRequest>
  /** Retours du périmètre, filtrés par date de retour, boutique ou ticket. */
  listReturns(filter?: ReturnsFilter): Promise<SaleReturn[]>

  // Clients
  /** Clients visibles dans le périmètre, avec achats et total dépensé (« Clients : consulter »). */
  listCustomers(filter?: CustomerFilter): Promise<Customer[]>
  getCustomer(id: string): Promise<CustomerDetail>
  /** Recherche de la caisse : nom, solde et accord du numéro (droit « Caisse »). */
  lookupCustomer(phone: string): Promise<CustomerLookup>
  /** Crée (sans id) ou corrige une fiche (« Clients : modifier »). */
  saveCustomer(input: CustomerInput): Promise<Customer>
  /** Ajustement manuel du solde, motif obligatoire (Super Admin). */
  adjustCustomerPoints(id: string, delta: number, note: string): Promise<Customer>
  /** Efface les données personnelles du client (Super Admin). */
  eraseCustomer(id: string): Promise<void>
  /** Meilleurs clients rattachés au périmètre, montant net des retours sur la période (« Clients : consulter »). */
  listTopCustomers(filter?: { period?: TopPeriod; store_id?: string }): Promise<TopCustomer[]>
  /** Clients qui ne reviennent plus, à rappeler, et chiffres des appels. */
  listCustomersToCall(filter?: { store_id?: string }): Promise<ToCallList>
  /** Note un appel de relance (« Clients : appeler », client rattaché au périmètre). */
  addCustomerContact(id: string, input: ContactInput): Promise<CustomerContact>
  /** Lève le refus d'être appelé et redonne l'accord (« Clients : modifier »). */
  allowCustomerContact(id: string): Promise<Customer>

  // Déclarations journalières
  listDailyReports(): Promise<DailyReport[]>
  theoreticalAmount(storeId: string, date: string): Promise<number>
  saveDailyReport(input: DailyReportInput): Promise<DailyReport>
  submitDailyReport(id: string): Promise<void>
  validateDailyReport(id: string): Promise<void>
  rejectDailyReport(id: string, reason: string): Promise<void>

  // Notifications & audit
  listNotifications(): Promise<AppNotification[]>
  markNotificationRead(id: string): Promise<void>
  markAllNotificationsRead(): Promise<void>
  listAuditLogs(): Promise<AuditLog[]>

  /** Abonnement aux changements (temps réel). Retourne une fonction de désabonnement. */
  subscribe(onChange: (table: string) => void): () => void
}
