"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { EnvStatus } from "@/lib/api";
import Icon from "./Icon";
import Mascot from "./Mascot";
import styles from "./Chat.module.css";

/* 题目页和评测页共用的左侧栏：品牌和环境服务状态、导航、下面一列（题目或评测记录）。 */
export default function Sidebar({ open, onToggle, servers, nav, children }: {
  open: boolean;
  onToggle: () => void;
  servers: EnvStatus[];
  nav: ReactNode;
  children: ReactNode;
}) {
  const [statusOpen, setStatusOpen] = useState(false);
  const meRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!statusOpen) return;
    const onDown = (e: MouseEvent) => { if (!meRef.current?.contains(e.target as Node)) setStatusOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setStatusOpen(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [statusOpen]);
  const up = servers.filter(x => x.ok).length;

  return (
    <>
      {/* 侧栏开关固定在左上角，开合时位置不变 */}
      <button className={`${styles.iconBtn} ${styles.sideToggle}`} aria-label="切换侧栏" title={open ? "收起侧栏" : "展开侧栏"}
        onClick={onToggle}><Icon name="menu" size={18} /></button>
      <aside className={`${styles.sidebar} ${open ? "" : styles.sidebarClosed}`}>
        <div className={styles.me} ref={meRef}>
          <button className={styles.account} onClick={() => setStatusOpen(v => !v)} aria-expanded={statusOpen}>
            <span className={styles.brandMark}><Mascot size={28} /></span>
            <span className={styles.accountText}>
              <b>oa-pi</b>
              <small>AppWorld · {up}/{servers.length} 在线</small>
            </span>
            <Icon name="arrow" size={14} className={statusOpen ? styles.chevUp : styles.chevDown} />
          </button>
          {statusOpen && (
            <div className={styles.userPop} role="dialog">
              <dl className={styles.fields}>
                {servers.map(x => (
                  <div key={x.url}><dt><code>{x.url.replace(/^https?:\/\//, "")}</code></dt><dd className={x.ok ? styles.okText : styles.warnText}>{x.ok ? "在线" : "离线"}</dd></div>
                ))}
              </dl>
            </div>
          )}
        </div>
        <div className={styles.envNav}>{nav}</div>
        {children}
      </aside>
    </>
  );
}
