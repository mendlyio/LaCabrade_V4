"use client"

import { useCallback, useEffect, useState } from "react"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { isPromoActive } from "@lib/config/active-promo"

// Offre entre les fêtes : 25–28 décembre 2026 puis 1er janvier 2027.
// Les dates (et la pause du 29 au 31) viennent de active-promo.ts.
const DELAY_MS = 900
const IMAGE_SRC = "/promotions/entre-fetes-2026-popup.webp"

/** Une clé par période : la popup revient le 1er janvier même si elle a été fermée avant. */
function storageKey(now = new Date()): string {
  return now < new Date("2026-12-31T23:00:00.000Z")
    ? "lc_entre_fetes_2026_popup"
    : "lc_nouvel_an_2027_popup"
}

/** Vrai pendant la campagne affichée en popup (la newsletter cède la place). */
export function isBraderiePopupActive(now = new Date()): boolean {
  return isPromoActive(now)
}

export default function BraderiePopup() {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    // ?apercu-popup dans l'URL : affiche la popup hors période (validation client).
    const preview = new URLSearchParams(window.location.search).has("apercu-popup")
    if (!preview) {
      if (!isBraderiePopupActive()) return
      if (localStorage.getItem(storageKey())) return
    }

    const timer = setTimeout(() => setVisible(true), DELAY_MS)
    return () => clearTimeout(timer)
  }, [])

  const dismiss = useCallback(() => {
    localStorage.setItem(storageKey(), "1")
    setVisible(false)
  }, [])

  if (!visible) return null

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(0,0,0,0.6)" }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss()
      }}
    >
      <div
        className="relative w-fit max-w-[440px] overflow-hidden rounded-2xl bg-white shadow-2xl animate-popup-in"
        role="dialog"
        aria-modal="true"
        aria-label="Offre spéciale -10 % sur tout le site"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          onClick={dismiss}
          aria-label="Fermer la popup -10 %"
          className="absolute right-3 top-3 z-20 flex h-9 w-9 items-center justify-center rounded-full bg-white/90 text-[#7a0048] shadow-sm transition hover:bg-white"
        >
          <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4">
            <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
          </svg>
        </button>

        <LocalizedClientLink
          href="/store"
          onClick={dismiss}
          className="block focus:outline-none focus:ring-4 focus:ring-[#7a0048]/30"
          aria-label="Voir la boutique — -10 % sur tout le site"
        >
          <img
            src={IMAGE_SRC}
            alt="Offre spéciale les 25, 26, 27, 28 décembre et le 1er janvier : -10 % sur tout le site, hors tondeuses et compléments alimentaires."
            width={1080}
            height={1350}
            className="h-auto max-h-[calc(100dvh-2rem)] w-auto max-w-full"
          />
        </LocalizedClientLink>
      </div>
    </div>
  )
}
