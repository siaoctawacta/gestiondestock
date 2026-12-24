// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { format } from 'date-fns'
import { demoApi, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import { buildDailySummary } from '@/lib/dailySummary'
import { DEFAULT_MATRIX, PERMISSION_CATALOG } from '@/lib/permissions'
import type { Product, Store } from '@/types'

const ADMIN = 'admin@mmcg.tg'
const STOCK = 'stock@mmcg.tg'
const as = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)

let MAG: Store, AGB: Store, P: Product, D: string

const magQty = async () => (await demoApi.listInventory()).find((i) => i.store_id === MAG.id && i.product_id === P.id)?.quantity ?? 0
const items = (quantity: number) => (quantity > 0 ? [{ product_id: P.id, quantity }] : [])
const held = async () => {
  const row = (await demoApi.getDistributor(D)).stock.find((s) => s.product_id === P.id)
  return row ? [row.quantity, row.unit_net_price] : [0, 0]
}
const balance = async () => (await demoApi.getDistributor(D)).distributor.balance

describe('Distributeurs (dépôt-vente) — démo', () => {
  beforeEach(async () => {
    resetDemoData()
    await as(ADMIN)
    const stores = await demoApi.listStores()
    MAG = stores.find((s) => s.kind === 'warehouse')!
    AGB = stores.find((s) => s.code === 'BTQ-AGB')!
    P = (await demoApi.listProducts()).at(-1)!
    await demoApi.saveProduct({ ...P, selling_price: 1000 })
    P = (await demoApi.listProducts()).find((p) => p.id === P.id)!
    D = (await demoApi.saveDistributor({ name: 'Test Lomé', contact_name: 'Kodjo', phone: '+228 90 00 00 01', address: 'Lomé', discount_rate: 20 })).id
  })

  it('graine : deux distributeurs, droits et libellés identiques au serveur', async () => {
    const names = (await demoApi.listDistributors()).map((d) => d.name)
    expect(names).toEqual(expect.arrayContaining(['Distribution Kara', 'Afi Commerce']))
    expect(DEFAULT_MATRIX['distributors.view']).toEqual(['super_admin', 'stock_manager'])
    expect(DEFAULT_MATRIX['distributors.manage']).toEqual(['super_admin', 'stock_manager'])
    expect(PERMISSION_CATALOG.find((p) => p.key === 'distributors.manage')).toMatchObject({ label: 'Distributeurs : confier, retours et versements', group: 'Distributeurs' })
  })

  it('confier : stock du magasin −10, prix net figé ; puis moyenne pondérée', async () => {
    await as(STOCK)
    const before = await magQty()
    const op = await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(10) })
    expect(op.reference).toMatch(/^DST-\d{6}$/)
    expect(op.items[0]).toMatchObject({ unit_price: 1000, discount_rate: 20, unit_net_price: 800 })
    expect(await magQty()).toBe(before - 10)
    const mv = (await demoApi.listMovements()).find((m) => m.type === 'consign_out' && m.reference === op.reference)!
    expect(mv.quantity).toBe(-10)
    expect(await held()).toEqual([10, 800])
    await as(ADMIN)
    await demoApi.saveProduct({ ...P, selling_price: 1500 })
    await as(STOCK)
    await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(10) })
    expect(await held()).toEqual([20, 1000])
    const d = (await demoApi.getDistributor(D)).distributor
    expect([d.held_units, d.held_value, d.balance]).toEqual([20, 20000, 0])
  })

  it('versement : dû au prix net, solde, aucun mouvement de stock', async () => {
    await as(STOCK)
    await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(10) })
    const moves = (await demoApi.listMovements()).length
    const op = await demoApi.settleDistributor(D, { warehouse_id: MAG.id, items: items(5), amount_paid: 3000, payment_method: 'cash' })
    expect([op.amount_due, op.amount_paid, op.payment_method]).toEqual([4000, 3000, 'cash'])
    expect(await balance()).toBe(1000)
    expect((await held())[0]).toBe(5)
    expect((await demoApi.listMovements()).length).toBe(moves)
    await demoApi.settleDistributor(D, { warehouse_id: MAG.id, items: [], amount_paid: 1000, payment_method: 'mobile_money', payment_provider: 'mixx' })
    expect(await balance()).toBe(0)
  })

  it('retour au magasin d’origine seulement ; plafonds', async () => {
    await as(STOCK)
    await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(4) })
    const before = await magQty()
    await demoApi.returnFromDistributor(D, { warehouse_id: MAG.id, items: items(3) })
    expect(await magQty()).toBe(before + 3)
    expect(await held()).toEqual([1, 800])
    const msg = `Le distributeur n'a que 1 unité(s) de « ${P.name} ».`
    await expect(demoApi.returnFromDistributor(D, { warehouse_id: MAG.id, items: items(2) })).rejects.toThrow(msg)
    await expect(demoApi.settleDistributor(D, { warehouse_id: MAG.id, items: items(2), amount_paid: 0 })).rejects.toThrow(msg)
    await expect(demoApi.returnFromDistributor(D, { warehouse_id: AGB.id, items: items(1) })).rejects.toThrow('Choisissez un magasin central.')
    await expect(demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(100000) })).rejects.toThrow(/Stock disponible insuffisant/)
  })

  it('versement vide, négatif ou sans mode : refusé', async () => {
    await as(STOCK)
    await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(4) })
    await expect(demoApi.settleDistributor(D, { warehouse_id: MAG.id, items: [], amount_paid: 0 })).rejects.toThrow('Indiquez les produits vendus ou le montant versé.')
    await expect(demoApi.settleDistributor(D, { warehouse_id: MAG.id, items: [], amount_paid: -500, payment_method: 'cash' })).rejects.toThrow('Le montant versé ne peut pas être négatif.')
    await expect(demoApi.settleDistributor(D, { warehouse_id: MAG.id, items: [], amount_paid: 500 })).rejects.toThrow('Choisissez le mode de paiement.')
    await expect(demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: [] })).rejects.toThrow('Ajoutez au moins un article.')
    expect((await demoApi.getDistributor(D)).operations).toHaveLength(1)
  })

  it('annulation en chaîne par le Super Admin, dernière opération seulement', async () => {
    await as(STOCK)
    const start = await magQty()
    const consign = await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(10) })
    const settle = await demoApi.settleDistributor(D, { warehouse_id: MAG.id, items: items(5), amount_paid: 3000, payment_method: 'cash' })
    await expect(demoApi.cancelDistributorOperation(settle.id)).rejects.toThrow(/Super Admin/)
    await as(ADMIN)
    await expect(demoApi.cancelDistributorOperation(consign.id)).rejects.toThrow('Seule la dernière opération peut être annulée.')
    await demoApi.cancelDistributorOperation(settle.id)
    expect(await held()).toEqual([10, 800])
    expect(await balance()).toBe(0)
    await expect(demoApi.cancelDistributorOperation(settle.id)).rejects.toThrow('Opération déjà annulée.')
    await demoApi.cancelDistributorOperation(consign.id)
    expect((await held())[0]).toBe(0)
    expect(await magQty()).toBe(start)
    const ops = (await demoApi.getDistributor(D)).operations
    expect(ops.every((o) => o.cancelled_at && o.cancelled_by_name === 'Afi Mensah')).toBe(true)
  })

  it('droits : Admin Boutique et caissier refusés, fiches réservées au Super Admin', async () => {
    for (const email of ['admin.boutique@mmcg.tg', 'caisse.agbalepedo@mmcg.tg']) {
      await as(email)
      await expect(demoApi.getDistributor(D)).rejects.toThrow()
      await expect(demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(1) })).rejects.toThrow()
    }
    await as(STOCK)
    await expect(demoApi.getDistributor(D)).resolves.toBeTruthy()
    await expect(demoApi.saveDistributor({ name: 'X', discount_rate: 10 })).rejects.toThrow(/non autorisée/)
  })

  it('supprimer : effacé sans opération, archivé sinon ; remise bornée', async () => {
    const other = await demoApi.saveDistributor({ name: 'Sans opération', discount_rate: 10 })
    expect(await demoApi.deleteDistributor(other.id)).toBe('deleted')
    await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(2) })
    expect(await demoApi.deleteDistributor(D)).toBe('archived')
    await expect(demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(1) })).rejects.toThrow('Distributeur archivé.')
    await expect(demoApi.saveDistributor({ name: 'Trop', discount_rate: 95 })).rejects.toThrow('La remise doit être comprise entre 0 et 90 %.')
  })

  it('annuler un retour ne reprend pas un stock réservé par un transfert en route', async () => {
    await as(STOCK)
    const start = await magQty()
    await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(start) })
    const ret = await demoApi.returnFromDistributor(D, { warehouse_id: MAG.id, items: items(10) })
    await demoApi.createTransfer({ source_store_id: MAG.id, dest_store_id: AGB.id, notes: null, items: items(10) })
    await as(ADMIN)
    await expect(demoApi.cancelDistributorOperation(ret.id)).rejects.toThrow(`Stock disponible insuffisant pour « ${P.name} » (0).`)
    expect(await magQty()).toBe(10)
  })

  it('magasin avec marchandise ou solde chez un distributeur : ni supprimé ni changé en boutique', async () => {
    await as(STOCK)
    await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(2) })
    await as(ADMIN)
    const msg = "Des distributeurs ont encore de la marchandise ou un solde sur ce magasin : faites les retours et versements d'abord."
    await expect(demoApi.saveStore({ ...MAG, kind: 'shop' })).rejects.toThrow(msg)
    await expect(demoApi.deleteStore(MAG.id)).rejects.toThrow(msg)
    await as(STOCK)
    await demoApi.returnFromDistributor(D, { warehouse_id: MAG.id, items: items(2) })
    await as(ADMIN)
    await expect(demoApi.saveStore({ ...MAG, name: 'Magasin central' })).resolves.toBeTruthy()
  })

  it('bilan : le reste dû vient du solde de la fiche, même si l’historique est tronqué', async () => {
    await as(STOCK)
    await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(10) })
    await demoApi.settleDistributor(D, { warehouse_id: MAG.id, items: items(5), amount_paid: 1000, payment_method: 'cash' })
    const details = await Promise.all((await demoApi.listDistributors()).map((d) => demoApi.getDistributor(d.id)))
    const expected = details.reduce((a, d) => a + d.distributor.balance, 0)
    const truncated = details.map((d) => ({ ...d, operations: [] }))
    expect(expected).toBeGreaterThan(0)
    const products = await demoApi.listProducts()
    const s = buildDailySummary({
      date: format(new Date(), 'yyyy-MM-dd'), stores: await demoApi.listStores(), products: new Map(products.map((x) => [x.id, x])),
      sales: [], inventory: [], movements: [], transfers: [], reports: [], distributors: truncated,
    })
    expect(s.distributors?.total_balance).toBe(expected)
  })

  it('bilan : versements du jour à part du chiffre d’affaires', async () => {
    await as(STOCK)
    await demoApi.consignToDistributor(D, { warehouse_id: MAG.id, items: items(10) })
    await demoApi.settleDistributor(D, { warehouse_id: MAG.id, items: items(5), amount_paid: 3000, payment_method: 'cash' })
    await as(ADMIN)
    const products = await demoApi.listProducts()
    const input = {
      date: format(new Date(), 'yyyy-MM-dd'), stores: await demoApi.listStores(), products: new Map(products.map((x) => [x.id, x])),
      sales: await demoApi.listSales(), inventory: await demoApi.listInventory(), movements: await demoApi.listMovements(), transfers: [], reports: [],
      distributors: await Promise.all((await demoApi.listDistributors()).map((d) => demoApi.getDistributor(d.id))),
    }
    const s = buildDailySummary(input)
    expect(s.distributors).toMatchObject({ paid: 3000, paid_count: 1, by_method: { cash: 3000, mobile_money: 0 }, declared_due: 4000 })
    expect(s.distributors?.by_user).toEqual([{ name: 'Yao Gbédji', amount: 3000 }])
    expect(buildDailySummary({ ...input, storeIds: [AGB.id] }).distributors).toBeNull()
  })
})
