/**
 * URL Medusa serveur / client + repli réseau privé.
 * Exécuter : cd storefront && npx tsx src/lib/__tests__/medusa-backend-url.test.ts
 */

import http from "node:http"
import { AddressInfo } from "node:net"
import {
  getConfiguredPrivateMedusaBackendUrl,
  getMedusaBackendUrl,
  getPublicMedusaBackendUrl,
  getServerMedusaBackendUrl,
} from "../medusa-backend-url"
import {
  getMedusaPrivateNetworkCircuitForTests,
  medusaServerFetch,
  resetMedusaPrivateNetworkStateForTests,
} from "../medusa-server-fetch"

let passed = 0
let failed = 0

function assert(label: string, actual: unknown, expected: unknown) {
  const ok = actual === expected
  if (ok) {
    console.log(`  ✅ ${label}`)
    passed++
  } else {
    console.error(`  ❌ ${label}`)
    console.error(`     expected: ${String(expected)}`)
    console.error(`     actual:   ${String(actual)}`)
    failed++
  }
}

function listen(
  handler: http.RequestListener
): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo
      resolve({ server, url: `http://127.0.0.1:${port}` })
    })
  })
}

async function close(server: http.Server) {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()))
  })
}

async function main() {
  const previousPublic = process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL
  const previousPrivate = process.env.MEDUSA_BACKEND_URL

  console.log("URL helpers")
  delete process.env.MEDUSA_BACKEND_URL
  process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL = "https://backend.example.test/"
  assert(
    "sans MEDUSA_BACKEND_URL, le serveur garde l'URL publique",
    getServerMedusaBackendUrl(),
    "https://backend.example.test"
  )
  assert(
    "URL publique inchangée",
    getPublicMedusaBackendUrl(),
    "https://backend.example.test"
  )
  assert(
    "privée absente",
    getConfiguredPrivateMedusaBackendUrl(),
    null
  )
  assert(
    "getMedusaBackendUrl serveur = publique si privée absente",
    getMedusaBackendUrl(),
    "https://backend.example.test"
  )

  process.env.MEDUSA_BACKEND_URL = "http://backend.railway.internal:8080/"
  assert(
    "avec MEDUSA_BACKEND_URL, le serveur utilise le privé",
    getServerMedusaBackendUrl(),
    "http://backend.railway.internal:8080"
  )
  assert(
    "le navigateur conserve l'URL publique",
    getPublicMedusaBackendUrl(),
    "https://backend.example.test"
  )

  console.log("Fetch sans MEDUSA_BACKEND_URL")
  delete process.env.MEDUSA_BACKEND_URL
  const publicHits: string[] = []
  const publicServer = await listen((req, res) => {
    publicHits.push(req.url || "")
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify({ ok: true, via: "public" }))
  })
  process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL = publicServer.url

  const unsetRes = await medusaServerFetch(`${publicServer.url}/store/products`)
  const unsetJson = (await unsetRes.json()) as { via: string }
  assert("réponse publique", unsetJson.via, "public")
  assert("un seul hit public", publicHits.length, 1)

  console.log("Fetch privé + repli")
  resetMedusaPrivateNetworkStateForTests()
  const privateHits: string[] = []
  const privateServer = await listen((req, res) => {
    privateHits.push(req.url || "")
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify({ ok: true, via: "private" }))
  })
  process.env.MEDUSA_BACKEND_URL = privateServer.url
  publicHits.length = 0

  const privateRes = await medusaServerFetch(`${publicServer.url}/store/products`)
  const privateJson = (await privateRes.json()) as { via: string }
  assert("appel public réécrit vers le privé", privateJson.via, "private")
  assert("hit privé", privateHits.length, 1)
  assert("pas de hit public quand le privé répond", publicHits.length, 0)

  await close(privateServer.server)
  resetMedusaPrivateNetworkStateForTests()
  process.env.MEDUSA_BACKEND_URL = "http://127.0.0.1:1"
  publicHits.length = 0

  const started = Date.now()
  const fallbackRes = await medusaServerFetch(`${publicServer.url}/store/regions`)
  const fallbackJson = (await fallbackRes.json()) as { via: string }
  const firstFallbackMs = Date.now() - started
  assert("repli public si le privé est mort", fallbackJson.via, "public")
  assert("premier repli sous ~2s", firstFallbackMs < 2000, true)

  const started2 = Date.now()
  const fallbackRes2 = await medusaServerFetch(`${publicServer.url}/store/regions`)
  const fallbackJson2 = (await fallbackRes2.json()) as { via: string }
  const secondFallbackMs = Date.now() - started2
  assert("circuit ouvert : toujours public", fallbackJson2.via, "public")
  assert("circuit ouvert : pas de nouveau timeout 1,5s", secondFallbackMs < 500, true)
  assert(
    "circuit ouvert après échec privé",
    getMedusaPrivateNetworkCircuitForTests().openUntil > Date.now(),
    true
  )

  console.log("Reset après envoi")
  resetMedusaPrivateNetworkStateForTests()
  const resetServer = await listen((req) => {
    req.socket.destroy()
  })
  process.env.MEDUSA_BACKEND_URL = resetServer.url
  publicHits.length = 0

  const getAfterReset = await medusaServerFetch(`${publicServer.url}/store/regions`)
  const getAfterResetJson = (await getAfterReset.json()) as { via: string }
  assert("GET rejoué sur le public après reset", getAfterResetJson.via, "public")
  assert("GET reset : un hit public", publicHits.length, 1)

  resetMedusaPrivateNetworkStateForTests()
  publicHits.length = 0
  let postFailed = false
  try {
    await medusaServerFetch(`${publicServer.url}/store/carts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ region_id: "reg_test" }),
    })
  } catch {
    postFailed = true
  }
  assert("POST non rejoué après reset", postFailed, true)
  assert("POST reset : aucun hit public", publicHits.length, 0)

  await close(resetServer.server)
  await close(publicServer.server)

  if (previousPublic === undefined) delete process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL
  else process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL = previousPublic
  if (previousPrivate === undefined) delete process.env.MEDUSA_BACKEND_URL
  else process.env.MEDUSA_BACKEND_URL = previousPrivate

  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
