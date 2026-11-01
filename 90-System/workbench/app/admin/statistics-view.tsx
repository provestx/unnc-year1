"use client";
import { useState } from "react";
import { z } from "zod";

const rows = z
  .array(z.record(z.union([z.string(), z.number(), z.null()])))
  .nullable();
const schema = z.object({
  generatedAt: z.string(),
  accounts: rows,
  materials: rows,
  uploads: rows,
  learning: rows,
  usage: rows,
  audit: rows,
});
type Rows = z.infer<typeof rows>;
const labels: Record<string, string> = {
  staged: "待处理",
  validating: "校验中",
  parsing: "解析中",
  awaiting_confirmation: "等待确认",
  committed: "已入库",
  failed: "失败",
  cancelled: "已取消",
  reclaim_pending: "等待回收",
  reclaimed: "已回收",
  active: "有效",
  archived: "已归档",
  queued: "排队中",
  running: "处理中",
  validated: "已验证",
  complete: "完成",
  unknown: "未知",
  none: "无当前批改任务",
  other: "其他",
  today: "今日",
  month_other: "本月此前",
  practice: "练习",
  upload: "上传",
  prepared: "已准备",
  reserved: "已预占",
  sent: "已发送",
  settled: "已结算",
  not_sent: "未发送",
  imported: "历史导入标记",
  body_read: "正文读取",
  administrator_assignment: "管理员任免",
  password_reset: "密码重置",
  approved: "已批准",
  denied: "已拒绝",
  succeeded: "成功",
};
function List({ value, keys }: { value: Rows; keys: string[] }) {
  if (value === null) return <p>数据暂不可用</p>;
  if (!value.length) return <p>当前无记录</p>;
  return (
    <ul>
      {value.map((row, index) => (
        <li key={index}>
          {keys
            .map(
              (key) => labels[String(row[key])] ?? String(row[key] ?? "未知"),
            )
            .join(" · ")}
          ：{row.count}
        </li>
      ))}
    </ul>
  );
}

export function StatisticsView() {
  const [data, setData] = useState<z.infer<typeof schema> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    setError("");
    setData(null);
    try {
      const response = await fetch("/api/local/v2/admin/statistics", {
        cache: "no-store",
        credentials: "same-origin",
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error();
      setData(schema.parse(await response.json()));
    } catch {
      setError("统计暂不可用，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }
  const accounts = data?.accounts?.[0];
  const materials = data?.materials?.[0];
  return (
    <section aria-label="网站统计">
      <h3>网站统计</h3>
      <p>仅显示汇总，按北京时间统计；当前状态不代表学习效果。</p>
      <button type="button" onClick={load} disabled={busy}>
        {busy ? "读取中…" : "读取或刷新统计"}
      </button>
      {error && <p role="alert">{error}</p>}
      {data && (
        <div>
          <p>
            读取时间：
            {new Date(data.generatedAt).toLocaleString("zh-CN", {
              timeZone: "Asia/Shanghai",
            })}
            （北京时间）
          </p>
          <h4>账号</h4>
          {accounts ? (
            <p>
              累计 {accounts.total}；今日新增 {accounts.today}；本月新增{" "}
              {accounts.month}。
            </p>
          ) : (
            <p>数据暂不可用</p>
          )}
          <h4>课程与资料</h4>
          {materials ? (
            <p>
              课程 {materials.courses}；资料版本 {materials.versions}
              ；有效上传回执 {materials.active_receipts}
              。版本和回执不是同一计数。
            </p>
          ) : (
            <p>数据暂不可用</p>
          )}
          <h4>上传当前状态</h4>
          <List value={data.uploads} keys={["state"]} />
          <h4>练习会话当前状态</h4>
          <List value={data.learning} keys={["state", "job"]} />
          <h4>AI 请求本月状态</h4>
          <p>
            按用途与账本状态计数；“本月此前”不含今日。费用账本未记录币种，已结算与预占金额无法按币种可靠汇总；未知不等于零。
          </p>
          <List value={data.usage} keys={["period", "purpose", "state"]} />
          <h4>管理员操作（本月）</h4>
          <p>按请求及动作去重，以本月记录中最高结果阶段计数。</p>
          <List value={data.audit} keys={["action", "outcome"]} />
        </div>
      )}
    </section>
  );
}
