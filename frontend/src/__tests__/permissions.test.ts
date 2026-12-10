// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { demoApi, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import {
  ALWAYS,
  DEFAULT_MATRIX,
  PERMISSION_CATALOG,
  RESERVED,
  can,
  defaultRoleMatrix,
  effectivePermissions,
  normalizeOverrides,
} from '@/lib/permissions'
import type { Role } from '@/types'

describe('droits effectifs', () => {
  const matrix = defaultRoleMatrix()

  it('le catalogue couvre tous les droits, roles.manage réservé au Super Admin', () => {
    expect(PERMISSION_CATALOG.map((p) => p.key).sort()).toEqual(Object.keys(DEFAULT_MATRIX).sort())
    expect(DEFAULT_MATRIX['roles.manage']).toEqual(['super_admin'])
    expect(RESERVED).toEqual(['users.manage', 'stores.edit', 'audit', 'roles.manage'])
    expect(ALWAYS).toEqual(['dashboard', 'products.view'])
  })

  it('can() utilise les droits fournis par l’API, sinon la matrice par défaut', () => {
    expect(can({ role: 'cashier' }, 'pos')).toBe(true)
    expect(can({ role: 'cashier' }, 'inventory.view')).toBe(false)
    expect(can({ role: 'cashier', permissions: ['dashboard', 'inventory.view'] }, 'inventory.view')).toBe(true)
    expect(can({ role: 'cashier', permissions: ['dashboard'] }, 'pos')).toBe(false)
    expect(can(null, 'dashboard')).toBe(false)
  })

  it('Super Admin a tout ; ajouts et retraits ; réservés jamais accordés', () => {
    expect(effectivePermissions('super_admin', matrix).length).toBe(PERMISSION_CATALOG.length)
    const eff = effectivePermissions('cashier', matrix, { 'inventory.view': true, pos: false, audit: true })
    expect(eff).toContain('inventory.view')
    expect(eff).not.toContain('pos')
    expect(eff).not.toContain('audit')
    expect(eff).toContain('dashboard')
  })

  it('normalizeOverrides ne garde que les différences avec le rôle', () => {
    expect(normalizeOverrides('cashier', matrix, { pos: true, 'inventory.view': true, 'sales.view': false, 'transfers.view': false, audit: true }))
      .toEqual({ 'inventory.view': true, 'sales.view': false })
    expect(normalizeOverrides('super_admin' as Role, matrix, { pos: false })).toEqual({})
  })
})

describe('droits configurables en mode démo', () => {
  const login = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)
  const entry = async (storeCode: string) => {
    const stores = await demoApi.listStores()
    const products = await demoApi.listProducts()
    return demoApi.stockEntry({ store_id: stores.find((s) => s.code === storeCode)!.id, product_id: products[0].id, quantity: 2, lot_number: 'LOT-T', expiry_date: null, reference: null })
  }
  const sale = async () => {
    const me = await demoApi.currentUser()
    const p = (await demoApi.listProducts())[0]
    return demoApi.createSale({ store_id: me!.store_id!, items: [{ product_id: p.id, quantity: 1 }], discount_amount: 0, payments: [{ method: 'card', provider: null, amount: p.selling_price, amount_received: null, change_given: null }] })
  }
  const userId = async (email: string) => (await demoApi.listUsers()).find((u) => u.email === email)!.id

  beforeEach(() => {
    localStorage.clear()
    resetDemoData()
  })

  it('le profil porte les droits effectifs', async () => {
    const me = await login('caisse.agbalepedo@mmcg.tg')
    expect(me.permissions).toContain('pos')
    expect(me.permissions).not.toContain('inventory.view')
    expect(me.permission_overrides).toEqual({})
  })

  it('retirer la caisse au rôle Caissier bloque la vente', async () => {
    await login('admin@mmcg.tg')
    const m = await demoApi.getPermissions()
    await demoApi.saveRolePermissions('cashier', m.matrix.cashier.filter((p) => p !== 'pos'))
    await login('caisse.agbalepedo@mmcg.tg')
    await expect(sale()).rejects.toThrow(/non autorisée/)
    await login('admin@mmcg.tg')
    await demoApi.resetRolePermissions('cashier')
    await login('caisse.agbalepedo@mmcg.tg')
    await expect(sale()).resolves.toBeTruthy()
  })

  it('un droit ajouté à un caissier vaut dans sa boutique seulement', async () => {
    await login('admin@mmcg.tg')
    const id = await userId('caisse.agbalepedo@mmcg.tg')
    const saved = await demoApi.saveUserPermissions(id, { 'inventory.view': true, 'inventory.move': true, pos: true })
    expect(saved.permission_overrides).toEqual({ 'inventory.view': true, 'inventory.move': true })
    await login('caisse.agbalepedo@mmcg.tg')
    await expect(demoApi.listMovements()).resolves.toBeTruthy()
    await expect(entry('BTQ-AGB')).resolves.toBeUndefined()
    await expect(entry('BTQ-CAC')).rejects.toThrow(/périmètre/)
    await login('caisse.cacaveli@mmcg.tg')
    await expect(demoApi.listMovements()).rejects.toThrow(/non autorisée/)
  })

  it('réservés, Super Admin et non Super Admin refusés', async () => {
    await login('admin@mmcg.tg')
    const m = await demoApi.getPermissions()
    await expect(demoApi.saveRolePermissions('cashier', [...m.matrix.cashier, 'audit'])).rejects.toThrow(/réservé/)
    await expect(demoApi.saveRolePermissions('cashier', m.matrix.cashier.filter((p) => p !== 'dashboard'))).rejects.toThrow(/tous/)
    await expect(demoApi.saveRolePermissions('super_admin', ['dashboard'])).rejects.toThrow(/Super Admin/)
    const id = await userId('caisse.agbalepedo@mmcg.tg')
    await expect(demoApi.saveUserPermissions(id, { 'users.manage': true })).rejects.toThrow(/réservé/)
    await login('resp.agbalepedo@mmcg.tg')
    await expect(demoApi.getPermissions()).rejects.toThrow(/non autorisée/)
  })

  it('le changement de rôle efface les droits individuels sauf demande', async () => {
    await login('admin@mmcg.tg')
    const id = await userId('caisse.agbalepedo@mmcg.tg')
    const u = await demoApi.saveUserPermissions(id, { 'transfers.view': true })
    const moved = await demoApi.saveUser({ ...u, role: 'stock_manager', store_id: null, keep_permissions: true })
    expect(moved.permission_overrides).toEqual({})
    const back = await demoApi.saveUserPermissions(id, { 'inventory.adjust': false })
    const cleared = await demoApi.saveUser({ ...back, role: 'cashier', store_id: u.store_id })
    expect(cleared.permission_overrides).toEqual({})
  })
})
