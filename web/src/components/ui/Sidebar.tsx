"use client";

import type { ReactNode } from "react";
import type { EnvStatus } from "@/lib/api";
import Icon from "./Icon";
import styles from "./Shell.module.css";

export default function Sidebar({
  open,
  onToggle,
  servers,
  nav,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  servers: EnvStatus[];
  nav: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <button
        className={`${styles.iconBtn} ${styles.sideToggle}`}
        aria-label="Toggle sidebar"
        title={open ? "收起侧栏" : "展开侧栏"}
        onClick={onToggle}
      >
        <Icon name="menu" size={18} />
      </button>
      <aside className={`${styles.sidebar} ${open ? "" : styles.sidebarClosed}`}>
        <div className={styles.me}>
          <div className={styles.account} style={{ cursor: "default" }}>
            <span className={styles.accountText}>
              <b>CRMArena-Pro</b>
              <small>Salesforce AI Research · Baseline</small>
            </span>
          </div>
          {servers.length > 0 && (
            <div style={{ padding: "4px 10px 0", display: "flex", flexDirection: "column", gap: 3 }}>
              {servers.map((st) => (
                <div key={st.org_type} className={styles.envLine} title={st.url}>
                  <i className={st.ok ? styles.okDot : styles.warnDot} />
                  <span>{st.url}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className={styles.envNav}>{nav}</div>
        {children}
      </aside>
    </>
  );
}
