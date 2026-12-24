import type { Metadata } from "next";
import Motion from "@/components/ui/Motion";
import "./globals.css";

export const metadata: Metadata = {
  title: "CRM Agent",
  description: "Salesforce CRM 对话与评测",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body><Motion>{children}</Motion></body>
    </html>
  );
}
