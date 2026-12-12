"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getPerson, type EnvStatus, type Person, type Profile } from "@/lib/api";
import Avatar from "./Avatar";
import Icon from "./Icon";
import Mascot, { KINDS, setMascotKind, useMascotKind } from "./Mascot";
import styles from "./Shell.module.css";

/* 对话页和评测页共用的左侧栏：左上角是当前的人，导航，下面一列记录。
 * 点开左上角先看这个人的完整资料，底下可以切换用户；对话进行中切换就是以那个人开一段新对话。 */

const profiles = new Map<string, Profile>();

function Card({ person, facts }: { person: Person; facts: [string, string][] }) {
  const [p, setP] = useState<Profile | null>(profiles.get(person.email) ?? null);
  useEffect(() => {
    if (profiles.has(person.email)) { setP(profiles.get(person.email)!); return; }
    setP(null);
    getPerson(person.email).then(x => { profiles.set(person.email, x); setP(x); }).catch(() => undefined);
  }, [person.email]);
  const ids = p ? [...new Set(p.ids.map(x => x.id))] : [];
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <Avatar seed={person.email} size={48} />
        <div>
          <b>{person.first_name} {person.last_name}</b>
          <small>{person.email}</small>
        </div>
      </div>
      <dl className={styles.fields}>
        <div><dt>电话</dt><dd>{person.phone_number}</dd></div>
        {p?.birthday && <div><dt>生日</dt><dd>{p.birthday}{p.sex ? ` · ${p.sex === "male" ? "男" : p.sex === "female" ? "女" : p.sex}` : ""}</dd></div>}
        {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        {p && <div><dt>用户 id</dt><dd>{ids.length === 1 ? ids[0] : p.ids.map(x => `${x.app} ${x.id}`).join("、")}</dd></div>}
        <div><dt>题目</dt><dd>{person.tasks} 道</dd></div>
      </dl>
      {p && <>
        {p.addresses.length > 0 && (
          <div className={styles.block}>
            <h4>地址</h4>
            {p.addresses.map(a => <p key={a.name}><b>{a.name}</b>{a.line}</p>)}
          </div>
        )}
        {p.cards.length > 0 && (
          <div className={styles.block}>
            <h4>付款卡</h4>
            {p.cards.map(c => <p key={c.name + c.last4}><b>{c.name}</b><code>•••• {c.last4}</code><small>{c.expiry}</small></p>)}
          </div>
        )}
        {p.accounts.length > 0 && (
          <div className={styles.block}>
            <h4>账号</h4>
            <div className={styles.apps}>{p.accounts.map(a => <span key={a}>{a}</span>)}</div>
          </div>
        )}
      </>}
    </div>
  );
}

export default function Sidebar({ open, onToggle, servers, people, person, facts = [], onPick, nav, children }: {
  open: boolean;
  onToggle: () => void;
  servers: EnvStatus[];
  people: Person[];
  person: Person | null;
  /** 资料里多加的几行，比如这个世界的时间 */
  facts?: [string, string][];
  onPick: (p: Person) => void;
  nav: ReactNode;
  children: ReactNode;
}) {
  const [pop, setPop] = useState<"" | "card" | "switch">("");
  const [q, setQ] = useState("");
  const meRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pop) return;
    const onDown = (e: MouseEvent) => { if (!meRef.current?.contains(e.target as Node)) setPop(""); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPop(""); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [pop]);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return people.filter(p => !n || `${p.first_name} ${p.last_name} ${p.email}`.toLowerCase().includes(n));
  }, [people, q]);
  const up = servers.filter(x => x.ok).length;
  const kind = useMascotKind();

  return (
    <>
      {/* 侧栏开关固定在左上角，开合时位置不变 */}
      <button className={`${styles.iconBtn} ${styles.sideToggle}`} aria-label="切换侧栏" title={open ? "收起侧栏" : "展开侧栏"}
        onClick={onToggle}><Icon name="menu" size={18} /></button>
      <aside className={`${styles.sidebar} ${open ? "" : styles.sidebarClosed}`}>
        <div className={styles.me} ref={meRef}>
          <button className={styles.account} onClick={() => setPop(v => (v ? "" : "card"))} aria-expanded={!!pop}>
            <Avatar seed={person?.email ?? ""} size={34} />
            <span className={styles.accountText}>
              <b>{person ? `${person.first_name} ${person.last_name}` : "…"}</b>
              <small>{person?.email ?? ""}</small>
            </span>
            <Icon name="arrow" size={14} className={pop ? styles.chevUp : styles.chevDown} />
          </button>
          {pop && (
            <div className={styles.userPop} role="dialog">
              {pop === "card" ? <>
                {person && <Card person={person} facts={facts} />}
                <button className={styles.switchBtn} onClick={() => setPop("switch")}>
                  <Icon name="users" size={15} /><span>切换用户</span><small>{people.length} 人</small><Icon name="arrow" size={12} />
                </button>
              </> : <>
                <div className={styles.switchHead}>
                  <button className={styles.backBtn} onClick={() => setPop("card")} aria-label="返回"><Icon name="arrow" size={12} /></button>
                  <label className={styles.whoSearch}>
                    <Icon name="search" size={14} />
                    <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜索名字或邮箱" autoFocus />
                  </label>
                </div>
                <div className={styles.whoList}>
                  {shown.map(p => (
                    <button key={p.email} className={p.email === person?.email ? styles.whoOn : ""}
                      onClick={() => { setPop(""); setQ(""); if (p.email !== person?.email) onPick(p); }}>
                      <Avatar seed={p.email} size={26} />
                      <span><b>{p.first_name} {p.last_name}</b><small>{p.email}</small></span>
                      <small className={styles.whoCount}>{p.tasks} 道题</small>
                    </button>
                  ))}
                </div>
              </>}
              <div className={styles.mascots}>
                {KINDS.map(k => (
                  <button key={k} className={k === kind ? styles.mascotOn : ""} onClick={() => setMascotKind(k)} aria-label={k}>
                    <Mascot kind={k} size={28} mood={k === kind ? "happy" : "idle"} />
                  </button>
                ))}
              </div>
              <div className={styles.envLine} title={servers.map(x => `${x.url.replace(/^https?:\/\//, "")} ${x.ok ? "在线" : "离线"}`).join("\n")}>
                <i className={up === servers.length && up ? styles.okDot : styles.warnDot} />AppWorld 环境 {up}/{servers.length} 在线
              </div>
            </div>
          )}
        </div>
        <div className={styles.envNav}>{nav}</div>
        {children}
      </aside>
    </>
  );
}
