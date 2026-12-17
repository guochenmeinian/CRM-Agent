import "./style.css";
export const metadata = { title: "CRM Lab · B2B 工作台" };
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
