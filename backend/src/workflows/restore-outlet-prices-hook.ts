/**
 * Hook synchrone sur refreshCartItemsWorkflow.
 *
 * ─── Problème fondamental ───────────────────────────────────────────────────
 *
 * refreshCartItemsWorkflow appelle updateCartPromotionsWorkflow avec
 * PromotionActions.REPLACE à chaque mise à jour du panier (adresse,
 * livraison, promo…). Ce REPLACE :
 *   1. Supprime TOUS les adjustments existants
 *   2. Recalcule et recrée les adjustments via le moteur Medusa
 *   3. Medusa réapplique automatiquement OUTLET_50 sur les articles outlet
 *      (qui ont déjà leur remise dans unit_price → double déduction)
 *   4. Le moteur PO crée PO_GLOBAL_10 à -10% sur tous les items, y compris
 *      les articles Cavalier/LC Equestrian qui devraient être à -20%
 *
 * Nos subscribers cart.updated corrigeaient ça — de façon ASYNCHRONE.
 * Le storefront re-rendait AVANT qu'ils aient terminé → prix incorrects.
 *
 * ─── Solution ──────────────────────────────────────────────────────────────
 *
 * Ce hook s'exécute SYNCHRONEMENT dans le workflow, juste après
 * updateCartPromotionsWorkflow et avant que la réponse soit renvoyée
 * au storefront. Il consolide toute la logique métier de correction :
 *
 *   A. Outlet : supprime les adjustments + restaure unit_price si reseté
 *   B. Portes Ouvertes : retire PO des articles outlet/exclus, upgrade
 *      PO_GLOBAL_10 → -20% pour Cavalier/LC Equestrian
 *   C. Braderie : -15% sur sélections Cavalier/LC, puis -25% sur LC dès 3 articles LC
 *   D. Livraison gratuite : retire FREE_SHIPPING_75 si sous-total < 75€
 *   E. Bon cadeau : supprime les méthodes de livraison physiques si panier
 *      100% bons cadeau
 *
 * Les subscribers asynchrones restent en place comme filet de sécurité
 * pour les edge-cases déclenchés hors de refreshCartItemsWorkflow.
 */

import { refreshCartItemsWorkflow, createCartCreditLinesWorkflow } from "@medusajs/medusa/core-flows"
import { StepResponse } from "@medusajs/framework/workflows-sdk"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { ICartModuleService } from "@medusajs/framework/types"
import { resolveGiftCardFaceValueEuros } from "../utils/gift-card-amount"
import {
  expandCategoryHandles,
  isPoOctobrePeriod,
  outletPriceSync,
  PO_OCTOBRE_CODE,
  PO_OCTOBRE_CAVALIER_PERCENT,
  type CategoryNode,
} from "../utils/portes-ouvertes-octobre"
import {
  FERMETURE_NOV_CODE,
  FERMETURE_NOV_PERCENT,
  isFermetureNovEligible,
  isFermetureNovPeriod,
} from "../utils/fermeture-novembre"
import {
  currentEntreFetesWindow,
  ENTRE_FETES_CODES,
  ENTRE_FETES_PERCENT,
} from "../utils/entre-fetes"
import {
  BLACK_WEEK_CODES,
  blackWeekAdjustmentsActive,
  planBlackWeekAdjustments,
} from "../utils/black-week"

// ─── Constantes PO ──────────────────────────────────────────────────────────
const PO_CODE = "PO_GLOBAL_10"
const PO_CAVALIER_CODE = "PO_CAVALIER_20"
const PO_LC_CODE = "PO_LC_20"
const ALL_PO_CODES = new Set([PO_CODE, PO_CAVALIER_CODE, PO_LC_CODE])
const KNOWN_AUTO_CODES = new Set([
  PO_CODE, PO_CAVALIER_CODE, PO_LC_CODE,
  "BRADERIE_15", "BRADERIE_LC_25",
  "SOLDE_LC_15", "SOLDE_CAVALIER_25", "SOLDE_CAVALIER_30", "SOLDE_OUTLET_60",
  "OUTLET_50", "FREE_SHIPPING_75", "PAQUES_10",
  PO_OCTOBRE_CODE,
  FERMETURE_NOV_CODE,
  ...ENTRE_FETES_CODES,
  ...BLACK_WEEK_CODES,
])
const PO_START = new Date("2026-04-30T22:00:00.000Z")
const PO_END   = new Date("2026-05-09T21:59:59.000Z")
const CAVALIER_HANDLES = new Set(["cavalier"])
const LC_HANDLES = new Set(["lc-equestrian", "lc_equestrian", "la-cabrade"])
const EXCLUDED_HANDLES = new Set([
  "tondeuses-et-peignes",
  "complements-alimentaires", "compléments-alimentaires",
  "systeme-renal", "systeme-circulatoire", "systeme-lymphatique",
  "immunite", "systeme-locomoteur", "systeme-hepatique", "système-hépatique",
  "systeme-digestif", "système-digestif",
  "vitamines-et-mineraux", "vitamines-et-minéraux",
  "muscles-et-recuperation", "muscles,-récupérations-et-performance",
  "metabolisme", "métabolisme",
  "sabots", "sabots-et-crins", "sabots,-robe-et-crins",
  "systeme-respiratoire", "système-respiratoire",
  "nervosite-et-comportement", "nervosité-et-comportement",
  "criniere", "soins-robe-et-criniere",
  "selles", "selles-sur-mesure",
])

// ─── Constantes Braderie ────────────────────────────────────────────────────
const BRADERIE_CODE = "BRADERIE_15"
const BRADERIE_LC_25_CODE = "BRADERIE_LC_25"
const ALL_BRADERIE_CODES = new Set([BRADERIE_CODE, BRADERIE_LC_25_CODE])
const BRADERIE_START = new Date("2026-06-18T22:00:00.000Z")
const BRADERIE_END = new Date("2026-06-21T07:00:00.000Z")
const BRADERIE_CAVALIER_HANDLES = new Set([
  "concours",
  "pantalons",
  "sweats-et-pulls",
  "t-shirts-et-polos",
  "vestes",
])
const BRADERIE_LC_HANDLES = new Set(["lc-equestrian"])
const BRADERIE_LC_COLLECTION_HANDLES = new Set(["lc-equestrian"])

// ─── Constantes Soldes Été 2026 ──────────────────────────────────────────────
// 30 juin 00:00 BEL (29 juin 22:00 UTC) → 31 juillet 23:59 BEL (31 juillet 21:59 UTC)
const SOLDE_CODE = "SOLDE_LC_15"
const SOLDE_CAVALIER_CODE = "SOLDE_CAVALIER_30"
const ALL_SOLDE_CODES = new Set([SOLDE_CODE, SOLDE_CAVALIER_CODE])
const SOLDE_START = new Date("2026-06-29T22:00:00.000Z")
const SOLDE_END = new Date("2026-07-31T21:59:59.000Z")
// Handles des catégories Cavalier ciblées (parents — subtree collecté dans le hook)
const SOLDE_CAVALIER_PARENT_HANDLES = new Set([
  "concours",
  "pantalons",
  "sweats-et-pulls",
  "t-shirts-et-polos",
  "vestes",
])
const SOLDE_LC_HANDLES = new Set(["lc-equestrian"])
// Remise outlet Soldes : 60% au lieu des 50% habituels
const SOLDE_OUTLET_TARGET_PCT = 0.60

const FREE_SHIPPING_THRESHOLD = 75
const FREE_SHIPPING_PROMO_CODE = "FREE_SHIPPING_75"

// ─── Constantes exonération TVA intracommunautaire ───────────────────────────
const VAT_RATE = 0.21
const VAT_EXEMPTION_REFERENCE = "intra_community_vat_exemption"

// ─── Constantes Aliments (retrait magasin uniquement) ────────────────────────
// Catégorie "Aliments" (sacs 20kg Bleu Roy, etc.) → uniquement retrait magasin
const PICKUP_ONLY_CATEGORY_IDS = new Set([
  "pcat_01KVX10SVGE92821F0Q6VSSQ5V", // Aliments (Bleu Roy 20kg+)
])
// ID de l'option "Retrait en point de dépôt (gratuit)"
const STORE_PICKUP_OPTION_ID = "so_01KJ7FA1BGT5DXBE8ZZ8SHP95A"

function isPortesOuvertesPeriod(): boolean {
  const now = new Date()
  return now >= PO_START && now <= PO_END
}

function isBraderiePeriod(): boolean {
  const now = new Date()
  return now >= BRADERIE_START && now <= BRADERIE_END
}

function isSoldePeriod(): boolean {
  const now = new Date()
  return now >= SOLDE_START && now <= SOLDE_END
}

const BLACK_WEEK_CATALOG_TTL_MS = 5 * 60 * 1000
let blackWeekCatalogCache: { at: number; nodes: CategoryNode[] } | null = null

/** Arbre des catégories, mis en cache 5 min pour ne pas recharger tout le catalogue à chaque panier. */
async function loadBlackWeekCatalog(container: any, productModule: any): Promise<CategoryNode[]> {
  const now = Date.now()
  if (blackWeekCatalogCache && now - blackWeekCatalogCache.at < BLACK_WEEK_CATALOG_TTL_MS) {
    return blackWeekCatalogCache.nodes
  }
  let catalog: CategoryNode[] = []
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
    const { data: categories } = await query.graph({
      entity: "product_category",
      fields: ["id", "handle", "parent_category_id"],
      pagination: { skip: 0, take: 1000 },
    })
    catalog = (categories ?? []) as CategoryNode[]
  } catch {
    catalog = []
  }
  if (catalog.length === 0) {
    catalog = await productModule.listProductCategories({}, { take: 1000 }).catch(() => [])
  }
  if (catalog.length > 0) {
    blackWeekCatalogCache = { at: now, nodes: catalog }
  }
  return catalog
}

/**
 * Montant HT d'une remise de line item adjustment.
 *
 * ⚠️  Les adjustments Medusa sont créés avec is_tax_inclusive: false (défaut).
 * Dans ce cas, Medusa interprète le montant comme HT et recalcule automatiquement
 * la TVA dessus : remise_TTC = amount_HT × (1 + taux_TVA).
 *
 * Pour obtenir une remise TTC = unitPriceTTC × pct, on doit passer le montant HT :
 *   amount_HT = (unitPriceTTC / 1.21) × pct × qty
 * → Medusa applique : amount_HT × 1.21 = unitPriceTTC × pct  ✓
 *
 * Taux TVA standard belge : 21% (valable pour tous les articles sellerie).
 */
const TAX_RATE_FACTOR = 1.21

function computeDiscountAmount(unitPriceTTC: number, qty: number, pct: number): number {
  return (unitPriceTTC / TAX_RATE_FACTOR) * pct * qty
}

function collectSubtreeIds(
  rootId: string,
  allCats: Array<{ id: string; parent_category_id?: string | null }>
): string[] {
  const ids: string[] = [rootId]
  for (const cat of allCats) {
    if (cat.parent_category_id === rootId) {
      ids.push(...collectSubtreeIds(cat.id, allCats))
    }
  }
  return ids
}

function isGiftCardItem(item: any): boolean {
  return !!(
    item.metadata?.is_gift_card ||
    String(item.product_title || item.title || "").toLowerCase().includes("bon cadeau") ||
    (item.variant_sku || "").startsWith("GC-")
  )
}

function isDigitalShippingMethod(sm: any): boolean {
  const name = (sm.name ?? "").toLowerCase()
  return name.includes("numérique") || name.includes("digital") || sm.data?.mode === "digital"
}

async function restoreGiftCardEuroPrices(
  cartModuleService: ICartModuleService,
  cartId: string,
  items: any[]
): Promise<void> {
  const gcToFix = items.filter((item: any) => {
    if (!isGiftCardItem(item)) return false
    const face = resolveGiftCardFaceValueEuros({
      sku: item.variant_sku,
      title: item.title || item.product_title,
      unitPrice: item.unit_price,
      metadataFaceValue: (item.metadata as any)?.face_value_euros,
    })
    if (face == null) return false
    return Math.abs(Number(item.unit_price ?? 0) - face) > 0.01
  })

  if (gcToFix.length === 0) return

  await Promise.all(
    gcToFix.map((item: any) => {
      const face = resolveGiftCardFaceValueEuros({
        sku: item.variant_sku,
        title: item.title || item.product_title,
        unitPrice: item.unit_price,
        metadataFaceValue: (item.metadata as any)?.face_value_euros,
      }) as number
      item.unit_price = face
      item.metadata = {
        ...((item.metadata as Record<string, unknown>) || {}),
        is_gift_card: true,
        face_value_euros: face,
      }
      return cartModuleService.updateLineItems(item.id, {
        unit_price: face,
        is_custom_price: true,
        metadata: item.metadata,
      })
    })
  )
  console.log(
    `[CartHook] Panier ${cartId} — bons cadeau: restauré ${gcToFix.length} unit_price en euros`
  )
}

// ─── Hook ───────────────────────────────────────────────────────────────────

refreshCartItemsWorkflow.hooks.beforeRefreshingPaymentCollection(
  async ({ input }, { container }) => {
    const cartId = input.cart_id
    if (!cartId) return new StepResponse(undefined)

    let cartModuleService: ICartModuleService
    let productModule: any
    try {
      cartModuleService = container.resolve(Modules.CART) as ICartModuleService
      productModule    = container.resolve(Modules.PRODUCT)
    } catch {
      return new StepResponse(undefined)
    }

    try {
      // Charger le panier avec items + shipping_methods
      const cart = await cartModuleService.retrieveCart(cartId, {
        relations: ["items", "shipping_methods"],
      })

      const items = (cart.items ?? []) as any[]
      if (items.length === 0) return new StepResponse(undefined)

      await restoreGiftCardEuroPrices(cartModuleService, cartId, items)

      const allItemIds = items.map((i: any) => i.id)

      // ── A. OUTLET ────────────────────────────────────────────────────────

      const outletItems = items.filter((i: any) => i.metadata?.outlet_discount === true)

      if (outletItems.length > 0) {
        const outletItemIds = outletItems.map((i: any) => i.id)

        // Supprimer les adjustments sur les articles outlet
        const outletAdjs = await (cartModuleService as any)
          .listLineItemAdjustments({ item_id: outletItemIds }, { take: 200 })
          .catch(() => [])

        if (outletAdjs?.length > 0) {
          await (cartModuleService as any).deleteLineItemAdjustments(
            outletAdjs.map((a: any) => a.id)
          )
          console.log(
            `[CartHook] Panier ${cartId} — outlet: supprimé ${outletAdjs.length} adjustment(s)`
          )
        }

        // Aligner unit_price sur le % outlet en vigueur (50 %, ou 60 % pendant
        // les PO d'octobre). La remise outlet vit dans le prix, pas dans un adjustment.
        const toSync = outletItems.filter((item: any) => outletPriceSync(item) != null)

        if (toSync.length > 0) {
          await Promise.all(
            toSync.map((item: any) => {
              const patch = outletPriceSync(item)!
              item.unit_price = patch.unit_price
              item.compare_at_unit_price = patch.compare_at_unit_price
              item.metadata = patch.metadata
              return cartModuleService.updateLineItems(item.id, patch)
            })
          )
          console.log(
            `[CartHook] Panier ${cartId} — outlet: prix aligné pour ${toSync.length} article(s)`
          )
        }

        // ── Soldes : remise outlet portée à -60% ─────────────────────────
        // OUTLET_50 ajuste à -50% via unit_price. Pendant les Soldes on ajoute
        // un adjustment de la différence (10% du prix original) pour atteindre -60%.
        // (Les adjustments précédents SOLDE_OUTLET_60 ont déjà été supprimés
        // en début de Block A avec tous les autres adjustments outlet.)
        if (isSoldePeriod()) {
          const outletExtraAdjs: any[] = []
          for (const item of outletItems) {
            const md = item.metadata as any
            if (!md?.outlet_original_price || !md?.outlet_discount_percent) continue
            const originalPrice = Number(md.outlet_original_price)
            const currentPct = Number(md.outlet_discount_percent) / 100
            if (SOLDE_OUTLET_TARGET_PCT <= currentPct + 0.001) continue
            const extraPct = SOLDE_OUTLET_TARGET_PCT - currentPct
            const qty = item.quantity ?? 1
            // Montant HT : Medusa (is_tax_inclusive:false) ajoute 21% → remise TTC correcte
            const extraAmt = Math.round((originalPrice / TAX_RATE_FACTOR) * extraPct * qty * 100) / 100
            if (extraAmt > 0.001) {
              outletExtraAdjs.push({
                item_id: item.id,
                amount: extraAmt,
                code: "SOLDE_OUTLET_60",
                description: "Soldes Été 2026 −60%",
              })
            }
          }
          if (outletExtraAdjs.length > 0) {
            await (cartModuleService as any).addLineItemAdjustments(outletExtraAdjs)
            console.log(
              `[CartHook] Panier ${cartId} — Soldes outlet -60%: +${outletExtraAdjs.length} adjustment(s)`
            )
          }
        }
      }

      // ── B. PORTES OUVERTES ───────────────────────────────────────────────

      const allAdjs: any[] = await (cartModuleService as any)
        .listLineItemAdjustments({ item_id: allItemIds }, { take: 500 })
        .catch(() => [])

      const poAdjs = allAdjs.filter((a: any) => a.code && ALL_PO_CODES.has(a.code))

      if (poAdjs.length > 0) {
        const adjIdsToRemove: string[] = []
        const adjsToCreate: any[] = []
        const adjsToUpdate: any[] = []

        if (!isPortesOuvertesPeriod()) {
          // Hors période → tout supprimer
          await (cartModuleService as any).deleteLineItemAdjustments(
            poAdjs.map((a: any) => a.id)
          )
          console.log(
            `[CartHook] Panier ${cartId} — PO hors période: supprimé ${poAdjs.length} adjustment(s)`
          )
        } else {
          // En période : vérifier non-cumul avec code manuel
          const hasManualCode = allAdjs.some(
            (a: any) => a.code && !KNOWN_AUTO_CODES.has(a.code)
          )
          if (hasManualCode) {
            await (cartModuleService as any).deleteLineItemAdjustments(
              poAdjs.map((a: any) => a.id)
            )
            console.log(
              `[CartHook] Panier ${cartId} — PO: code manuel détecté, supprimé ${poAdjs.length} adjustment(s)`
            )
          } else {
            // Charger les catégories des produits qui ont des adjustments PO
            const poAdjsByItem = new Map<string, any[]>()
            for (const adj of poAdjs) {
              if (!adj.item_id) continue
              const list = poAdjsByItem.get(adj.item_id) ?? []
              list.push(adj)
              poAdjsByItem.set(adj.item_id, list)
            }

            const productIds = [
              ...new Set(
                items
                  .filter((i: any) => poAdjsByItem.has(i.id) && i.product_id)
                  .map((i: any) => i.product_id)
              ),
            ] as string[]

            const productCategoryHandles = new Map<string, string[]>()
            if (productIds.length > 0) {
              const products: any[] = await productModule
                .listProducts({ id: productIds }, { relations: ["categories"], select: ["id"] })
                .catch(() => [])
              for (const p of products) {
                productCategoryHandles.set(
                  p.id,
                  (p.categories ?? []).map((c: any) => (c.handle ?? "").toLowerCase())
                )
              }
            }

            for (const item of items) {
              const itemAdjs = poAdjsByItem.get(item.id)
              if (!itemAdjs?.length) continue

              const isOutlet =
                item.metadata?.outlet_discount === true ||
                (item.compare_at_unit_price != null &&
                  Number(item.compare_at_unit_price) > Number(item.unit_price ?? 0) + 0.01)

              const handles = item.product_id
                ? (productCategoryHandles.get(item.product_id) ?? [])
                : []

              const isExcluded  = handles.some((h: string) => EXCLUDED_HANDLES.has(h))
              const isCavalier  = handles.some((h: string) => CAVALIER_HANDLES.has(h))
              const isLC        = handles.some((h: string) => LC_HANDLES.has(h))

              const globalAdjs   = itemAdjs.filter((a: any) => a.code === PO_CODE)
              const cavalierAdjs = itemAdjs.filter((a: any) => a.code === PO_CAVALIER_CODE)
              const lcAdjs       = itemAdjs.filter((a: any) => a.code === PO_LC_CODE)

              const unitPrice = Number(item.unit_price ?? 0)
              const qty = item.quantity ?? 1

              if (isOutlet || isExcluded) {
                for (const a of itemAdjs) adjIdsToRemove.push(a.id)
                continue
              }

              if (isCavalier || isLC) {
                const targetCode = isCavalier ? PO_CAVALIER_CODE : PO_LC_CODE
                const targetDesc = isCavalier
                  ? "Portes Ouvertes 2026 − −20% Cavalier"
                  : "Portes Ouvertes 2026 − −20% LC Equestrian"
                const expectedHT = computeDiscountAmount(unitPrice, qty, 0.20)
                const eps = 0.001

                const wrongAdjs = isCavalier ? lcAdjs : cavalierAdjs
                for (const a of wrongAdjs) adjIdsToRemove.push(a.id)
                const correctAdjs = isCavalier ? cavalierAdjs : lcAdjs
                for (const a of correctAdjs) adjIdsToRemove.push(a.id)

                if (globalAdjs.length > 0) {
                  const adj = globalAdjs[0]
                  const current = Number(adj.amount ?? 0)
                  if (Math.abs(current - expectedHT) > eps || adj.code !== targetCode) {
                    adjsToUpdate.push({
                      id: adj.id,
                      amount: Math.abs(current - expectedHT) > eps ? expectedHT : undefined,
                      code: targetCode,
                      description: targetDesc,
                    })
                  }
                  for (let i = 1; i < globalAdjs.length; i++) {
                    adjIdsToRemove.push(globalAdjs[i].id)
                  }
                } else {
                  adjsToCreate.push({
                    item_id: item.id,
                    amount: expectedHT,
                    code: targetCode,
                    description: targetDesc,
                  })
                }
                continue
              }

              // Article normal: garantir PO_GLOBAL_10 au bon montant HT
              for (const a of cavalierAdjs) adjIdsToRemove.push(a.id)
              for (const a of lcAdjs) adjIdsToRemove.push(a.id)

              const expectedGlobalHT = computeDiscountAmount(unitPrice, qty, 0.10)
              let globalKept = false
              for (const adj of globalAdjs) {
                const current = Number(adj.amount ?? 0)
                if (!globalKept && Math.abs(current - expectedGlobalHT) < 0.001) {
                  globalKept = true
                } else {
                  adjIdsToRemove.push(adj.id)
                }
              }
              if (!globalKept && unitPrice > 0) {
                adjsToCreate.push({
                  item_id: item.id,
                  amount: expectedGlobalHT,
                  code: PO_CODE,
                  description: "Portes Ouvertes 2026 − −10%",
                })
              }
            }

            if (adjIdsToRemove.length > 0) {
              await (cartModuleService as any).deleteLineItemAdjustments(adjIdsToRemove)
            }
            if (adjsToUpdate.length > 0) {
              await (cartModuleService as any).updateLineItemAdjustments(adjsToUpdate)
            }
            if (adjsToCreate.length > 0) {
              await (cartModuleService as any).addLineItemAdjustments(adjsToCreate)
            }
            if (adjIdsToRemove.length + adjsToUpdate.length + adjsToCreate.length > 0) {
              console.log(
                `[CartHook] Panier ${cartId} — PO: -${adjIdsToRemove.length} / upd ${adjsToUpdate.length} / +${adjsToCreate.length}`
              )
            }
          }
        }
      }

      // ── B-oct. PORTES OUVERTES OCTOBRE 2026 ─────────────────────────────
      // −20 % sur toute la catégorie Cavalier, sous-catégories comprises.
      // La promo Medusa peut ne cibler que la racine « cavalier » : on crée
      // donc l'adjustment ici pour les produits rattachés à un enfant
      // (ex. veste dans « vestes »). L'outlet reste dans unit_price.

      const poOctAdjs = allAdjs.filter((a: any) => a.code === PO_OCTOBRE_CODE)
      const poOctByItem = new Map<string, any[]>()
      for (const adj of poOctAdjs) {
        if (!adj.item_id) continue
        const list = poOctByItem.get(adj.item_id) ?? []
        list.push(adj)
        poOctByItem.set(adj.item_id, list)
      }

      if (!isPoOctobrePeriod()) {
        if (poOctAdjs.length > 0) {
          await (cartModuleService as any).deleteLineItemAdjustments(
            poOctAdjs.map((a: any) => a.id)
          )
          console.log(
            `[CartHook] Panier ${cartId} — PO octobre hors période: supprimé ${poOctAdjs.length} adjustment(s)`
          )
        }
      } else {
        const hasManualCode = allAdjs.some(
          (a: any) => a.code && !KNOWN_AUTO_CODES.has(a.code)
        )
        if (hasManualCode) {
          if (poOctAdjs.length > 0) {
            await (cartModuleService as any).deleteLineItemAdjustments(
              poOctAdjs.map((a: any) => a.id)
            )
            console.log(
              `[CartHook] Panier ${cartId} — PO octobre: code manuel détecté, supprimé ${poOctAdjs.length} adjustment(s)`
            )
          }
        } else {
          let categoryCatalog: CategoryNode[] = []
          const productCategories = new Map<string, Array<{ id: string; handle?: string | null }>>()
          const productIds = [
            ...new Set(items.map((i: any) => i.product_id).filter(Boolean)),
          ] as string[]
          try {
            const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
            const { data: categories } = await query.graph({
              entity: "product_category",
              fields: ["id", "handle", "parent_category_id"],
              pagination: { skip: 0, take: 1000 },
            })
            categoryCatalog = (categories ?? []) as CategoryNode[]
          } catch {
            categoryCatalog = []
          }
          if (categoryCatalog.length === 0) {
            categoryCatalog = await productModule
              .listProductCategories({}, { take: 1000 })
              .catch(() => [])
          }

          if (productIds.length > 0) {
            try {
              const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
              const { data: products } = await query.graph({
                entity: "product",
                fields: ["id", "categories.id", "categories.handle"],
                filters: { id: productIds },
              })
              for (const product of products ?? []) {
                productCategories.set(
                  product.id,
                  (product.categories ?? []).map((c: any) => ({
                    id: c.id,
                    handle: c.handle,
                  }))
                )
              }
            } catch {
              // fallback plus bas
            }
            const missing = productIds.filter((id) => !productCategories.has(id))
            if (missing.length > 0) {
              const listed: any[] = await productModule
                .listProducts({ id: missing }, { relations: ["categories"] })
                .catch(() => [])
              for (const product of listed ?? []) {
                productCategories.set(
                  product.id,
                  (product.categories ?? []).map((c: any) => ({
                    id: c.id,
                    handle: c.handle,
                  }))
                )
              }
            }
          }

          const octIdsToRemove: string[] = []
          const octToUpdate: any[] = []
          const octToCreate: any[] = []
          const canClassify = categoryCatalog.length > 0

          for (const item of items) {
            if (isGiftCardItem(item)) continue
            const itemAdjs = poOctByItem.get(item.id) ?? []
            const cats = item.product_id
              ? productCategories.get(item.product_id) ?? []
              : []
            const handles = expandCategoryHandles(cats, categoryCatalog).map((h) =>
              h.toLowerCase()
            )
            const inCavalier = handles.includes("cavalier")
            const isOutlet =
              item.metadata?.outlet_discount === true ||
              handles.some((h) => h.startsWith("outlet"))

            // Sans arbre de catégories, on ne retire pas une remise déjà posée.
            if (!canClassify) continue

            if (isOutlet || !inCavalier) {
              for (const adj of itemAdjs) octIdsToRemove.push(adj.id)
              continue
            }

            const unitPrice = Number(item.unit_price ?? 0)
            const qty = item.quantity ?? 1
            if (unitPrice <= 0) continue
            const expectedHT = computeDiscountAmount(
              unitPrice,
              qty,
              PO_OCTOBRE_CAVALIER_PERCENT / 100
            )
            if (itemAdjs.length === 0) {
              octToCreate.push({
                item_id: item.id,
                amount: expectedHT,
                code: PO_OCTOBRE_CODE,
                description: "Portes Ouvertes octobre 2026 −20% Cavalier",
              })
              continue
            }
            const first = itemAdjs[0]
            const current = Number(first.amount ?? 0)
            if (Math.abs(current - expectedHT) > 0.001) {
              octToUpdate.push({
                id: first.id,
                amount: expectedHT,
                code: PO_OCTOBRE_CODE,
                description: "Portes Ouvertes octobre 2026 −20% Cavalier",
              })
            }
            for (let i = 1; i < itemAdjs.length; i++) octIdsToRemove.push(itemAdjs[i].id)
          }

          if (octIdsToRemove.length > 0) {
            await (cartModuleService as any).deleteLineItemAdjustments(octIdsToRemove)
          }
          if (octToUpdate.length > 0) {
            await (cartModuleService as any).updateLineItemAdjustments(octToUpdate)
          }
          if (octToCreate.length > 0) {
            await (cartModuleService as any).addLineItemAdjustments(octToCreate)
          }
          if (octIdsToRemove.length + octToUpdate.length + octToCreate.length > 0) {
            console.log(
              `[CartHook] Panier ${cartId} — PO octobre: -${octIdsToRemove.length} / upd ${octToUpdate.length} / +${octToCreate.length}`
            )
          }
        }
      }

      // ── B-nov. FERMETURE MAGASIN NOVEMBRE 2026 (−10 %) ──────────────────
      // −10 % sur tout le site du 9 au 11 novembre, hors compléments
      // alimentaires, tondeuses, outlet et bons cadeau. Promo Medusa globale
      // FERMETURE_NOV_10 : ce bloc retire les articles exclus, crée la remise
      // si le moteur ne l'a pas posée et corrige le montant HT.
      // Même traitement pour l'offre entre les fêtes (25–28 décembre 2026 et
      // 1er janvier 2027) : mêmes exclusions, seuls le code et les dates changent.
      {
        const entreFetes = currentEntreFetesWindow()
        const flatPromo = entreFetes
          ? {
              code: entreFetes.code,
              percent: ENTRE_FETES_PERCENT,
              description: "Offre entre les fêtes −10%",
            }
          : isFermetureNovPeriod()
            ? {
                code: FERMETURE_NOV_CODE,
                percent: FERMETURE_NOV_PERCENT,
                description: "Fermeture magasin −10%",
              }
            : null
        const novAdjs = allAdjs.filter(
          (a: any) => a.code === FERMETURE_NOV_CODE || ENTRE_FETES_CODES.has(a.code)
        )
        const novByItem = new Map<string, any[]>()
        for (const adj of novAdjs) {
          if (!adj.item_id) continue
          const list = novByItem.get(adj.item_id) ?? []
          list.push(adj)
          novByItem.set(adj.item_id, list)
        }
        const hasManualCode = allAdjs.some(
          (a: any) => a.code && !KNOWN_AUTO_CODES.has(a.code)
        )

        if (!flatPromo || hasManualCode) {
          if (novAdjs.length > 0) {
            await (cartModuleService as any).deleteLineItemAdjustments(
              novAdjs.map((a: any) => a.id)
            )
            console.log(
              `[CartHook] Panier ${cartId} — promo −10 %: ${hasManualCode ? "code manuel" : "hors période"}, supprimé ${novAdjs.length} adjustment(s)`
            )
          }
        } else {
          let catalog: CategoryNode[] = []
          const productCats = new Map<string, Array<{ id: string; handle?: string | null }>>()
          const productIds = [
            ...new Set(items.map((i: any) => i.product_id).filter(Boolean)),
          ] as string[]
          try {
            const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
            const { data: categories } = await query.graph({
              entity: "product_category",
              fields: ["id", "handle", "parent_category_id"],
              pagination: { skip: 0, take: 1000 },
            })
            catalog = (categories ?? []) as CategoryNode[]
            if (productIds.length > 0) {
              const { data: products } = await query.graph({
                entity: "product",
                fields: ["id", "categories.id", "categories.handle"],
                filters: { id: productIds },
              })
              for (const product of products ?? []) {
                productCats.set(
                  product.id,
                  (product.categories ?? []).map((c: any) => ({ id: c.id, handle: c.handle }))
                )
              }
            }
          } catch {
            // fallback ci-dessous
          }
          if (catalog.length === 0) {
            catalog = await productModule.listProductCategories({}, { take: 1000 }).catch(() => [])
          }
          const missing = productIds.filter((id) => !productCats.has(id))
          if (missing.length > 0) {
            const listed: any[] = await productModule
              .listProducts({ id: missing }, { relations: ["categories"] })
              .catch(() => [])
            for (const product of listed ?? []) {
              productCats.set(
                product.id,
                (product.categories ?? []).map((c: any) => ({ id: c.id, handle: c.handle }))
              )
            }
          }

          const toRemove: string[] = []
          const toUpdate: any[] = []
          const toCreate: any[] = []
          const canClassify = catalog.length > 0
          const { code: flatCode, percent: flatPercent, description } = flatPromo

          for (const item of items) {
            const itemAdjs = novByItem.get(item.id) ?? []
            if (isGiftCardItem(item)) {
              for (const adj of itemAdjs) toRemove.push(adj.id)
              continue
            }
            // Sans arbre de catégories on ne peut pas exclure : on ne touche à rien.
            if (!canClassify) continue

            const cats = item.product_id ? productCats.get(item.product_id) ?? [] : []
            const handles = expandCategoryHandles(cats, catalog)
            const isOutlet = item.metadata?.outlet_discount === true
            if (!isFermetureNovEligible(handles, isOutlet)) {
              for (const adj of itemAdjs) toRemove.push(adj.id)
              continue
            }

            const unitPrice = Number(item.unit_price ?? 0)
            const qty = item.quantity ?? 1
            if (unitPrice <= 0) continue
            const expectedHT = computeDiscountAmount(unitPrice, qty, flatPercent / 100)
            if (itemAdjs.length === 0) {
              toCreate.push({ item_id: item.id, amount: expectedHT, code: flatCode, description })
              continue
            }
            const first = itemAdjs[0]
            if (first.code !== flatCode || Math.abs(Number(first.amount ?? 0) - expectedHT) > 0.001) {
              toUpdate.push({ id: first.id, amount: expectedHT, code: flatCode, description })
            }
            for (let i = 1; i < itemAdjs.length; i++) toRemove.push(itemAdjs[i].id)
          }

          if (toRemove.length > 0) {
            await (cartModuleService as any).deleteLineItemAdjustments(toRemove)
          }
          if (toUpdate.length > 0) {
            await (cartModuleService as any).updateLineItemAdjustments(toUpdate)
          }
          if (toCreate.length > 0) {
            await (cartModuleService as any).addLineItemAdjustments(toCreate)
          }
          if (toRemove.length + toUpdate.length + toCreate.length > 0) {
            console.log(
              `[CartHook] Panier ${cartId} — promo −10 %: -${toRemove.length} / upd ${toUpdate.length} / +${toCreate.length}`
            )
          }
        }
      }

      // ── B-bw. BLACK WEEK 2026 (23–30 novembre) ──────────────────────────
      // Vêtements −20 %. Couvertures −20 %, −30 % dès que la quantité de
      // couvertures (hors outlet) atteint 2. L'outlet reste dans unit_price
      // (60 % cette semaine) : aucun adjustment, même si l'article est aussi
      // un vêtement. Montants réécrits en HT.
      {
        const bwAdjs = allAdjs.filter((a: any) => a.code && BLACK_WEEK_CODES.has(a.code))
        const hasManualCode = allAdjs.some(
          (a: any) => a.code && !KNOWN_AUTO_CODES.has(a.code)
        )
        const apply = blackWeekAdjustmentsActive() && !hasManualCode

        if (!apply) {
          if (bwAdjs.length > 0) {
            await (cartModuleService as any).deleteLineItemAdjustments(
              bwAdjs.map((a: any) => a.id)
            )
            console.log(
              `[CartHook] Panier ${cartId} — Black Week ${hasManualCode ? "code manuel" : "inactive"}: supprimé ${bwAdjs.length} adjustment(s)`
            )
          }
        } else {
          const catalog = await loadBlackWeekCatalog(container, productModule)
          const productCats = new Map<string, Array<{ id: string; handle?: string | null }>>()
          const productIds = [
            ...new Set(items.map((i: any) => i.product_id).filter(Boolean)),
          ] as string[]
          if (productIds.length > 0) {
            try {
              const query = container.resolve(ContainerRegistrationKeys.QUERY) as any
              const { data: products } = await query.graph({
                entity: "product",
                fields: ["id", "categories.id", "categories.handle"],
                filters: { id: productIds },
              })
              for (const product of products ?? []) {
                productCats.set(
                  product.id,
                  (product.categories ?? []).map((c: any) => ({ id: c.id, handle: c.handle }))
                )
              }
            } catch {
              // fallback ci-dessous
            }
          }
          const missing = productIds.filter((id) => !productCats.has(id))
          if (missing.length > 0) {
            const listed: any[] = await productModule
              .listProducts({ id: missing }, { relations: ["categories"] })
              .catch(() => [])
            for (const product of listed ?? []) {
              productCats.set(
                product.id,
                (product.categories ?? []).map((c: any) => ({ id: c.id, handle: c.handle }))
              )
            }
          }

          // Sans arbre de catégories, on ne retire pas une remise déjà posée.
          if (catalog.length > 0) {
            const planned = planBlackWeekAdjustments({
              apply: true,
              items: items.map((item: any) => {
                const cats = item.product_id ? productCats.get(item.product_id) ?? [] : []
                const handles = expandCategoryHandles(cats, catalog)
                const isOutlet =
                  item.metadata?.outlet_discount === true ||
                  handles.some((handle) => handle.toLowerCase().startsWith("outlet"))
                return {
                  id: item.id,
                  unitPrice: Number(item.unit_price ?? 0),
                  quantity: item.quantity ?? 1,
                  handles,
                  isOutlet,
                  isGiftCard: isGiftCardItem(item),
                }
              }),
              existing: bwAdjs
                .filter((adjustment: any) => adjustment.item_id && adjustment.id)
                .map((adjustment: any) => ({
                  id: adjustment.id,
                  item_id: adjustment.item_id,
                  code: adjustment.code,
                  amount: Number(adjustment.amount ?? 0),
                })),
              amountFor: (unitPrice, quantity, percent) =>
                computeDiscountAmount(unitPrice, quantity, percent / 100),
            })

            if (planned.removeIds.length > 0) {
              await (cartModuleService as any).deleteLineItemAdjustments(planned.removeIds)
            }
            if (planned.updates.length > 0) {
              await (cartModuleService as any).updateLineItemAdjustments(planned.updates)
            }
            if (planned.creates.length > 0) {
              await (cartModuleService as any).addLineItemAdjustments(planned.creates)
            }
            if (planned.removeIds.length + planned.updates.length + planned.creates.length > 0) {
              console.log(
                `[CartHook] Panier ${cartId} — Black Week: -${planned.removeIds.length} / upd ${planned.updates.length} / +${planned.creates.length}`
              )
            }
          }
        }
      }

      // ── C. BRADERIE ──────────────────────────────────────────────────────

      const braderieAdjs = allAdjs.filter(
        (a: any) => a.code && ALL_BRADERIE_CODES.has(a.code)
      )

      if (braderieAdjs.length > 0) {
        const adjIdsToRemove: string[] = []
        const adjsToCreate: any[] = []
        const adjsToUpdate: any[] = []

        if (!isBraderiePeriod()) {
          await (cartModuleService as any).deleteLineItemAdjustments(
            braderieAdjs.map((a: any) => a.id)
          )
          console.log(
            `[CartHook] Panier ${cartId} — Braderie hors période: supprimé ${braderieAdjs.length} adjustment(s)`
          )
        } else {
          const hasManualCode = allAdjs.some(
            (a: any) => a.code && !KNOWN_AUTO_CODES.has(a.code)
          )

          if (hasManualCode) {
            await (cartModuleService as any).deleteLineItemAdjustments(
              braderieAdjs.map((a: any) => a.id)
            )
            console.log(
              `[CartHook] Panier ${cartId} — Braderie: code manuel détecté, supprimé ${braderieAdjs.length} adjustment(s)`
            )
          } else {
            const braderieAdjsByItem = new Map<string, any[]>()
            for (const adj of braderieAdjs) {
              if (!adj.item_id) continue
              const list = braderieAdjsByItem.get(adj.item_id) ?? []
              list.push(adj)
              braderieAdjsByItem.set(adj.item_id, list)
            }

            const productIds = [
              ...new Set(
                items
                  .filter((i: any) => braderieAdjsByItem.has(i.id) && i.product_id)
                  .map((i: any) => i.product_id)
              ),
            ] as string[]

            const allCategories: Array<{
              id: string
              handle?: string | null
              parent_category_id?: string | null
            }> = await productModule
              .listProductCategories(
                {},
                { select: ["id", "handle", "parent_category_id"], take: 500 }
              )
              .catch(() => [])

            const braderieCategoryIds = new Set<string>()
            const braderieLcCategoryIds = new Set<string>()
            for (const category of allCategories) {
              const handle = (category.handle ?? "").toLowerCase()
              if (BRADERIE_CAVALIER_HANDLES.has(handle)) {
                collectSubtreeIds(category.id, allCategories).forEach((id) =>
                  braderieCategoryIds.add(id)
                )
              }
              if (BRADERIE_LC_HANDLES.has(handle)) {
                collectSubtreeIds(category.id, allCategories).forEach((id) => {
                  braderieCategoryIds.add(id)
                  braderieLcCategoryIds.add(id)
                })
              }
            }

            const productEligibility = new Map<
              string,
              { eligible: boolean; lc: boolean }
            >()
            if (productIds.length > 0) {
              const products: any[] = await productModule
                .listProducts(
                  { id: productIds },
                  { relations: ["categories", "collection"], select: ["id"] }
                )
                .catch(() => [])

              for (const product of products) {
                const categoryIds = (product.categories ?? []).map((c: any) => c.id)
                const collectionHandle = (product.collection?.handle ?? "").toLowerCase()
                const isLcByCollection = BRADERIE_LC_COLLECTION_HANDLES.has(collectionHandle)
                const isLcByCategory = categoryIds.some((id: string) =>
                  braderieLcCategoryIds.has(id)
                )
                const isEligibleByCategory = categoryIds.some((id: string) =>
                  braderieCategoryIds.has(id)
                )

                productEligibility.set(product.id, {
                  eligible: isEligibleByCategory || isLcByCollection,
                  lc: isLcByCategory || isLcByCollection,
                })
              }
            }

            const lcQuantity = items.reduce((sum: number, item: any) => {
              if (!item.product_id) return sum
              if (!productEligibility.get(item.product_id)?.lc) return sum
              return sum + (item.quantity ?? 1)
            }, 0)
            const lcTierActive = lcQuantity >= 3

            for (const item of items) {
              const itemAdjs = braderieAdjsByItem.get(item.id)
              if (!itemAdjs?.length) continue

              const isOutlet =
                item.metadata?.outlet_discount === true ||
                (item.compare_at_unit_price != null &&
                  Number(item.compare_at_unit_price) > Number(item.unit_price ?? 0) + 0.01)

              const eligibility = item.product_id
                ? productEligibility.get(item.product_id)
                : undefined

              if (isOutlet || !eligibility?.eligible) {
                for (const adj of itemAdjs) adjIdsToRemove.push(adj.id)
                continue
              }

              const unitPrice = Number(item.unit_price ?? 0)
              const qty = item.quantity ?? 1
              const targetPercent = eligibility.lc && lcTierActive ? 0.25 : 0.15
              const targetCode = eligibility.lc && lcTierActive
                ? BRADERIE_LC_25_CODE
                : BRADERIE_CODE
              const targetDesc = eligibility.lc && lcTierActive
                ? "Braderie 2026 -25% LC dès 3 articles"
                : "Braderie 2026 -15%"
              const expectedHT = computeDiscountAmount(unitPrice, qty, targetPercent)
              const eps = 0.001

              const firstAdj = itemAdjs[0]
              const current = Number(firstAdj.amount ?? 0)
              if (
                Math.abs(current - expectedHT) > eps ||
                firstAdj.code !== targetCode ||
                firstAdj.description !== targetDesc
              ) {
                adjsToUpdate.push({
                  id: firstAdj.id,
                  amount: expectedHT,
                  code: targetCode,
                  description: targetDesc,
                })
              }
              for (let i = 1; i < itemAdjs.length; i++) {
                adjIdsToRemove.push(itemAdjs[i].id)
              }
            }

            if (adjIdsToRemove.length > 0) {
              await (cartModuleService as any).deleteLineItemAdjustments(adjIdsToRemove)
            }
            if (adjsToUpdate.length > 0) {
              await (cartModuleService as any).updateLineItemAdjustments(adjsToUpdate)
            }
            if (adjsToCreate.length > 0) {
              await (cartModuleService as any).addLineItemAdjustments(adjsToCreate)
            }
            if (adjIdsToRemove.length + adjsToUpdate.length + adjsToCreate.length > 0) {
              console.log(
                `[CartHook] Panier ${cartId} — Braderie: -${adjIdsToRemove.length} / upd ${adjsToUpdate.length} / +${adjsToCreate.length} (LC qty ${lcQuantity})`
              )
            }
          }
        }
      }

      // ── C-bis. SOLDES ÉTÉ 2026 ──────────────────────────────────────────
      // Code Medusa créé par seed-soldes-ete-2026.ts :
      //   SOLDE_LC_15  → promo globale -15% (filtrage par ce bloc)
      // Ce bloc :
      //   - retire SOLDE_LC_15 des articles non éligibles
      //   - garde -15% (SOLDE_LC_15) sur les articles LC Equestrian
      //   - monte à -30% (SOLDE_CAVALIER_30) sur les vêtements Cavalier ciblés
      //   - supprime l'adjustment sur les articles outlet (géré dans Block A)

      const soldesAdjs = allAdjs.filter(
        (a: any) => a.code && ALL_SOLDE_CODES.has(a.code)
      )

      if (soldesAdjs.length > 0) {
        const soldeAdjIdsToRemove: string[] = []
        const soldeAdjsToCreate: any[] = []
        const soldeAdjsToUpdate: any[] = []

        if (!isSoldePeriod()) {
          await (cartModuleService as any).deleteLineItemAdjustments(
            soldesAdjs.map((a: any) => a.id)
          )
          console.log(
            `[CartHook] Panier ${cartId} — Soldes hors période: supprimé ${soldesAdjs.length} adjustment(s)`
          )
        } else {
          const hasManualCode = allAdjs.some(
            (a: any) => a.code && !KNOWN_AUTO_CODES.has(a.code)
          )

          if (hasManualCode) {
            await (cartModuleService as any).deleteLineItemAdjustments(
              soldesAdjs.map((a: any) => a.id)
            )
            console.log(
              `[CartHook] Panier ${cartId} — Soldes: code manuel détecté, supprimé ${soldesAdjs.length} adjustment(s)`
            )
          } else {
            const soldesAdjsByItem = new Map<string, any[]>()
            for (const adj of soldesAdjs) {
              if (!adj.item_id) continue
              const list = soldesAdjsByItem.get(adj.item_id) ?? []
              list.push(adj)
              soldesAdjsByItem.set(adj.item_id, list)
            }

            const soldeProductIds = [
              ...new Set(
                items
                  .filter((i: any) => soldesAdjsByItem.has(i.id) && i.product_id)
                  .map((i: any) => i.product_id)
              ),
            ] as string[]

            // Charger toutes les catégories pour construire les arbres
            const allCategoriesForSoldes: Array<{
              id: string
              handle?: string | null
              parent_category_id?: string | null
            }> = await productModule
              .listProductCategories(
                {},
                { select: ["id", "handle", "parent_category_id"], take: 500 }
              )
              .catch(() => [])

            // Collecter les IDs Cavalier (parents ciblés + tous leurs enfants)
            const soldeCavalierCategoryIds = new Set<string>()
            const soldeLcCategoryIds = new Set<string>()
            for (const category of allCategoriesForSoldes) {
              const handle = (category.handle ?? "").toLowerCase()
              if (SOLDE_CAVALIER_PARENT_HANDLES.has(handle)) {
                collectSubtreeIds(category.id, allCategoriesForSoldes).forEach(
                  (id) => soldeCavalierCategoryIds.add(id)
                )
              }
              if (SOLDE_LC_HANDLES.has(handle)) {
                collectSubtreeIds(category.id, allCategoriesForSoldes).forEach(
                  (id) => soldeLcCategoryIds.add(id)
                )
              }
            }

            const soldeProductEligibility = new Map<
              string,
              { isCavalier: boolean; isLC: boolean }
            >()
            if (soldeProductIds.length > 0) {
              const soldeProducts: any[] = await productModule
                .listProducts(
                  { id: soldeProductIds },
                  { relations: ["categories", "collection"], select: ["id"] }
                )
                .catch(() => [])

              for (const product of soldeProducts) {
                const categoryIds = (product.categories ?? []).map((c: any) => c.id)
                const collectionHandle = (product.collection?.handle ?? "").toLowerCase()
                const isCavalier = categoryIds.some((id: string) =>
                  soldeCavalierCategoryIds.has(id)
                )
                const isLC =
                  categoryIds.some((id: string) => soldeLcCategoryIds.has(id)) ||
                  SOLDE_LC_HANDLES.has(collectionHandle)
                soldeProductEligibility.set(product.id, { isCavalier, isLC })
              }
            }

            for (const item of items) {
              const itemAdjs = soldesAdjsByItem.get(item.id)
              if (!itemAdjs?.length) continue

              const isOutlet =
                item.metadata?.outlet_discount === true ||
                (item.compare_at_unit_price != null &&
                  Number(item.compare_at_unit_price) > Number(item.unit_price ?? 0) + 0.01)

              if (isOutlet) {
                // Outlet : SOLDE_OUTLET_60 géré en Block A ; supprimer le reste
                for (const adj of itemAdjs) {
                  if (adj.code !== "SOLDE_OUTLET_60") soldeAdjIdsToRemove.push(adj.id)
                }
                continue
              }

              const eligibility = item.product_id
                ? soldeProductEligibility.get(item.product_id)
                : undefined

              if (!eligibility?.isCavalier && !eligibility?.isLC) {
                for (const adj of itemAdjs) soldeAdjIdsToRemove.push(adj.id)
                continue
              }

              const unitPrice = Number(item.unit_price ?? 0)
              const qty = item.quantity ?? 1
              // LC est prioritaire sur Cavalier : un article LC classé dans une sous-catégorie
              // Cavalier (pantalons-dame, vestes-dame…) reste à -15% et non à -25%.
              const targetPercent = eligibility.isLC ? 0.15 : 0.30
              const targetCode = eligibility.isLC ? SOLDE_CODE : SOLDE_CAVALIER_CODE
              const targetDesc = eligibility.isLC
                ? "Soldes Été 2026 −15% LC"
                : "Soldes Été 2026 −30% Cavalier"
              const expectedHT = computeDiscountAmount(unitPrice, qty, targetPercent)
              const eps = 0.001

              const firstAdj = itemAdjs[0]
              const current = Number(firstAdj.amount ?? 0)
              if (
                Math.abs(current - expectedHT) > eps ||
                firstAdj.code !== targetCode ||
                firstAdj.description !== targetDesc
              ) {
                soldeAdjsToUpdate.push({
                  id: firstAdj.id,
                  amount: expectedHT,
                  code: targetCode,
                  description: targetDesc,
                })
              }
              for (let i = 1; i < itemAdjs.length; i++) {
                soldeAdjIdsToRemove.push(itemAdjs[i].id)
              }
            }

            if (soldeAdjIdsToRemove.length > 0) {
              await (cartModuleService as any).deleteLineItemAdjustments(soldeAdjIdsToRemove)
            }
            if (soldeAdjsToUpdate.length > 0) {
              await (cartModuleService as any).updateLineItemAdjustments(soldeAdjsToUpdate)
            }
            if (soldeAdjsToCreate.length > 0) {
              await (cartModuleService as any).addLineItemAdjustments(soldeAdjsToCreate)
            }
            if (soldeAdjIdsToRemove.length + soldeAdjsToUpdate.length + soldeAdjsToCreate.length > 0) {
              console.log(
                `[CartHook] Panier ${cartId} — Soldes: -${soldeAdjIdsToRemove.length} / upd ${soldeAdjsToUpdate.length} / +${soldeAdjsToCreate.length}`
              )
            }
          }
        }
      }

      // ── D. LIVRAISON GRATUITE ────────────────────────────────────────────

      const subtotalEuros = items.reduce(
        (sum: number, i: any) => sum + Number(i.unit_price ?? 0) * (i.quantity ?? 1),
        0
      )

      if (subtotalEuros < FREE_SHIPPING_THRESHOLD) {
        const shippingMethods = (cart as any).shipping_methods ?? []
        const smIds = shippingMethods.map((sm: any) => sm.id)
        if (smIds.length > 0) {
          const smAdjs: any[] = await (cartModuleService as any)
            .listShippingMethodAdjustments({ shipping_method_id: smIds }, { take: 50 })
            .catch(() => [])
          const freeShipAdjIds = smAdjs
            .filter((a: any) => a.code === FREE_SHIPPING_PROMO_CODE)
            .map((a: any) => a.id)
          if (freeShipAdjIds.length > 0) {
            await (cartModuleService as any).deleteShippingMethodAdjustments(freeShipAdjIds)
            console.log(
              `[CartHook] Panier ${cartId} — livraison gratuite retirée (sous-total ${subtotalEuros.toFixed(2)}€ < ${FREE_SHIPPING_THRESHOLD}€)`
            )
          }
        }
      }

      // ── E. BON CADEAU : suppression livraison physique ───────────────────

      const giftCardOnly = items.length > 0 && items.every((i: any) => isGiftCardItem(i))
      if (giftCardOnly) {
        const shippingMethods = (cart as any).shipping_methods ?? []
        const physicalSmIds = shippingMethods
          .filter((sm: any) => !isDigitalShippingMethod(sm))
          .map((sm: any) => sm.id)
        if (physicalSmIds.length > 0) {
          await (cartModuleService as any).softDeleteShippingMethods(physicalSmIds)
          console.log(
            `[CartHook] Panier ${cartId} — 100% bons cadeau: supprimé ${physicalSmIds.length} méthode(s) physique(s)`
          )
        }
      }

      // ── F. ALIMENTS : retrait magasin uniquement ─────────────────────────
      // Les sacs d'aliments 20kg+ (catégorie "aliments") ne peuvent être
      // expédiés → seul le "Retrait en point de dépôt" est autorisé.

      const nonGcItems = items.filter((i: any) => !isGiftCardItem(i))
      let hasPickupOnlyItems = false

      if (nonGcItems.length > 0) {
        try {
          const query = container.resolve(ContainerRegistrationKeys.QUERY)
          const productIds = [
            ...new Set(
              nonGcItems.map((i: any) => i.product_id).filter(Boolean)
            ),
          ]

          // Même pattern que Block C : requêter les produits avec leurs catégories
          const { data: products } = await query.graph({
            entity: "product",
            fields: ["id", "categories.id"],
            filters: { id: productIds },
          })

          hasPickupOnlyItems = products.some((p: any) =>
            (p.categories ?? []).some((c: any) =>
              PICKUP_ONLY_CATEGORY_IDS.has(c.id)
            )
          )
        } catch {
          // En cas d'erreur de requête, ne pas bloquer le workflow
        }
      }

      // Mettre à jour le metadata uniquement si la valeur change
      const currentMeta = (cart.metadata as any) ?? {}
      if (currentMeta.has_pickup_only_items !== hasPickupOnlyItems) {
        await cartModuleService.updateCarts([
          {
            id: cartId,
            metadata: {
              ...currentMeta,
              has_pickup_only_items: hasPickupOnlyItems,
            },
          },
        ])
      }

      // Retirer toute méthode de livraison incompatible (non-retrait magasin)
      if (hasPickupOnlyItems) {
        const shippingMethods = (cart as any).shipping_methods ?? []
        const invalidSmIds = shippingMethods
          .filter(
            (sm: any) =>
              sm.shipping_option_id !== STORE_PICKUP_OPTION_ID
          )
          .map((sm: any) => sm.id)
        if (invalidSmIds.length > 0) {
          await (cartModuleService as any).softDeleteShippingMethods(
            invalidSmIds
          )
          console.log(
            `[CartHook] Panier ${cartId} — aliments: supprimé ${invalidSmIds.length} méthode(s) incompatible(s)`
          )
        }
      }

      // ── G. EXONÉRATION TVA INTRACOMMUNAUTAIRE ────────────────────────────
      // Clients professionnels hors Belgique avec numéro de TVA valide :
      // on déduit la TVA du total via une credit_line pour que le montant
      // Medusa (TTC) = montant Stripe (HT affiché). Sans ça, Medusa affiche
      // un "outstanding amount" égal à la TVA après chaque commande.

      const cartVatNumber = (cart.metadata as any)?.vat_number || null
      const cartCountry = (cart as any).shipping_address?.country_code?.toLowerCase()
      const isVatExempt = !!(cartVatNumber && cartCountry && cartCountry !== "be")

      if (isVatExempt) {
        try {
          // Calculer le sous-total TTC (items + livraison nette)
          const itemsTtc = items.reduce(
            (sum: number, i: any) => sum + Number(i.unit_price ?? 0) * (i.quantity ?? 1),
            0
          )
          const shippingMethods = (cart as any).shipping_methods ?? []
          const shippingNet = shippingMethods.reduce((sum: number, sm: any) => {
            const base = Number(sm.amount ?? 0)
            const adjReduction = (sm.adjustments ?? []).reduce(
              (s: number, a: any) => s + Number(a.amount ?? 0), 0
            )
            return sum + Math.max(0, base - adjReduction)
          }, 0)

          const totalTtc = itemsTtc + shippingNet
          const vatAmount = Math.round(totalTtc * (VAT_RATE / (1 + VAT_RATE)) * 100) / 100

          if (vatAmount > 0) {
            // Vérifier si une credit_line d'exonération existe déjà
            const { data: creditLines } = await (container.resolve(ContainerRegistrationKeys.QUERY) as any).graph({
              entity: "cart_credit_line",
              fields: ["id", "amount", "reference"],
              filters: { cart_id: cartId, reference: VAT_EXEMPTION_REFERENCE },
            }).catch(() => ({ data: [] }))

            const existingCL = (creditLines ?? []).find(
              (cl: any) => cl.reference === VAT_EXEMPTION_REFERENCE
            )

            if (!existingCL) {
              await createCartCreditLinesWorkflow(container).run({
                input: [
                  {
                    cart_id: cartId,
                    amount: vatAmount,
                    reference: VAT_EXEMPTION_REFERENCE,
                    reference_id: cartId,
                    metadata: { vat_number: cartVatNumber, country: cartCountry },
                  },
                ] as any,
              })
              console.log(
                `[CartHook] Panier ${cartId} — exonération TVA intracommunautaire: -${vatAmount}€ (${cartVatNumber})`
              )
            } else if (Math.abs(Number(existingCL.amount) - vatAmount) > 0.01) {
              // Montant VAT a changé (ajout d'articles) → mettre à jour
              await cartModuleService.updateCarts([
                { id: cartId, metadata: cart.metadata as any },
              ])
              console.log(
                `[CartHook] Panier ${cartId} — exonération TVA: montant mis à jour ${existingCL.amount}→${vatAmount}€`
              )
            }
          }
        } catch (vatErr: any) {
          console.warn(`[CartHook] Exonération TVA non appliquée: ${vatErr?.message}`)
        }
      }
    } catch (error: any) {
      console.error("[CartHook] Erreur:", error?.message)
    }

    return new StepResponse(undefined)
  }
)
