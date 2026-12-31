import { createHash } from "crypto"
import { brotliCompress, gzip, constants as zlibConstants } from "zlib"
import { promisify } from "util"

const gzipAsync = promisify(gzip)
const brotliAsync = promisify(brotliCompress)

export type FeedEncoding = "br" | "gzip" | null

type HeaderMap = Record<string, string | string[] | undefined>

export type FeedRequestLike = {
  headers: HeaderMap
}

export type FeedResponseLike = {
  setHeader: (name: string, value: string) => void
  status: (code: number) => FeedResponseLike
  send: (body?: string | Buffer) => unknown
  end: () => unknown
}

let cachedDigest = ""
let cachedLastModified = new Date(0)

export function resetFacebookFeedCacheForTests() {
  cachedDigest = ""
  cachedLastModified = new Date(0)
}

function firstHeader(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] || ""
  return value || ""
}

export function negotiateFeedEncoding(
  acceptEncoding: string | undefined
): FeedEncoding {
  if (!acceptEncoding) return null
  const parts = acceptEncoding.split(",").map((part) => part.trim().toLowerCase())
  const accepted = new Map<string, number>()

  for (const part of parts) {
    if (!part) continue
    const [rawName, ...params] = part.split(";").map((item) => item.trim())
    const qParam = params.find((item) => item.startsWith("q="))
    const q = qParam ? Number(qParam.slice(2)) : 1
    if (!rawName || Number.isNaN(q) || q <= 0) continue
    accepted.set(rawName, q)
  }

  const br = accepted.get("br") ?? 0
  const gzipQ = accepted.get("gzip") ?? accepted.get("x-gzip") ?? 0
  if (br > 0 && br >= gzipQ) return "br"
  if (gzipQ > 0) return "gzip"
  return null
}

export function strongFeedEtag(body: Buffer): string {
  return `"${createHash("sha256").update(body).digest("hex")}"`
}

function normalizeEtag(value: string): string {
  return value.trim().replace(/^W\//, "")
}

export function feedNotModified(
  req: FeedRequestLike,
  etag: string,
  lastModified: Date
): boolean {
  const inm = firstHeader(req.headers["if-none-match"])
  if (inm) {
    if (inm.trim() === "*") return true
    return inm.split(",").some((candidate) => normalizeEtag(candidate) === etag)
  }

  const ims = firstHeader(req.headers["if-modified-since"])
  if (!ims) return false
  const since = Date.parse(ims)
  if (Number.isNaN(since)) return false
  return Math.floor(lastModified.getTime() / 1000) <= Math.floor(since / 1000)
}

function rememberLastModified(digest: string, now: Date): Date {
  if (digest === cachedDigest && cachedLastModified.getTime() > 0) {
    return cachedLastModified
  }
  cachedDigest = digest
  cachedLastModified = now
  return cachedLastModified
}

export async function compressFeedBody(
  body: Buffer,
  encoding: FeedEncoding
): Promise<Buffer> {
  if (encoding === "br") {
    return brotliAsync(body, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
      },
    })
  }
  if (encoding === "gzip") {
    return gzipAsync(body)
  }
  return body
}

/**
 * Envoie le CSV Facebook en conservant le contenu exact.
 * Compression seulement si le client l’accepte ; 304 si ETag / Last-Modified matchent.
 */
export async function sendFacebookFeedCsv(
  req: FeedRequestLike,
  res: FeedResponseLike,
  csvWithBom: string,
  now = new Date()
) {
  const body = Buffer.from(csvWithBom, "utf8")
  const etag = strongFeedEtag(body)
  const lastModified = rememberLastModified(etag, now)

  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", 'inline; filename="facebook-catalog.csv"')
  res.setHeader("Cache-Control", "public, max-age=3600")
  res.setHeader("ETag", etag)
  res.setHeader("Last-Modified", lastModified.toUTCString())
  res.setHeader("Vary", "Accept-Encoding")

  if (feedNotModified(req, etag, lastModified)) {
    return res.status(304).end()
  }

  const encoding = negotiateFeedEncoding(
    firstHeader(req.headers["accept-encoding"])
  )
  if (!encoding) {
    return res.status(200).send(body)
  }

  const compressed = await compressFeedBody(body, encoding)
  res.setHeader("Content-Encoding", encoding)
  res.setHeader("Content-Length", String(compressed.length))
  return res.status(200).send(compressed)
}
