import { gunzipSync, brotliDecompressSync } from "zlib"
import {
  compressFeedBody,
  feedNotModified,
  negotiateFeedEncoding,
  resetFacebookFeedCacheForTests,
  sendFacebookFeedCsv,
  strongFeedEtag,
} from "../utils/facebook-feed-http"

type MockRes = {
  headers: Record<string, string>
  statusCode: number
  body: Buffer | string | undefined
  ended: boolean
  setHeader: (name: string, value: string) => void
  status: (code: number) => MockRes
  send: (body?: string | Buffer) => MockRes
  end: () => MockRes
}

function createRes(): MockRes {
  const res: MockRes = {
    headers: {},
    statusCode: 200,
    body: undefined,
    ended: false,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    send(body) {
      this.body = body
      this.ended = true
      return this
    },
    end() {
      this.ended = true
      return this
    },
  }
  return res
}

describe("facebook feed HTTP", () => {
  const csv = "\uFEFFid,title\r\nsku-1,Selle test\r\n"

  beforeEach(() => {
    resetFacebookFeedCacheForTests()
  })

  it("négocie brotli puis gzip, sinon aucune compression", () => {
    expect(negotiateFeedEncoding("gzip, deflate, br")).toBe("br")
    expect(negotiateFeedEncoding("gzip")).toBe("gzip")
    expect(negotiateFeedEncoding(undefined)).toBeNull()
    expect(negotiateFeedEncoding("identity")).toBeNull()
  })

  it("compresse sans changer le contenu décompressé", async () => {
    const body = Buffer.from(`${csv}${"selle,tapis,bride\n".repeat(400)}`, "utf8")
    const gzipped = await compressFeedBody(body, "gzip")
    const brotlied = await compressFeedBody(body, "br")

    expect(gzipped.length).toBeLessThan(body.length)
    expect(brotlied.length).toBeLessThan(body.length)
    expect(gunzipSync(gzipped).equals(body)).toBe(true)
    expect(brotliDecompressSync(brotlied).equals(body)).toBe(true)
  })

  it("envoie le CSV identique non compressé si le client n'accepte pas gzip/br", async () => {
    const res = createRes()
    await sendFacebookFeedCsv({ headers: {} }, res, csv)

    expect(res.statusCode).toBe(200)
    expect(Buffer.from(res.body as Buffer).toString("utf8")).toBe(csv)
    expect(res.headers["content-encoding"]).toBeUndefined()
    expect(res.headers.etag.startsWith("W/")).toBe(false)
    expect(res.headers.etag).toBe(strongFeedEtag(Buffer.from(csv, "utf8")))
    expect(res.headers["last-modified"]).toBeTruthy()
  })

  it("compresse en gzip quand Accept-Encoding le demande", async () => {
    const res = createRes()
    await sendFacebookFeedCsv(
      { headers: { "accept-encoding": "gzip" } },
      res,
      csv
    )

    expect(res.statusCode).toBe(200)
    expect(res.headers["content-encoding"]).toBe("gzip")
    expect(gunzipSync(res.body as Buffer).toString("utf8")).toBe(csv)
  })

  it("répond 304 si If-None-Match correspond à l'ETag fort", async () => {
    const first = createRes()
    await sendFacebookFeedCsv({ headers: {} }, first, csv)
    const etag = first.headers.etag
    const lastModified = first.headers["last-modified"]

    const second = createRes()
    await sendFacebookFeedCsv(
      { headers: { "if-none-match": etag } },
      second,
      csv
    )
    expect(second.statusCode).toBe(304)
    expect(second.body).toBeUndefined()
    expect(second.headers.etag).toBe(etag)

    const third = createRes()
    await sendFacebookFeedCsv(
      { headers: { "if-modified-since": lastModified } },
      third,
      csv
    )
    expect(third.statusCode).toBe(304)
  })

  it("détecte If-None-Match faible équivalent", () => {
    const etag = strongFeedEtag(Buffer.from(csv, "utf8"))
    expect(
      feedNotModified(
        { headers: { "if-none-match": `W/${etag}` } },
        etag,
        new Date()
      )
    ).toBe(true)
  })
})
