// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { demoApi, resetDemoData } from '@/data/demoApi'
import { DEMO_PASSWORD } from '@/data/seed'
import { homePath, NAV } from '@/components/layout/nav'
import type { Profile } from '@/types'
import { defaultRoleMatrix, delegateMayTouch, withRequiredViews } from '@/lib/permissions'

const login = (email: string) => demoApi.signIn(email, DEMO_PASSWORD)
const byEmail = async (email: string) => (await demoApi.listUsers()).find((u) => u.email === email)!

describe('gestion des comptes déléguée (démo)', { timeout: 20000 }, () => {
  let caisseAgb: Profile
  let caisseCac: Profile
  let superAdmin: Profile
  let stock: Profile

  beforeEach(async () => {
    localStorage.clear()
    resetDemoData()
    await login('admin@mmcg.tg')
    const m = await demoApi.getPermissions()
    await demoApi.saveRolePermissions('store_admin', [...m.matrix.store_admin, 'users.manage'])
    caisseAgb = await byEmail('caisse.agbalepedo@mmcg.tg')
    caisseCac = await byEmail('caisse.cacaveli@mmcg.tg')
    superAdmin = await byEmail('admin@mmcg.tg')
    stock = await byEmail('stock@mmcg.tg')
    const resp = await byEmail('resp.agbalepedo@mmcg.tg')
    await demoApi.saveUserPermissions(resp.id, { 'users.manage': true })
  })

  it('le délégué ne crée pas de compte', async () => {
    await login('admin.boutique@mmcg.tg')
    await expect(
      demoApi.saveUser({ first_name: 'Neuf', last_name: 'Compte', email: 'neuf@mmcg.tg', password: 'motdepasse', role: 'cashier', store_id: caisseAgb.store_id }),
    ).rejects.toThrow('Seul le Super Admin crée des comptes')
  })

  it('le délégué ne change pas de rôle', async () => {
    await login('admin.boutique@mmcg.tg')
    await expect(demoApi.saveUser({ ...caisseAgb, role: 'store_manager' })).rejects.toThrow('Seul le Super Admin attribue les rôles')
    await login('admin@mmcg.tg')
    expect((await byEmail('caisse.agbalepedo@mmcg.tg')).role).toBe('cashier')
  })

  it('le délégué modifie un compte de son périmètre', async () => {
    await login('admin.boutique@mmcg.tg')
    const out = await demoApi.saveUser({ ...caisseAgb, first_name: 'Nouveau', store_ids: [] })
    expect(out.first_name).toBe('Nouveau')
    expect(out.role).toBe('cashier')
    const admin = await byEmail('admin.boutique@mmcg.tg')
    const kept = await demoApi.saveUser({ ...admin, phone: '+228 90 00 00 00', store_ids: [] })
    expect(kept.store_ids).toEqual(admin.store_ids)
  })

  it('le délégué ne touche pas un Super Admin', async () => {
    await login('admin.boutique@mmcg.tg')
    const msg = 'Seul le Super Admin modifie un compte Super Admin'
    await expect(demoApi.saveUser({ ...superAdmin, first_name: 'Pirate' })).rejects.toThrow(msg)
    await expect(demoApi.setUserActive(superAdmin.id, false)).rejects.toThrow(msg)
    await expect(demoApi.deleteUser(superAdmin.id)).rejects.toThrow(msg)
  })

  it('hors périmètre refusé', async () => {
    const msg = 'Cet utilisateur est hors de votre périmètre'
    await login('admin.boutique@mmcg.tg')
    await expect(demoApi.saveUser({ ...stock, first_name: 'X' })).rejects.toThrow(msg)
    await login('resp.agbalepedo@mmcg.tg')
    await expect(demoApi.saveUser({ ...caisseCac, first_name: 'X' })).rejects.toThrow(msg)
    await expect(demoApi.setUserActive(caisseCac.id, false)).rejects.toThrow(msg)
    await expect(demoApi.deleteUser(caisseCac.id)).rejects.toThrow(msg)
    await expect(demoApi.saveUser({ ...caisseAgb, store_id: caisseCac.store_id })).rejects.toThrow(msg)
  })

  it('compte au périmètre plus large refusé', async () => {
    await login('resp.agbalepedo@mmcg.tg')
    const wide = (await demoApi.listUsers()).find((u) => u.email === 'admin.boutique@mmcg.tg')!
    await expect(demoApi.saveUser({ ...wide, password: 'nouveaumotdepasse' })).rejects.toThrow('Cet utilisateur est hors de votre périmètre')
    await expect(demoApi.setUserActive(wide.id, false)).rejects.toThrow('Cet utilisateur est hors de votre périmètre')
  })

  it('Gestionnaire Stock délégué : tout le réseau, liste comprise', async () => {
    await demoApi.saveUserPermissions(stock.id, { 'users.manage': true, pos: true, 'sales.view': true, 'returns.request': true })
    await login('stock@mmcg.tg')
    expect((await demoApi.listUsers()).length).toBeGreaterThan(1)
    const out = await demoApi.saveUser({ ...stock, first_name: 'Réseau' })
    expect(out.first_name).toBe('Réseau')
    await demoApi.saveUser({ ...caisseCac, phone: '+228 92' })
  })

  it('compte avec plus de droits refusé', async () => {
    const msg = 'Ce compte a des droits que vous n’avez pas : seul le Super Admin peut le modifier'
    await login('admin@mmcg.tg')
    await demoApi.saveUserPermissions(caisseAgb.id, { audit: true })
    await login('admin.boutique@mmcg.tg')
    await expect(demoApi.saveUser({ ...caisseAgb, password: 'nouveaumotdepasse' })).rejects.toThrow(msg)
    await expect(demoApi.setUserActive(caisseAgb.id, false)).rejects.toThrow(msg)
    await expect(demoApi.deleteUser(caisseAgb.id)).rejects.toThrow(msg)
    const me = (await demoApi.currentUser())!
    const target = (await demoApi.listUsers()).find((u) => u.id === caisseAgb.id)!
    expect(delegateMayTouch(me, target)).toBe('rights')
  })

  it('le délégué active, désactive et supprime dans son périmètre', async () => {
    await login('admin.boutique@mmcg.tg')
    await demoApi.setUserActive(caisseCac.id, false)
    await demoApi.setUserActive(caisseCac.id, true)
    await demoApi.deleteUser(caisseCac.id)
    expect((await demoApi.listUsers()).find((u) => u.id === caisseCac.id)!.deleted_at).toBeTruthy()
  })
})

describe('accueil et menu', () => {
  it('gérer les comptes ou les boutiques entraîne leur consultation', () => {
    const m = defaultRoleMatrix()
    expect(withRequiredViews('stock_manager', m, { 'users.manage': true })).toEqual({ 'users.manage': true, 'users.view': true })
    expect(withRequiredViews('cashier', m, { 'stores.edit': true })).toEqual({ 'stores.edit': true, 'stores.view': true })
  })

  it('homePath : tableau de bord, sinon première page permise, sinon null', () => {
    expect(homePath({ role: 'cashier', permissions: ['dashboard', 'pos'] }, 'demo')).toBe('/')
    expect(homePath({ role: 'cashier', permissions: ['sales.view'] }, 'demo')).toBe('/sales')
    expect(homePath({ role: 'cashier', permissions: ['customers.view'] }, 'supabase')).toBeNull()
    expect(homePath({ role: 'cashier', permissions: [] }, 'demo')).toBeNull()
  })

  it('Notifications et Paramètres ne dépendent d’aucun droit', () => {
    const compte = NAV.find((g) => g.title === 'Compte')!.items
    expect(compte.every((i) => i.permission === undefined)).toBe(true)
  })
})
