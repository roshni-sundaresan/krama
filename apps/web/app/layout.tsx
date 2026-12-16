import type { Metadata } from "next";
import { cookies } from "next/headers";
import "./globals.css";

export const metadata: Metadata = {
  title: "Krama — Idealake AI Engineering Framework",
  description: "Engineering, The Intelligent Way.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Light, dark or "system" (follow the device); chosen on the profile page and kept in a cookie.
  const t = (await cookies()).get("krama-theme")?.value;
  const theme = t === "dark" || t === "system" ? t : "light";
  const jar = await cookies();
  const size = ["sm", "lg", "xl"].includes(jar.get("krama-size")?.value ?? "") ? jar.get("krama-size")!.value : "md";
  const font = ["system", "serif", "readable"].includes(jar.get("krama-font")?.value ?? "") ? jar.get("krama-font")!.value : "inter";
  const density = jar.get("krama-density")?.value === "compact" ? "compact" : "comfortable";
  return (
    <html lang="en" data-theme={theme} data-size={size} data-font={font} data-density={density}>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Atkinson+Hyperlegible:wght@400;700&display=swap" rel="stylesheet" />
      </head>
      <body>{children}</body>
    </html>
  );
}
