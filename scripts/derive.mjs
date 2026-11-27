// SPDX-FileCopyrightText: 2026 MrBaoboer
// SPDX-License-Identifier: AGPL-3.0-only
// Additional terms under AGPL-3.0 §7 — see LICENSE.

// 氛寸 · 派生纯函数（零依赖，node 运行）
// 从 build.mjs 抽出的共享派生逻辑：季节拉普拉斯平滑占比、日夜占比、sillage 四档、
// 风格标签、以及「原始记录 + 中文映射 → Perfume 形状」的完整装配（toPerfume）。
// build.mjs（Top1500 精选）与 build-ext.mjs（全量扩展分片）共用，保证派生口径完全一致。

export const ALPHA = 5; // 季节拉普拉斯平滑系数

export function dedupe(arr) { return [...new Set(arr.filter(Boolean))]; }

/**
 * 投票聚合值的读取守卫：**0 不是评分，是"这一项没有票"的哨兵值。**
 *
 * 依据 `ledecanteur/SCHEMA.md`：rating / longevity / price_value 是 **1..5**，sillage 是 **1..4**。
 * 也就是说 **0 在任何一个量表上都超出下界**，不可能是真实的投票均值。
 *
 * 而原来的写法 `d?.longevity?.average ?? null` 只兜 null/undefined —— `0` 会原样通过，
 * 于是零票记录被当成"留香 0 分"这个**真实档位值**继续往下走。实测代价（扩展集 35,990 条）：
 *   longevity===0 → 458 条 · sillage===0 → 444 条 · rating===0 → 252 条
 * 且高度集中在**国货**（七寸九、RE调香室、馥刻、闻献、银杉…），多为 1–2 票。
 *
 * 下游后果是纯编造：
 *   · `durationHint(0)` → 「散得偏快，出门前喷…」——我们对它的留香一无所知；
 *   · `sillageTier(0)` → 1 档「贴身可闻 · 密闭也安全」——**这还是一句安全相关的断言**。
 * 讽刺的是，仓库特意放宽汉字品牌的票数门槛以求包容，却基于零数据替这些国货编造了留香与扩散。
 *
 * 这与 seasonFit 的「平坦分布 = 满分」是同一个认知错误的不同形态：**"没数据"被当成了一个值。**
 * 修法是把它还原成 null，让下游既有的"不知道"话术（因人而异 / 中庸档）接手。
 */
export function voteAvg(v) {
  const n = v?.average;
  return typeof n === 'number' && Number.isFinite(n) && n >= 1 ? n : null;
}

// 季节占比（拉普拉斯平滑，防低票噪声）
export function seasonPct(s) {
  const w = s.winter || 0, sp = s.spring || 0, su = s.summer || 0, au = s.autumn || 0;
  const sum = w + sp + su + au;
  const d = sum + 4 * ALPHA;
  const r = (x) => Number(((x + ALPHA) / d).toFixed(3));
  return { winter: r(w), spring: r(sp), summer: r(su), autumn: r(au) };
}

export function daypartPct(dp) {
  const day = dp.day || 0, night = dp.night || 0, sum = day + night;
  if (sum === 0) return { day: 0.5, night: 0.5 };
  return { day: Number((day / sum).toFixed(3)), night: Number((night / sum).toFixed(3)) };
}

// sillage 1..4 → 四档（1 贴肤 / 4 外放）
export function sillageTier(s) {
  if (s == null) return 2;
  if (s < 1.75) return 1;
  if (s < 2.5) return 2;
  if (s < 3.25) return 3;
  return 4;
}

// 用英文 accord 键做规则匹配
function accStrength(accords, en) { const a = accords.find((x) => x.name === en); return a ? a.strength : 0; }
function famMax(accords, names) { return names.reduce((m, n) => Math.max(m, accStrength(accords, n)), 0); }

// 风格标签：按"香调家族聚合 + 排除项"判定，避免"有柑橘前调就判清新"这类误判
// （如 大地 Terre d'Hermès：citrus100 但 woody88+earthy43 → 木质矿物，绝不是清新）
export function styleTags(raw) {
  const a = raw.accords;
  const dp = daypartPct(raw.daypart);
  const sp = seasonPct(raw.seasons);
  const sil = raw.sillage ?? 2.5;

  const fresh = famMax(a, ['citrus', 'aquatic', 'marine', 'ozonic', 'green', 'watery', 'mentholated']);
  const sweet = famMax(a, ['sweet', 'vanilla', 'caramel', 'honey', 'chocolate', 'cacao', 'coffee', 'gourmand']);
  const amberWoody = famMax(a, ['amber', 'woody', 'oud', 'sandalwood', 'cedar', 'resinous', 'balsamic']);
  const earthyDark = famMax(a, ['earthy', 'leather', 'tobacco', 'smoky', 'animalic', 'patchouli']);
  const floral = famMax(a, ['floral', 'white floral', 'yellow floral', 'rose', 'jasmine', 'tuberose', 'violet', 'iris']);
  const spicy = famMax(a, ['warm spicy', 'spicy', 'fresh spicy', 'cinnamon', 'soft spicy']);
  const springSummer = sp.spring + sp.summer;
  const winterAutumn = sp.winter + sp.autumn;

  const tags = [];
  // 清新通勤：清新家族主导，且无明显泥土/皮革/烟草，木质不过重（除非强偏春夏）
  if (fresh >= 58 && sweet < 48 && earthyDark < 25 && (amberWoody < 70 || springSummer >= 0.62))
    tags.push('清新通勤');
  // 盛夏轻盈：夏季票重 + 清新 + 轻
  if (sp.summer >= 0.38 && fresh >= 50 && earthyDark < 25 && sweet < 58 && sil < 2.5)
    tags.push('盛夏轻盈');
  // 暖甜约会：甜香主导 + 偏夜
  if (sweet >= 55 && dp.night >= 0.46)
    tags.push('暖甜约会');
  // 秋冬暖香：秋冬票重 + 暖调
  if (winterAutumn >= 0.6 && (sweet >= 48 || amberWoody >= 55 || spicy >= 62))
    tags.push('秋冬暖香');
  // 浓郁夜场：扩散强 + 厚重
  if (sil >= 3.0 && (sweet >= 55 || amberWoody >= 60 || earthyDark >= 55))
    tags.push('浓郁夜场');
  // 正式商务：木质/琥珀沉稳、不甜、扩散适中，且非清新主导
  if (amberWoody >= 55 && sweet < 48 && sil >= 1.9 && sil <= 3.2 && !tags.includes('清新通勤'))
    tags.push('正式商务');
  // 优雅花香：花香主导、不甜腻
  if (floral >= 62 && sweet < 58 && amberWoody < 60)
    tags.push('优雅花香');

  const uniq = [...new Set(tags)].slice(0, 2);
  return uniq.length ? uniq : ['日常百搭'];
}

// 原始精简记录（extract-terms 的 rec 形状）+ 中文映射 → Perfume 形状（与 src/lib/types.ts 同构）
// maps: { accordMap, brandMap, noteMap, nameMap }；缺映射时回退英文 / null / []
export function toPerfume(r, maps) {
  const { accordMap = {}, brandMap = {}, noteMap = {}, nameMap = {} } = maps;
  const zhAccord = (en) => accordMap[en] || en;
  const zhBrand = (en) => brandMap[en] || en;
  const zhNote = (en) => noteMap[en] || en;

  const accords = (r.accords || []).slice().sort((x, y) => y.strength - x.strength).slice(0, 8);
  const notesTop = dedupe((r.notes.top || []).map(zhNote)).slice(0, 8);
  const notesMid = dedupe((r.notes.middle || []).map(zhNote)).slice(0, 8);
  const notesBase = dedupe((r.notes.base || []).map(zhNote)).slice(0, 8);
  const tieredSet = new Set([...notesTop, ...notesMid, ...notesBase]);
  // notesFlat 此前把 top/middle/base 完整抄了第二遍，仅主目录就多占 108KB 原始体积。
  // 改为只保留「没出现在前中后调里的平铺补充词」，搜索建索引时动态拼合，检索能力零损失。
  const notesFlatExtra = dedupe([...(r.notes.flat || [])].map(zhNote))
    .filter((n) => !tieredSet.has(n))
    .slice(0, 12);
  const nameEntry = nameMap[String(r.id)] || {};
  return {
    id: r.id,
    name: r.name,
    nameZh: nameEntry.zh ?? null,
    aliases: Array.isArray(nameEntry.aliases) ? nameEntry.aliases : [],
    brand: r.brand,
    brandZh: zhBrand(r.brand),
    gender: r.gender,
    year: r.year,
    rating: r.rating != null ? Number(r.rating.toFixed(2)) : null,
    longevity: r.longevity != null ? Number(r.longevity.toFixed(2)) : null,
    sillage: r.sillage != null ? Number(r.sillage.toFixed(2)) : null,
    sillageTier: sillageTier(r.sillage),
    seasonPct: seasonPct(r.seasons),
    daypartPct: daypartPct(r.daypart),
    accords: accords.map((a) => ({ en: a.name, zh: zhAccord(a.name), strength: a.strength })),
    notes: { top: notesTop, middle: notesMid, base: notesBase },
    ...(notesFlatExtra.length ? { notesFlat: notesFlatExtra } : {}),
    styleTags: styleTags(r),
    // ⚠️ popularity 与 priceValue **刻意不进产出**。
    // 两者在运行期一个字都没被读过（搜索排序用的是 people，见 lib/perfumes.ts），
    // 却随主目录进每一次首屏——实测占 54.0KB raw / 12.5KB gzip，而主目录是四页共用、
    // 在 <head> 里 preload 的关键路径资源。
    // popularity 本身仍然要留在管线内部：extract-terms 靠它选 Top1500、
    // build-ext 靠它给分片排序（见那两个文件），只是不再写进文件。
    people: r.people,
  };
}
