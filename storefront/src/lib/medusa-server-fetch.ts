import net from "node:net"
import {
  getConfiguredPrivateMedusaBackendUrl,
  getPublicMedusaBackendUrl,
} from "./medusa-backend-url"

const CONNECT_TIMEOUT_MS = 1500
const CIRCUIT_COOLDOWN_MS = 30_000
const PROBE_CACHE_MS = 10_000

type CircuitState = {
  openUntil: number
  lastProbeOkAt: number
}

const circuit: CircuitState = {
  openUntil: 0,
  lastProbeOkAt: 0,
}

let originalFetch: typeof fetch | null = null

export function resetMedusaPrivateNetworkStateForTests() {
  circuit.openUntil = 0
  circuit.lastProbeOkAt = 0
}

export function getMedusaPrivateNetworkCircuitForTests() {
  return { ...circuit }
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.toString()
  return input.url
}

function rewriteOrigin(url: string, fromBase: string, toBase: string): string {
  if (url === fromBase) return toBase
  if (url.startsWith(`${fromBase}/`) || url.startsWith(`${fromBase}?`)) {
    return `${toBase}${url.slice(fromBase.length)}`
  }
  try {
    const parsed = new URL(url)
    const from = new URL(fromBase)
    if (parsed.origin === from.origin) {
      const to = new URL(toBase)
      parsed.protocol = to.protocol
      parsed.hostname = to.hostname
      parsed.port = to.port
      return parsed.toString()
    }
  } catch {
    // URL relative : laisser tel quel
  }
  return url
}

function isMedusaBackendUrl(url: string, publicUrl: string, privateUrl: string) {
  try {
    const parsed = new URL(url)
    return (
      parsed.origin === new URL(publicUrl).origin ||
      parsed.origin === new URL(privateUrl).origin
    )
  } catch {
    return url.startsWith(publicUrl) || url.startsWith(privateUrl)
  }
}

function isConnectionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const err = error as {
    name?: string
    code?: string
    cause?: { code?: string; name?: string }
    message?: string
  }
  const codes = [err.code, err.cause?.code].filter(Boolean)
  if (
    codes.some((code) =>
      [
        "ECONNREFUSED",
        "ENOTFOUND",
        "EAI_AGAIN",
        "ETIMEDOUT",
        "EHOSTUNREACH",
        "ENETUNREACH",
        "ECONNRESET",
        "UND_ERR_CONNECT_TIMEOUT",
        "UND_ERR_SOCKET",
      ].includes(String(code))
    )
  ) {
    return true
  }
  if (err.name === "AbortError" || err.cause?.name === "AbortError") {
    return false
  }
  const message = `${err.name || ""} ${err.message || ""} ${err.cause?.name || ""}`
  return /fetch failed|network|connect|socket|timed out/i.test(message)
}

function probeTcp(url: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      resolve(ok)
    }

    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      finish(false)
      return
    }

    const port = Number(
      parsed.port || (parsed.protocol === "https:" ? 443 : 80)
    )
    const socket = net.connect({ host: parsed.hostname, port })
    const timer = setTimeout(() => {
      socket.destroy()
      finish(false)
    }, timeoutMs)

    socket.once("connect", () => {
      clearTimeout(timer)
      socket.end()
      finish(true)
    })
    socket.once("error", () => {
      clearTimeout(timer)
      finish(false)
    })
  })
}

function circuitIsOpen(now: number) {
  return circuit.openUntil > now
}

function openCircuit(now: number) {
  circuit.openUntil = now + CIRCUIT_COOLDOWN_MS
  circuit.lastProbeOkAt = 0
}

function closeCircuit() {
  circuit.openUntil = 0
}

async function privateEndpointReachable(privateUrl: string): Promise<boolean> {
  const now = Date.now()
  if (circuitIsOpen(now)) return false
  if (now - circuit.lastProbeOkAt < PROBE_CACHE_MS) return true

  const ok = await probeTcp(privateUrl, CONNECT_TIMEOUT_MS)
  if (ok) {
    circuit.lastProbeOkAt = Date.now()
    closeCircuit()
    return true
  }

  openCircuit(Date.now())
  return false
}

function nativeFetch(): typeof fetch {
  return originalFetch ?? globalThis.fetch.bind(globalThis)
}

async function fetchWithPrivateFallback(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const privateUrl = getConfiguredPrivateMedusaBackendUrl()
  const publicUrl = getPublicMedusaBackendUrl()
  const url = requestUrl(input)

  if (!privateUrl || !isMedusaBackendUrl(url, publicUrl, privateUrl)) {
    return nativeFetch()(input, init)
  }

  const publicTarget = rewriteOrigin(url, privateUrl, publicUrl)
  const privateTarget = rewriteOrigin(url, publicUrl, privateUrl)
  const usePrivate = await privateEndpointReachable(privateUrl)
  const target = usePrivate ? privateTarget : publicTarget
  const nextInput =
    typeof input === "string" || input instanceof URL
      ? target
      : new Request(target, input)

  try {
    const response = await nativeFetch()(nextInput, init)
    if (usePrivate) closeCircuit()
    return response
  } catch (error) {
    if (!usePrivate || !isConnectionError(error)) {
      throw error
    }
    openCircuit(Date.now())
    const fallbackInput =
      typeof input === "string" || input instanceof URL
        ? publicTarget
        : new Request(publicTarget, input)
    return nativeFetch()(fallbackInput, init)
  }
}

/**
 * Fetch serveur vers Medusa.
 * Sans MEDUSA_BACKEND_URL : identique à fetch().
 * Avec MEDUSA_BACKEND_URL : réseau privé, timeout de connexion 1,5 s,
 * repli public + circuit breaker si le privé est injoignable.
 */
export async function medusaServerFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  if (!getConfiguredPrivateMedusaBackendUrl()) {
    return globalThis.fetch(input, init)
  }
  return fetchWithPrivateFallback(input, init)
}

/**
 * Le SDK Medusa appelle fetch() global. On l’enveloppe uniquement
 * quand MEDUSA_BACKEND_URL est défini, pour que SSR / SDK suivent
 * le même repli que les fetch explicites.
 */
export function installMedusaFetchFallback() {
  if (typeof window !== "undefined") return
  if (!getConfiguredPrivateMedusaBackendUrl()) return

  const g = globalThis as typeof globalThis & {
    __lacabradeMedusaFetchWrapped?: boolean
  }
  if (g.__lacabradeMedusaFetchWrapped) return

  originalFetch = globalThis.fetch.bind(globalThis)
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    fetchWithPrivateFallback(input, init)) as typeof fetch
  g.__lacabradeMedusaFetchWrapped = true
}
