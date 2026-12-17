"use client";
import { useState, useEffect } from "react";

type Info = {
  source: string;
  model?: string;
  schema: Record<string, string[]>;
  single: number;
  interactive: number;
};
type Message = {
  role: "assistant" | "user";
  content: string;
  calls?: string[];
};
type Task = { idx: number; task: string; query: string };
async function api(path: string, data?: unknown) {
  const res = await fetch(
    "/api/" + path,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }
      : {},
  );
  const value = await res.json();
  if (!res.ok || value.error) throw new Error(value.error || value.message);
  return value;
}

export default function Workspace() {
  const [info, setInfo] = useState<Info>();
  const [view, setView] = useState("query_sql");
  const [input, setInput] = useState('SELECT * FROM "Case" LIMIT 10');
  const [messages, history] = useState<Message[]>([]);
  const [result, show] = useState<Record<string, unknown>[]>([]);
  const [notice, tell] = useState("");
  const [busy, wait] = useState(false);
  const [offset, page] = useState(0);
  const [tasks, list] = useState<Task[]>([]);
  const split = view === "interactive" || view === "single" ? view : null;
  useEffect(() => {
    api("info")
      .then(setInfo)
      .catch(() => tell("连接失败，请检查后端和数据快照。"));
  }, []);
  useEffect(() => {
    let live = true;
    if (split)
      api("tasks?split=" + split + "&offset=" + offset)
        .then((rows) => {
          if (live) list(rows);
        })
        .catch(() => {
          if (live) tell("读取题库失败");
        });
    return () => {
      live = false;
    };
  }, [split, offset]);
  function select(name: string, text?: string) {
    setView(name);
    page(0);
    list([]);
    show([]);
    tell("");
    setInput(
      text ??
        ({
          query_sql: 'SELECT * FROM "Case" LIMIT 10',
          search_docs: "断连",
          chat: "澄海物流有哪些未关闭的工单？",
        }[name] ||
          ""),
    );
  }
  async function submit() {
    wait(true);
    tell("");
    show([]);
    try {
      if (view === "chat") {
        const next: Message[] = [
          ...messages.slice(-14),
          { role: "user", content: input },
        ];
        const { answer, calls } = await api("chat", {
          messages: next.map(({ role, content }) => ({ role, content })),
        });
        history([...next, { role: "assistant", content: answer, calls }]);
        setInput("");
      } else {
        const data = await api("tool", { tool: view, input });
        const rows = data.rows ?? data;
        show(rows);
        tell(data.truncated ? "仅显示前 50 行" : rows.length + " 条记录");
      }
    } catch (e) {
      tell(String(e));
    } finally {
      wait(false);
    }
  }
  const columns = Object.keys(result[0] ?? {});
  return (
    <main>
      <header>
        <strong>CRM Lab</strong> / B2B 工作台{" "}
        <small>
          {info
            ? info.source === "demo"
              ? "本地演示数据"
              : "B2B 快照"
            : "连接中"}
        </small>
      </header>
      <nav>
        {Object.entries({
          query_sql: "数据查询",
          search_docs: "知识与通话",
          chat: "助手对话",
          single: "单轮题库",
          interactive: "交互题库",
        }).map(([id, title]) => (
          <button
            key={id}
            disabled={busy}
            aria-pressed={view === id}
            onClick={() => select(id)}
          >
            {title}
          </button>
        ))}
      </nav>
      <section>
        <article>
          {split ? (
            <>
              <h2>CRMArena-Pro · {info?.[split]} 题</h2>
              <p>题面预览 · 不含参考答案</p>
              {!info?.[split] && <p>运行 make crm-data 后重启后端。</p>}
              {tasks.map((t) => (
                <div className="card" key={t.idx}>
                  <b>
                    #{t.idx}　{t.task}
                  </b>
                  <p>{t.query}</p>
                </div>
              ))}
              <button disabled={!offset} onClick={() => page(offset - 10)}>
                上一页
              </button>
              　{offset / 10 + 1}　
              <button
                disabled={offset + 10 >= (info?.[split] || 0)}
                onClick={() => page(offset + 10)}
              >
                下一页
              </button>
            </>
          ) : (
            <>
              <h2>
                {view === "chat"
                  ? "询问 CRM 助手"
                  : view === "query_sql"
                    ? "只读 SQL 查询"
                    : "检索知识库与通话转写"}
              </h2>
              {view === "chat" && (
                <>
                  <p>
                    {info?.model || "配置 .env 中的 LLM_* 并重启后端后可用"}
                  </p>
                  {messages.map((m, i) => (
                    <div key={i} className="card">
                      <b>{m.role === "user" ? "你" : "助手"}</b>
                      <p>{m.content}</p>
                      {m.calls?.join(" → ")}
                    </div>
                  ))}
                  {messages.length > 0 && (
                    <button disabled={busy} onClick={() => history([])}>
                      清空对话
                    </button>
                  )}
                </>
              )}
              <textarea
                aria-label="输入内容"
                value={input}
                disabled={busy}
                onChange={(e) => setInput(e.target.value)}
              />
              <button
                className="primary"
                disabled={
                  !input.trim() ||
                  busy ||
                  !info ||
                  (view === "chat" && !info.model)
                }
                onClick={submit}
              >
                {busy ? "处理中…" : view === "chat" ? "发送" : "执行查询"}
              </button>
            </>
          )}
          <p role="status">{notice}</p>
          {columns.length > 0 && (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.map((row, i) => (
                    <tr key={i}>
                      {columns.map((c) => (
                        <td key={c}>{String(row[c] ?? "—")}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>
        <aside>
          <h3>本地表结构</h3>
          {Object.entries(info?.schema || {}).map(([name, cols]) => (
            <div key={name}>
              <button
                disabled={busy}
                onClick={() =>
                  select("query_sql", 'SELECT * FROM "' + name + '" LIMIT 10')
                }
              >
                {name}
              </button>
              <p>{cols.join(" · ")}</p>
            </div>
          ))}
        </aside>
      </section>
    </main>
  );
}
