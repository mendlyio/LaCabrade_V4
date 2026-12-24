import type { LoaderOptions } from "@medusajs/framework/types"
import { ensureEntreFetes2026 } from "../scripts/seed-entre-fetes-2026"

/**
 * Crée les promos « entre les fêtes » au démarrage du backend.
 * Une erreur ici ne bloque pas le serveur : le job réessaie chaque minute.
 */
export default async function ensureEntreFetesLoader({ container }: LoaderOptions) {
  try {
    await ensureEntreFetes2026({ container } as any)
  } catch (error: any) {
    console.error(`[Entre fêtes] Activation au démarrage reportée : ${error?.message || error}`)
  }
}
