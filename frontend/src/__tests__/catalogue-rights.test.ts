// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { demoApi, recordHistoricalEntry, reloadDemoData, resetDemoData } from '@/data/demoApi'
import { DB_VERSION, DEMO_PASSWORD } from '@/data/seed'
import { DEFAULT_MATRIX, PERMISSION_CATALOG } from '@/lib/permissions'
import type { Product } from '@/types'

const ADMIN = 'admin@mmcg.tg'
const STORE_ADMIN = 'admin.boutique@mmcg.tg'
const STOCK = 'stock@mmcg.tg'
const as = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)

async function fresh(name = 'Créé par erreur'): Promise<Product> {
  const cat = (await demoApi.listCategories())[0]
  return demoApi.saveProduct({ name, category_id: cat.id, purchase_price: 100, selling_price: 200 })
}

async function used(): Promise<Product> {
  const p = await fresh('Utilisé')
  const store = (await demoApi.listStores())[0]
  await recordHistoricalEntry({ store_id: store.id, product_id: p.id, quantity: 2, lot_number: 'L', expiry_date: null, reference: 'BL' })
  return p
}

const userId = async (email: string) => (await demoApi.listUsers()).find((u) => u.email === email)!.id

describe('Catalogue réservé au Super Admin — mode démo', () => {
  beforeEach(async () => {
    localStorage.clear()
    resetDemoData()
    await as(ADMIN)
  })

  it('droits par défaut : Super Admin seul, libellés', () => {
    expect(DEFAULT_MATRIX['products.edit']).toEqual(['super_admin'])
    expect(DEFAULT_MATRIX['products.delete']).toEqual(['super_admin'])
    expect(PERMISSION_CATALOG.find((p) => p.key === 'products.delete')).toMatchObject({
      label: 'Catalogue : supprimer ou retirer un produit', group: 'Catalogue',
    })
  })

  it('Admin Boutique et Gestionnaire Stock ne créent, ne modifient ni ne suppriment', async () => {
    const p = await fresh()
    for (const email of [STORE_ADMIN, STOCK]) {
      await as(email)
      await expect(fresh('X')).rejects.toThrow()
      await expect(demoApi.saveProduct({ id: p.id, name: 'Renommé' })).rejects.toThrow()
      await expect(demoApi.deleteProduct(p.id)).rejects.toThrow()
    }
  })

  it('le Super Admin accorde les droits à une personne', async () => {
    await demoApi.saveUserPermissions(await userId(STOCK), { 'products.edit': true, 'products.delete': true })
    await as(STOCK)
    const p = await fresh()
    await demoApi.saveProduct({ id: p.id, name: 'Renommé' })
    await expect(demoApi.deleteProduct(p.id)).resolves.toBe('deleted')
  })

  it('Supprimer : jamais utilisé → supprimé ; utilisé → retiré du catalogue ; 2e fois → refus', async () => {
    const neuf = await fresh()
    await expect(demoApi.deleteProduct(neuf.id)).resolves.toBe('deleted')
    expect((await demoApi.listProducts()).some((x) => x.id === neuf.id)).toBe(false)
    const u = await used()
    await expect(demoApi.deleteProduct(u.id)).resolves.toBe('archived')
    expect((await demoApi.listProducts()).find((x) => x.id === u.id)?.is_active).toBe(false)
    expect((await demoApi.listMovements()).some((m) => m.product_id === u.id)).toBe(true)
    await expect(demoApi.deleteProduct(u.id)).rejects.toThrow('Ce produit est déjà retiré du catalogue.')
  })

  it('le droit de supprimer seul suffit (plus besoin de corriger le stock)', async () => {
    const p = await fresh()
    await demoApi.saveUserPermissions(await userId(STORE_ADMIN), { 'products.delete': true })
    await as(STORE_ADMIN)
    await expect(demoApi.deleteProduct(p.id)).resolves.toBe('deleted')
  })

  it('migration de la démo 13 → 14 : droit retiré des rôles, droits individuels gardés', async () => {
    const id = await userId(STOCK)
    const raw = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    raw.version = 13
    raw.role_permissions.stock_manager.push('catalog.settings')
    raw.role_permissions.store_admin.push('products.edit')
    raw.role_permissions.stock_manager.push('products.edit')
    raw.user_permissions = { ...(raw.user_permissions ?? {}), [id]: { 'products.edit': true } }
    localStorage.setItem('mmcg-demo-db', JSON.stringify(raw))
    reloadDemoData()
    await as(ADMIN)
    const after = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    expect(after.version).toBe(DB_VERSION)
    expect(after.role_permissions.stock_manager).not.toContain('catalog.settings')
    expect(after.role_permissions.store_admin).not.toContain('products.edit')
    expect(after.role_permissions.stock_manager).not.toContain('products.edit')
    expect(after.role_permissions.store_admin).toContain('inventory.move')
    await as(STOCK)
    await expect(fresh()).resolves.toBeTruthy()
  })

  it('catégories et fournisseurs : Super Admin seul par défaut, accordable à la personne', async () => {
    expect(DEFAULT_MATRIX['catalog.settings']).toEqual(['super_admin'])
    expect(PERMISSION_CATALOG.find((p) => p.key === 'catalog.settings')).toMatchObject({
      label: 'Catégories, fournisseurs et distributeurs : créer, modifier, supprimer', group: 'Catalogue',
    })
    for (const email of [STORE_ADMIN, STOCK]) {
      await as(email)
      await expect(demoApi.saveCategory({ name: 'Test', code: 'TST' })).rejects.toThrow()
      await expect(demoApi.saveSupplier({ name: 'Fournisseur X' })).rejects.toThrow()
    }
    await as(ADMIN)
    await demoApi.saveUserPermissions(await userId(STOCK), { 'catalog.settings': true })
    await as(STOCK)
    const c = await demoApi.saveCategory({ name: 'Test', code: 'TST' })
    await demoApi.deleteCategory(c.id)
    const s = await demoApi.saveSupplier({ name: 'Fournisseur X' })
    await demoApi.deleteSupplier(s.id)
    await as(STORE_ADMIN)
    await expect(demoApi.saveSupplier({ name: 'Z' })).rejects.toThrow()
  })

  it('migration de la démo 14 → 15 : catégories et fournisseurs retirés des rôles', async () => {
    const raw = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    raw.version = 14
    raw.role_permissions.store_admin.push('catalog.settings')
    raw.role_permissions.stock_manager.push('catalog.settings')
    raw.role_permissions.store_admin.push('products.edit')
    localStorage.setItem('mmcg-demo-db', JSON.stringify(raw))
    reloadDemoData()
    await as(ADMIN)
    const after = JSON.parse(localStorage.getItem('mmcg-demo-db')!)
    expect(after.version).toBe(DB_VERSION)
    expect(after.role_permissions.store_admin).not.toContain('catalog.settings')
    expect(after.role_permissions.stock_manager).not.toContain('catalog.settings')
    expect(after.role_permissions.store_admin).toContain('products.edit')
  })
})
