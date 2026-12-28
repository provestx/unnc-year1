"use client";
import { useState } from "react";
import { Check } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import {
  installOwnerDispatchCutover,
  parseOwnerDispatchHandoff,
} from "../../lib/intake/owner-dispatch-cutover";
export function OwnerDispatchCutover({ csrfToken }: { csrfToken: string }) {
  const [value, setValue] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [state, setState] = useState("等待发布任务信息");
  async function install() {
    if (attempted) return;
    try {
      parseOwnerDispatchHandoff(value);
    } catch {
      setState("发布任务信息无效，请检查。");
      return;
    }
    setAttempted(true);
    setState("正在确认，请保持页面打开。");
    try {
      await installOwnerDispatchCutover(value, csrfToken);
      setState("扫描切换已确认，发布任务将继续。");
    } catch {
      setUnconfirmed(true);
      setState("扫描切换结果未确认，请先核对发布记录，不要重复操作。");
    }
  }
  return (
    <section aria-label="扫描切换" className="space-y-2">
      <h3>扫描切换</h3>
      <p>粘贴当前发布任务提供的扫描切换信息。</p>
      <label className="block">
        切换信息
        <textarea
          className="block w-full rounded border p-2"
          value={value}
          disabled={attempted}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      <button type="button" disabled={attempted} onClick={() => void install()}>
        <ControlIcon icon={Check} />
        确认扫描切换
      </button>
      <p role="status">{state}</p>
      {unconfirmed && (
        <button
          type="button"
          onClick={() => {
            setAttempted(false);
            setValue("");
            setUnconfirmed(false);
            setState("等待发布任务信息");
          }}
        >
          已核对发布记录，重新填写
        </button>
      )}
    </section>
  );
}
