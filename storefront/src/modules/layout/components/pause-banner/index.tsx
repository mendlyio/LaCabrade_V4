"use client"

import { useEffect, useState } from "react"

/**
 * Bandeau « Site en pause » (visuel envoyé par Elena, mail « Header pour le site »).
 * Affiché à partir du 02/01/2027 00:00 heure de Bruxelles (CET = UTC+1), sans date de fin.
 * Purement visuel : ne bloque ni les commandes ni le reste du site.
 */
export const PAUSE_BANNER_START = new Date("2027-01-01T23:00:00.000Z")

export function isPauseBannerActive(now: Date = new Date()): boolean {
  return now.getTime() >= PAUSE_BANNER_START.getTime()
}

const PauseBanner = () => {
  // Décidé côté navigateur : les pages peuvent être servies depuis le cache
  // (ISR), une décision au rendu serveur pourrait donc être figée.
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    // ?apercu-pause : affiche le bandeau avant la date (vérification).
    const preview = new URLSearchParams(window.location.search).has("apercu-pause")
    const check = () => setVisible(preview || isPauseBannerActive())
    check()
    const interval = setInterval(check, 30000)
    return () => clearInterval(interval)
  }, [])

  if (!visible) return null

  return (
    <aside
      aria-label="Site en pause"
      className="w-full bg-[#b9193e]"
      data-testid="pause-banner"
    >
      {/* Visuel carré : affiché en entier, centré, fond rouge assorti sur les côtés. */}
      <img
        src="/promotions/site-pause-2027.webp"
        alt="Site en pause — déstockage à partir du 02.01.27, -40 % à -60 %, uniquement en magasin"
        width={1400}
        height={1400}
        decoding="async"
        className="mx-auto block h-auto w-full max-w-[560px]"
      />
    </aside>
  )
}

export default PauseBanner
