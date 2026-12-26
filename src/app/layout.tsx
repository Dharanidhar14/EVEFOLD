import type { Metadata } from "next";
import { Bodoni_Moda, Cormorant_Garamond, DM_Sans } from "next/font/google";
import "./globals.css";

const bodoniModa = Bodoni_Moda({
  subsets: ["latin"],
  weight: "variable",
  axes: ["opsz"],
  style: ["normal", "italic"],
  variable: "--font-display",
  display: "swap",
});

const dmSans = DM_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-body",
  display: "swap",
});

const cormorantGaramond = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-signature",
  display: "swap",
});

export const metadata: Metadata = {
  title: "EVEFOLD",
  description:
    "Create a private New Year wish collection, share a gift link, and unwrap every wish at midnight IST on January 1, 2027.",
  robots: {
    index: false,
    follow: false,
  },
  openGraph: {
    title: "EVEFOLD",
    description:
      "A keepsake winter wish collection that stays sealed until January 1, 2027, 12:00 AM IST.",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${bodoniModa.variable} ${dmSans.variable} ${cormorantGaramond.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
