import { NextResponse } from "next/server";

// Fijo: se genera al desplegar y lo sirve la caché de Vercel (sin gastar CPU en cada visita)
export const dynamic = "force-static";

/** Manifest propio: instalada en el móvil, se abre directamente en el Fantasy (no en el login de la app) */
export function GET() {
  return NextResponse.json({
    name: "Fantasy Turó", short_name: "Fantasy Turó", id: "/fantasy", start_url: "/fantasy", scope: "/fantasy",
    display: "standalone", background_color: "#070c1c", theme_color: "#0a1024", lang: "es",
    icons: [
      { src: "/fantasy/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/fantasy/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/fantasy/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  }, { headers: { "Content-Type": "application/manifest+json" } });
}
