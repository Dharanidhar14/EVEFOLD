import type { Metadata } from "next";
import { Bodoni_Moda, Inter } from "next/font/google";
import "./globals.css";

const bodoniModa = Bodoni_Moda({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  style: ["normal", "italic"],
  variable: "--font-display",
  display: "swap",
});

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-body",
  display: "swap",
});

export const metadata: Metadata = {
  title: "New Year Gift Experience",
  description:
    "Create a private New Year wish collection, share a gift link, and unwrap every wish at midnight IST on January 1, 2027.",
  robots: {
    index: false,
    follow: false,
  },
  openGraph: {
    title: "New Year Gift Experience",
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
    <html lang="en" className={`${bodoniModa.variable} ${inter.variable}`}>
      <body>{children}</body>
    </html>
  );
}
