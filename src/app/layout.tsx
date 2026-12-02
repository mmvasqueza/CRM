import type { Metadata } from "next";
import { Space_Grotesk } from "next/font/google";
import "./globals.css";

// The company website's typeface (digital-system-pros.vercel.app). next/font self-hosts it at
// build time, so a visitor's browser never asks Google for it; globals.css makes it the sans font.
const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-space-grotesk",
});

export const metadata: Metadata = {
  title: "CRM — Digital System Pros",
  description: "Lead inbox for the Digital System Pros team.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={spaceGrotesk.variable}>
      <body>{children}</body>
    </html>
  );
}
