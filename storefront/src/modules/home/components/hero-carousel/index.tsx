"use client"

import { useState, useEffect } from "react"
import Image from "next/image"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { isPromoActive } from "@lib/config/active-promo"

const HeroCarousel = () => {
  const [currentSlide, setCurrentSlide] = useState(0)

  // Vérifié côté navigateur : la page d'accueil est mise en cache, le serveur
  // pourrait donc servir la bannière un peu trop tard ou trop tôt.
  const [showPromo, setShowPromo] = useState(false)
  useEffect(() => {
    // ?apercu-popup : affiche aussi la bannière hors période (validation client).
    const preview = new URLSearchParams(window.location.search).has("apercu-popup")
    const check = () => setShowPromo(preview || isPromoActive())
    check()
    const interval = setInterval(check, 30000)
    return () => clearInterval(interval)
  }, [])

  // Le nombre de slides change quand l'offre commence ou s'arrête.
  useEffect(() => {
    setCurrentSlide(0)
  }, [showPromo])

  const allSlides = [
    // Offre entre les fêtes (dates dans active-promo.ts)
    ...(showPromo ? [{
      id: 0,
      image: "/promotions/entre-fetes-2026-banner.webp",
      mobileImage: "/promotions/entre-fetes-2026-popup.webp",
      alt: "Offre spéciale les 25, 26, 27, 28 décembre et le 1er janvier : -10 % sur tout le site, hors tondeuses et compléments alimentaires",
      buttonText: "",
      buttonHref: "/store",
      buttonStyle: "",
      unoptimized: true,
      overlay: false,
      showButton: false,
    }] : []),
    // Ancien 1er slide (Banner facebook) retiré
    {
      id: 2,
      image: "https://ik.imagekit.io/kodt9cn6f/Slide-LC-Equestrian.webp",
      alt: "LC Equestrian - Collection exclusive d'équipements équestres",
      buttonText: "LC Equestrian",
      buttonHref: "/lc-equestrian",
      buttonStyle: "bg-white text-amber-700 hover:bg-amber-50 border-2 border-white",
      unoptimized: false,
      overlay: true,
      showButton: true,
    },
    {
      id: 3,
      image: "https://ik.imagekit.io/kodt9cn6f/Cabrade/header-1.webp",
      alt: "Outlet La Cabrade - Promotions sur l'équipement équestre",
      buttonText: "Voir les promotions",
      buttonHref: "/categories/outlet",
      buttonStyle: "bg-[#c4707f] text-white hover:bg-[#b5616f]",
      unoptimized: false,
      overlay: true,
      showButton: true,
    },
  ]

  const slides = allSlides

  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % slides.length)
    }, 5000)
    return () => clearInterval(interval)
  }, [slides.length])

  const goToSlide = (index: number) => {
    setCurrentSlide(index)
  }

  return (
    <section className="relative z-0 w-full h-[60vh] md:h-[70vh] lg:h-[80vh] overflow-hidden bg-gray-900">
      <div className="relative h-full">
        {slides.map((slide, index) => (
          <div
            key={slide.id}
            className={`absolute inset-0 transition-opacity duration-1000 ${
              index === currentSlide ? 'opacity-100 z-10' : 'opacity-0 z-0'
            }`}
          >
            {"mobileImage" in slide ? (
              // Visuel avec texte : jamais rogné, fond flouté autour.
              <LocalizedClientLink
                href={slide.buttonHref}
                className="absolute inset-0 block overflow-hidden"
                tabIndex={index === currentSlide ? undefined : -1}
              >
                <img
                  src={slide.image}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 h-full w-full scale-125 object-cover blur-2xl"
                />
                <picture>
                  <source media="(max-aspect-ratio: 1/1)" srcSet={slide.mobileImage} />
                  <img
                    src={slide.image}
                    alt={slide.alt}
                    className="absolute inset-x-0 top-0 h-[calc(100%-3.5rem)] w-full object-contain md:h-full"
                  />
                </picture>
              </LocalizedClientLink>
            ) : (
            <Image
              src={slide.image}
              alt={slide.alt}
              fill
              quality={70}
              sizes="100vw"
              unoptimized={slide.unoptimized}
              className="object-cover object-center"
              priority={index === 0}
              fetchPriority={index === 0 ? "high" : "low"}
              loading={index === 0 ? "eager" : "lazy"}
            />
            )}
            {slide.overlay && <div className="absolute inset-0 bg-black/40" />}
          </div>
        ))}
      </div>

      {slides[currentSlide].showButton && (
        <div className="absolute bottom-20 sm:bottom-24 left-0 right-0 z-20 flex justify-center px-4">
          <LocalizedClientLink
            href={slides[currentSlide].buttonHref}
            className={`inline-flex px-6 py-3 sm:px-8 sm:py-4 text-sm sm:text-base font-semibold rounded-lg transition-all duration-300 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 ${slides[currentSlide].buttonStyle}`}
          >
            {slides[currentSlide].buttonText}
          </LocalizedClientLink>
        </div>
      )}

      <div className="absolute bottom-8 left-0 right-0 z-30 flex justify-center gap-2">
        {slides.map((_, index) => (
          <button
            key={index}
            onClick={() => goToSlide(index)}
            className={`w-3 h-3 rounded-full transition-all duration-300 ${
              index === currentSlide 
                ? 'bg-white w-8' 
                : 'bg-white/50 hover:bg-white/75'
            }`}
            aria-label={`Aller à la slide ${index + 1}`}
          />
        ))}
      </div>

      <button
        onClick={() => setCurrentSlide((prev) => (prev - 1 + slides.length) % slides.length)}
        className="absolute left-4 top-1/2 -translate-y-1/2 z-30 p-2 bg-white/20 hover:bg-white/30 backdrop-blur-sm rounded-full transition-all duration-300 group"
        aria-label="Image précédente"
      >
        <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
        </svg>
      </button>
      
      <button
        onClick={() => setCurrentSlide((prev) => (prev + 1) % slides.length)}
        className="absolute right-4 top-1/2 -translate-y-1/2 z-30 p-2 bg-white/20 hover:bg-white/30 backdrop-blur-sm rounded-full transition-all duration-300 group"
        aria-label="Image suivante"
      >
        <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      </button>
    </section>
  )
}

export default HeroCarousel
