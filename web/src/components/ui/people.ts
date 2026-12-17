"use client";

import { useCallback, useEffect, useState } from "react";
import { listPeople, type Person } from "@/lib/api";

/* 当前以谁的身份用这些应用：题库里的 106 个人之一，选择存在本地，对话页和评测页共用 */

const KEY = "appworld-lab.person";

export function usePeople() {
  const [people, setPeople] = useState<Person[]>([]);
  const [who, setWho] = useState("");
  useEffect(() => {
    listPeople().then(ps => {
      setPeople(ps);
      const saved = window.localStorage.getItem(KEY);
      setWho(w => w || (ps.some(p => p.email === saved) ? saved! : ps[0]?.email ?? ""));
    }).catch(() => setPeople([]));
  }, []);
  /** save = false：只是跟着打开的对话或题目换人，不改记住的选择 */
  const pick = useCallback((email: string, save = true) => {
    setWho(email);
    if (save) window.localStorage.setItem(KEY, email);
  }, []);
  const person = people.find(p => p.email === who) ?? null;
  return { people, person, pick };
}
