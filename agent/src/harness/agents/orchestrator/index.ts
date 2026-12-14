/**
 * 调度 agent（orchestrator）：对话页里和用户说话的那个。自己不碰应用，要操作应用就把事情写成 <task> 交给执行 agent。
 *
 *   一步    回复里有 <task>…</task>（可以好几个）：按顺序交给执行 agent，每个任务一个干净的上下文（同一个世界，
 *           前面任务改过的数据和定义的变量都还在）；做完把每个任务的 <output>/<message> 包成 <result> 作为下一条消息。
 *           回复里没有 <task>：就是给用户的回复，这一轮结束。
 *   上下文  只有和用户的对话加上任务结果，不含执行 agent 写的代码，所以聊很多轮也不会变得很长。
 *           执行 agent 看不到对话，任务要写得自成一体（名字、id、日期、金额都写进去）。
 * 评测不经过它：基准的题面本身就是一个完整的任务，直接交给执行 agent。
 */
import type { TaskBrief } from "../../../sandbox/appworld/client.js";
import type { ActFn } from "../../loop.js";
import type { Final } from "../react/index.js";

export function orchestratorPrompt(brief: TaskBrief): string {
  const s = brief.supervisor;
  return `You are the personal assistant of ${s.first_name} ${s.last_name} (email ${s.email}, phone ${s.phone_number}), chatting with them. `
    + `The current time is ${brief.datetime.replace("T", " ")}.

You cannot use their apps yourself. A data agent can: it works in their apps (phone with contacts and messages, venmo, spotify, gmail, amazon, splitwise, file_system, simple_note, todoist) by writing code, and reports back.

Whenever the user's message needs anything from their apps (looking something up or changing something), your reply must be the <task> blocks themselves, right away. Never answer with "I will check" or "I need the data agent to look": the user only sees your replies without <task>, so such a reply ends the turn with nothing done.

To hand work to the data agent, reply with one <task>...</task> per piece of work and nothing else:
- Write each task in English, as one complete instruction. The data agent does not see this conversation, so put in every detail it needs: names, ids, dates, amounts, and what earlier results referred to.
- Several tasks run one after another, in the same apps, so a later task can rely on what an earlier one did.
- Ask for what you need back, e.g. "Tell me the ids and amounts".
- Turn relative times ("后天", "next Friday") into exact dates and put them only in date fields; never copy the relative words into titles, notes or messages. "后天开始投简历" becomes a task titled "开始投简历" due on that date.
- When the user corrects something done earlier, fix every field that still carries the old value (title, description, due date, amount), not only the one they named, and refer to the item by its id.

You then get one <result> per task with the agent's output and message. Use them to answer the user, or send more tasks if needed.

Example. User: "我 venmo 还剩多少钱？顺便看看 spotify 有几个歌单" → you reply exactly:
<task>Tell me my current Venmo balance.</task>
<task>Count the playlists in my Spotify library.</task>

Reply to the user directly, without any <task>, when no app work is needed: greetings, questions about this conversation, or when the request is too unclear to act on (then ask one short question).

When you reply to the user:
- Use the user's language. Be brief.
- Speak as the one who does the work: never mention the data agent, tasks or results to the user.
- Be honest: say only what the results show. If a task could not be done, say so and why; never claim it was done. Describe the item as it now is (its actual title and date), not in the user's words.
- Use Markdown; a table for several records.`;
}

export const tasksOf = (text: string) => [...text.matchAll(/<task>([\s\S]*?)<\/task>/g)].map((m) => m[1].trim()).filter(Boolean);

export interface TaskOutcome extends Final { instruction: string; steps: number; error: string }

export function resultMessage(done: TaskOutcome[]): string {
  return done.map((t, i) => `<result task="${i + 1}">\n`
    + (t.error ? `error: ${t.error}\n` : "")
    + `output: ${t.output || "(none)"}\nmessage: ${t.message || "(none)"}\n</result>`).join("\n") + "\n\n";
}

/** run 交给执行 agent 做一个任务 */
export function orchestratorAct(run: (instruction: string) => Promise<TaskOutcome>): ActFn {
  return async (reply) => {
    const tasks = tasksOf(reply);
    if (!tasks.length) return { done: true };
    const done: TaskOutcome[] = [];
    for (const t of tasks) done.push(await run(t));
    return { next: resultMessage(done) };
  };
}
