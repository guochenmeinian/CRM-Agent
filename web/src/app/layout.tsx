import type { Metadata } from "next";
import Motion from "@/components/ui/Motion";
import "./globals.css";

export const metadata: Metadata = {
  title: "CRM Agent",
  description: "Salesforce CRMArena-Pro chat and evaluation",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body><Motion>{children}</Motion></body>
    </html>
  );
}
