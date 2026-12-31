/**
 * URL Medusa :
 * - Navigateur : toujours NEXT_PUBLIC_MEDUSA_BACKEND_URL (domaine public)
 * - Serveur (SSR, middleware, Route Handlers, Server Actions) :
 *   MEDUSA_BACKEND_URL si défini (ex. http://backend.railway.internal:8080)
 *   sinon fallback public — aucun changement de comportement tant que la var n’est pas posée.
 *
 * Sur Railway, le trafic .railway.internal ne compte pas dans l’egress public.
 */
const DEFAULT_LOCAL = "http://localhost:9000"

function stripTrailingSlash(url: string): string {
  return url.replace(/\/$/, "")
}

export function getPublicMedusaBackendUrl(): string {
  const publicUrl = process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL?.trim()
  if (publicUrl) return stripTrailingSlash(publicUrl)
  return DEFAULT_LOCAL
}

/** URL privée / interne, uniquement si MEDUSA_BACKEND_URL est défini. */
export function getConfiguredPrivateMedusaBackendUrl(): string | null {
  const privateUrl = process.env.MEDUSA_BACKEND_URL?.trim()
  if (!privateUrl) return null
  return stripTrailingSlash(privateUrl)
}

/** URL à utiliser depuis le runtime Node / Edge (jamais le bundle client). */
export function getServerMedusaBackendUrl(): string {
  return getConfiguredPrivateMedusaBackendUrl() || getPublicMedusaBackendUrl()
}

/**
 * Pour modules partagés server+client (SDK Medusa).
 * Côté client, MEDUSA_BACKEND_URL n’est pas exposé → URL publique.
 */
export function getMedusaBackendUrl(): string {
  if (typeof window === "undefined") {
    return getServerMedusaBackendUrl()
  }
  return getPublicMedusaBackendUrl()
}
