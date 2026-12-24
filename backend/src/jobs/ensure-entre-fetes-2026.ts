import type { MedusaContainer } from "@medusajs/framework/types"
import { ensureEntreFetes2026 } from "../scripts/seed-entre-fetes-2026"

/** Filet de sécurité : crée les promos −10 % manquantes. Inactif après le 1er janvier 2027. */
export default async function ensureEntreFetesJob(container: MedusaContainer) {
  try {
    await ensureEntreFetes2026({ container } as any)
  } catch (error: any) {
    console.error(`[Entre fêtes] Job : ${error?.message || error}`)
  }
}

export const config = {
  name: "ensure-entre-fetes-2026",
  schedule: "* * * * *",
}
