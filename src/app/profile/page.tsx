// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

"use client";
import { useMemo, useRef, useState } from "react";
import { useStore, type ImportPreview } from "@/lib/store";
import { useLibraryPerfumes } from "@/lib/hooks";
import { useApp } from "@/components/AppProvider";
import { aggregateBias, STRENGTH_BIAS_THRESHOLD } from "@/lib/recommend";
import { Eyebrow, AccordBar } from "@/components/ui";
import { OCCASION_LABEL, nameParts } from "@/lib/format";
import { buildDemoState } from "@/lib/demo";

const TEMP_BAND_ZH: Record<"cold" | "cool" | "mild" | "hot", string> = {
  cold: "寒凉天",
  cool: "偏凉天",
  mild: "温和天",
  hot: "炎热天",
};

export default function ProfilePage() {
  const lib = useLibraryPerfumes();
  const feedbacks = useStore((s) => s.feedbacks);
  const hydrated = useStore((s) => s.hydrated);
  const exportData = useStore((s) => s.exportData);
  const importData = useStore((s) => s.importData);
  const previewImport = useStore((s) => s.previewImport);
  const userPerfumes = useStore((s) => s.userPerfumes);
  const wearLog = useStore((s) => s.wearLog);
  const [importMsg, setImportMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  // 待确认的导入：文件已读、已校验，但还没落盘——覆盖必须由用户在看到差额后亲手点下
  const [pending, setPending] = useState<{ raw: string; preview: ImportPreview } | null>(null);
  // 回到初次打开那副样子的入口（示例态不在界面上自报身份——那对初次到访的人是打扰）
  const { catalog, resolveByCity, nowMinute } = useApp();
  const resetToDemo = useStore((s) => s.resetToDemo);
  const [demoConfirm, setDemoConfirm] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  // 导入成功后城市可能被换掉了（备份里带着它），得跟着重新取一次天气——
  // 否则情境栏会停在上一座城市的读数上，屏上的城市和天气对不上，推荐也还是按旧天气算的。
  // 隔壁「重置到初始状态」早就这么做了（那里 `void resolveByCity(d.city)`），
  // 导入这条路漏了：同一个后果，只有一处收拾。
  async function applyImport(raw: string): Promise<boolean> {
    const before = useStore.getState().city;
    const ok = await importData(raw);
    if (ok) {
      const after = useStore.getState().city;
      if (after && after !== before) void resolveByCity(after, { persist: "manual", force: true });
    }
    return ok;
  }

  // 导出是这个纯本机、无账号无后端的产品里**唯一**的数据保全手段，所以两件事都得做：
  //   ① 用标准写法——锚点挂进文档再点，撤销 URL 推迟到下一帧。脱离文档的锚点与
  //      同步 revoke 在非 Chromium 内核上是有名的不可靠组合；
  //   ② 给一次成功回执。此前整个流程没有任何反馈，点了没反应的用户会以为已经备份好了，
  //      直到换设备才发现什么都没有——复用本页已有的 importMsg 播报位即可。
  function doExport() {
    const name = `氛寸香柜-${new Date().toISOString().slice(0, 10)}.json`;
    const blob = new Blob([exportData()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    requestAnimationFrame(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });
    setImportMsg({ kind: "ok", text: `已生成 ${name}。` });
  }
  function doImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const raw = String(reader.result);
      const preview = await previewImport(raw);
      if (!preview) {
        setPending(null);
        setImportMsg({ kind: "error", text: "认不出这份文件，请选择氛寸导出的 JSON 备份。" });
        return;
      }
      setImportMsg(null);
      // 空柜直接导入（没有任何东西会被覆盖）；柜里有东西则必须先看清差额再确认
      if (userPerfumes.length === 0 && wearLog.length === 0) {
        const ok = await applyImport(raw);
        setImportMsg(
          ok
            ? { kind: "ok", text: "导入完成，香柜、反馈与香历都回来了。" }
            : { kind: "error", text: "认不出这份文件，请选择氛寸导出的 JSON 备份。" }
        );
        return;
      }
      setPending({ raw, preview });
    };
    reader.onerror = () =>
      setImportMsg({ kind: "error", text: "文件没读出来，换一个再试。" });
    reader.readAsText(file);
  }

  const byId = useMemo(() => new Map(lib.map((p) => [p.id, p])), [lib]);

  // 偏好画像：按"每瓶各自的反馈"具象化呈现（与 usage.ts 共用 STRENGTH_BIAS_THRESHOLD），
  // 把唯一真壁垒（强度偏移 / 成功配置 / 场合避坑）具体落实到每一瓶香名，而非笼统数字。
  const learned = useMemo(() => {
    const bias = aggregateBias(feedbacks, nowMinute);
    const strongNames: string[] = [];
    const weakNames: string[] = [];
    const configs: { name: string; occasion: string; band: string; sprays: number }[] = [];
    const mismatches: { name: string; occasion: string }[] = [];
    for (const [id, b] of bias) {
      const p = byId.get(id);
      if (!p) continue;
      const nm = nameParts(p).primary;
      if (b.perceivedStrength >= STRENGTH_BIAS_THRESHOLD) strongNames.push(nm);
      else if (b.perceivedStrength <= -STRENGTH_BIAS_THRESHOLD) weakNames.push(nm);
      if (b.successConfigs?.length) {
        for (const c of b.successConfigs) {
          configs.push({
            name: nm,
            occasion: OCCASION_LABEL[c.occasion] ?? c.occasion,
            band: TEMP_BAND_ZH[c.tempBand],
            sprays: c.sprays,
          });
        }
      }
      if (b.sceneMismatch) {
        for (const [occ, weight] of Object.entries(b.sceneMismatch)) {
          if ((weight ?? 0) >= 0.3) {
            mismatches.push({ name: nm, occasion: OCCASION_LABEL[occ] ?? occ });
          }
        }
      }
    }
    const lines: string[] = [];
    if (strongNames.length > 0) {
      lines.push(`「${strongNames.join("」「")}」你反馈过偏冲，再推荐时会少喷一点。`);
    }
    if (weakNames.length > 0) {
      lines.push(`「${weakNames.join("」「")}」你反馈过偏淡，宽松场合会略多喷一点。`);
    }
    for (const m of mismatches.slice(0, 3)) {
      lines.push(`「${m.name}」在${m.occasion}场合不搭，这类场合会往后排。`);
    }
    return { lines, configs: configs.slice(-4).reverse() };
  }, [feedbacks, nowMinute, byId]);

  // 香柜气味构成：汇总柜中所有香水的主香调强度（纯展示资产，零仪表盘感）
  const shelfProfile = useMemo(() => {
    if (lib.length === 0) return [];
    const acc = new Map<string, { zh: string; sum: number }>();
    for (const p of lib) {
      for (const a of p.accords.slice(0, 4)) {
        const prev = acc.get(a.en);
        if (prev) prev.sum += a.strength;
        else acc.set(a.en, { zh: a.zh, sum: a.strength });
      }
    }
    const sorted = [...acc.entries()].sort((a, b) => b[1].sum - a[1].sum).slice(0, 5);
    const max = sorted[0]?.[1].sum || 1;
    return sorted.map(([en, v]) => ({ en, zh: v.zh, strength: Math.round((v.sum / max) * 100) }));
  }, [lib]);

  const recent = useMemo(
    () => [...feedbacks].sort((a, b) => b.at - a.at).slice(0, 8),
    [feedbacks]
  );

  const RATING_ZH: Record<string, string> = {
    too_weak: "偏淡",
    perfect: "刚好",
    too_strong: "偏冲",
    scene_mismatch: "不合场合",
  };

  return (
    <div className="flex flex-col gap-5">
      <header className="pb-1">
        <Eyebrow>我的 · Me</Eyebrow>
        <h1 className="serif mt-1.5 text-[1.7rem] font-bold text-ink">我的分寸</h1>
      </header>

      {/* 统计 */}
      <div className="grid grid-cols-2 gap-3">
        <div className="card px-5 py-4">
          <span className="eyebrow eyebrow-mute">在柜香水</span>
          <div className="disp mt-2 text-[2.4rem] font-normal leading-none text-ink">
            {hydrated ? lib.length : "—"}
          </div>
        </div>
        <div className="card px-5 py-4">
          <span className="eyebrow eyebrow-mute">用香反馈</span>
          <div className="disp mt-2 text-[2.4rem] font-normal leading-none text-ink">
            {hydrated ? feedbacks.length : "—"}
          </div>
        </div>
      </div>

      {/* 偏好画像 */}
      <div className="card px-5 py-4">
        <Eyebrow>氛寸学到的偏好</Eyebrow>
        <div className="mt-3 flex flex-col gap-2">
          {learned.lines.length === 0 && learned.configs.length === 0 ? (
            <p className="serif text-[0.95rem] font-medium leading-relaxed text-ink-soft">
              多答几次「今天，刚好吗」，这里会记下你对每瓶的分寸。
            </p>
          ) : (
            <>
              {learned.lines.map((l, i) => (
                <p key={i} className="serif text-[0.95rem] font-medium leading-relaxed text-ink-soft">
                  {l}
                </p>
              ))}
              {learned.configs.length > 0 && (
                <div className="mt-1 border-t border-line pt-3">
                  <Eyebrow className="eyebrow-mute">记住的「刚好」配置</Eyebrow>
                  <ul className="mt-2 flex flex-col gap-1.5">
                    {learned.configs.map((c, i) => (
                      <li key={i} className="flex items-baseline justify-between gap-2 text-[0.86rem]">
                        <span className="serif truncate text-ink-soft">
                          <span className="font-semibold text-ink">{c.name}</span> · {c.occasion} · {c.band}
                        </span>
                        <span className="disp shrink-0 text-[0.8rem] font-semibold text-accent">
                          {c.sprays} 下
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* 香柜气味构成 */}
      {hydrated && shelfProfile.length > 0 && (
        <div className="card px-5 py-4">
          <Eyebrow>香柜气味构成</Eyebrow>
          <div className="mt-3 flex flex-col gap-2.5">
            {shelfProfile.map((a) => (
              <AccordBar key={a.en} zh={a.zh} strength={a.strength} />
            ))}
          </div>
        </div>
      )}

      {/* 用香记录 */}
      {recent.length > 0 && (
        <div className="card px-5 py-4">
          <Eyebrow>用香记录</Eyebrow>
          <ul className="mt-1 flex flex-col">
            {recent.map((f, i) => {
              const p = byId.get(f.perfumeId);
              return (
                <li
                  key={i}
                  className={`flex items-center justify-between py-3 ${
                    i === recent.length - 1 ? "" : "border-b border-line"
                  }`}
                >
                  <div className="min-w-0">
                    <span className="serif text-[0.95rem] font-semibold text-ink">
                      {p ? p.nameZh || p.name : "已移出的香水"}
                    </span>
                    {/* 防御性访问：损坏/旧版数据缺 context 时也不白屏（store 导入已深校验，这里是双保险） */}
                    <span className="disp ml-2 text-[0.68rem] tracking-wide text-ink-faint">
                      {OCCASION_LABEL[f.context?.occasion ?? ""] ?? f.context?.occasion ?? "—"}
                      {typeof f.context?.tempC === "number" ? ` · ${Math.round(f.context.tempC)}℃` : ""}
                    </span>
                  </div>
                  <span className="serif shrink-0 text-[0.82rem] font-semibold text-accent">
                    {RATING_ZH[f.rating] ?? "—"}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* 数据 · 本机存储与备份 */}
      <div className="card px-5 py-4">
        <Eyebrow>数据</Eyebrow>
        <p className="serif mt-2.5 text-[0.85rem] leading-relaxed text-ink-soft">
          你的香柜、反馈与香历只存在本机浏览器里，换设备或清缓存都会清空。
        </p>
        <div className="mt-3 flex gap-2.5">
          <button onClick={doExport} className="btn-ghost flex-1 py-2.5 text-[0.82rem]">
            导出
          </button>
          {/* 曾是 <label> 包一个 display:none 的 file input —— label 本身不在 tab 序列，
              于是「导入」这个控件对键盘用户**完全不存在**。改成真按钮转发点击，
              input 退居幕后只当文件选择器的载体。 */}
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="btn-ghost flex-1 py-2.5 text-[0.82rem]"
          >
            导入
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            onChange={doImport}
            className="hidden"
            tabIndex={-1}
            aria-hidden="true"
          />
        </div>

        {/* 回到初次打开那副样子的入口。按钮自己说清了要干什么，代价放在二次确认里说，
            不在动作之前先铺一段说明——那属于"解释产品在演示自己"，与撤掉的那几处同一类。 */}
        <div className="mt-1">
          {demoConfirm ? (
            <div className="mt-3 rounded-md border border-warn/40 bg-warn-wash px-3.5 py-3">
              <p className="serif text-[0.85rem] leading-relaxed text-ink">
                这会清掉本机的<span className="text-warn">香柜、反馈与香历</span>，换回六瓶示例。
              </p>
              <p className="serif mt-1.5 text-[0.8rem] leading-relaxed text-ink-faint">
                不可撤销。想留住现在这份，先导出。
              </p>
              <div className="mt-2.5 flex gap-2">
                <button
                  onClick={() => {
                    const d = buildDemoState(catalog, Date.now());
                    setDemoConfirm(false);
                    if (!d) {
                      setImportMsg({ kind: "error", text: "香水目录还没加载好，稍等一下再试。" });
                      return;
                    }
                    resetToDemo(d);
                    // 城市复位为演示北京，persist="none" 保留 cityOrigin="demo"（不锁死成 manual，下次打开仍可自动定位）
                    void resolveByCity(d.city, { persist: "none", force: true });
                    setImportMsg({ kind: "ok", text: "已回到初次打开的样子。" });
                  }}
                  className="btn-primary flex-1 py-2 text-[0.8rem]"
                >
                  确认清空
                </button>
                <button onClick={() => setDemoConfirm(false)} className="btn-ghost flex-1 py-2 text-[0.8rem]">
                  取消
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setDemoConfirm(true)} className="btn-ghost mt-3 w-full py-2.5 text-[0.82rem]">
              重置到初始状态
            </button>
          )}
        </div>
        {pending && (
          <div className="mt-3 rounded-md border border-warn/40 bg-warn-wash px-3.5 py-3">
            <p className="serif text-[0.85rem] font-semibold leading-relaxed text-ink">
              导入会<span className="text-warn">整包替换</span>现在的数据，不是合并。
            </p>
            <p className="serif mt-1.5 text-[0.82rem] leading-relaxed text-ink-soft">
              现在：{userPerfumes.length} 瓶在柜 · {feedbacks.length} 条反馈 · {wearLog.length} 天香历
              <br />
              导入后：{pending.preview.perfumes} 瓶在柜 · {pending.preview.feedbacks} 条反馈 ·{" "}
              {pending.preview.wearDays} 天香历
            </p>
            <p className="serif mt-1.5 text-[0.8rem] leading-relaxed text-ink-faint">
              不可撤销。想留住现在这份，先导出。
            </p>
            <div className="mt-2.5 flex gap-2">
              <button
                onClick={async () => {
                  const raw = pending.raw;
                  setPending(null);
                  const ok = await applyImport(raw);
                  setImportMsg(
                    ok
                      ? { kind: "ok", text: "导入完成，香柜、反馈与香历都回来了。" }
                      : { kind: "error", text: "导入没能完成，现在的数据没有被改动。" }
                  );
                }}
                className="btn-primary flex-1 py-2 text-[0.8rem]"
              >
                确认替换
              </button>
              <button onClick={() => setPending(null)} className="btn-ghost flex-1 py-2 text-[0.8rem]">
                取消
              </button>
            </div>
          </div>
        )}
        {importMsg && (
          <p
            role="status"
            className={`serif mt-2.5 text-[0.8rem] leading-relaxed ${
              importMsg.kind === "ok" ? "text-ink-soft" : "text-warn"
            }`}
          >
            {importMsg.text}
          </p>
        )}
      </div>
    </div>
  );
}
