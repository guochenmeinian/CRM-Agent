import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CRMArena-Pro Baseline",
  description: "Official Salesforce CRMArena-Pro Benchmark Evaluation & Sandbox Workbench",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
