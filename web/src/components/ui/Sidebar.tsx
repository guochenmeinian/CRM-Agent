"use client";

import { useEffect, useState, type ReactNode } from "react";
import { chatUrl, lastChat } from "../chat/liveRuns";
import Link from "next/link";
import { motion } from "motion/react";
import Icon from "./Icon";
import styles from "./Shell.module.css";

export default function Sidebar({
  open,
  onToggle,
  page,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  page: "chat" | "eval";
  children: ReactNode;
}) {
  const [chat, setChat] = useState("/");
  useEffect(() => { setChat(chatUrl(lastChat())); }, [page]);
  return (
    <>
      <button
        className={`${styles.iconBtn} ${styles.sideToggle}`}
        aria-label="Toggle sidebar"
        title={open ? "Hide sidebar" : "Show sidebar"}
        onClick={onToggle}
      >
        <Icon name="menu" size={18} />
      </button>
      <aside className={`${styles.sidebar} ${open ? "" : styles.sidebarClosed}`}>
        <div className={styles.me}>
          <div className={styles.account}>
            <span className={styles.accountText}>
              <b>CRM Agent</b>
              <small>Salesforce · CRMArena-Pro</small>
            </span>
          </div>
        </div>
        <nav className={styles.envNav}>
          <Link href={chat} onClick={e => { if (page === "chat") e.preventDefault(); }} className={page === "chat" ? styles.envOn : ""}>
            {page === "chat" && <motion.i layoutId="nav" className={styles.navPill} />}
            <Icon name="chat" size={16} />
            Chat
          </Link>
          <Link href="/eval" className={page === "eval" ? styles.envOn : ""}>
            {page === "eval" && <motion.i layoutId="nav" className={styles.navPill} />}
            <Icon name="chart" size={16} />
            Evaluation
          </Link>
        </nav>
        {children}
      </aside>
    </>
  );
}
