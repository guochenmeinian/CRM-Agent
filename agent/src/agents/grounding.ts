/**
 * 写操作参数里的实体要有来处：邮箱和编号（USER_059、INC-000001、HRC0001234 这样的）必须在员工的话、分派交代的内容
 * 或者这次分派查到的工具结果里出现过，否则不执行，让业务 agent 先查出真实的值。
 *
 * 评测里常见的错是模型编一个看着合理的值直接写进去，比如给 Globex 的 Derek 发通知，没查联系人就写了 derek@globex.com。
 * 这类错误复核 agent 事后才能发现，这里在执行之前就拦下来。
 *
 * 同一个值只拦一次：值确实是对的、只是工具结果里看不到时（比如员工在别处给过），模型再调一次就放行，不会卡死。
 * 纯数字的 id 不查：数字到处都是，查了也分不出真假。
 */

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** 整个值是一个编号：大写字母开头，字母数字和 _ - 组成，至少 3 位数字 */
const ID = /^[A-Z][A-Z0-9]*(?:[_-][A-Z0-9]+)*$/;
const isId = (s: string) => ID.test(s) && (s.match(/\d/g)?.length ?? 0) >= 3;

/** 参数里的邮箱和编号，按出现顺序去重 */
export function references(args: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      const t = v.trim();
      if (isId(t)) out.push(t);
      for (const m of t.matchAll(EMAIL)) out.push(m[0]);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(args);
  return [...new Set(out)];
}

/** 一次分派里见过的文字：交代的内容、对话，以及之后每个工具结果 */
export class Grounding {
  private seen: string;
  private readonly warned = new Set<string>();

  constructor(...texts: string[]) {
    this.seen = texts.join("\n").toLowerCase();
  }

  /** 记下一个工具结果 */
  add(text: string): void {
    this.seen += `\n${text.toLowerCase()}`;
  }

  /** 写操作执行前：有没来处的值就返回给模型的说明（不执行），否则 null */
  check(args: Record<string, unknown>): string | null {
    const unknown = references(args).filter((v) => !this.seen.includes(v.toLowerCase()) && !this.warned.has(v));
    if (!unknown.length) return null;
    for (const v of unknown) this.warned.add(v);
    const list = unknown.map((v) => `"${v}"`).join(", ");
    return `Not run: ${list} did not come from the request or from any record you looked up in this sub-task. `
      + "Look up the real value first, for example the person's email on their user or contact record, or the record's number. "
      + "If the value is right and the tools cannot show it, call again with it.";
  }
}

/** 键按字母序排的 JSON：参数顺序不同也算同一次调用 */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/**
 * 同一次分派里，一模一样的写操作（同一个工具、同样的参数）成功过一次，再调就先不执行。
 *
 * 判分常是 COUNT(*) = 1：多发一条通知、多建一条记录都算错。评测里见过模型并行发完通知后又补发一遍
 * （给 Gregory 的通知 expected=1 actual=2）。失败的调用不记，改了参数重试不受影响。
 * 同一个调用只拦一次：真要再做一次（比如确实要两条一样的记录），模型再调就放行。
 */
export class Repeats {
  private readonly done = new Map<string, string>();
  private readonly warned = new Set<string>();

  /** 记下一次成功的写操作 */
  add(name: string, args: Record<string, unknown>, result: string): void {
    this.done.set(name + stable(args), result);
  }

  /** 写操作执行前：做过一模一样的就返回给模型的说明（不执行），否则 null */
  check(name: string, args: Record<string, unknown>): string | null {
    const key = name + stable(args);
    const prev = this.done.get(key);
    if (prev === undefined || this.warned.has(key)) return null;
    this.warned.add(key);
    return `Not run: you already made this exact call in this sub-task and it succeeded, so running it again would create a second record or send a second message. `
      + `Its result was: ${prev.slice(0, 300)}. If you really need a second one, call again.`;
  }
}
