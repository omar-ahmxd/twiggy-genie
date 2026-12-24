import type { Metadata, Viewport } from "next";
import { Baloo_2, Mukta } from "next/font/google";
import { SiteHeader } from "@/components/site-header";
import "./globals.css";

// Both faces are drawn for Latin and Devanagari together, so English, Hinglish and Hindi look alike.
const baloo = Baloo_2({ variable: "--font-baloo", subsets: ["latin", "devanagari"] });
const mukta = Mukta({ variable: "--font-mukta", subsets: ["latin", "devanagari"], weight: ["400", "600", "700"] });

export const metadata: Metadata = {
  title: { default: "Twiggy Genie: order food by chatting", template: "%s | Twiggy Genie" },
  description:
    "Say what you feel like eating, in English or Hinglish. Genie finds dishes that fit your diet, allergies and budget, and orders only after you say yes.",
};
export const viewport: Viewport = { themeColor: "#f5b921" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en-IN" className={`${baloo.variable} ${mukta.variable} antialiased`}>
      <body className="flex min-h-dvh flex-col">
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <a href="#main" className="sr-only z-50 rounded bg-white p-3 focus:not-sr-only focus:fixed focus:top-2 focus:left-2">
          Skip to content
        </a>
        <SiteHeader />
        <main id="main" tabIndex={-1} className="flex flex-1 flex-col outline-none">{children}</main>
      </body>
    </html>
  );
}
