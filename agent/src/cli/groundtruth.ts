/**
 * 阶段 0：不调模型，把官方标准解法放进我们的沙盒执行一遍，再用我们的评测流程判分。
 * 全部通过说明环境服务、客户端、判分这条链路是对的；没通过的题列出来，评测时单独看待。
 *
 * 只有 train 和 dev 带标准解法。官方 verify 用 raise_on_failure=False：有的标准解法会碰到 422（比如"这首歌已经下载过"），
 * 它靠接口报错不抛异常继续往下走。agent 运行时用默认的 True，报错直接给模型看。
 *
 * --submit：验证评测适配器。标准解法里的 complete_task 换成只记下答案，答案按模型会在 <output> 里写的样子转成文字，
 * 再走执行 agent 那条路（answerValue → episode.submit → 判分）。全部通过说明不调 complete_task、由我们代交，判分不受影响。
 * 用法：npm run groundtruth -- --split dev [--concurrency 4] [--limit 10] [--submit]
 */
import { parseArgs } from "node:util";
import { loadConfig, loadDotenv } from "../config.js";
import { EnvPool } from "../sandbox/appworld/pool.js";
import { AppWorldTasks, isSplit } from "../sandbox/appworld/tasks.js";
import { AppWorldEpisode } from "../sandbox/appworld/episode.js";
import { answerValue } from "../harness/agents/react/index.js";

/** 代码里的 complete_task 只记下参数，最后打印出来 */
const CAPTURE = `_oa_done = {}
def _oa_complete_task(answer=None, status="success"):
    _oa_done.update(answer=answer, status=status)
    return {"message": "Marked the active task complete."}
apis.supervisor.complete_task = _oa_complete_task
`;
const MARK = "__OA_DONE__";

/** 答案 → 模型会写在 <output> 里的文字：没有答案就空着，字符串原样写，其余写 JSON */
export const outputText = (answer: unknown) => (answer == null ? "" : typeof answer === "string" ? answer : JSON.stringify(answer));

async function main(): Promise<void> {
  loadDotenv();
  const config = loadConfig();
  const { values: a } = parseArgs({ options: {
    split: { type: "string", default: "dev" }, concurrency: { type: "string", default: "0" }, limit: { type: "string", default: "0" },
    submit: { type: "boolean", default: false } } });
  const splits = a.split!.split(",");
  for (const s of splits) if (!isSplit(s) || s.startsWith("test")) throw new Error(`--split 只能是 train / dev（测试集没有标准解法）`);
  const bank = new AppWorldTasks(config.appworldData);
  const pool = await EnvPool.create(config.appworldUrls);
  let tasks = splits.flatMap((s) => bank.list(s as "train" | "dev"));
  if (Number(a.limit)) tasks = tasks.slice(0, Number(a.limit));
  const size = Number(a.concurrency) || pool.size;
  console.log(`${a.submit ? "[经评测适配器交卷] " : ""}${tasks.length} 题，${pool.size} 个环境服务，并发 ${size}`);

  const bad: string[] = [];
  let n = 0;
  const queue = [...tasks];
  await Promise.all(Array.from({ length: size }, async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      const ep = new AppWorldEpisode(t, pool, `gt-${t.task_id}`);
      let line = "";
      try {
        await ep.setup({ raise_on_failure: false });
        const code = bank.solution(t.task_id);
        if (!code) throw new Error("没有标准解法");
        let r;
        if (a.submit) {
          r = await ep.callTool("execute", { code: `${CAPTURE}${code}\nsolution(apis, requester)\nimport json\nprint("${MARK}" + json.dumps(_oa_done))\n` });
          const got = r.text.split(MARK)[1];
          if (!got) throw new Error(`没拿到答案：${r.text.slice(-200)}`);
          const done = JSON.parse(got) as { answer?: unknown; status?: string };
          if (ep.handedIn) throw new Error("complete_task 没有被替换掉");
          await ep.submit(answerValue(outputText(done.answer)), done.status === "fail" ? "fail" : "success");
        } else r = await ep.callTool("execute", { code: `${code}\nsolution(apis, requester)\n` });
        await ep.evaluate();
        const failed = ep.checks.filter((c) => !c.passed);
        line = ep.passed ? "PASS" : `FAIL ${r.ok ? "" : r.text.slice(0, 120).replace(/\s+/g, " ")} ${failed.map((c) => c.name).join(" | ").slice(0, 160)}`;
      } catch (e) {
        line = `ERR  ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
      } finally {
        await ep.teardown();
      }
      if (!line.startsWith("PASS")) bad.push(t.task_id);
      console.log(`[${String(++n).padStart(3)}/${tasks.length}] ${t.task_id.padEnd(12)} ${line}`);
    }
  }));
  console.log(`\n通过 ${tasks.length - bad.length}/${tasks.length}${bad.length ? `；没通过：${bad.join(", ")}` : ""}`);
  process.exit(bad.length ? 1 : 0);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
