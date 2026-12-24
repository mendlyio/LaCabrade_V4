/**
 * Promotions automatiques « entre les fêtes » (−10 %) : 25–28 décembre 2026,
 * puis 1er janvier 2027. Voir utils/entre-fetes.ts pour les règles.
 *
 * Créées au démarrage (loader) et vérifiées chaque minute (job). Chaque campagne
 * a ses starts_at / ends_at : rien à activer ni à couper à la main.
 *
 * Usage manuel : npx medusa exec src/scripts/seed-entre-fetes-2026.ts
 */

import { ExecArgs } from "@medusajs/framework/types"
import {
  ApplicationMethodTargetType,
  ApplicationMethodType,
  ContainerRegistrationKeys,
  Modules,
  PromotionType,
} from "@medusajs/framework/utils"
import { ENTRE_FETES_PERCENT, ENTRE_FETES_WINDOWS } from "../utils/entre-fetes"

/** Crée les promos manquantes dont la période n'est pas terminée. */
export async function ensureEntreFetes2026({ container }: ExecArgs) {
  const now = new Date()
  const pending = ENTRE_FETES_WINDOWS.filter((w) => now <= w.end)
  if (pending.length === 0) return

  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const promotionModule = container.resolve(Modules.PROMOTION) as any
  const existing = await promotionModule.listPromotions({ code: pending.map((w) => w.code) })
  const existingCodes = new Set(existing.map((p: any) => p.code))

  for (const window of pending) {
    if (existingCodes.has(window.code)) continue

    // Campagne orpheline d'une création interrompue
    const orphans = await promotionModule
      .listCampaigns({ campaign_identifier: [window.campaignIdentifier] })
      .catch(() => [])
    if (orphans.length > 0) {
      await promotionModule.deleteCampaigns(orphans.map((c: any) => c.id))
    }

    await promotionModule.createPromotions([
      {
        code: window.code,
        type: PromotionType.STANDARD,
        is_automatic: true,
        status: "active",
        campaign: {
          name: window.campaignName,
          description: "−10 % sur le site, hors tondeuses et compléments alimentaires",
          campaign_identifier: window.campaignIdentifier,
          starts_at: window.start,
          ends_at: window.end,
        },
        application_method: {
          type: ApplicationMethodType.PERCENTAGE,
          target_type: ApplicationMethodTargetType.ITEMS,
          allocation: "each" as any,
          value: ENTRE_FETES_PERCENT,
          max_quantity: 100,
          apply_to_quantity: 1,
          // PAS de target_rules : le hook panier filtre les exclusions.
        },
        rules: [],
      } as any,
    ])
    logger.info(
      `[Entre fêtes] ${window.code} créée : ${window.start.toISOString()} → ${window.end.toISOString()}`
    )
  }
}

export default ensureEntreFetes2026
