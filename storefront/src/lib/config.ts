import Medusa from "@medusajs/js-sdk"
import { getMedusaBackendUrl } from "@lib/medusa-backend-url"
import { installMedusaFetchFallback } from "@lib/medusa-server-fetch"

installMedusaFetchFallback()

export const sdk = new Medusa({
  baseUrl: getMedusaBackendUrl(),
  debug: process.env.NODE_ENV === "development",
  publishableKey: process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY || "pk_", // Temporaire pour dev
})
