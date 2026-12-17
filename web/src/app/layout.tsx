import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "appworld-lab",
  description: "在 AppWorld 里跑代码 Agent、看每一步、判分",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
