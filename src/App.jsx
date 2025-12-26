import React, { useEffect, useMemo, useRef, useState } from "react";

/**
 * BrainOS (MVP)
 * - 纯前端单页应用（无后端），数据存储在 localStorage
 * - 功能：聊天记账 / 重大事件 / 每日计划(早/晚) / 月报&年报 / 导入导出
 *
 * 你可以把这个文件放到 Vite + React 项目里的 App.jsx 直接运行。
 */

// ---------- utils ----------
const LS_KEY = "brainos.v1";

function uid(prefix = "id") {
  return `${prefix}_${Math.random().toString(16).slice(2)}_${Date.now().toString(16)}`;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function toISODate(d) {
  const dt = new Date(d);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

function startOfMonth(isoDate) {
  const d = new Date(isoDate);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-01`;
}

function isValidISODate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(s).getTime());
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function downloadText(filename, text) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function downloadJSON(filename, obj) {
  downloadText(filename, JSON.stringify(obj, null, 2));
}

// ---------- parsing: chat -> transaction ----------
// 支持例子：
// - "支出 38 午饭" / "花了38买咖啡" / "收入 5000 工资" / "+50 退款" / "-20 打车"
// - 可识别日期："2025-12-15" 或 "12月15日"（默认当年）
function parseTransactionFromText(text, nowISO = toISODate(new Date())) {
  const raw = (text || "").trim();
  if (!raw) return null;

  // date
  let date = null;
  const isoMatch = raw.match(/(\d{4}[\/-]\d{1,2}[\/-]\d{1,2})/);
  if (isoMatch) {
    const x = isoMatch[1].replaceAll("/", "-");
    const parts = x.split("-").map((v) => Number(v));
    if (parts.length === 3) {
      const d = `${parts[0]}-${pad2(parts[1])}-${pad2(parts[2])}`;
      if (isValidISODate(d)) date = d;
    }
  }
  if (!date) {
    const mdMatch = raw.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (mdMatch) {
      const y = new Date(nowISO).getFullYear();
      const m = Number(mdMatch[1]);
      const dd = Number(mdMatch[2]);
      const d = `${y}-${pad2(m)}-${pad2(dd)}`;
      if (isValidISODate(d)) date = d;
    }
  }
  if (!date) date = nowISO;

  // amount
  // 优先匹配显式 + / -
  const signed = raw.match(/([+-])\s*(\d+(?:\.\d+)?)/);
  const amountMatch = signed || raw.match(/(\d+(?:\.\d+)?)/);
  if (!amountMatch) return null;

  let sign = null;
  let amount = 0;
  if (signed) {
    sign = signed[1];
    amount = Number(signed[2]);
  } else {
    amount = Number(amountMatch[1]);
  }
  if (!Number.isFinite(amount) || amount <= 0) return null;

  // type
  const hasIncome = /收入|进账|到账|工资|奖金|报销|退款|返现|入账/.test(raw);
  const hasExpense = /支出|花了|消费|买了|付款|转出|打车|外卖|房租|水电|餐|午饭|晚饭|早餐/.test(raw);
  let type = "expense";
  if (sign === "+") type = "income";
  else if (sign === "-") type = "expense";
  else if (hasIncome && !hasExpense) type = "income";
  else if (hasExpense && !hasIncome) type = "expense";
  else type = "expense";

  // category & note: 尝试从金额后面的词提取
  let rest = raw;
  // 去掉日期
  rest = rest.replace(/\d{4}[\/-]\d{1,2}[\/-]\d{1,2}/g, " ");
  rest = rest.replace(/\d{1,2}\s*月\s*\d{1,2}\s*日/g, " ");
  // 去掉关键词
  rest = rest.replace(/收入|支出|花了|消费|买了|进账|到账|工资|奖金|报销|退款|返现|入账/g, " ");
  // 去掉金额（含符号）
  rest = rest.replace(/[+-]?\s*\d+(?:\.\d+)?/g, " ");
  rest = rest.replace(/\s+/g, " ").trim();

  const category = rest ? rest.split(" ")[0].slice(0, 12) : "未分类";
  const note = rest ? rest.slice(0, 80) : "";

  return {
    id: uid("tx"),
    date,
    type,
    amount,
    category,
    note,
    source: "chat",
    createdAt: new Date().toISOString(),
  };
}

// ---------- storage model ----------
function defaultState() {
  const today = toISODate(new Date());
  return {
    version: 1,
    ledger: { transactions: [] },
    events: { major: [] },
    daily: { logs: {} }, // logs[isoDate] = { todos: [{id,text,done,priority}], evening: {summary, wins, improvements} }
    ui: { lastTab: "ledger", lastDate: today },
  };
}

function loadState() {
  const raw = localStorage.getItem(LS_KEY);
  const st = safeJsonParse(raw, null);
  if (!st || typeof st !== "object") return defaultState();
  // 简单兼容
  const merged = { ...defaultState(), ...st };
  merged.ledger = { ...defaultState().ledger, ...(st.ledger || {}) };
  merged.events = { ...defaultState().events, ...(st.events || {}) };
  merged.daily = { ...defaultState().daily, ...(st.daily || {}) };
  merged.ui = { ...defaultState().ui, ...(st.ui || {}) };
  return merged;
}

function saveState(st) {
  localStorage.setItem(LS_KEY, JSON.stringify(st));
}

// ---------- UI primitives ----------
function Chip({ children, className = "" }) {
  return (
    <span
      className={
        "inline-flex items-center rounded-full border border-zinc-200 bg-white px-2 py-0.5 text-xs text-zinc-700 shadow-sm " +
        className
      }
    >
      {children}
    </span>
  );
}

function Button({ children, onClick, variant = "primary", className = "", disabled }) {
  const base =
    "inline-flex items-center justify-center rounded-2xl px-3 py-2 text-sm font-medium transition active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed";
  const styles =
    variant === "primary"
      ? "bg-zinc-900 text-white hover:bg-zinc-800"
      : variant === "ghost"
        ? "bg-transparent text-zinc-900 hover:bg-zinc-100"
        : variant === "danger"
          ? "bg-red-600 text-white hover:bg-red-500"
          : "bg-zinc-100 text-zinc-900 hover:bg-zinc-200";
  return (
    <button disabled={disabled} onClick={onClick} className={`${base} ${styles} ${className}`}>
      {children}
    </button>
  );
}

function Input({ value, onChange, placeholder, className = "", type = "text" }) {
  return (
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className={
        "w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:ring-2 focus:ring-zinc-300 " +
        className
      }
    />
  );
}

function Textarea({ value, onChange, placeholder, className = "", rows = 4 }) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      rows={rows}
      className={
        "w-full rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:ring-2 focus:ring-zinc-300 " +
        className
      }
    />
  );
}

function Card({ title, subtitle, right, children }) {
  return (
    <div className="rounded-3xl border border-zinc-200 bg-white p-4 shadow-sm">
      {(title || right) && (
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            {title && <div className="text-base font-semibold text-zinc-900">{title}</div>}
            {subtitle && <div className="text-sm text-zinc-500">{subtitle}</div>}
          </div>
          {right}
        </div>
      )}
      {children}
    </div>
  );
}

function SectionTitle({ title, hint, right }) {
  return (
    <div className="mb-2 flex items-end justify-between gap-2">
      <div>
        <div className="text-lg font-semibold text-zinc-900">{title}</div>
        {hint && <div className="text-sm text-zinc-500">{hint}</div>}
      </div>
      {right}
    </div>
  );
}

// ---------- main ----------
export default function App() {
  const [state, setState] = useState(() => loadState());

  // persist
  useEffect(() => {
    saveState(state);
  }, [state]);

  const todayISO = toISODate(new Date());
  const [tab, setTab] = useState(state.ui.lastTab || "ledger");
  const [activeDate, setActiveDate] = useState(state.ui.lastDate || todayISO);

  useEffect(() => {
    setState((s) => ({ ...s, ui: { ...s.ui, lastTab: tab, lastDate: activeDate } }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, activeDate]);

  // ---------- ledger: chat + list ----------
  const [chatInput, setChatInput] = useState("");
  const [chat, setChat] = useState(() => {
    // 不持久化聊天记录，避免 localStorage 太大；只保留本次会话
    return [{ role: "assistant", text: "我是你的 BrainOS。你可以像聊天一样记账：例如『支出 38 午饭』或『收入 5000 工资』。也可以写日期：『2025-12-15 支出 1200 房租』。" }];
  });

  const transactions = state.ledger.transactions;

  const monthKey = useMemo(() => (activeDate ? activeDate.slice(0, 7) : todayISO.slice(0, 7)), [activeDate, todayISO]);
  const [ledgerFilter, setLedgerFilter] = useState({ month: monthKey, type: "all", q: "" });

  useEffect(() => {
    setLedgerFilter((f) => ({ ...f, month: monthKey }));
  }, [monthKey]);

  const filteredTx = useMemo(() => {
    return (transactions || [])
      .filter((t) => (ledgerFilter.month ? t.date?.startsWith(ledgerFilter.month) : true))
      .filter((t) => (ledgerFilter.type === "all" ? true : t.type === ledgerFilter.type))
      .filter((t) => {
        const q = ledgerFilter.q.trim();
        if (!q) return true;
        return `${t.category} ${t.note}`.toLowerCase().includes(q.toLowerCase());
      })
      .sort((a, b) => (a.date === b.date ? b.createdAt.localeCompare(a.createdAt) : b.date.localeCompare(a.date)));
  }, [transactions, ledgerFilter]);

  const ledgerSummary = useMemo(() => {
    let income = 0;
    let expense = 0;
    for (const t of filteredTx) {
      if (t.type === "income") income += t.amount;
      else expense += t.amount;
    }
    return { income, expense, net: income - expense };
  }, [filteredTx]);

  function addTransaction(tx) {
    setState((s) => ({
      ...s,
      ledger: {
        ...s.ledger,
        transactions: [tx, ...(s.ledger.transactions || [])],
      },
    }));
  }

  function deleteTransaction(id) {
    setState((s) => ({
      ...s,
      ledger: { ...s.ledger, transactions: (s.ledger.transactions || []).filter((t) => t.id !== id) },
    }));
  }

  function handleChatSend() {
    const text = chatInput.trim();
    if (!text) return;
    setChat((c) => [...c, { role: "user", text }]);

    const tx = parseTransactionFromText(text, todayISO);
    if (tx) {
      addTransaction(tx);
      setChat((c) => [...c, { role: "assistant", text: `✅ 记下了：${tx.date} · ${tx.type === "income" ? "收入" : "支出"} ¥${tx.amount} · ${tx.category}${tx.note ? `（${tx.note}）` : ""}` }]);
    } else {
      setChat((c) => [
        ...c,
        {
          role: "assistant",
          text: "我没识别到明确的金额/收入支出。你可以试试：『支出 38 午饭』、『收入 5000 工资』、『-20 打车』或加日期『2025-12-15 支出 1200 房租』。",
        },
      ]);
    }

    setChatInput("");
  }

  // ---------- major events ----------
  const [eventDraft, setEventDraft] = useState({ title: "", date: activeDate, notes: "", tags: "" });

  useEffect(() => {
    setEventDraft((d) => ({ ...d, date: activeDate }));
  }, [activeDate]);

  const majorEvents = useMemo(() => {
    return (state.events.major || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  }, [state.events.major]);

  function addMajorEvent() {
    const title = eventDraft.title.trim();
    const date = eventDraft.date.trim();
    if (!title || !isValidISODate(date)) return;
    const tags = eventDraft.tags
      .split(/[,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 8);
    const ev = { id: uid("ev"), title: title.slice(0, 60), date, notes: eventDraft.notes.slice(0, 500), tags, createdAt: new Date().toISOString() };
    setState((s) => ({ ...s, events: { ...s.events, major: [ev, ...(s.events.major || [])] } }));
    setEventDraft({ title: "", date: activeDate, notes: "", tags: "" });
  }

  function deleteMajorEvent(id) {
    setState((s) => ({ ...s, events: { ...s.events, major: (s.events.major || []).filter((e) => e.id !== id) } }));
  }

  // ---------- daily logs ----------
  const log = state.daily.logs?.[activeDate] || { todos: [], evening: { summary: "", wins: "", improvements: "" } };
  const [todoText, setTodoText] = useState("");
  const [todoPriority, setTodoPriority] = useState("M");

  function ensureLog(updater) {
    setState((s) => {
      const logs = { ...(s.daily.logs || {}) };
      const cur = logs[activeDate] || { todos: [], evening: { summary: "", wins: "", improvements: "" } };
      logs[activeDate] = updater(cur);
      return { ...s, daily: { ...s.daily, logs } };
    });
  }

  function addTodo() {
    const t = todoText.trim();
    if (!t) return;
    ensureLog((cur) => ({
      ...cur,
      todos: [{ id: uid("todo"), text: t.slice(0, 120), done: false, priority: todoPriority }, ...(cur.todos || [])],
    }));
    setTodoText("");
    setTodoPriority("M");
  }

  function toggleTodo(id) {
    ensureLog((cur) => ({
      ...cur,
      todos: (cur.todos || []).map((x) => (x.id === id ? { ...x, done: !x.done } : x)),
    }));
  }

  function deleteTodo(id) {
    ensureLog((cur) => ({ ...cur, todos: (cur.todos || []).filter((x) => x.id !== id) }));
  }

  function setEvening(field, value) {
    ensureLog((cur) => ({ ...cur, evening: { ...(cur.evening || {}), [field]: value } }));
  }

  const dailyStats = useMemo(() => {
    const todos = log.todos || [];
    const total = todos.length;
    const done = todos.filter((t) => t.done).length;
    return { total, done, rate: total ? Math.round((done / total) * 100) : 0 };
  }, [log.todos]);

  // ---------- reports ----------
  const [reportMonth, setReportMonth] = useState(todayISO.slice(0, 7));
  const [reportYear, setReportYear] = useState(String(new Date().getFullYear()));

  const monthReport = useMemo(() => {
    const logs = state.daily.logs || {};
    const days = Object.keys(logs)
      .filter((d) => d.startsWith(reportMonth))
      .sort();

    const tx = (state.ledger.transactions || []).filter((t) => t.date?.startsWith(reportMonth));
    let income = 0;
    let expense = 0;
    const byCat = new Map();
    for (const t of tx) {
      if (t.type === "income") income += t.amount;
      else expense += t.amount;
      const key = t.category || "未分类";
      byCat.set(key, (byCat.get(key) || 0) + t.amount * (t.type === "income" ? 1 : -1));
    }

    // completion
    let totalTodos = 0;
    let doneTodos = 0;
    const highlights = [];
    for (const d of days) {
      const L = logs[d];
      const todos = L?.todos || [];
      totalTodos += todos.length;
      doneTodos += todos.filter((x) => x.done).length;
      const s = (L?.evening?.summary || "").trim();
      if (s) highlights.push({ date: d, summary: s });
    }

    const events = (state.events.major || []).filter((e) => e.date?.startsWith(reportMonth)).sort((a, b) => a.date.localeCompare(b.date));

    const topCats = Array.from(byCat.entries())
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .slice(0, 8);

    const completionRate = totalTodos ? Math.round((doneTodos / totalTodos) * 100) : 0;

    const md = [];
    md.push(`# 月度报告：${reportMonth}`);
    md.push("");
    md.push(`## 1) 每日计划执行`);
    md.push(`- 记录天数：${days.length}`);
    md.push(`- 待办完成率：${completionRate}%（完成 ${doneTodos} / 总计 ${totalTodos}）`);
    md.push("");
    if (highlights.length) {
      md.push("## 2) 晚间总结摘录（Top）");
      for (const h of highlights.slice(0, 10)) {
        md.push(`- ${h.date}：${h.summary}`);
      }
      md.push("");
    }

    md.push(`## 3) 记账概览`);
    md.push(`- 收入：¥${income.toFixed(2)}`);
    md.push(`- 支出：¥${expense.toFixed(2)}`);
    md.push(`- 净额：¥${(income - expense).toFixed(2)}`);
    if (topCats.length) {
      md.push("\n### 分类净额（收入为正、支出为负）");
      for (const [k, v] of topCats) md.push(`- ${k}：${v >= 0 ? "+" : ""}¥${v.toFixed(2)}`);
    }

    md.push("");
    md.push(`## 4) 本月重大事件`);
    if (!events.length) {
      md.push("- （本月暂无记录）");
    } else {
      for (const e of events) {
        md.push(`- ${e.date}：**${e.title}**${e.tags?.length ? `（${e.tags.join("/")}）` : ""}${e.notes ? ` — ${e.notes}` : ""}`);
      }
    }

    md.push("");
    md.push("---");
    md.push(`生成时间：${new Date().toLocaleString()}`);

    return md.join("\n");
  }, [reportMonth, state.daily.logs, state.ledger.transactions, state.events.major]);

  const yearReport = useMemo(() => {
    const y = reportYear;
    const logs = state.daily.logs || {};
    const events = (state.events.major || []).filter((e) => e.date?.startsWith(y)).sort((a, b) => a.date.localeCompare(b.date));
    const tx = (state.ledger.transactions || []).filter((t) => t.date?.startsWith(y));

    // monthly totals
    const mIncome = new Map();
    const mExpense = new Map();
    const catExpense = new Map();

    for (const t of tx) {
      const m = t.date.slice(0, 7);
      if (t.type === "income") mIncome.set(m, (mIncome.get(m) || 0) + t.amount);
      else {
        mExpense.set(m, (mExpense.get(m) || 0) + t.amount);
        const k = t.category || "未分类";
        catExpense.set(k, (catExpense.get(k) || 0) + t.amount);
      }
    }

    const months = Array.from({ length: 12 }, (_, i) => `${y}-${pad2(i + 1)}`);

    // daily completion summary
    const dayKeys = Object.keys(logs).filter((d) => d.startsWith(y)).sort();
    let totalTodos = 0;
    let doneTodos = 0;
    const notable = [];
    for (const d of dayKeys) {
      const L = logs[d];
      const todos = L?.todos || [];
      totalTodos += todos.length;
      doneTodos += todos.filter((x) => x.done).length;
      const s = (L?.evening?.summary || "").trim();
      if (s) notable.push({ date: d, summary: s });
    }
    const completionRate = totalTodos ? Math.round((doneTodos / totalTodos) * 100) : 0;

    const topExpenseCats = Array.from(catExpense.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10);

    const totalIncome = Array.from(mIncome.values()).reduce((a, b) => a + b, 0);
    const totalExpense = Array.from(mExpense.values()).reduce((a, b) => a + b, 0);

    const md = [];
    md.push(`# 年终总结：${y}`);
    md.push("");

    md.push("## 1) 这一年你做得怎么样（任务/习惯）");
    md.push(`- 记录天数：${dayKeys.length}`);
    md.push(`- 待办完成率：${completionRate}%（完成 ${doneTodos} / 总计 ${totalTodos}）`);
    md.push("");

    md.push("## 2) 财务概览");
    md.push(`- 年收入：¥${totalIncome.toFixed(2)}`);
    md.push(`- 年支出：¥${totalExpense.toFixed(2)}`);
    md.push(`- 年净额：¥${(totalIncome - totalExpense).toFixed(2)}`);
    if (topExpenseCats.length) {
      md.push("\n### 支出 Top 分类");
      for (const [k, v] of topExpenseCats) md.push(`- ${k}：¥${v.toFixed(2)}`);
    }

    md.push("\n### 每月收支");
    md.push("| 月份 | 收入 | 支出 | 净额 |");
    md.push("|---|---:|---:|---:|");
    for (const m of months) {
      const inc = mIncome.get(m) || 0;
      const exp = mExpense.get(m) || 0;
      md.push(`| ${m} | ¥${inc.toFixed(2)} | ¥${exp.toFixed(2)} | ¥${(inc - exp).toFixed(2)} |`);
    }

    md.push("\n## 3) 重大事件时间线");
    if (!events.length) md.push("- （本年暂无记录）");
    else {
      for (const e of events) {
        md.push(`- ${e.date}：**${e.title}**${e.tags?.length ? `（${e.tags.join("/")}）` : ""}${e.notes ? ` — ${e.notes}` : ""}`);
      }
    }

    md.push("\n## 4) 你写下的那些瞬间（晚间总结摘录）");
    if (!notable.length) md.push("- （本年暂无摘录）");
    else {
      for (const n of notable.slice(0, 20)) md.push(`- ${n.date}：${n.summary}`);
    }

    md.push("\n---");
    md.push(`生成时间：${new Date().toLocaleString()}`);

    return md.join("\n");
  }, [reportYear, state.daily.logs, state.events.major, state.ledger.transactions]);

  // ---------- import/export ----------
  const fileRef = useRef(null);
  function exportAll() {
    downloadJSON(`BrainOS-backup-${toISODate(new Date())}.json`, state);
  }
  function importAll(file) {
    const reader = new FileReader();
    reader.onload = () => {
      const obj = safeJsonParse(String(reader.result || ""), null);
      if (!obj || typeof obj !== "object") {
        alert("导入失败：文件不是有效 JSON");
        return;
      }
      // 轻度校验
      const merged = { ...defaultState(), ...obj };
      saveState(merged);
      setState(merged);
      alert("导入完成 ✅");
    };
    reader.readAsText(file);
  }

  function clearAll() {
    if (!confirm("确定要清空所有数据吗？此操作不可撤销。")) return;
    const st = defaultState();
    saveState(st);
    setState(st);
    setChat([{ role: "assistant", text: "已清空。我们可以重新开始：『支出 38 午饭』。" }]);
    setTab("ledger");
    setActiveDate(toISODate(new Date()));
  }

  // ---------- layout ----------
  const tabs = [
    { key: "ledger", label: "聊天记账" },
    { key: "events", label: "重大事件" },
    { key: "daily", label: "今日计划" },
    { key: "reports", label: "报告" },
    { key: "data", label: "数据" },
  ];

  return (
    <div className="min-h-screen bg-zinc-50">
      <div className="mx-auto max-w-6xl px-4 py-6">
        <header className="mb-6 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <div className="text-2xl font-semibold tracking-tight text-zinc-900">BrainOS</div>
            <div className="text-sm text-zinc-500">一个把“记账 + 事件 + 日程 + 总结”塞进同一个大脑的网页（MVP）</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Chip>数据仅存本机 localStorage</Chip>
            <div className="w-44">
              <Input type="date" value={activeDate} onChange={setActiveDate} />
            </div>
          </div>
        </header>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-[240px_1fr]">
          <aside className="rounded-3xl border border-zinc-200 bg-white p-3 shadow-sm">
            <div className="mb-2 text-sm font-semibold text-zinc-700">功能</div>
            <div className="flex flex-col gap-1">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  onClick={() => setTab(t.key)}
                  className={
                    "flex items-center justify-between rounded-2xl px-3 py-2 text-left text-sm transition " +
                    (tab === t.key ? "bg-zinc-900 text-white" : "text-zinc-800 hover:bg-zinc-100")
                  }
                >
                  <span>{t.label}</span>
                  {t.key === "daily" && <span className={tab === t.key ? "text-white/80" : "text-zinc-400"}>{activeDate}</span>}
                </button>
              ))}
            </div>

            <div className="mt-4 rounded-2xl bg-zinc-50 p-3 text-xs text-zinc-600">
              <div className="font-semibold text-zinc-700">快速用法</div>
              <div className="mt-1">聊天记账：写『支出 38 午饭』</div>
              <div>重大事件：填标题+日期</div>
              <div>今日计划：早上列待办，晚上写总结</div>
            </div>
          </aside>

          <main className="space-y-4">
            {tab === "ledger" && (
              <>
                <SectionTitle
                  title="聊天记账"
                  hint="像聊天一样输入；识别到金额会自动入账。"
                  right={
                    <div className="flex items-center gap-2">
                      <Chip>{ledgerFilter.month}</Chip>
                    </div>
                  }
                />

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <Card
                    title="对话"
                    subtitle="建议格式：支出 38 午饭 / 收入 5000 工资 / 2025-12-15 支出 1200 房租"
                  >
                    <div className="h-[360px] overflow-auto rounded-2xl border border-zinc-100 bg-zinc-50 p-3">
                      <div className="space-y-2">
                        {chat.map((m, i) => (
                          <div key={i} className={"flex " + (m.role === "user" ? "justify-end" : "justify-start")}>
                            <div
                              className={
                                "max-w-[85%] rounded-3xl px-3 py-2 text-sm shadow-sm " +
                                (m.role === "user" ? "bg-zinc-900 text-white" : "bg-white text-zinc-900")
                              }
                            >
                              {m.text}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="mt-3 flex gap-2">
                      <Input
                        value={chatInput}
                        onChange={setChatInput}
                        placeholder="比如：支出 38 午饭 / 收入 5000 工资 / -20 打车"
                        className="flex-1"
                      />
                      <Button onClick={handleChatSend}>发送</Button>
                    </div>
                  </Card>

                  <Card
                    title="本月账单"
                    subtitle="筛选、查看分类与收支概览"
                    right={
                      <div className="flex items-center gap-2">
                        <select
                          value={ledgerFilter.type}
                          onChange={(e) => setLedgerFilter((f) => ({ ...f, type: e.target.value }))}
                          className="rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-zinc-300"
                        >
                          <option value="all">全部</option>
                          <option value="expense">支出</option>
                          <option value="income">收入</option>
                        </select>
                      </div>
                    }
                  >
                    <div className="mb-3 grid grid-cols-3 gap-2">
                      <div className="rounded-2xl bg-zinc-50 p-3">
                        <div className="text-xs text-zinc-500">收入</div>
                        <div className="text-base font-semibold">¥{ledgerSummary.income.toFixed(2)}</div>
                      </div>
                      <div className="rounded-2xl bg-zinc-50 p-3">
                        <div className="text-xs text-zinc-500">支出</div>
                        <div className="text-base font-semibold">¥{ledgerSummary.expense.toFixed(2)}</div>
                      </div>
                      <div className="rounded-2xl bg-zinc-50 p-3">
                        <div className="text-xs text-zinc-500">净额</div>
                        <div className="text-base font-semibold">¥{ledgerSummary.net.toFixed(2)}</div>
                      </div>
                    </div>

                    <div className="mb-2">
                      <Input
                        value={ledgerFilter.q}
                        onChange={(v) => setLedgerFilter((f) => ({ ...f, q: v }))}
                        placeholder="搜索分类/备注"
                      />
                    </div>

                    <div className="max-h-[360px] overflow-auto rounded-2xl border border-zinc-100">
                      <table className="w-full text-left text-sm">
                        <thead className="sticky top-0 bg-white">
                          <tr className="border-b border-zinc-100">
                            <th className="px-3 py-2 font-semibold">日期</th>
                            <th className="px-3 py-2 font-semibold">类型</th>
                            <th className="px-3 py-2 font-semibold">分类</th>
                            <th className="px-3 py-2 font-semibold">金额</th>
                            <th className="px-3 py-2 font-semibold">操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredTx.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="px-3 py-6 text-center text-zinc-500">
                                暂无记录
                              </td>
                            </tr>
                          ) : (
                            filteredTx.map((t) => (
                              <tr key={t.id} className="border-b border-zinc-100 last:border-b-0">
                                <td className="px-3 py-2 text-zinc-700">{t.date}</td>
                                <td className="px-3 py-2">
                                  <Chip className={t.type === "income" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-rose-200 bg-rose-50 text-rose-700"}>
                                    {t.type === "income" ? "收入" : "支出"}
                                  </Chip>
                                </td>
                                <td className="px-3 py-2 text-zinc-900">
                                  {t.category}
                                  {t.note ? <div className="text-xs text-zinc-500">{t.note}</div> : null}
                                </td>
                                <td className="px-3 py-2 font-semibold">¥{t.amount.toFixed(2)}</td>
                                <td className="px-3 py-2">
                                  <Button variant="ghost" className="px-2 py-1" onClick={() => deleteTransaction(t.id)}>
                                    删除
                                  </Button>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </Card>
                </div>
              </>
            )}

            {tab === "events" && (
              <>
                <SectionTitle title="重大事件" hint="记录你认为“值得被记住”的事情，年终自动汇总。" />

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <Card title="添加事件" subtitle="标题 + 日期（可选备注/标签）">
                    <div className="space-y-2">
                      <Input value={eventDraft.title} onChange={(v) => setEventDraft((d) => ({ ...d, title: v }))} placeholder="事件标题（例如：拿到offer / 搬家 / 旅行）" />
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                        <Input type="date" value={eventDraft.date} onChange={(v) => setEventDraft((d) => ({ ...d, date: v }))} />
                        <Input value={eventDraft.tags} onChange={(v) => setEventDraft((d) => ({ ...d, tags: v }))} placeholder="标签（用逗号分隔：工作,健康,关系…）" />
                      </div>
                      <Textarea value={eventDraft.notes} onChange={(v) => setEventDraft((d) => ({ ...d, notes: v }))} placeholder="备注（可选：为什么重要？带来了什么变化？）" rows={4} />
                      <div className="flex justify-end">
                        <Button onClick={addMajorEvent} disabled={!eventDraft.title.trim() || !isValidISODate(eventDraft.date)}>
                          记录
                        </Button>
                      </div>
                    </div>
                  </Card>

                  <Card title="事件列表" subtitle="按时间排序（可用于年终回顾）">
                    <div className="max-h-[520px] overflow-auto">
                      <div className="space-y-2">
                        {majorEvents.length === 0 ? (
                          <div className="rounded-2xl bg-zinc-50 p-4 text-sm text-zinc-500">暂无事件。你可以先记录一个：比如“2025-12-31 年终复盘”。</div>
                        ) : (
                          majorEvents.map((e) => (
                            <div key={e.id} className="rounded-3xl border border-zinc-100 bg-zinc-50 p-3">
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <div className="text-sm font-semibold text-zinc-900">
                                    {e.date} · {e.title}
                                  </div>
                                  {e.tags?.length ? (
                                    <div className="mt-1 flex flex-wrap gap-1">
                                      {e.tags.map((t) => (
                                        <Chip key={t}>{t}</Chip>
                                      ))}
                                    </div>
                                  ) : null}
                                  {e.notes ? <div className="mt-2 text-sm text-zinc-700">{e.notes}</div> : null}
                                </div>
                                <Button variant="ghost" className="px-2 py-1" onClick={() => deleteMajorEvent(e.id)}>
                                  删除
                                </Button>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </Card>
                </div>
              </>
            )}

            {tab === "daily" && (
              <>
                <SectionTitle title="今日计划" hint="早上列待办；晚上写总结。按月自动出报告。" right={<Chip>{activeDate}</Chip>} />

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <Card title="早上：今天要做什么" subtitle={`完成率：${dailyStats.rate}%（${dailyStats.done}/${dailyStats.total}）`}>
                    <div className="flex gap-2">
                      <Input value={todoText} onChange={setTodoText} placeholder="新增待办（例如：写方案第3章 / 健身30分钟）" className="flex-1" />
                      <select
                        value={todoPriority}
                        onChange={(e) => setTodoPriority(e.target.value)}
                        className="rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-zinc-300"
                      >
                        <option value="H">高</option>
                        <option value="M">中</option>
                        <option value="L">低</option>
                      </select>
                      <Button onClick={addTodo}>添加</Button>
                    </div>

                    <div className="mt-3 max-h-[380px] overflow-auto rounded-2xl border border-zinc-100">
                      <table className="w-full text-left text-sm">
                        <thead className="sticky top-0 bg-white">
                          <tr className="border-b border-zinc-100">
                            <th className="px-3 py-2 font-semibold">完成</th>
                            <th className="px-3 py-2 font-semibold">优先级</th>
                            <th className="px-3 py-2 font-semibold">内容</th>
                            <th className="px-3 py-2 font-semibold">操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(log.todos || []).length === 0 ? (
                            <tr>
                              <td colSpan={4} className="px-3 py-6 text-center text-zinc-500">
                                暂无待办
                              </td>
                            </tr>
                          ) : (
                            (log.todos || []).map((t) => (
                              <tr key={t.id} className="border-b border-zinc-100 last:border-b-0">
                                <td className="px-3 py-2">
                                  <input type="checkbox" checked={!!t.done} onChange={() => toggleTodo(t.id)} className="h-4 w-4 rounded border-zinc-300" />
                                </td>
                                <td className="px-3 py-2">
                                  <Chip
                                    className={
                                      t.priority === "H"
                                        ? "border-rose-200 bg-rose-50 text-rose-700"
                                        : t.priority === "L"
                                          ? "border-sky-200 bg-sky-50 text-sky-700"
                                          : ""
                                    }
                                  >
                                    {t.priority === "H" ? "高" : t.priority === "L" ? "低" : "中"}
                                  </Chip>
                                </td>
                                <td className={"px-3 py-2 " + (t.done ? "text-zinc-400 line-through" : "text-zinc-900")}>{t.text}</td>
                                <td className="px-3 py-2">
                                  <Button variant="ghost" className="px-2 py-1" onClick={() => deleteTodo(t.id)}>
                                    删除
                                  </Button>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </Card>

                  <Card title="晚上：复盘" subtitle="写几句话就行：发生了什么？你学到了什么？下一步？">
                    <div className="space-y-2">
                      <Textarea value={log.evening?.summary || ""} onChange={(v) => setEvening("summary", v)} placeholder="今天发生了什么？（一句话摘要）" rows={3} />
                      <Textarea value={log.evening?.wins || ""} onChange={(v) => setEvening("wins", v)} placeholder="做得好的地方 / 让我开心的事" rows={3} />
                      <Textarea value={log.evening?.improvements || ""} onChange={(v) => setEvening("improvements", v)} placeholder="可以改进的地方 / 明天要注意什么" rows={3} />
                      <div className="rounded-2xl bg-zinc-50 p-3 text-xs text-zinc-600">
                        提示：月报会自动汇总“完成率 + 摘录 + 本月重大事件 + 本月收支”。
                      </div>
                    </div>
                  </Card>
                </div>
              </>
            )}

            {tab === "reports" && (
              <>
                <SectionTitle title="报告" hint="一键生成月报/年报，可下载为 Markdown 文本。" />

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <Card
                    title="月度报告"
                    subtitle="聚合：待办完成率、晚间摘要、收支、重大事件"
                    right={
                      <div className="flex items-center gap-2">
                        <Input value={reportMonth} onChange={setReportMonth} placeholder="YYYY-MM" className="w-32" />
                        <Button onClick={() => downloadText(`BrainOS-月报-${reportMonth}.md`, monthReport)}>下载</Button>
                      </div>
                    }
                  >
                    <pre className="max-h-[520px] overflow-auto rounded-2xl bg-zinc-50 p-3 text-xs text-zinc-800 whitespace-pre-wrap">{monthReport}</pre>
                  </Card>

                  <Card
                    title="年终总结"
                    subtitle="聚合：月度收支、支出Top分类、重大事件、晚间摘要摘录"
                    right={
                      <div className="flex items-center gap-2">
                        <Input value={reportYear} onChange={setReportYear} placeholder="YYYY" className="w-24" />
                        <Button onClick={() => downloadText(`BrainOS-年终总结-${reportYear}.md`, yearReport)}>下载</Button>
                      </div>
                    }
                  >
                    <pre className="max-h-[520px] overflow-auto rounded-2xl bg-zinc-50 p-3 text-xs text-zinc-800 whitespace-pre-wrap">{yearReport}</pre>
                  </Card>
                </div>
              </>
            )}

            {tab === "data" && (
              <>
                <SectionTitle title="数据" hint="建议每周导出备份一次。" />
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <Card title="备份 / 迁移" subtitle="导出 JSON 或导入 JSON 恢复数据">
                    <div className="flex flex-wrap gap-2">
                      <Button onClick={exportAll}>导出备份</Button>
                      <Button variant="secondary" onClick={() => fileRef.current?.click()}>
                        导入备份
                      </Button>
                      <input
                        ref={fileRef}
                        type="file"
                        accept="application/json"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) importAll(f);
                          e.target.value = "";
                        }}
                      />
                    </div>

                    <div className="mt-3 rounded-2xl bg-zinc-50 p-3 text-xs text-zinc-600">
                      <div>⚠️ 注意：localStorage 属于“本机浏览器”存储。</div>
                      <div>如果你换电脑/清缓存/无痕模式，数据可能丢失。</div>
                      <div>所以建议定期导出备份。</div>
                    </div>
                  </Card>

                  <Card title="清空" subtitle="谨慎使用">
                    <div className="flex items-center gap-2">
                      <Button variant="danger" onClick={clearAll}>
                        清空所有数据
                      </Button>
                      <Chip className="border-red-200 bg-red-50 text-red-700">不可撤销</Chip>
                    </div>

                    <div className="mt-3 rounded-2xl bg-zinc-50 p-3 text-xs text-zinc-600">
                      <div className="font-semibold text-zinc-700">下一步（如果你想做成“真正的大脑”）</div>
                      <div className="mt-1">- 加登录/云端同步（Supabase/Firebase/自建后端）</div>
                      <div>- 记账分类学习、自动预算、提醒与日历同步</div>
                      <div>- 隐私：端到端加密、导出 PDF、跨设备</div>
                    </div>
                  </Card>
                </div>
              </>
            )}
          </main>
        </div>

        <footer className="mt-8 text-center text-xs text-zinc-500">
          BrainOS MVP · 本地存储 · 无后端 · 适合先把流程跑通
        </footer>
      </div>
    </div>
  );
}
