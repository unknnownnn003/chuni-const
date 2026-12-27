import { createDateView } from "./dates.js";

const $ = (id) => document.getElementById(id);
const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
const norm = (text) =>
  String(text ?? "")
    .normalize("NFKC")
    .toLowerCase();
const format = (n) => n.toLocaleString("en-US");

const ROW_H = 34;
const MIN_ZOOM = 0.65;
const MAX_ZOOM = 1.5;

const names = {
  BAS: "BASIC",
  ADV: "ADVANCED",
  EXP: "EXPERT",
  MAS: "MASTER",
  ULT: "ULTIMA",
  WE: "WORLD’S END",
};

// Dataviz-validated dark-mode palette passing ALL 10 pairs (--pairs all, surface #0b111b):
// OKLab L 0.48–0.70, Chroma >= 0.1, Deutan ΔE >= 9.1, Normal ΔE >= 16.2, Contrast >= 3:1
const SERIES_COLORS = {
  BAS: "#11b582",
  ADV: "#d98700",
  EXP: "#c9304d",
  MAS: "#9e5cf0",
  ULT: "#1aa3de",
};

const tutorialIds = new Set(["1:50:1", "1:81:1"]);

const states = {
  present: "已收录",
  possible: "可能存在",
  removed: "已删除",
  disabled: "已停用",
};

const flags = {
  up: "▲",
  down: "▼",
  first: "",
  released: "",
  restored: "↺",
};

const SHORT_VER = {
  CHUNITHM: "初代",
  PLUS: "PLUS",
  AIR: "AIR",
  "AIR PLUS": "AIR+",
  STAR: "STAR",
  "STAR PLUS": "STAR+",
  AMAZON: "AMAZ",
  "AMAZON PLUS": "AMAZ+",
  CRYSTAL: "CRYS",
  "CRYSTAL PLUS": "CRYS+",
  PARADISE: "PARA",
  "PARADISE LOST": "LOST",
  NEW: "NEW",
  "NEW PLUS": "NEW+",
  SUN: "SUN",
  "SUN PLUS": "SUN+",
  LUMINOUS: "LUMI",
  "LUMINOUS PLUS": "LUMI+",
  VERSE: "VERSE",
  "X-VERSE": "X-VRS",
  "X-VERSE-X": "XV-X",
  MATE: "MATE",
  "MATE PLUS": "MATE+",
};

const WIKI_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 2.5h7.6a1.7 1.7 0 0 1 1.7 1.7v9.3H4.7a1.5 1.5 0 0 1-1.5-1.5V2.5Zm0 9.3h9.3M5.8 5.5h4.4M5.8 8h3.2" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SCORE_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 11.8V4.2l6.5-1.4v7.6M6 6.4l6.5-1.4" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/><circle cx="4.3" cy="11.8" r="1.8" fill="currentColor"/><circle cx="10.8" cy="10.4" r="1.8" fill="currentColor"/></svg>`;
const FILTER_ND_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="m10.4 10.4 3.2 3.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;

const table = $("viewport"),
  matrix = $("matrix"),
  modal = $("modal");

let db,
  groups = [],
  columns = [],
  difficulty = "",
  openedSongId = null,
  openedFromMatrixKey = false,
  transitionSeq = 0,
  range = null,
  zoom = 1,
  composing = false,
  pinnedState = null,
  activeColIdx = -1,
  activeRowKey = "",
  explicitEra = null,
  explicitTargetLeft = null,
  trajResizeObserver = null,
  view = "matrix",
  dayTimer = 0,
  openedEntry = null; // Date-log entry the dossier was opened from
const rendered = {}; // Per view: the filter state it was last drawn for, and its count

const dateView = createDateView({
  $,
  escape,
  norm,
  format,
  formatConst,
  formatDelta,
  value,
  cover,
  verIndexOfDate,
  constDate,
  shortVer: (name) => SHORT_VER[name] || name,
  openSong,
  onDay(vi) {
    if (view !== "date") return;
    markEra(eraOf(vi));
    // Holding an arrow key would otherwise exceed the browser's limit on URL updates.
    clearTimeout(dayTimer);
    dayTimer = setTimeout(syncUrlState, 250);
  },
});

function clearExplicitEra() {
  explicitEra = null;
  explicitTargetLeft = null;
}

function layoutDims() {
  const cs = getComputedStyle(document.documentElement);
  return {
    pin: parseFloat(cs.getPropertyValue("--pin")) || 268,
    diff: parseFloat(cs.getPropertyValue("--diff")) || 64,
    col: parseFloat(cs.getPropertyValue("--col")) || 88,
  };
}

function contentMaxScrollLeft({ pin, diff, col } = layoutDims()) {
  const contentW = (pin + diff + columns.length * col) * zoom;
  return Math.max(0, contentW - table.clientWidth);
}

async function pack(url) {
  const res = await fetch(url);
  if (!res.ok) throw Error(`HTTP ${res.status}`);
  if (url.endsWith(".json")) return res.json();
  const bytes = await res.arrayBuffer(); // Supports both plain .json and .json.gz
  const stream =
    new Uint8Array(bytes)[0] === 31
      ? new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))
      : bytes;
  return new Response(stream).json();
}

function options(id, items) {
  $(id).replaceChildren(...items.map(([v, t]) => new Option(t, v)));
}

function formatConst(hundredths) {
  return (hundredths / 100).toFixed(hundredths % 10 ? 2 : 1);
}

function formatDelta(hundredths) {
  if (!hundredths) return "";
  const sign = hundredths > 0 ? "+" : "−";
  const abs = Math.abs(hundredths);
  return `${sign}${(abs / 100).toFixed(abs % 10 ? 2 : 1)}`;
}

function value(cell, we) {
  if (!cell || cell[0] !== "present") return "—";
  if (we) return `${cell[2] ?? "？"}★${cell[1] ?? "？"}`;
  return cell[1] == null ? "？" : formatConst(cell[1]);
}

function verIndexOfDate(day) {
  if (!day || !db?.versions?.length) return -1;
  const d = day.split("..")[0];
  for (let i = 0; i < db.versions.length; i++) {
    const [, start, end] = db.versions[i];
    if (d >= start && d <= end) return i;
  }
  return d < db.versions[0][1] ? 0 : db.versions.length - 1;
}

function versionEvents(c, vi) {
  return c.events.filter((ev) => ev[2] === vi);
}

/** The day a chart took on the constant it has in this version. */
function constDate(c, vi) {
  if (vi === c.first && c.debutVer === vi) return c.debutDate;
  const events = versionEvents(c, vi);
  const day = events.findLast((ev) => ev[0] === "cc")?.[1] || db.versions[vi][1];
  const back = events.find((ev) => ev[0] === "rs")?.[1];
  // A chart that returned during the version had no constant before that day.
  return back > day && c.timeline[vi - 1]?.[0] !== "present" ? back : day;
}

function aprilFoolsWindowInVer(s, vi) {
  if (!s?.isAprilFools || !db?.aprilFools) return null;
  const [, vStart, vEnd] = db.versions[vi];
  for (const win of db.aprilFools) {
    if (win[0] >= s.debutDate && win[0] >= vStart && win[0] <= vEnd) {
      return win;
    }
  }
  return null;
}

function change(c, i) {
  const b = c.timeline[i];
  if (!b || b[0] !== "present") return "";
  const marks = c.marks?.[i] || [];
  if (marks.includes("restored")) {
    if (c.isAprilFools) {
      if (i !== c.first && c.timeline[i - 1]?.[0] !== "present") {
        return "restored";
      }
    } else if (i !== c.first) {
      return "restored";
    }
  }
  if (i === c.first) return "first";
  if (marks.includes("released")) return "released";
  if (c.d === "WE" || b[1] == null) return "";
  const prev = c.prevPresent[i];
  if (!prev || prev[1] == null) return "";
  return b[1] > prev[1] ? "up" : b[1] < prev[1] ? "down" : "";
}

function cover(s) {
  return s.cover
    ? `<img class="cover" src="data/jackets/${s.cover}.webp" alt="" decoding="async">`
    : `<span class="cover" aria-label="缺少曲绘"></span>`;
}

function eraClass(vi) {
  return vi === 12 ? " era-new" : vi === 18 ? " era-verse" : "";
}

function formatMilestoneNote(ev) {
  const [kind, rawDate, , meta, evFlag] = ev;
  const dText = rawDate.includes("..") ? rawDate.replace("..", "～") : rawDate;
  const tag =
    evFlag === "i" ? "（推断）" : evFlag === "w" ? "（版本区间）" : "";
  if (kind === "cm")
    return `课程 / 段位可玩 ${dText}${evFlag === "i" ? "（起始日推断）" : ""}`;
  if (kind === "nr") return `谱面修正 ${dText}${tag}`;
  if (kind === "nd")
    return meta ? `署名更新 ${dText}（${meta}）` : `署名更新 ${dText}`;
  if (kind === "wt")
    return `属性变更 ${meta}（${dText}${evFlag === "i" ? " 推断" : ""}）`;
  return "";
}

/** Removal date when the chart was playable at launch of version i but not to its end. */
function midVersionRemoval(s, c, i) {
  return !s.isAprilFools &&
    c.removedVer === i &&
    c.removedDate > db.versions[i][1] &&
    c.timeline[i]?.[0] === "present"
    ? c.removedDate
    : "";
}

function buildCellHint(s, c, i, flag = change(c, i)) {
  const cell = c.timeline[i];
  if (!cell) {
    if (s?.isAprilFools && c.debutVer !== -1 && i > c.debutVer) {
      return "非愚人节开放期";
    }
    const rmEv = c.events.find((ev) => ev[2] === i && ev[0] === "rm");
    if (rmEv) {
      return `暂时删除 ${rmEv[1]}${rmEv[4] === "i" ? "（推断）" : ""}`;
    }
    if (
      (c.marks?.[i]?.includes("removed") ||
        (c.removedDate && i >= c.removedVer)) &&
      c.first !== -1 &&
      i > c.first
    ) {
      return c.removedDate
        ? `已删除 ${c.removedDate}${c.removedInferred ? "（推断）" : ""}`
        : "已删除";
    }
    return "无版本快照";
  }
  if (cell[0] !== "present") {
    return [states[cell[0]], cell[4]].filter(Boolean).join(" · ") || "未收录";
  }
  const verEvents = versionEvents(c, i);
  const afWin = aprilFoolsWindowInVer(s, i);
  const delta = c.deltas?.[i] || 0;
  const prev = c.prevPresent?.[i];
  const rsEv = verEvents.find((ev) => ev[0] === "rs");
  const rmEv = verEvents.find((ev) => ev[0] === "rm");
  let deltaNote = "";

  if (flag === "restored") {
    if (afWin) {
      deltaNote = `愚人节复刻 ${afWin[0]}～${afWin[1]}`;
    } else {
      const rsText = rsEv
        ? `${rmEv ? `${rmEv[1]} 暂删 → ` : ""}恢复配信 ${rsEv[1]}`
        : "恢复配信";
      if (delta && prev) {
        const prevRef =
          prev[0] === i - 1
            ? `前版 ${formatConst(prev[1])}`
            : `前次 ${SHORT_VER[db.versions[prev[0]][0]] || db.versions[prev[0]][0]} ${formatConst(prev[1])}`;
        deltaNote = `${rsText} · ${delta > 0 ? "▲ " : "▼ "}${formatDelta(delta)}（${prevRef}）`;
      } else {
        deltaNote = rsText;
      }
    }
  } else if (delta && prev) {
    const prevRef =
      prev[0] === i - 1
        ? `前版 ${formatConst(prev[1])}`
        : `前次 ${SHORT_VER[db.versions[prev[0]][0]] || db.versions[prev[0]][0]} ${formatConst(prev[1])}`;
    const ccDate = constDate(c, i);
    deltaNote = `${delta > 0 ? "▲ " : "▼ "}${formatDelta(delta)}（${prevRef} · ${ccDate}）`;
  } else if (flag === "first" || flag === "released") {
    if (afWin) {
      deltaNote = `首次收录 ${afWin[0]}～${afWin[1]}（愚人节限时）`;
    } else if (rsEv && s?.from?.[2] === "we_reissue") {
      deltaNote = `再录配信 ${c.debutDate}${rsEv[3] ? `（${rsEv[3]}）` : ""}`;
    } else {
      deltaNote = c.debutDate ? `首次收录 ${c.debutDate}` : "首次收录";
    }
  } else if (rmEv && rsEv) {
    deltaNote = `${rmEv[1]} 暂删 → ${rsEv[1]} 恢复配信`;
  } else if (afWin) {
    deltaNote = `愚人节限时 ${afWin[0]}～${afWin[1]}`;
  }

  const midRemoval = midVersionRemoval(s, c, i);
  const milestoneNotes = verEvents
    .map(formatMilestoneNote)
    .filter(Boolean);

  return [
    states[cell[0]],
    cell[5] ? `标级 ${cell[5]}` : "",
    deltaNote,
    ...milestoneNotes,
    midRemoval ? `版本中途删除 ${midRemoval}` : "",
    cell[3] === "hdd_inherited" ? "继承记录" : "",
    cell[4],
  ]
    .filter(Boolean)
    .join(" · ");
}

function cellHtml(s, c, ci, i, tutorial, isLastRow) {
  const endCls = isLastRow ? " row-end" : "";
  const eCls = eraClass(i);
  if (tutorial) {
    return `<div class="cell nil${eCls}${endCls}">-</div>`;
  }
  const cell = c.timeline[i],
    isPresent = cell?.[0] === "present",
    flag = change(c, i),
    label = value(cell, c.d === "WE"),
    hint = buildCellHint(s, c, i, flag);
  const v0Cls =
    i === 0 && (flag === "first" || flag === "released") ? " v0-debut" : "";
  const midCls = midVersionRemoval(s, c, i) ? " mid-removed" : "";
  const nilCls = !isPresent ? " nil" : "";
  const key = `${s.id}|${ci}|${i}`;
  const selCls = pinnedState?.key === key ? " cell-selected" : "";
  const rowKey = `${s.id}|${ci}`;
  const rowCls = activeRowKey === rowKey ? " row-active" : "";
  return `<div class="cell ${flag}${v0Cls}${midCls}${nilCls}${eCls}${endCls}${selCls}${rowCls}" data-sid="${escape(s.id)}" data-ci="${ci}" data-vi="${i}" data-rkey="${escape(rowKey)}" title="${escape(hint)}">${flags[flag] ? `<i>${flags[flag]}</i>` : ""}${escape(label)}</div>`;
}

function countActiveDrawerFilters() {
  let c = 0;
  for (const id of [
    "ver",
    "genre",
    "availability",
    "displayLevel",
    "min",
    "max",
    ...(view === "matrix" ? ["deltaKind"] : []),
  ]) {
    if ($(id).value !== "") c++;
  }
  if (view === "matrix" && $("hideEmptyVersions").checked) c++;
  return c;
}

function syncFilterChrome() {
  const drawerCount = countActiveDrawerFilters();
  const hasQuery = $("q").value.trim() !== "";
  const hasAny =
    drawerCount > 0 ||
    hasQuery ||
    difficulty !== "" ||
    (view === "matrix" ? $("sort").value !== "id" : dateView.kind !== "");

  $("clearSearch").hidden = !hasQuery;
  $("searchKbd").hidden = hasQuery;

  const badge = $("filterBadge");
  badge.hidden = drawerCount === 0;
  badge.textContent = String(drawerCount);

  const drawerOpen = !$("extra").hidden;
  $("filters").classList.toggle("on", drawerOpen || drawerCount > 0);
  $("quickReset").hidden = !hasAny;
}

function syncUrlState() {
  if (!db) return;
  const params = new URLSearchParams();
  if (view === "date") params.set("view", "date");
  if (dateView.kind) params.set("kind", dateView.kind);
  if (view === "date" && dateView.day) params.set("day", dateView.day);
  const q = $("q").value.trim();
  if (q) params.set("q", q);
  if (difficulty) params.set("d", difficulty);
  if ($("sort").value !== "id") params.set("sort", $("sort").value);
  for (const [key, id] of [
    ["ver", "ver"],
    ["genre", "genre"],
    ["status", "availability"],
    ["lv", "displayLevel"],
    ["min", "min"],
    ["max", "max"],
    ["delta", "deltaKind"],
  ]) {
    const val = $(id).value;
    if (val !== "") params.set(key, val);
  }
  if ($("hideEmptyVersions").checked) params.set("compact", "1");
  const qs = params.toString();
  const nextUrl = `${location.pathname}${qs ? `?${qs}` : ""}${location.hash}`;
  if (nextUrl !== `${location.pathname}${location.search}${location.hash}`) {
    history.replaceState(null, "", nextUrl);
  }
}

function restoreUrlState() {
  const params = new URLSearchParams(location.search);
  if (!params.size) return false;
  dateView.kind = params.get("kind") || "";
  dateView.day = params.get("day") || "";
  if (params.get("view") === "date") showView("date");
  if (params.has("q")) $("q").value = params.get("q");
  if (
    params.has("sort") &&
    [...$("sort").options].some((o) => o.value === params.get("sort"))
  ) {
    $("sort").value = params.get("sort");
  }
  for (const [key, id] of [
    ["ver", "ver"],
    ["genre", "genre"],
    ["status", "availability"],
    ["lv", "displayLevel"],
    ["min", "min"],
    ["max", "max"],
    ["delta", "deltaKind"],
  ]) {
    if (params.has(key)) {
      const val = params.get(key);
      if (
        $(id).tagName !== "SELECT" ||
        [...$(id).options].some((o) => o.value === val)
      ) {
        $(id).value = val;
      }
    }
  }
  if (params.get("compact") === "1") $("hideEmptyVersions").checked = true;
  if (params.has("d")) {
    const d = params.get("d");
    const btn = $("diff").querySelector(`[data-d="${CSS.escape(d)}"]`);
    if (btn) {
      difficulty = d;
      for (const x of $("diff").children) {
        x.setAttribute("aria-pressed", String(x === btn));
      }
    }
  }
  return true;
}

function versionMatchesValueFilters(
  c,
  i,
  { vi, dispLvl, loNum, hiNum, deltaKind, tutorial },
) {
  const v = c.timeline[i];
  if (vi !== "" && (tutorial ? !v : v?.[0] !== "present")) return false;
  if (deltaKind) {
    const d = c.deltas[i];
    if (deltaKind === "changed" && d === 0) return false;
    if (deltaKind === "changedNonNew" && (i === 12 || d === 0)) return false;
    if (deltaKind === "up" && d <= 0) return false;
    if (deltaKind === "down" && d >= 0) return false;
  }
  if (dispLvl !== "") {
    if (tutorial || c.d === "WE" || v?.[0] !== "present" || !v[5]) return false;
    if (dispLvl === "1-11") {
      if (parseInt(v[5], 10) > 11) return false;
    } else if (v[5] !== dispLvl) {
      return false;
    }
  }
  if (
    (loNum != null || hiNum != null) &&
    (tutorial ||
      c.d === "WE" ||
      v?.[0] !== "present" ||
      v[1] == null ||
      (loNum != null && v[1] < loNum) ||
      (hiNum != null && v[1] > hiNum))
  )
    return false;
  return true;
}

/** Filter controls that both views read. */
function filterState() {
  const ids = ["q", "ver", "genre", "availability", "displayLevel", "min", "max"];
  if (view === "matrix") ids.push("deltaKind", "sort");
  const values = ids.map((id) => $(id).value);
  const own = view === "matrix" ? $("hideEmptyVersions").checked : dateView.kind;
  return JSON.stringify([difficulty, own, ...values]);
}

function songPasses(s) {
  const category = $("genre").value,
    availability = $("availability").value;
  if (category && !s.genres.includes(category)) return false;
  if (availability === "active") return s.isActive;
  if (availability === "latestNew") return s.isLatestNew;
  if (availability === "archived")
    return !(s.isActive || s.tutorial || s.firstVer === -1);
  return true;
}

function showCount(text) {
  $("count").textContent = text;
  rendered[view] = { state: filterState(), text };
  syncFilterChrome();
  syncUrlState();
}

function showView(next) {
  view = next;
  document.body.dataset.view = view;
  $("libTitle").textContent = view === "date" ? "日期脉络" : "谱面矩阵";
  for (const btn of $("viewSwitch").children) {
    btn.setAttribute("aria-pressed", String(btn.dataset.view === view));
  }
}

function scrollers() {
  return view === "date" ? [$("dayList"), $("dayFeed")] : [table];
}

function switchView(next) {
  if (next === view || !db) return;
  cancelInertia();
  clearCellInspector(true);
  if (rendered[view]) {
    rendered[view].scroll = scrollers().map((el) => [el.scrollLeft, el.scrollTop]);
  }
  showView(next);
  // Keep the scroll position unless the filters changed in the other view.
  if (rendered[view]?.state === filterState()) {
    const { text, scroll } = rendered[view];
    scrollers().forEach((el, i) => el.scrollTo(...scroll[i]));
    showCount(text);
    if (view === "date") dateView.refreshEra();
    else {
      draw();
      updateScrubberAndEra();
      updateVerticalThumb();
    }
  } else {
    update();
  }
}

function buildSearchIndex() {
  for (const s of db.songs) {
    s.search = norm(
      [
        s.title,
        s.artist.trim(),
        s.num,
        ...(s.nums || []),
        s.debutDate,
        s.removedDate,
        ...s.aliases,
        ...(s.credits || []).map(([name]) => name),
      ]
        .filter(Boolean)
        .join("\n"),
    );

    for (const c of s.charts) {
      const evDates = c.events.map((ev) => ev[1]);
      c.search = norm(
        [...c.designers, ...c.weVariants, c.debutDate, c.removedDate, ...evDates]
          .filter(Boolean)
          .join("\n"),
      );
    }
  }
}

function update({ resetX = false } = {}) {
  if (!db) return;
  cancelInertia();
  clearCellInspector(true);

  const prevScrollLeft = table.scrollLeft;
  const vi = $("ver").value;
  const selectedVersions = vi === "" ? db.versions.map((_, i) => i) : [+vi];

  let rawLo = $("min").value,
    rawHi = $("max").value;
  let swappedRange = false;
  let loNum = rawLo !== "" ? Math.round(Number(rawLo) * 100) : null;
  let hiNum = rawHi !== "" ? Math.round(Number(rawHi) * 100) : null;
  if (loNum != null && hiNum != null && loNum > hiNum) {
    [loNum, hiNum] = [hiNum, loNum];
    swappedRange = true;
  }

  const rawQuery = $("q").value.trim();
  const query = norm(rawQuery);
  if (query && db.songs[0]?.search == null) buildSearchIndex();
  const exactNumQuery = /^#\d+$/.test(rawQuery)
    ? Number(rawQuery.slice(1))
    : null;

  const dispLvl = $("displayLevel").value,
    deltaKind = $("deltaKind").value,
    sort = $("sort").value;

  const rangeNote = swappedRange ? ` · 区间 ${rawHi}–${rawLo}` : "";

  if (view === "date") {
    const text = dateView.render({
      rawQuery,
      exactNum: exactNumQuery,
      vi,
      difficulty,
      dispLvl,
      loNum,
      hiNum,
      songFilter: songPasses,
    });
    showCount(text + rangeNote);
    return;
  }

  const needsLevels = sort === "level" || sort === "levelAsc" || sort === "delta";
  const hasCellConstraint =
    dispLvl !== "" || loNum != null || hiNum != null || deltaKind !== "";

  groups = [];
  for (const s of db.songs) {
    const tutorial = s.tutorial;
    if (!songPasses(s)) continue;

    const match =
      exactNumQuery != null
        ? s.num === exactNumQuery || Boolean(s.nums?.includes(exactNumQuery))
        : !query || s.search.includes(query);

    const filterCtx = { vi, dispLvl, loNum, hiNum, deltaKind, tutorial };

    const cs = s.charts.filter((c) => {
      if (
        (difficulty && c.d !== difficulty) ||
        (!match && (exactNumQuery != null || !c.search.includes(query)))
      )
        return false;
      return selectedVersions.some((i) =>
        versionMatchesValueFilters(c, i, filterCtx),
      );
    });

    if (
      !cs.length &&
      (s.charts.length ||
        !match ||
        difficulty ||
        hasCellConstraint ||
        $("availability").value !== "" ||
        vi !== "")
    )
      continue;

    let level = -1;
    let levelAsc = Infinity;
    let maxDelta = 0;
    if (!tutorial && needsLevels) {
      for (const c of cs) {
        if (c.d === "WE") continue;
        for (const i of selectedVersions) {
          if (
            hasCellConstraint &&
            !versionMatchesValueFilters(c, i, filterCtx)
          )
            continue;
          const cell = c.timeline[i];
          if (cell?.[0] === "present" && cell[1] != null) {
            if (cell[1] > level) level = cell[1];
            if (cell[1] < levelAsc) levelAsc = cell[1];
          }
          if (sort === "delta") {
            const ad = Math.abs(c.deltas[i]);
            if (ad > maxDelta) maxDelta = ad;
          }
        }
      }
    }

    const debut = s.debutVer === -1 ? s.firstVer : s.debutVer;
    const debutAsc = debut === -1 ? 999 : debut;
    const debutDay = s.debutDate || "";
    groups.push({
      s,
      cs,
      level,
      levelAsc,
      debut,
      debutAsc,
      debutDay,
      maxDelta,
      tutorial,
    });
  }

  columns = selectedVersions;
  if ($("hideEmptyVersions").checked) {
    columns = selectedVersions.filter((i) =>
      groups.some(
        ({ cs, tutorial }) =>
          !tutorial && cs.some((c) => c.timeline[i]?.[0] === "present"),
      ),
    );
  }

  if (sort === "title")
    groups.sort((a, b) => a.s.title.localeCompare(b.s.title, "ja"));
  else if (sort === "level") groups.sort((a, b) => b.level - a.level);
  else if (sort === "levelAsc")
    groups.sort((a, b) =>
      a.levelAsc === b.levelAsc ? 0 : a.levelAsc < b.levelAsc ? -1 : 1,
    );
  else if (sort === "debutDesc")
    groups.sort(
      (a, b) =>
        b.debutDay.localeCompare(a.debutDay) ||
        b.debut - a.debut ||
        b.s.num - a.s.num,
    );
  else if (sort === "debutAsc")
    groups.sort(
      (a, b) =>
        (a.debutDay || "9999").localeCompare(b.debutDay || "9999") ||
        a.debutAsc - b.debutAsc ||
        a.s.num - b.s.num,
    );
  else if (sort === "delta")
    groups.sort((a, b) => b.maxDelta - a.maxDelta || b.level - a.level);

  let y = 0,
    n = 0;
  for (const g of groups) {
    g.y = y;
    y += ROW_H * Math.max(1, g.cs.length);
    g.end = y;
    n += g.cs.length;
  }
  $("body").style.height = y + "px";
  table.style.setProperty("--n", columns.length);
  table.style.setProperty(
    "--matrix-columns",
    columns.length
      ? `var(--pin) var(--diff) repeat(${columns.length}, var(--col))`
      : "var(--pin) var(--diff)",
  );

  $("head").innerHTML =
    '<div class="namehead">曲目 / ARTIST</div><div class="diffhead">难度</div>' +
    columns
      .map((i) => {
        const [vName, startOn, endOn] = db.versions[i];
        const eraNote =
          i === 12
            ? " · NEW 定数改定 (Lv.15上限 / .5+基准)"
            : i === 18
              ? " · VERSE 高难定数再编"
              : "";
        return `<div class="vhead${eraClass(i)}${activeColIdx === i ? " col-active" : ""}" data-vi="${i}" title="${escape(`${vName} · ${startOn} ~ ${endOn}${eraNote}`)}"><img src="assets/v${i}.webp" alt=""><strong>${escape(vName)}</strong><span class="year">${startOn.slice(0, 4)}</span></div>`;
      })
      .join("");

  showCount(
    `${format(groups.length)} 首曲目 · ${format(n)} 张谱面` +
      rangeNote +
      (groups.length && !columns.length ? " · 无可显示的版本列" : ""),
  );

  table.scrollTop = 0;
  range = null;
  draw();

  if (resetX || vi !== "") {
    clearExplicitEra();
    table.scrollLeft = 0;
  } else {
    table.scrollLeft = Math.min(prevScrollLeft, contentMaxScrollLeft());
  }
  buildVerticalIndex();
  updateScrubberAndEra();
  updateVerticalThumb();
}

const wikiTitles = new Map([
  ["1/3の純情な感情", "1／3の純情な感情"],
  ["]-[|/34<#!", "ヒバチ"],
  ['≠彡"/了→', "キミツアー"],
  ["Sinfonie Nr. 9 d-moll op. 125 (Master)", "Sinfonie Nr. 9 d-moll op. 125"],
]);

function buildWikiUrl(song) {
  const wikiTitle = wikiTitles.get(song.title) ?? song.title;
  const wikiPath = wikiTitle
    .split("/")
    .map((part) =>
      encodeURIComponent(part).replace(
        /[!'()*]/g,
        (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");
  return `https://wikiwiki.jp/chunithmwiki/${wikiPath}`;
}

function buildSdvxUrl(song) {
  const chart = song.sdvx;
  if (!chart) return null;
  return `https://sdvx.in/chunithm/_/viewer.php?${new URLSearchParams({ id: chart[0], diff: chart[1] })}`;
}

function songLinks(song) {
  const wiki = buildWikiUrl(song);
  const wikiLabel = escape(`${song.title} · CHUNITHM Wiki（新标签页）`);
  const sdvxLabel = escape(`${song.title} · SDVX.IN 谱面（新标签页）`);
  const sdvxUrl = buildSdvxUrl(song);
  const score = sdvxUrl
    ? `<a class="song-link score-link" href="${escape(sdvxUrl)}" target="_blank" rel="noopener noreferrer" aria-label="${sdvxLabel}" title="${sdvxLabel}">${SCORE_ICON}</a>`
    : `<span class="song-link score-link" role="img" aria-label="暂无可确认的 SDVX.IN 谱面直链" title="暂无可确认的 SDVX.IN 谱面直链">${SCORE_ICON}</span>`;
  return `<div class="song-links">
    <a class="song-link wiki-link" href="${escape(wiki)}" target="_blank" rel="noopener noreferrer" aria-label="${wikiLabel}" title="${wikiLabel}">${WIKI_ICON}</a>
    ${score}
  </div>`;
}

function songSublineHtml(s) {
  const pills = [];
  if (s.disambig) {
    pills.push(`<span class="sub-pill">${escape(s.disambig)}</span>`);
  }
  if (
    !s.isActive &&
    !s.tutorial &&
    s.firstVer !== -1 &&
    !s.disambigHasSpan
  ) {
    pills.push(
      `<span class="sub-pill archived-pill">${s.isAprilFools ? "愚人节" : "已删除"}</span>`,
    );
  }
  const artistHtml = s.artist
    ? `<span lang="ja">${escape(s.artist)}</span>`
    : "曲师未知";
  return `${pills.join("")}${artistHtml}`;
}

function draw(deltaY = 0) {
  if (!db) return;
  let l = 0,
    r = groups.length;
  const top = table.scrollTop / zoom;
  const height = table.clientHeight / zoom;
  // Cover two more scroll steps in the direction of a fling. Keep jumps
  // and scrollbar scrubbing bounded to the normal window.
  const step = deltaY / zoom;
  const ahead = Math.abs(step) < height / 2 ? Math.min(height, Math.abs(step) * 2) : 0;
  const y = top - (step < 0 ? Math.max(180, ahead) : 180);
  const bottom = top + height + (step > 0 ? Math.max(220, ahead) : 220);
  while (l < r) {
    const m = (l + r) >> 1;
    if (groups[m].end < y) l = m + 1;
    else r = m;
  }
  let end = l;
  while (end < groups.length && groups[end].y < bottom) end++;
  const prev = range;
  if (prev && prev.start === l && prev.end === end) return;
  range = { start: l, end };

  const body = $("body");
  if (!prev || l >= prev.end || end <= prev.start) {
    body.innerHTML = blocksHtml(l, end) ||
      '<p class="empty">没有符合条件的曲目。请调整筛选或搜索词。</p>';
    return;
  }

  // Keep overlapping rows, including their decoded covers and keyboard focus.
  for (let i = prev.start; i < l; i++) body.firstElementChild.remove();
  for (let i = prev.end; i > end; i--) body.lastElementChild.remove();
  if (l < prev.start) body.insertAdjacentHTML("afterbegin", blocksHtml(l, prev.start));
  if (end > prev.end) body.insertAdjacentHTML("beforeend", blocksHtml(prev.end, end));
}

function blocksHtml(l, end) {
  return groups
    .slice(l, end)
    .map(({ s, cs, y, tutorial }, offset) => {
      const absIdx = l + offset;
      let rows = cs
        .map((c, rowPos) => {
          const ci = s.charts.indexOf(c);
          const isLast = rowPos === cs.length - 1;
          const rowKey = `${s.id}|${ci}`;
          const badgeCls = [
            "badge",
            c.d,
            isLast ? "row-end" : "",
            activeRowKey === rowKey ? "row-active" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            `<div class="${badgeCls}" data-rkey="${escape(rowKey)}"><span>${c.d}</span></div>` +
            columns.map((i) => cellHtml(s, c, ci, i, tutorial, isLast)).join("")
          );
        })
        .join("");

      if (!cs.length) {
        rows = tutorial
          ? '<div class="badge row-end">-</div>' +
            columns.map((i) => cellHtml(s, null, 0, i, true, true)).join("")
          : '<div class="badge row-end">无谱面</div>';
      }

      const genreAttr = s.genres[0]
        ? ` data-genre="${escape(s.genres[0])}"`
        : "";
      const spanCount = Math.max(1, cs.length);
      const spanTier = Math.min(5, spanCount);
      const hasExtraSub = Boolean(s.disambig);
      const disambigCls = hasExtraSub ? " has-disambig" : "";
      return `<div class="block${absIdx & 1 ? " alt" : ""}" style="top:${y}px;height:${spanCount * ROW_H}px">
        <div class="song-cell${spanCount < 2 ? " single" : ""}" data-span="${spanTier}"${genreAttr} style="grid-row:span ${spanCount}">
          <button type="button" class="song${disambigCls}" data-id="${escape(s.id)}" title="${escape(`${s.title} — ${s.artist || "曲师未知"}`)}">${cover(s)}<span class="song-copy"><strong lang="ja">${escape(s.title)}</strong><small>${songSublineHtml(s)}</small></span></button>
          ${songLinks(s)}
        </div>${rows}
      </div>`;
    })
    .join("");
}

/* Crosshair Row/Column Highlight & Live HUD Cell Inspector */
function setCrosshair(colIdx, rowKey) {
  if (colIdx !== activeColIdx) {
    if (activeColIdx !== -1) {
      const prevH = $("head").querySelector(`.vhead[data-vi="${activeColIdx}"]`);
      prevH?.classList.remove("col-active");
    }
    activeColIdx = colIdx;
    if (colIdx !== -1) {
      const nextH = $("head").querySelector(`.vhead[data-vi="${colIdx}"]`);
      nextH?.classList.add("col-active");
    }
  }
  if (rowKey !== activeRowKey) {
    if (activeRowKey) {
      for (const el of $("body").querySelectorAll(".row-active")) {
        el.classList.remove("row-active");
      }
    }
    activeRowKey = rowKey;
    if (rowKey) {
      for (const el of $("body").querySelectorAll(
        `[data-rkey="${CSS.escape(rowKey)}"]`,
      )) {
        el.classList.add("row-active");
      }
    }
  }
}

function renderCellInspectorByData(
  sid,
  ci,
  vi,
  { announce = false, pinned = false } = {},
) {
  if (!db) return;
  const s = db.songMap.get(sid);
  if (!s) return;
  const c = s.charts[ci];
  if (!c) return;

  const [vName] = db.versions[vi];
  const cell = c.timeline[vi];
  const flag = change(c, vi);
  const label = value(cell, c.d === "WE");
  const hint = buildCellHint(s, c, vi, flag);

  const host = $("cellInspector");
  host.replaceChildren();

  const diffTag = document.createElement("b");
  diffTag.className = c.d;
  diffTag.style.color = "var(--dc)";
  diffTag.textContent = c.d;

  const verSpan = document.createElement("span");
  verSpan.className = "insp-ver";
  verSpan.textContent = vName;

  const valSpan = document.createElement("span");
  valSpan.className = "insp-val";
  valSpan.textContent = `${flags[flag] ? flags[flag] + " " : ""}${label}`;

  const metaSpan = document.createElement("span");
  metaSpan.className = "insp-meta";
  const titleNode = document.createElement("span");
  titleNode.lang = "ja";
  titleNode.textContent = s.title;
  metaSpan.append(titleNode, document.createTextNode(` · ${hint}`));

  host.append(
    diffTag,
    document.createTextNode(" "),
    verSpan,
    document.createTextNode(" "),
    valSpan,
    document.createTextNode(" · "),
    metaSpan,
  );

  if (pinned) {
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "insp-close";
    closeBtn.setAttribute("aria-label", "关闭单元格检视");
    closeBtn.textContent = "×";
    closeBtn.onclick = () => clearCellInspector(true);
    host.append(closeBtn);
  }

  host.hidden = false;
  $("matrixHint").hidden = true;
  $("footBar").classList.toggle("inspecting", pinned);

  if (announce) {
    const valPhrase =
      cell?.[0] === "present"
        ? c.d === "WE"
          ? `属性 ${label}`
          : `定数 ${label}`
        : "";
    $("cellAnnouncer").textContent = [
      s.title,
      names[c.d],
      vName,
      valPhrase,
      hint,
    ]
      .filter(Boolean)
      .join("，");
  }
}

function pinCell(sid, ci, vi, { announce = true } = {}) {
  const key = `${sid}|${ci}|${vi}`;
  const rowKey = `${sid}|${ci}`;
  for (const el of $("body").querySelectorAll(".cell-selected")) {
    el.classList.remove("cell-selected");
  }
  pinnedState = { sid, ci, vi, key, rowKey };
  const liveCell = $("body").querySelector(
    `.cell[data-sid="${CSS.escape(sid)}"][data-ci="${ci}"][data-vi="${vi}"]`,
  );
  liveCell?.classList.add("cell-selected");
  setCrosshair(vi, rowKey);
  renderCellInspectorByData(sid, ci, vi, { announce, pinned: true });
}

function restorePinnedOrClear() {
  if (pinnedState) {
    setCrosshair(pinnedState.vi, pinnedState.rowKey);
    renderCellInspectorByData(
      pinnedState.sid,
      pinnedState.ci,
      pinnedState.vi,
      { announce: false, pinned: true },
    );
  } else {
    setCrosshair(-1, "");
    $("cellInspector").hidden = true;
    $("matrixHint").hidden = false;
    $("footBar").classList.remove("inspecting");
  }
}

function clearCellInspector(forceUnpin = false) {
  if (pinnedState && !forceUnpin) {
    restorePinnedOrClear();
    return;
  }
  if (pinnedState) {
    for (const el of $("body").querySelectorAll(".cell-selected")) {
      el.classList.remove("cell-selected");
    }
    pinnedState = null;
  }
  setCrosshair(-1, "");
  $("cellInspector").hidden = true;
  $("matrixHint").hidden = false;
  $("footBar").classList.remove("inspecting");
}

/* Horizontal Scrubber & Era Active Sync */
function eraOf(vi) {
  return vi >= 21 ? 22 : vi >= 18 ? 18 : vi >= 12 ? 12 : 0;
}

let markedEra;
function markEra(era) {
  if (era === markedEra) return;
  markedEra = era;
  for (const btn of $("eraJumps").querySelectorAll("button[data-era]")) {
    const isAct = Number(btn.dataset.era) === era;
    btn.classList.toggle("active", isAct);
    btn.setAttribute("aria-pressed", String(isAct));
  }
}

let matrixWidth = 0, columnWidth = 0, atLastVersion = false;

// Recompute geometry on resize, zoom and column changes, never on each pan.
let scrubLayout;
function updateScrubberAndEra() {
  if (!db || view !== "matrix") return;
  const { scrollLeft, clientWidth } = table;
  const dims = layoutDims();
  const { pin, diff, col } = dims;
  const maxScroll = contentMaxScrollLeft(dims);
  const effectiveCol = Math.max(1, col * zoom);
  const availW = Math.max(effectiveCol, clientWidth - (pin + diff) * zoom);
  const visible = columns.length > 1 && maxScroll > 4;
  $("scrubber").hidden = !visible;
  let travel = 0;
  if (visible) {
    const ratio = Math.min(1, Math.max(0.12, availW / (columns.length * effectiveCol)));
    $("scrubThumb").style.width = `${(ratio * 100).toFixed(2)}%`;
    travel = (1 / ratio - 1) * 100;
    for (const [id, vi] of [["markNew", 12], ["markVerse", 18]]) {
      const pos = columns.indexOf(vi);
      const mark = $(id);
      mark.hidden = pos === -1;
      if (pos !== -1) mark.style.left = `${((pos / columns.length) * 100).toFixed(1)}%`;
    }
  }
  scrubLayout = { clientWidth, maxScroll, effectiveCol, availW, travel };
  syncHorizontalScroll(scrollLeft);
}

function syncHorizontalScroll(scrollLeft) {
  lastLeft = scrollLeft;
  const { clientWidth, maxScroll, effectiveCol, availW, travel } = scrubLayout;
  if (matrixWidth === clientWidth) {
    atLastVersion = maxScroll > 0 && scrollLeft >= maxScroll - 2;
  }
  if (travel) {
    const progress = Math.min(1, Math.max(0, scrollLeft / maxScroll));
    $("scrubThumb").style.transform = `translateX(${(progress * travel).toFixed(3)}%)`;
  }
  const firstPos = Math.min(
    Math.max(0, columns.length - 1),
    Math.max(0, Math.round(scrollLeft / effectiveCol)),
  );
  const lastPos = Math.min(
    Math.max(0, columns.length - 1),
    Math.max(firstPos, Math.floor((scrollLeft + availW - 4) / effectiveCol)),
  );
  const firstVi = columns[firstPos] ?? 0;
  const lastVi = columns[lastPos] ?? 0;

  let activeEra;
  if (
    explicitEra != null &&
    (explicitTargetLeft != null ||
      (explicitEra >= firstVi && explicitEra <= lastVi))
  ) {
    activeEra = explicitEra;
    if (
      explicitTargetLeft != null &&
      Math.abs(scrollLeft - explicitTargetLeft) <= 4
    ) {
      explicitTargetLeft = null;
    }
  } else {
    explicitEra = null;
    explicitTargetLeft = null;
    if (maxScroll > 0 && scrollLeft >= maxScroll - 4) {
      activeEra = 22;
    } else {
      activeEra = eraOf(firstVi);
    }
  }

  markEra(columns.length ? activeEra : null);
}

function jumpToEra(targetVerIdx) {
  if (view === "date") {
    dateView.jumpToVersion(targetVerIdx);
    return;
  }
  if (!columns.length) return;
  cancelInertia();
  let pos = columns.findIndex((vi) => vi >= targetVerIdx);
  if (pos === -1) pos = columns.length - 1;
  const chosenVi = columns[pos];
  explicitEra = targetVerIdx;

  const dims = layoutDims();
  const { col } = dims;
  const maxLeft = contentMaxScrollLeft(dims);
  const targetLeft =
    targetVerIdx >= 21
      ? maxLeft
      : Math.min(maxLeft, Math.max(0, pos * col * zoom));

  setCrosshair(chosenVi, activeRowKey);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  explicitTargetLeft = reduced ? null : targetLeft;
  table.scrollTo({
    left: targetLeft,
    behavior: reduced ? "auto" : "smooth",
  });
  updateScrubberAndEra();
}

/* ==========================================================================
   View Transition & CHUNITHM Song Detail Dossier
   ========================================================================== */

function transition(fn) {
  if (
    document.startViewTransition &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return document.startViewTransition(fn).finished.catch(() => {});
  fn();
  return Promise.resolve();
}

function findLiveSongButton(songId) {
  if (!songId) return null;
  if (view === "date") return openedEntry?.isConnected ? openedEntry : null;
  return $("body").querySelector(`.song[data-id="${CSS.escape(songId)}"]`);
}

function close(afterClose) {
  if (!modal.open) return Promise.resolve();
  const closingSongId = openedSongId;
  const returnToMatrix = openedFromMatrixKey;
  const seq = ++transitionSeq;
  openedSongId = null;
  openedFromMatrixKey = false;
  if (trajResizeObserver) {
    trajResizeObserver.disconnect();
    trajResizeObserver = null;
  }
  const modalCover = $("detail").querySelector(".cover");
  return transition(() => {
    if (modalCover) modalCover.style.viewTransitionName = "";
    modal.close();
    if (afterClose) afterClose();
    const liveBtn = findLiveSongButton(closingSongId);
    if (liveBtn) {
      const img = liveBtn.querySelector(".cover");
      if (img) img.style.viewTransitionName = "jacket";
    }
    if (!afterClose) {
      if (returnToMatrix && pinnedState) {
        table.focus({ preventScroll: true });
      } else if (liveBtn) {
        liveBtn.focus({ preventScroll: true });
      }
    }
  }).finally(() => {
    if (seq === transitionSeq) {
      const liveBtn = findLiveSongButton(closingSongId);
      const img = liveBtn?.querySelector(".cover");
      if (img) img.style.viewTransitionName = "";
    }
  });
}

function highlightSnapshotRow(vi) {
  const mini = $("detail").querySelector(".mini");
  if (!mini) return;
  for (const tr of mini.querySelectorAll("tr.row-traj-active")) {
    tr.classList.remove("row-traj-active");
  }
  if (vi != null && vi >= 0) {
    mini.querySelector(`tr[data-vi="${vi}"]`)?.classList.add("row-traj-active");
  }
}

function shortSubDate(day, startOn) {
  if (!day) return "";
  return day.slice(0, 4) === startOn.slice(0, 4)
    ? day.slice(5)
    : `'${day.slice(2)}`;
}

function shortSubWindow(win, startOn) {
  const s = shortSubDate(win[0], startOn);
  const e =
    win[1].slice(0, 4) === win[0].slice(0, 4)
      ? win[1].slice(5)
      : `'${win[1].slice(2)}`;
  return `${s}～${e}`;
}

function songHasRowInVer(s, i) {
  return s.charts.some((c) => c.timeline[i]?.[0] === "present");
}

function snapshotTable(s, autoCollapse) {
  const tutorial = s.tutorial;
  const charts = tutorial && !s.charts.length ? [null] : s.charts;
  const headings = charts
    .map((c) => {
      if (!c) return "<th>定数</th>";
      return `<th class="${c.d}" style="color:var(--dc)">${c.d}</th>`;
    })
    .join("");

  const rows = db.versions
    .map(([version, startOn], i) => {
      const anyActive = !tutorial && songHasRowInVer(s, i);
      const cells = charts
        .map((c) => {
          if (tutorial) return "<td>-</td>";
          const cell = c?.timeline[i];
          const isPresent = cell?.[0] === "present";
          const flag = c ? change(c, i) : "";
          const delta = c?.deltas?.[i] || 0;
          const hint = c ? buildCellHint(s, c, i) : "";
          const titleAttr =
            hint && hint !== "无版本快照" ? ` title="${escape(hint)}"` : "";
          const label = value(cell, c.d === "WE");
          const cls = flag || (isPresent ? "cell-repeat" : "nil");
          const deltaSub =
            delta && (flag === "up" || flag === "down")
              ? `<small class="delta-sub">${escape(formatDelta(delta))}</small>`
              : "";

          let dateSub = "";
          if (c) {
            const verEvents = versionEvents(c, i);
            const afWin = aprilFoolsWindowInVer(s, i);
            if (isPresent) {
              const midRemoval = midVersionRemoval(s, c, i);
              const rsEv = verEvents.find((ev) => ev[0] === "rs");
              const ccDate = verEvents.findLast((ev) => ev[0] === "cc")?.[1];
              if (midRemoval) {
                dateSub = `<small class="date-sub rem-sub">${escape(shortSubDate(midRemoval, startOn))} 删</small>`;
              } else if (afWin) {
                dateSub = `<small class="date-sub">${escape(shortSubWindow(afWin, startOn))}</small>`;
              } else if (
                (flag === "first" || flag === "released") &&
                c.debutVer === i &&
                c.debutDate &&
                c.debutDate !== startOn
              ) {
                dateSub = `<small class="date-sub">${escape(shortSubDate(c.debutDate, startOn))}</small>`;
              } else if (rsEv && rsEv[1] !== startOn) {
                dateSub = `<small class="date-sub">${escape(shortSubDate(rsEv[1], startOn))}</small>`;
              } else if (ccDate && ccDate !== startOn) {
                dateSub = `<small class="date-sub">${escape(shortSubDate(ccDate, startOn))}</small>`;
              }
            } else if (!s.isAprilFools && c.marks?.[i]?.includes("removed")) {
              const rmEv = verEvents.find((ev) => ev[0] === "rm");
              const remD =
                rmEv?.[1] || (c.removedVer === i ? c.removedDate : "");
              if (remD && remD !== startOn) {
                dateSub = `<small class="date-sub rem-sub">${escape(shortSubDate(remD, startOn))} 删</small>`;
              }
            }
          }

          return `<td${cls ? ` class="${cls}"` : ""}${titleAttr}>${flags[flag] ? `${flags[flag]} ` : ""}${escape(label)}${deltaSub}${dateSub}</td>`;
        })
        .join("");

      const inactive = !anyActive && !tutorial;
      const trClasses = [
        inactive ? "row-inactive" : "",
        inactive && autoCollapse ? "row-collapsed" : "",
        !inactive && i === s.lastVer ? "row-latest" : "",
        i === 12 ? "era-row-new" : i === 18 ? "era-row-verse" : "",
      ]
        .filter(Boolean)
        .join(" ");

      return `<tr data-vi="${i}"${trClasses ? ` class="${trClasses}"` : ""}><th>${escape(version)}<span class="ver-year">${escape(startOn)}</span></th>${cells}</tr>`;
    })
    .join("");

  return `<div class="mini"><table><thead><tr><th>日服版本</th>${headings}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function buildChartTimelineHtml(s, c, tutorial) {
  if (tutorial) return "";
  const isDistinctDebut = Boolean(
    c.debutDate && s.debutDate && c.debutDate !== s.debutDate,
  );
  let mainText = "";

  if (c.first === -1) {
    mainText = "包内未实装";
  } else if (s.isAprilFools) {
    const wins = (db.aprilFools || []).filter((w) => w[0] >= c.debutDate);
    mainText = `初出 ${c.debutDate} · 历年愚人节限时（${wins.length}期）`;
  } else if (c.removedDate) {
    mainText = `${c.debutDate}～${c.removedDate} 删除${c.removedInferred ? "（推断）" : ""}`;
  } else {
    mainText = `${isDistinctDebut ? "追加" : "配信"} ${c.debutDate}`;
  }

  const tags = [];
  for (const ev of c.events || []) {
    const [kind, rawDate, , meta, evFlag] = ev;
    const dText = rawDate.includes("..")
      ? rawDate.replace("..", "～")
      : rawDate;
    const inf =
      evFlag === "i" ? "（推断）" : evFlag === "w" ? "（区间）" : "";
    if (kind === "rm") {
      tags.push(
        `<span class="cdate-tag tag-rm">暂删 ${escape(dText)}${escape(inf)}</span>`,
      );
    } else if (kind === "rs") {
      if (s.from?.[2] === "we_reissue" && meta) {
        tags.push(
          `<span class="cdate-tag tag-rs">${escape(meta)}</span>`,
        );
      } else if (s.from?.[2] !== "we_reissue") {
        tags.push(
          `<span class="cdate-tag tag-rs">↺ 复活 ${escape(dText)}${escape(inf)}</span>`,
        );
      }
    } else if (kind === "cm") {
      tags.push(
        `<span class="cdate-tag tag-cm">课程 / 段位可玩 ${escape(dText)}${evFlag === "i" ? "（起始日推断）" : ""}</span>`,
      );
    } else if (kind === "wt") {
      tags.push(
        `<span class="cdate-tag tag-wt">${escape(meta)} · ${escape(dText)}${escape(inf)}</span>`,
      );
    } else if (kind === "nr") {
      const shortD = rawDate.includes("..")
        ? `${rawDate.slice(0, 7)}～${rawDate.split("..")[1].slice(0, 7)}`
        : dText;
      tags.push(
        `<span class="cdate-tag tag-nr" title="${escape(`谱面修正：${dText}${inf}`)}">谱面修正 ${escape(shortD)}${evFlag === "i" ? "（推断）" : ""}</span>`,
      );
    } else if (kind === "nd") {
      tags.push(
        `<span class="cdate-tag tag-nd" title="${escape(meta || `署名更新 ${dText}`)}">署名 ${escape(dText)}</span>`,
      );
    }
  }

  if (s.isAprilFools && db.aprilFools) {
    const wins = db.aprilFools.filter((w) => w[0] >= c.debutDate);
    for (const [ws, we] of wins) {
      tags.push(
        `<span class="cdate-tag tag-af">${escape(`${ws.slice(0, 4)}: ${ws.slice(5)}～${we.slice(5)}`)}</span>`,
      );
    }
  }

  return `<div class="card-dates"><span class="cdate-main${isDistinctDebut ? " is-distinct" : ""}">${escape(mainText)}</span>${tags.length ? `<div class="cdate-tags">${tags.join("")}</div>` : ""}</div>`;
}

function buildChartSummaryCard(s, c, tutorial) {
  const latestIdx = db.versions.length - 1;
  const latestCell = c.timeline[latestIdx];
  const isRetired =
    !tutorial &&
    c.last !== -1 &&
    latestCell?.[0] !== "present" &&
    !s.isAprilFools;

  let lvBadge = "";
  let heroVal = "—";
  let rangeHtml = "";

  if (!tutorial) {
    if (c.d === "WE") {
      const lastPresent = c.last !== -1 ? c.timeline[c.last] : null;
      if (lastPresent) {
        heroVal = escape(value(lastPresent, true));
        lvBadge = isRetired
          ? `<span class="card-lv">${escape(SHORT_VER[db.versions[c.last][0]] || "终版")}</span>`
          : `<span class="card-lv">★${escape(lastPresent[1] ?? "")}</span>`;
        if (c.weVariants.length > 1) {
          rangeHtml = `<span class="card-range">${escape(c.weVariants.join(" → "))}</span>`;
        } else if (s.isAprilFools) {
          rangeHtml = '<span class="card-range range-cn">愚人节限定</span>';
        } else if (isRetired) {
          rangeHtml = '<span class="card-range range-cn">已结束配信</span>';
        }
      }
    } else if (c.last !== -1) {
      const cur = c.timeline[c.last];
      heroVal = escape(formatConst(cur[1]));
      if (cur?.[5]) {
        lvBadge = `<span class="card-lv">Lv.${escape(cur[5])}</span>`;
      }
      if (c.minVal != null && c.maxVal != null && c.minVal !== c.maxVal) {
        const firstConst =
          c.first !== -1 && c.timeline[c.first]?.[1] != null
            ? formatConst(c.timeline[c.first][1])
            : formatConst(c.minVal);
        const curConst = formatConst(cur[1]);
        const spanLabel =
          firstConst !== curConst
            ? `${firstConst} → ${curConst}`
            : `${formatConst(c.minVal)}–${formatConst(c.maxVal)}`;
        rangeHtml = `<span class="card-range" title="历代范围 ${formatConst(c.minVal)}–${formatConst(c.maxVal)}">${escape(spanLabel)}</span>`;
      } else if (isRetired) {
        rangeHtml = `<span class="card-range range-cn">终版 ${escape(SHORT_VER[db.versions[c.last][0]] || db.versions[c.last][0])}</span>`;
      } else if (c.debutVer === latestIdx && !s.from) {
        rangeHtml = '<span class="card-range range-cn">本代新谱</span>';
      } else {
        rangeHtml = '<span class="card-range range-cn">历代恒定</span>';
      }
    } else {
      rangeHtml = '<span class="card-range range-cn">未实装</span>';
    }
  }

  const timelineHtml = buildChartTimelineHtml(s, c, tutorial);

  const ndHtml = c.designers.length
    ? c.designers
        .map(
          (nd) =>
            `<button type="button" class="nd-chip" lang="ja" data-nd="${escape(nd)}" title="${escape(`点击筛选谱师：${nd}`)}">${FILTER_ND_ICON}<span>${escape(nd)}</span></button>`,
        )
        .join("")
    : '<span class="card-range range-cn">档案未署名</span>';

  return `<div class="detailmeta ${c.d}${isRetired ? " card-retired" : ""}">
    <div class="card-top">
      <b class="detail-diff ${c.d}">${escape(names[c.d])}</b>
      ${lvBadge}
    </div>
    <div class="card-hero">
      <span class="detail-const">${heroVal}</span>
      ${rangeHtml}
    </div>
    ${timelineHtml}
    <div class="nd-list">${ndHtml}</div>
  </div>`;
}

/* Adaptive Active-Domain Constant Trajectory Chart (Dataviz-Compliant) */
/** Copy the selected steps as one line per chart; the browser would break between buttons. */
function copyChains(e) {
  const selection = getSelection();
  if (!selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  const selected = (el) => {
    const part = document.createRange();
    part.selectNodeContents(el);
    if (!range.intersectsNode(el)) return "";
    if (part.compareBoundaryPoints(Range.START_TO_START, range) < 0)
      part.setStart(range.startContainer, range.startOffset);
    if (part.compareBoundaryPoints(Range.END_TO_END, range) > 0)
      part.setEnd(range.endContainer, range.endOffset);
    return part.toString().trim();
  };
  const lines = [...e.currentTarget.children]
    .map((row) =>
      [...row.querySelectorAll(".traj-chain-diff, .traj-arrow, .step-ver, .step-val")]
        .map(selected)
        .filter(Boolean)
        .join(" "),
    )
    .filter(Boolean);
  // Leave selections that reach beyond the list to the browser.
  const bare = (text) => text.replace(/\s/g, "");
  if (!lines.length || bare(lines.join("")) !== bare(range.toString())) return;
  e.clipboardData.setData("text/plain", lines.join("\n"));
  e.preventDefault();
}

let trajAsNumbers = false; // Kept while browsing from song to song

function mountTrajectoryChart(container, s) {
  if (s.tutorial) return;
  const numericCharts = s.charts.filter(
    (c) =>
      c.d !== "WE" &&
      c.timeline.some((cell) => cell?.[0] === "present" && cell[1] != null),
  );
  const hasMultiVersion = numericCharts.some(
    (c) =>
      c.timeline.filter((cell) => cell?.[0] === "present" && cell[1] != null)
        .length >= 2,
  );
  if (!hasMultiVersion) return;

  const nVers = db.versions.length;
  const activeStart = s.firstVer <= 2 ? 0 : Math.max(0, s.firstVer);
  const activeEnd = s.lastVer >= nVers - 2 ? nVers - 1 : Math.max(activeStart + 1, s.lastVer);
  const canZoomDomain = activeStart > 0 || activeEnd < nVers - 1;
  let zoomActiveDomain = canZoomDomain;

  const hasHigh = numericCharts.some((c) =>
    ["EXP", "MAS", "ULT"].includes(c.d),
  );
  const hasLow = numericCharts.some((c) => ["BAS", "ADV"].includes(c.d));
  let focusHigh = hasHigh && hasLow;

  const headRow = document.createElement("div");
  headRow.className = "dossier-head";
  const h3 = document.createElement("h3");
  h3.textContent = "定数演化轨迹";
  const controls = document.createElement("div");
  controls.className = "traj-controls";

  const modeSeg = document.createElement("div");
  modeSeg.className = "traj-seg";
  modeSeg.setAttribute("role", "group");
  modeSeg.setAttribute("aria-label", "展示方式");
  for (const [text, asNumbers] of [
    ["曲线", false],
    ["数字", true],
  ]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = text;
    btn.setAttribute("aria-pressed", String(trajAsNumbers === asNumbers));
    btn.onclick = () => {
      trajAsNumbers = asNumbers;
      for (const other of modeSeg.children) {
        other.setAttribute("aria-pressed", String(other === btn));
      }
      syncMode();
    };
    modeSeg.append(btn);
  }
  controls.append(modeSeg);

  const domSeg = document.createElement("div");
  if (canZoomDomain) {
    domSeg.className = "traj-seg";
    const btnActive = document.createElement("button");
    btnActive.type = "button";
    btnActive.textContent = "收录期";
    const btnFull = document.createElement("button");
    btnFull.type = "button";
    btnFull.textContent = `全 ${db.versions.length} 代`;
    const syncDom = () => {
      btnActive.setAttribute("aria-pressed", String(zoomActiveDomain));
      btnFull.setAttribute("aria-pressed", String(!zoomActiveDomain));
    };
    syncDom();
    btnActive.onclick = () => {
      if (!zoomActiveDomain) {
        zoomActiveDomain = true;
        syncDom();
        renderPlot();
      }
    };
    btnFull.onclick = () => {
      if (zoomActiveDomain) {
        zoomActiveDomain = false;
        syncDom();
        renderPlot();
      }
    };
    domSeg.append(btnActive, btnFull);
    controls.append(domSeg);
  }

  if (hasHigh && hasLow) {
    const diffSeg = document.createElement("div");
    diffSeg.className = "traj-seg";
    const btnHigh = document.createElement("button");
    btnHigh.type = "button";
    btnHigh.textContent = "高难 EXP+";
    const btnAll = document.createElement("button");
    btnAll.type = "button";
    btnAll.textContent = "全部难度";
    const syncDiff = () => {
      btnHigh.setAttribute("aria-pressed", String(focusHigh));
      btnAll.setAttribute("aria-pressed", String(!focusHigh));
    };
    syncDiff();
    btnHigh.onclick = () => {
      if (!focusHigh) {
        focusHigh = true;
        syncDiff();
        renderPlot();
      }
    };
    btnAll.onclick = () => {
      if (focusHigh) {
        focusHigh = false;
        syncDiff();
        renderPlot();
      }
    };
    diffSeg.append(btnHigh, btnAll);
    controls.append(diffSeg);
  }

  headRow.append(h3, controls);

  const card = document.createElement("div");
  card.className = "traj-card";
  const bar = document.createElement("div");
  bar.className = "traj-bar";
  const readout = document.createElement("div");
  readout.className = "traj-readout";
  readout.setAttribute("aria-live", "polite");
  const hint = document.createElement("span");
  hint.className = "traj-hint";
  hint.textContent = "悬停或方向键检视各代";
  bar.append(readout, hint);

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("class", "traj-svg");
  svg.setAttribute("tabindex", "0");
  svg.setAttribute("role", "group");
  svg.setAttribute(
    "aria-label",
    `${s.title} 历代定数演化轨迹，使用左右方向键切换版本`,
  );

  const chainsHost = document.createElement("div");
  chainsHost.className = "traj-chains";
  chainsHost.addEventListener("copy", copyChains);

  function syncMode() {
    svg.toggleAttribute("hidden", trajAsNumbers);
    hint.hidden = trajAsNumbers;
    domSeg.hidden = trajAsNumbers || !canZoomDomain;
    chainsHost.hidden = !trajAsNumbers;
  }
  syncMode();

  card.append(bar, svg, chainsHost);
  container.append(headRow, card);

  const defaultVi = s.lastVer !== -1 ? s.lastVer : nVers - 1;
  let currentVi = defaultVi;
  let activeCharts = [];
  let cursorLine = null;
  let activeDotsGroup = null;
  let plotGeom = {
    W: 720,
    H: 178,
    PAD_L: 36,
    PAD_R: 72,
    PAD_T: 16,
    PAD_B: 24,
    domStart: 0,
    domEnd: nVers - 1,
    insetX: 0,
    minV: 1000,
    maxV: 1500,
  };

  const xOf = (vi) => {
    const innerW =
      plotGeom.W - plotGeom.PAD_L - plotGeom.PAD_R - plotGeom.insetX * 2;
    const span = Math.max(1, plotGeom.domEnd - plotGeom.domStart);
    return (
      plotGeom.PAD_L +
      plotGeom.insetX +
      ((vi - plotGeom.domStart) / span) * innerW
    );
  };

  const yOf = (v) =>
    plotGeom.PAD_T +
    (1 - (v - plotGeom.minV) / Math.max(10, plotGeom.maxV - plotGeom.minV)) *
      (plotGeom.H - plotGeom.PAD_T - plotGeom.PAD_B);

  function updateReadout(vi, linkTable = false) {
    currentVi = Math.min(plotGeom.domEnd, Math.max(plotGeom.domStart, vi));
    readout.replaceChildren();
    const [vName, startOn] = db.versions[currentVi];
    const dates = new Set(
      activeCharts
        .filter((c) => c.timeline[currentVi]?.[0] === "present")
        .map((c) => constDate(c, currentVi)),
    );
    const verDateLabel = dates.size === 1 ? [...dates][0] : startOn;
    const verNode = document.createElement("strong");
    verNode.textContent = `${vName} (${verDateLabel})`;
    readout.append(verNode);

    let shown = 0;
    if (activeDotsGroup) activeDotsGroup.replaceChildren();

    for (const c of activeCharts) {
      const cell = c.timeline[currentVi];
      if (cell?.[0] !== "present" || cell[1] == null) continue;
      shown++;
      const color = SERIES_COLORS[c.d] || "#ffd93b";
      const item = document.createElement("span");
      item.className = "traj-item";
      const sw = document.createElement("i");
      sw.className = `traj-swatch${c.d === "ULT" ? " swatch-ult" : ""}`;
      sw.style.background = color;
      const lbl = document.createElement("span");
      lbl.textContent = c.d;
      const val = document.createElement("strong");
      const d = c.deltas[currentVi];
      val.textContent = `${formatConst(cell[1])}${d ? ` (${formatDelta(d)})` : ""}`;
      item.append(sw, lbl, val);
      readout.append(item);

      if (activeDotsGroup) {
        const ring = document.createElementNS(svgNS, "circle");
        ring.setAttribute("cx", xOf(currentVi).toFixed(1));
        ring.setAttribute("cy", yOf(cell[1]).toFixed(1));
        ring.setAttribute("r", "4.8");
        ring.setAttribute("fill", c.d === "ULT" ? "#14080e" : color);
        ring.setAttribute("stroke", "#f3f7fc");
        ring.setAttribute("stroke-width", "1.8");
        activeDotsGroup.append(ring);
      }
    }
    if (!shown) {
      const empty = document.createElement("span");
      empty.textContent = "该版本未收录所选难度";
      readout.append(empty);
    }
    if (cursorLine) {
      const cx = xOf(currentVi).toFixed(1);
      cursorLine.setAttribute("x1", cx);
      cursorLine.setAttribute("x2", cx);
    }
    highlightSnapshotRow(linkTable ? currentVi : -1);
  }

  function renderChains() {
    chainsHost.replaceChildren();
    for (const c of activeCharts) {
      const row = document.createElement("div");
      row.className = "traj-chain-row";
      const diffBadge = document.createElement("b");
      diffBadge.className = `traj-chain-diff ${c.d}`;
      diffBadge.textContent = c.d;
      row.append(diffBadge);

      const steps = [];
      for (let i = 0; i < nVers; i++) {
        const cell = c.timeline[i];
        if (cell?.[0] !== "present" || cell[1] == null) continue;
        if (
          i === c.first ||
          c.deltas[i] !== 0 ||
          change(c, i) === "restored"
        ) {
          steps.push({ i, val: cell[1], delta: c.deltas[i] });
        }
      }

      steps.forEach((st, idx) => {
        if (idx > 0) {
          const arr = document.createElement("span");
          arr.className = "traj-arrow";
          arr.setAttribute("aria-hidden", "true");
          arr.textContent = "→";
          row.append(arr);
        }
        const btn = document.createElement("button");
        btn.type = "button";
        const dirCls =
          st.delta > 0 ? " step-up" : st.delta < 0 ? " step-down" : "";
        btn.className = `traj-step${dirCls}`;
        const vName = db.versions[st.i][0];
        const shortV = SHORT_VER[vName] || vName;
        const rsEv = versionEvents(c, st.i).find((ev) => ev[0] === "rs");
        const stepDate =
          st.i === c.first
            ? c.debutDate || db.versions[st.i][1]
            : rsEv
              ? rsEv[1]
              : constDate(c, st.i);
        const verSpan = document.createElement("span");
        verSpan.className = "step-ver";
        verSpan.textContent = shortV;
        const valSpan = document.createElement("span");
        valSpan.className = "step-val";
        const prefix = st.delta > 0 ? "▲" : st.delta < 0 ? "▼" : "";
        valSpan.textContent = `${prefix}${formatConst(st.val)}`;
        const stepKind = st.delta
          ? `（${formatDelta(st.delta)}）`
          : rsEv
            ? "（复活）"
            : "（初出）";
        btn.title = `${vName} · ${stepDate} · 定数 ${formatConst(st.val)}${stepKind}`;
        btn.append(verSpan, valSpan);
        btn.onclick = () => {
          if (
            zoomActiveDomain &&
            (st.i < plotGeom.domStart || st.i > plotGeom.domEnd)
          ) {
            zoomActiveDomain = false;
            renderPlot();
          }
          updateReadout(st.i, true);
        };
        row.append(btn);
      });
      chainsHost.append(row);
    }
  }

  function renderPlot() {
    svg.replaceChildren();
    const measuredW = card.clientWidth ? card.clientWidth - 26 : 0;
    const W = Math.max(290, Math.round(measuredW || 720));
    const compact = W < 440;
    const H = compact ? 192 : 220;
    const PAD_L = 34;
    const PAD_R = compact ? 58 : 72;
    const PAD_T = 22;
    const PAD_B = 38; // Two rows: version, and the date of a change

    const domStart = zoomActiveDomain ? activeStart : 0;
    const domEnd = zoomActiveDomain ? activeEnd : nVers - 1;
    const domSpan = domEnd - domStart;
    const insetX = domSpan <= 2 ? Math.round((W - PAD_L - PAD_R) * 0.1) : 0;

    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

    activeCharts = focusHigh
      ? numericCharts.filter((c) => ["EXP", "MAS", "ULT"].includes(c.d))
      : numericCharts;

    const vals = [];
    for (const c of activeCharts) {
      for (let i = domStart; i <= domEnd; i++) {
        const cell = c.timeline[i];
        if (cell?.[0] === "present" && cell[1] != null) vals.push(cell[1]);
      }
    }
    const rawMin = vals.length ? Math.min(...vals) : 1000;
    const rawMax = vals.length ? Math.max(...vals) : 1500;
    const rawSpan = rawMax - rawMin;
    const step = rawSpan <= 150 ? 50 : rawSpan <= 450 ? 100 : 200;
    let minV = Math.max(100, Math.floor((rawMin - 10) / step) * step);
    let maxV = Math.ceil((rawMax + 10) / step) * step;
    if (maxV === minV) {
      minV = Math.max(100, minV - 50);
      maxV += 50;
    }

    plotGeom = {
      W,
      H,
      PAD_L,
      PAD_R,
      PAD_T,
      PAD_B,
      domStart,
      domEnd,
      insetX,
      minV,
      maxV,
    };

    if (currentVi < domStart || currentVi > domEnd) currentVi = defaultVi;

    // Soft area gradient definition for top difficulty curve
    const topChart = activeCharts[activeCharts.length - 1];
    const gradId = `trajGrad_${s.num}`;
    if (topChart) {
      const defs = document.createElementNS(svgNS, "defs");
      const lg = document.createElementNS(svgNS, "linearGradient");
      lg.setAttribute("id", gradId);
      lg.setAttribute("x1", "0");
      lg.setAttribute("y1", "0");
      lg.setAttribute("x2", "0");
      lg.setAttribute("y2", "1");
      const st1 = document.createElementNS(svgNS, "stop");
      st1.setAttribute("offset", "0%");
      st1.setAttribute("stop-color", SERIES_COLORS[topChart.d] || "#9e5cf0");
      st1.setAttribute("stop-opacity", "0.14");
      const st2 = document.createElementNS(svgNS, "stop");
      st2.setAttribute("offset", "100%");
      st2.setAttribute("stop-color", SERIES_COLORS[topChart.d] || "#9e5cf0");
      st2.setAttribute("stop-opacity", "0");
      lg.append(st1, st2);
      defs.append(lg);
      svg.append(defs);
    }

    // Horizontal Y gridticks
    const ticks = [];
    for (let tv = minV; tv <= maxV; tv += step) ticks.push(tv);
    if (ticks[ticks.length - 1] !== maxV) ticks.push(maxV);

    for (const tv of ticks) {
      const ty = yOf(tv);
      const gl = document.createElementNS(svgNS, "line");
      gl.setAttribute("x1", PAD_L);
      gl.setAttribute("x2", W - PAD_R);
      gl.setAttribute("y1", ty.toFixed(1));
      gl.setAttribute("y2", ty.toFixed(1));
      gl.setAttribute("stroke", "rgba(148,178,214,0.13)");
      gl.setAttribute("stroke-width", "1");
      svg.append(gl);

      const tl = document.createElementNS(svgNS, "text");
      tl.setAttribute("x", PAD_L - 6);
      tl.setAttribute("y", (ty + 3.5).toFixed(1));
      tl.setAttribute("text-anchor", "end");
      tl.setAttribute("fill", "#94a6be");
      tl.setAttribute("font-size", "10.5");
      tl.setAttribute("font-weight", "600");
      tl.textContent = formatConst(tv);
      svg.append(tl);
    }

    // X axis: versions with a change come first and carry its date, the largest change
    // winning where labels would collide. The others show on hover.
    const changes = new Map(); // vi -> the largest change there
    for (const c of activeCharts) {
      for (let i = domStart; i <= domEnd; i++) {
        const size = Math.abs(c.deltas[i]);
        if (size > (changes.get(i)?.size || 0)) {
          changes.set(i, { size, date: constDate(c, i) });
        }
      }
    }
    const xTicks = new Set([
      ...[...changes].sort((a, b) => b[1].size - a[1].size).map(([vi]) => vi),
      domStart,
      domEnd,
      ...[12, 18].filter((vi) => vi > domStart && vi < domEnd),
    ]);
    if (domSpan <= 6) {
      for (let i = domStart; i <= domEnd; i++) xTicks.add(i);
    }

    const placedTicks = [];
    for (const vi of xTicks) {
      const vx = xOf(vi);
      const change = changes.get(vi);
      const era = vi === 12 ? "255,217,59" : vi === 18 ? "58,212,255" : "";
      const guide = (era && vi > domStart && vi < domEnd) || change;
      if (guide) {
        const vl = document.createElementNS(svgNS, "line");
        vl.setAttribute("x1", vx.toFixed(1));
        vl.setAttribute("x2", vx.toFixed(1));
        vl.setAttribute("y1", PAD_T - 3);
        vl.setAttribute("y2", H - PAD_B);
        vl.setAttribute(
          "stroke",
          era ? `rgba(${era},0.45)` : "rgba(148,178,214,0.2)",
        );
        vl.setAttribute("stroke-width", "1");
        vl.setAttribute("stroke-dasharray", "3 3");
        svg.append(vl);
      }

      const [vName, startOn] = db.versions[vi];
      const shortName =
        compact && vName === "VERSE" ? "VRS" : SHORT_VER[vName] || vName;
      const lines = [
        vi === 12 && !compact ? "NEW改定" : shortName,
        change ? change.date : startOn.slice(0, 4),
      ];
      const half = change ? (compact ? 25 : 28) : 19;
      if (placedTicks.some((t) => Math.abs(t.vx - vx) < t.half + half)) continue;
      placedTicks.push({ vx, half });
      lines.forEach((text, row) => {
        const xt = document.createElementNS(svgNS, "text");
        xt.setAttribute("x", vx.toFixed(1));
        xt.setAttribute("y", H - (row ? 6 : 20));
        xt.setAttribute("text-anchor", "middle");
        xt.setAttribute(
          "fill",
          row
            ? change
              ? "#dce6f4"
              : "#7e91aa"
            : vi === 12
              ? "#ffd93b"
              : vi === 18
                ? "#66d4ff"
                : "#94a6be",
        );
        xt.setAttribute("font-size", compact ? "9.5" : "10");
        xt.setAttribute("font-weight", "600");
        if (row && change) xt.setAttribute("class", "traj-date");
        xt.textContent = text;
        svg.append(xt);
      });
    }

    // Vertical interactive crosshair
    cursorLine = document.createElementNS(svgNS, "line");
    cursorLine.setAttribute("y1", PAD_T - 3);
    cursorLine.setAttribute("y2", H - PAD_B);
    cursorLine.setAttribute("stroke", "rgba(255,217,59,0.46)");
    cursorLine.setAttribute("stroke-width", "1.2");
    svg.append(cursorLine);

    const rightLabels = [];
    const midLabels = [];
    const pointCandidates = [];
    const allKeyDots = [];
    const strokes = []; // Line pieces that labels should stay clear of

    // A constant holds until the day it changes, so the line steps instead of sloping.
    const stepPath = (seg) =>
      seg
        .map((p, k) =>
          k
            ? `H${p.px.toFixed(1)}${p.py === seg[k - 1].py ? "" : ` V${p.py.toFixed(1)}`}`
            : `M${p.px.toFixed(1)},${p.py.toFixed(1)}`,
        )
        .join(" ");

    activeCharts.forEach((c, seriesIdx) => {
      const color = SERIES_COLORS[c.d] || "#ffd93b";
      const segments = [];
      let curSeg = [];
      let lastPt = null;

      for (let i = domStart; i <= domEnd; i++) {
        const cell = c.timeline[i];
        if (cell?.[0] === "present" && cell[1] != null) {
          const pt = { i, px: xOf(i), py: yOf(cell[1]), val: cell[1] };
          curSeg.push(pt);
          lastPt = pt;
        } else if (curSeg.length) {
          segments.push(curSeg);
          curSeg = [];
        }
      }
      if (curSeg.length) segments.push(curSeg);
      for (const seg of segments) {
        for (let k = 1; k < seg.length; k++) {
          const [a, b] = [seg[k - 1], seg[k]];
          strokes.push({ x1: a.px, x2: b.px, y1: a.py, y2: a.py });
          if (a.py !== b.py) {
            strokes.push({
              x1: b.px,
              x2: b.px,
              y1: Math.min(a.py, b.py),
              y2: Math.max(a.py, b.py),
            });
          }
        }
      }

      // Subtle area wash under the top active series
      if (c === topChart) {
        for (const seg of segments) {
          if (seg.length < 2) continue;
          const baseY = H - PAD_B;
          const areaD =
            stepPath(seg) +
            ` L${seg[seg.length - 1].px.toFixed(1)},${baseY} L${seg[0].px.toFixed(1)},${baseY} Z`;
          const area = document.createElementNS(svgNS, "path");
          area.setAttribute("d", areaD);
          area.setAttribute("fill", `url(#${gradId})`);
          svg.append(area);
        }
      }

      const dPath = segments.map(stepPath).join(" ");

      if (dPath) {
        const path = document.createElementNS(svgNS, "path");
        path.setAttribute("d", dPath);
        path.setAttribute("class", "traj-line");
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", color);
        path.setAttribute("stroke-width", c.d === "ULT" ? "2.4" : "2.1");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        svg.append(path);
      }

      const seriesHasChanges = c.deltas.some((d) => d !== 0);

      for (let i = domStart; i <= domEnd; i++) {
        const cell = c.timeline[i];
        if (cell?.[0] !== "present" || cell[1] == null) continue;
        const delta = c.deltas[i];
        const isRestored = change(c, i) === "restored";
        const isDebut = i === c.first;
        const isKeyPt =
          i === domStart ||
          i === domEnd ||
          isDebut ||
          i === c.last ||
          delta !== 0 ||
          isRestored ||
          c.timeline[i - 1]?.[0] !== "present" ||
          c.timeline[i + 1]?.[0] !== "present";
        if (!isKeyPt) continue;
        const px = xOf(i);
        const py = yOf(cell[1]);
        allKeyDots.push({ px, py });

        const dot = document.createElementNS(svgNS, "circle");
        dot.setAttribute("cx", px.toFixed(1));
        dot.setAttribute("cy", py.toFixed(1));
        dot.setAttribute("r", delta !== 0 ? "3.5" : "3.1");
        dot.setAttribute("fill", c.d === "ULT" ? "#14080e" : color);
        dot.setAttribute("stroke", c.d === "ULT" ? color : "#0b111b");
        dot.setAttribute("stroke-width", "1.7");
        svg.append(dot);

        // Direct constant value label on debut, restoration, and every constant change!
        // Skip only if this exact point already owns a right-margin or mid-plot end-label
        const hasOwnEndLabel = lastPt && i === lastPt.i;
        if (
          !hasOwnEndLabel &&
          (delta !== 0 || isRestored || (isDebut && seriesHasChanges))
        ) {
          // Determine natural vertical preference: top series / promotions prefer above; lower series / dips prefer below
          const nextPresent = c.timeline
            .slice(i + 1, domEnd + 1)
            .find((cl) => cl?.[0] === "present" && cl[1] != null);
          const isDip =
            delta < 0 && (!nextPresent || nextPresent[1] >= cell[1]);
          const isLowerSeries =
            activeCharts.length > 1 && seriesIdx < activeCharts.length - 1;
          const preferBelow = isDip || (isLowerSeries && delta <= 0);
          pointCandidates.push({
            seriesIdx,
            vi: i,
            px,
            py,
            delta,
            color,
            preferBelow,
            priority: delta !== 0 ? 2 : 1,
            text: formatConst(cell[1]),
          });
        }
      }

      if (lastPt) {
        const seriesName = c.d;
        const item = {
          vi: lastPt.i,
          origY: lastPt.py,
          y: lastPt.py,
          x: lastPt.px,
          delta: c.deltas[lastPt.i] || 0,
          color,
          text: `${seriesName} ${formatConst(lastPt.val)}`,
        };
        if (lastPt.i >= domEnd - 1) rightLabels.push(item);
        else midLabels.push(item);
      }
    });

    activeDotsGroup = document.createElementNS(svgNS, "g");
    svg.append(activeDotsGroup);

    const minY = PAD_T + 5;
    const maxY = H - PAD_B - 4;
    const minGap = 12;

    function decollide(list) {
      list.sort((a, b) => a.y - b.y);
      for (let k = 1; k < list.length; k++) {
        if (list[k].y - list[k - 1].y < minGap) {
          list[k].y = list[k - 1].y + minGap;
        }
      }
      if (list.length && list[list.length - 1].y > maxY) {
        list[list.length - 1].y = maxY;
        for (let k = list.length - 2; k >= 0; k--) {
          if (list[k + 1].y - list[k].y < minGap) {
            list[k].y = Math.max(minY, list[k + 1].y - minGap);
          }
        }
      }
    }

    decollide(rightLabels);
    for (const lbl of rightLabels) {
      const labelX = W - PAD_R + 7;
      if (Math.abs(lbl.y - lbl.origY) > 3) {
        const leader = document.createElementNS(svgNS, "path");
        leader.setAttribute(
          "d",
          `M${(lbl.x + 3).toFixed(1)},${lbl.origY.toFixed(1)} L${(labelX - 2).toFixed(1)},${lbl.y.toFixed(1)}`,
        );
        leader.setAttribute("fill", "none");
        leader.setAttribute("stroke", lbl.color);
        leader.setAttribute("stroke-opacity", "0.55");
        leader.setAttribute("stroke-width", "1");
        svg.append(leader);
      }
      const et = document.createElementNS(svgNS, "text");
      et.setAttribute("x", labelX);
      et.setAttribute("y", (lbl.y + 3.5).toFixed(1));
      et.setAttribute("fill", "#dce6f4");
      et.setAttribute("font-size", compact ? "10" : "10.5");
      et.setAttribute("font-weight", "700");
      et.textContent = lbl.text;
      svg.append(et);
    }

    // Mid-plot discontinued series labels (e.g. charts removed before NEW):
    // Anchor left of termination when ending right before v12 NEW so they never cross the NEW line
    for (const lbl of midLabels) {
      lbl.y = Math.min(maxY - 2, Math.max(minY + 4, lbl.origY - 8));
    }
    decollide(midLabels);
    for (const lbl of midLabels) {
      const placeLeft =
        lbl.vi === 11 || lbl.vi === 17 || lbl.x > W - PAD_R - 64;
      const lx = placeLeft ? lbl.x - 6 : lbl.x + 6;
      const estW = lbl.text.length * 5.8 + 8;
      const bg = document.createElementNS(svgNS, "rect");
      bg.setAttribute("x", (placeLeft ? lx - estW + 3 : lx - 3).toFixed(1));
      bg.setAttribute("y", (lbl.y - 8.5).toFixed(1));
      bg.setAttribute("width", estW.toFixed(1));
      bg.setAttribute("height", "13");
      bg.setAttribute("rx", "3");
      bg.setAttribute("fill", "rgba(11, 17, 27, 0.88)");
      svg.append(bg);

      const et = document.createElementNS(svgNS, "text");
      et.setAttribute("x", lx.toFixed(1));
      et.setAttribute("y", (lbl.y + 1.5).toFixed(1));
      et.setAttribute("text-anchor", placeLeft ? "end" : "start");
      et.setAttribute("fill", "#c4d1e2");
      et.setAttribute("font-size", "10");
      et.setAttribute("font-weight", "600");
      et.textContent = lbl.text;
      svg.append(et);
    }

    // 2D Collision-Free Direct Constant Labels on Debut & Change Points
    const placedBoxes = [];
    for (const lbl of rightLabels) {
      placedBoxes.push({
        x1: W - PAD_R + 4,
        y1: lbl.y - 7,
        x2: W - 2,
        y2: lbl.y + 6,
      });
    }
    for (const lbl of midLabels) {
      const placeLeft =
        lbl.vi === 11 || lbl.vi === 17 || lbl.x > W - PAD_R - 64;
      const lx = placeLeft ? lbl.x - 6 : lbl.x + 6;
      const estW = lbl.text.length * 5.8 + 8;
      placedBoxes.push({
        x1: placeLeft ? lx - estW : lx - 3,
        y1: lbl.y - 9,
        x2: placeLeft ? lx + 3 : lx + estW,
        y2: lbl.y + 5,
      });
    }

    const ptFontSize = compact ? 9.5 : 10;
    const lastSideBySeries = new Map();

    // Alternate natural side on tightly spaced consecutive changes within the same series
    pointCandidates.sort((a, b) => a.seriesIdx - b.seriesIdx || a.vi - b.vi);
    for (const pt of pointCandidates) {
      const prev = lastSideBySeries.get(pt.seriesIdx);
      if (prev && Math.abs(pt.px - prev.px) < (compact ? 26 : 30)) {
        pt.preferBelow = !prev.below;
      }
      lastSideBySeries.set(pt.seriesIdx, { px: pt.px, below: pt.preferBelow });
    }

    // Place actual constant changes first (priority 2), then initial debut labels (priority 1)
    pointCandidates.sort((a, b) => b.priority - a.priority || a.vi - b.vi);

    const ptLabelsGroup = document.createElementNS(svgNS, "g");
    svg.insertBefore(ptLabelsGroup, activeDotsGroup);

    for (const pt of pointCandidates) {
      const textW = pt.text.length * (compact ? 5.2 : 5.6) + 3;
      const textH = 10.5;
      // Gather Y positions of other active series at this version to avoid crossing over an adjacent curve
      const otherYs = [];
      activeCharts.forEach((oc, osi) => {
        if (osi === pt.seriesIdx) return;
        const ocell = oc.timeline[pt.vi];
        if (ocell?.[0] === "present" && ocell[1] != null) {
          otherYs.push(yOf(ocell[1]));
        }
      });

      const upOffsets = [
        [0, -8],
        [-9, -10],
        [9, -10],
        [15, 13],
        [0, 14],
        [-11, 15],
        [11, 15],
        [0, -19],
        [0, 24],
        [10, 23],
      ];
      const downOffsets = [
        [0, 14],
        [-11, 15],
        [11, 15],
        [0, 24],
        [10, 23],
        [-10, 23],
        [15, -7],
        [0, -8],
        [-9, -10],
        [9, -10],
        [0, -19],
      ];
      const candidates = pt.preferBelow ? downOffsets : upOffsets;

      let best = null;
      let bestScore = Infinity;

      for (let oi = 0; oi < candidates.length; oi++) {
        const [dx, dy] = candidates[oi];
        let cx = pt.px + dx;
        cx = Math.min(
          W - PAD_R - textW / 2 + 2,
          Math.max(PAD_L + textW / 2 - 4, cx),
        );
        const baselineY = pt.py + dy;
        const box = {
          x1: cx - textW / 2,
          y1: baselineY - textH + 1.5,
          x2: cx + textW / 2,
          y2: baselineY + 2,
        };

        if (box.y1 < 2 || box.y2 > H - PAD_B + 1) continue;

        let penalty = oi * 4;
        // Never cross above a higher series or below a lower series at the same X
        for (const oy of otherYs) {
          if (oy < pt.py - 1 && box.y1 < oy + 3) penalty += 1500;
          if (oy > pt.py + 1 && box.y2 > oy - 3) penalty += 1500;
        }
        let collidesLabel = false;
        for (const b of placedBoxes) {
          if (
            box.x1 < b.x2 + 1.5 &&
            box.x2 > b.x1 - 1.5 &&
            box.y1 < b.y2 + 1 &&
            box.y2 > b.y1 - 1
          ) {
            collidesLabel = true;
            penalty += 1000;
          }
        }
        for (const d of allKeyDots) {
          if (
            d.px > box.x1 - 2.5 &&
            d.px < box.x2 + 2.5 &&
            d.py > box.y1 - 2.5 &&
            d.py < box.y2 + 2.5
          ) {
            penalty += 240;
          }
        }
        for (const l of strokes) {
          if (
            l.x1 < box.x2 &&
            l.x2 > box.x1 &&
            l.y1 < box.y2 - 1 &&
            l.y2 > box.y1 + 1
          ) {
            penalty += 120;
          }
        }

        if (penalty < bestScore) {
          bestScore = penalty;
          best = { cx, baselineY, dy, box, collidesLabel };
          if (penalty < 12) break;
        }
      }

      // On extreme mobile crowding, only skip if every slot still hard-collides with another placed number
      if (!best || (compact && best.collidesLabel)) continue;

      placedBoxes.push(best.box);

      if (Math.abs(best.dy) >= 17) {
        const tick = document.createElementNS(svgNS, "line");
        tick.setAttribute("x1", pt.px.toFixed(1));
        tick.setAttribute("y1", (pt.py + (best.dy > 0 ? 4 : -4)).toFixed(1));
        tick.setAttribute("x2", best.cx.toFixed(1));
        tick.setAttribute(
          "y2",
          (best.dy > 0 ? best.box.y1 + 1 : best.box.y2 - 1).toFixed(1),
        );
        tick.setAttribute("stroke", pt.color);
        tick.setAttribute("stroke-opacity", "0.5");
        tick.setAttribute("stroke-width", "0.9");
        ptLabelsGroup.append(tick);
      }

      const txt = document.createElementNS(svgNS, "text");
      txt.setAttribute("class", "traj-pt-label");
      txt.setAttribute("x", best.cx.toFixed(1));
      txt.setAttribute("y", best.baselineY.toFixed(1));
      txt.setAttribute("text-anchor", "middle");
      txt.setAttribute("font-size", String(ptFontSize));
      txt.setAttribute("font-weight", pt.delta !== 0 ? "700" : "600");
      txt.setAttribute(
        "fill",
        pt.delta > 0
          ? "#ffb38a"
          : pt.delta < 0
            ? "#7ddbff"
            : "#cbd7e8",
      );
      txt.textContent = pt.text;
      ptLabelsGroup.append(txt);
    }

    renderChains();
    updateReadout(currentVi, false);
  }

  function handlePointer(e) {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const relX = ((e.clientX - rect.left) / rect.width) * plotGeom.W;
    const innerW = Math.max(
      1,
      plotGeom.W - plotGeom.PAD_L - plotGeom.PAD_R - plotGeom.insetX * 2,
    );
    const normX = Math.min(
      1,
      Math.max(0, (relX - plotGeom.PAD_L - plotGeom.insetX) / innerW),
    );
    const vi = Math.round(
      plotGeom.domStart + normX * (plotGeom.domEnd - plotGeom.domStart),
    );
    updateReadout(vi, true);
  }

  svg.addEventListener("pointermove", handlePointer);
  svg.addEventListener("pointerdown", handlePointer);
  svg.addEventListener("pointerleave", () => {
    highlightSnapshotRow(-1);
    if (document.activeElement !== svg && currentVi !== defaultVi) {
      updateReadout(defaultVi, false);
    }
  });
  svg.addEventListener("blur", () => highlightSnapshotRow(-1));
  svg.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      updateReadout(currentVi - 1, true);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      updateReadout(currentVi + 1, true);
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      updateReadout(plotGeom.domStart, true);
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      updateReadout(plotGeom.domEnd, true);
    }
  });

  renderPlot();
  if (trajResizeObserver) trajResizeObserver.disconnect();
  let lastCardW = card.clientWidth;
  trajResizeObserver = new ResizeObserver(() => {
    if (card.clientWidth && Math.abs(card.clientWidth - lastCardW) > 6) {
      lastCardW = card.clientWidth;
      renderPlot();
    }
  });
  trajResizeObserver.observe(card);
}

function buildDossierKpis(s, activeVersCount) {
  if (s.tutorial) {
    return `<div class="dossier-kpis"><span class="kpi-chip">类型 <strong>新手教程</strong></span><span class="kpi-chip">初出 <strong>${escape(s.debutDate || "2015-07-16")}</strong></span><span class="kpi-chip">常驻定数 <strong>无记录</strong></span></div>`;
  }
  const chips = [];
  const trueDebutVi = s.debutVer !== -1 ? s.debutVer : s.firstVer;
  if (trueDebutVi !== -1) {
    const [origVer] = db.versions[trueDebutVi];
    if (s.from?.[2] === "we_reissue") {
      chips.push(
        `<span class="kpi-chip">再录配信 <strong>${escape(origVer)} · ${escape(s.debutDate)}</strong></span>`,
      );
    } else {
      chips.push(
        `<span class="kpi-chip">初出 <strong>${escape(origVer)} · ${escape(s.debutDate)}</strong></span>`,
      );
    }
  } else if (s.debutDate) {
    chips.push(
      `<span class="kpi-chip">曲目初出 <strong>${escape(s.debutDate)}</strong></span>`,
    );
  }

  if (
    !s.isAprilFools &&
    s.from?.[2] !== "we_reissue"
  ) {
    const rsDates = [
      ...new Set(
        s.charts.flatMap((c) =>
          (c.events || []).filter((ev) => ev[0] === "rs").map((ev) => ev[1]),
        ),
      ),
    ];
    if (rsDates.length) {
      chips.push(
        `<span class="kpi-chip">复活 <strong>${escape(rsDates[rsDates.length - 1])}</strong></span>`,
      );
    }
  }

  if (s.removedDate) {
    chips.push(
      `<span class="kpi-chip">删除 <strong>${escape(s.removedDate)}${s.removedInferred ? "（推断）" : ""}</strong></span>`,
    );
  }

  chips.push(
    `<span class="kpi-chip">收录版本 <strong>${activeVersCount} / ${db.versions.length}</strong></span>`,
  );

  if (s.isWeOnly) {
    const wec = s.charts[0];
    const cell = wec?.last !== -1 ? wec.timeline[wec.last] : null;
    if (cell) {
      chips.push(
        `<span class="kpi-chip kpi-gold">属性星级 <strong>${escape(value(cell, true))}</strong></span>`,
      );
    }
  } else {
    let peakVal = -1,
      peakDiff = "",
      changeEvents = 0;
    for (const c of s.charts) {
      if (c.d === "WE") continue;
      if (c.maxVal != null && c.maxVal >= peakVal) {
        peakVal = c.maxVal;
        peakDiff = c.d;
      }
      for (const d of c.deltas) {
        if (d !== 0) changeEvents++;
      }
    }
    if (peakVal > 0) {
      chips.push(
        `<span class="kpi-chip kpi-gold">最高定数 <strong>${formatConst(peakVal)}</strong> (${escape(peakDiff)})</span>`,
      );
    }
    chips.push(
      `<span class="kpi-chip">历代调级 <strong>${changeEvents}</strong> 次</span>`,
    );
  }
  return `<div class="dossier-kpis">${chips.join("")}</div>`;
}

function openSong(s, button, { fromMatrixKey = false } = {}) {
  if (!s) return;
  openedSongId = s.id;
  openedFromMatrixKey = fromMatrixKey;
  openedEntry = button;
  const seq = ++transitionSeq;
  const btnCover = button?.querySelector(".cover");
  if (btnCover) btnCover.style.viewTransitionName = "jacket";

  transition(() => {
    if (btnCover) btnCover.style.viewTransitionName = "";
    if (seq !== transitionSeq) return;

    const genre = s.genres[0] || "";
    modal.setAttribute("data-genre", genre);

    const statusPill = s.tutorial
      ? '<span class="meta-pill pill-cn">教程曲目</span>'
      : s.isAprilFools
        ? `<span class="meta-pill status-af">愚人节限定 · ${s.hasCourse ? "曾入课程 / 段位" : "历年4月限时"}</span>`
        : s.isActive
          ? `<span class="meta-pill status-active">${escape(db.versions.at(-1)[0])} 现役</span>`
          : `<span class="meta-pill status-archived">已删除${s.removedDate ? ` · ${escape(s.removedDate)}${s.removedInferred ? "（推断）" : ""}` : ""}</span>`;

    $("modalCrumb").innerHTML =
      `<span class="genre-pill" lang="ja">${escape(s.genres.join(" / "))}</span>` +
      `<span class="meta-pill">#${s.num}</span>` +
      statusPill;

    const wikiUrl = buildWikiUrl(s);
    const sdvxUrl = buildSdvxUrl(s);
    const linksInner =
      `<a class="modal-link" href="${escape(wikiUrl)}" target="_blank" rel="noopener noreferrer">${WIKI_ICON}<span>CHUNITHM Wiki ↗</span></a>` +
      (sdvxUrl
        ? `<a class="modal-link" href="${escape(sdvxUrl)}" target="_blank" rel="noopener noreferrer">${SCORE_ICON}<span>SDVX.IN 谱面 ↗</span></a>`
        : `<span class="modal-link">${SCORE_ICON}<span>暂无 SDVX.IN</span></span>`);
    $("modalTopLinks").innerHTML = linksInner;

    const alnumFold = (str) =>
      norm(str)
        .replace(/0/g, "o")
        .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff]/g, "");
    const foldedTitle = alnumFold(s.title);
    const foldedArtist = alnumFold(s.artist);
    const titleIsAscii = /^[\x20-\x7e]+$/.test(s.title);
    const distinctAliases = s.aliases.filter((a) => {
      const fa = alnumFold(a);
      if (!fa || fa === foldedTitle || fa === foldedArtist) return false;
      if (titleIsAscii && /^[A-Z0-9 ]+$/.test(a)) return false;
      return true;
    });
    const aliasHtml = distinctAliases.length
      ? `<div class="profile-alias">索引读音 / 别名：<span lang="ja">${escape(distinctAliases.join(" · "))}</span></div>`
      : "";

    const creditsHtml = (s.credits || [])
      .map(
        ([name, until]) =>
          `<div class="profile-alias">曾用署名：<span lang="ja">${escape(name)}</span>（${escape(until)} 起改为现署名）</div>`,
      )
      .join("");
    const oldNumHtml = s.nums
      ? `<div class="profile-alias">曾用曲目编号：${s.nums.map((n) => `#${n}`).join("、")}</div>`
      : "";

    const longArtist = (s.artist || "").length > 105;
    const artistHtml = s.artist
      ? `<div class="profile-artist${longArtist ? " clamped" : ""}" id="modalArtist" lang="ja" title="${escape(s.artist)}">${escape(s.artist)}</div>${longArtist ? '<button type="button" class="artist-more" id="toggleArtist">展开全部出演者</button>' : ""}`
      : '<div class="profile-artist">曲师未知</div>';

    let activeVersCount = 0;
    let inactiveVersCount = 0;
    for (let i = 0; i < db.versions.length; i++) {
      const active = songHasRowInVer(s, i);
      if (active) activeVersCount++;
      else inactiveVersCount++;
    }
    const autoCollapse =
      !s.tutorial && activeVersCount > 0 && inactiveVersCount > 0;

    const kpisHtml = buildDossierKpis(s, activeVersCount);

    const chartsHtml = s.charts.length
      ? `<div class="chart-grid" data-count="${s.charts.length}">${s.charts.map((c) => buildChartSummaryCard(s, c, s.tutorial)).join("")}</div>`
      : '<div class="chart-grid" data-count="0"><div class="detailmeta">无常驻谱面记录</div></div>';

    const snapToggleHtml =
      !s.tutorial && activeVersCount > 0 && inactiveVersCount > 0
        ? `<label class="snap-toggle"><input type="checkbox" id="hideInactiveRows"${autoCollapse ? " checked" : ""}>仅看已收录版本</label>`
        : "";
    const snapCountBadge = !s.tutorial
      ? `<span class="snap-count">${activeVersCount} / ${db.versions.length} 代</span>`
      : "";

    $("detail").innerHTML =
      `<section class="profile" data-genre="${escape(genre)}">${cover(s)}<div class="profile-body"><h2 id="modalTitle" lang="ja">${escape(s.title)}</h2>${artistHtml}${creditsHtml}${oldNumHtml}${aliasHtml}${kpisHtml}</div></section>` +
      `<div class="modal-links-mobile">${linksInner}</div>` +
      `<div class="dossier-head"><h3>谱面与谱师</h3><span class="dossier-sub">点击谱师名可筛选同谱师全部谱面</span></div>${chartsHtml}` +
      `<div id="trajHost"></div>` +
      `<div class="dossier-head"><h3>历代快照 ${snapCountBadge}</h3>${snapToggleHtml}</div>${snapshotTable(s, autoCollapse)}`;

    if (!modal.open) modal.showModal();
    mountTrajectoryChart($("trajHost"), s);
    $("trajHost").replaceWith(...$("trajHost").childNodes);

    const toggleArtist = $("toggleArtist");
    if (toggleArtist) {
      toggleArtist.onclick = () => {
        const art = $("modalArtist");
        const expanded = !art.classList.toggle("clamped");
        toggleArtist.textContent = expanded ? "收起出演者" : "展开全部出演者";
      };
    }

    const hideInactive = $("hideInactiveRows");
    if (hideInactive) {
      hideInactive.onchange = () => {
        for (const tr of $("detail").querySelectorAll(".mini tr.row-inactive")) {
          tr.classList.toggle("row-collapsed", hideInactive.checked);
        }
      };
    }

    modal.setAttribute("aria-labelledby", "modalTitle");
    const modalCover = $("detail").querySelector(".cover");
    if (modalCover) modalCover.style.viewTransitionName = "jacket";
    $("modalScroll").scrollTop = 0;
  });
}

async function loadCatalog() {
  const preload = $("catalog");
  if (preload?.href) return pack(preload.href);
  // Unbuilt site/ keeps the catalog and score links separate.
  const m = await (
    await fetch("data/manifest.json", { cache: "no-cache" })
  ).json();
  const [catalog, sdvxLinks] = await Promise.all([
    pack("data/" + m.index),
    fetch("data/sdvx-links.json", { cache: "no-cache" })
      .then((response) => (response.ok ? response.json() : {}))
      .catch(() => ({})),
  ]);
  for (const song of catalog.songs) song.sdvx = sdvxLinks[song.id];
  return catalog;
}

async function init() {
  db = await loadCatalog();
  db.songMap = new Map();

  const latestIdx = db.versions.length - 1;
  const [latest, , lastDay] = db.versions[latestIdx];
  $("coverage").textContent = `日服 · ${latest}`;
  $("coverage").title = `收录至 ${lastDay}`;

  const normalTitleCounts = new Map();
  const weTitleCounts = new Map();
  for (const s of db.songs) {
    s.isWeOnly = s.charts.length === 1 && s.charts[0].d === "WE";
    const bucket = s.isWeOnly ? weTitleCounts : normalTitleCounts;
    bucket.set(s.title, (bucket.get(s.title) || 0) + 1);
  }

  for (const s of db.songs) {
    db.songMap.set(s.id, s);
    s.tutorial = tutorialIds.has(s.id);
    s.debutDate = s.r || "";
    s.debutVer = verIndexOfDate(s.debutDate);
    s.removedDate = s.x || "";
    s.removedInferred = s.xe === "i";
    s.isAprilFools = Boolean(s.af);
    s.hasCourse = s.charts.some((c) => c.e?.some((ev) => ev[0] === "cm"));

    let songFirst = Infinity,
      songLast = -1;

    for (const c of s.charts) {
      let ptr = 0,
        code = 0;
      const count = db.versions.length;
      c.timeline = new Array(count);
      c.prevPresent = new Array(count);
      c.deltas = new Array(count).fill(0);
      c.first = c.last = -1;
      let lastSeen = null;
      let minVal = Infinity,
        maxVal = -Infinity;
      const weTags = [];

      // Decode the sparse timeline and derive chart statistics in one pass.
      for (let i = 0; i < count; i++) {
        if (c.cells[ptr] === i) {
          code = c.cells[ptr + 1];
          ptr += 2;
        }
        const cell = db.cells[code];
        c.timeline[i] = cell;
        c.prevPresent[i] = lastSeen;
        if (cell?.[0] === "present") {
          if (c.first === -1) c.first = i;
          c.last = i;
          if (c.d === "WE") {
            const wt = `${cell[2] ?? ""}★${cell[1] ?? ""}`;
            if (wt && weTags[weTags.length - 1] !== wt) weTags.push(wt);
          } else if (cell[1] != null) {
            if (lastSeen?.[1] != null) c.deltas[i] = cell[1] - lastSeen[1];
            if (cell[1] < minVal) minVal = cell[1];
            if (cell[1] > maxVal) maxVal = cell[1];
          }
          lastSeen = [i, cell[1]];
        }
      }

      c.debutDate = c.r || s.debutDate;
      c.debutVer = c.r ? verIndexOfDate(c.r) : s.debutVer;
      c.removedDate = c.x || s.removedDate;
      c.removedVer = verIndexOfDate(c.removedDate);
      c.removedInferred = !c.x && s.removedInferred;

      c.events = c.e || [];
      c.weVariants = weTags;
      c.minVal = minVal === Infinity ? null : minVal;
      c.maxVal = maxVal === -Infinity ? null : maxVal;
      c.isAprilFools = s.isAprilFools;

      if (c.first !== -1 && c.first < songFirst) songFirst = c.first;
      if (c.last > songLast) songLast = c.last;
    }

    s.firstVer = songFirst === Infinity ? -1 : songFirst;
    s.lastVer = songLast;
    s.isActive =
      !s.tutorial &&
      s.charts.some((c) => c.timeline[latestIdx]?.[0] === "present");

    s.isLatestNew =
      !s.tutorial &&
      s.firstVer === latestIdx &&
      s.charts.some((c) => c.marks?.[latestIdx]?.includes("released"));

    s.disambig = "";
    s.disambigHasSpan = false;
    const shortSpan =
      s.firstVer === -1
        ? "未实装"
        : s.firstVer === s.lastVer
          ? SHORT_VER[db.versions[s.firstVer][0]] || db.versions[s.firstVer][0]
          : `${SHORT_VER[db.versions[s.firstVer][0]] || db.versions[s.firstVer][0]}–${SHORT_VER[db.versions[s.lastVer][0]] || db.versions[s.lastVer][0]}`;
    if (!s.tutorial && s.isWeOnly) {
      const weChart = s.charts[0];
      const weCell = weChart.last !== -1 ? weChart.timeline[weChart.last] : null;
      const weTag = weCell ? `${weCell[2] ?? ""}★${weCell[1] ?? ""}` : "";
      if (weTitleCounts.get(s.title) > 1) {
        s.disambig = [weTag, shortSpan].filter(Boolean).join(" · ");
        s.disambigHasSpan = true;
      } else {
        s.disambig = weTag;
      }
    } else if (!s.tutorial && normalTitleCounts.get(s.title) > 1) {
      s.disambig = shortSpan;
    }
  }

  dateView.init(db);

  options(
    "ver",
    [["", "全部版本"], ...db.versions.map(([v], i) => [i, v])],
  );

  const CANONICAL_GENRES = [
    "POPS & ANIME",
    "niconico",
    "東方Project",
    "VARIETY",
    "イロドリミドリ",
    "ゲキマイ",
    "ORIGINAL",
  ];
  const allGenres = [...new Set(db.songs.flatMap((s) => s.genres))].sort(
    (a, b) => {
      const ia = CANONICAL_GENRES.indexOf(a);
      const ib = CANONICAL_GENRES.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b, "ja");
    },
  );
  options("genre", [["", "全部分类"], ...allGenres.map((t) => [t, t])]);

  $("diff").innerHTML = Object.entries({ "": "全部难度", ...names })
    .map(
      ([d, n]) =>
        `<button type="button" class="${d}" data-d="${d}" aria-label="${n}" aria-pressed="${d === ""}">${d ? '<i class="dot" aria-hidden="true"></i>' : ""}<span>${n}</span></button>`,
    )
    .join("");

  restoreUrlState();
  update({ resetX: true });
}

/* Filter, Search & Era Controls */
$("diff").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  difficulty = b.dataset.d;
  for (const x of $("diff").children)
    x.setAttribute("aria-pressed", String(x === b));
  update();
};

// Keep the result count and reset action available without a third toolbar row.
const shortScreen = matchMedia("(orientation: landscape) and (max-height: 500px) and (max-width: 1040px)");
function placeResults() {
  const meta = $("count").parentElement;
  if (shortScreen.matches) $("eraJumps").before(meta);
  else document.querySelector(".resultline").prepend(meta);
}
shortScreen.addEventListener("change", placeResults);
placeResults();

$("filters").onclick = () => {
  const show = $("extra").hidden;
  $("extra").hidden = !show;
  $("tools").scrollTop = 0;
  $("filters").setAttribute("aria-expanded", String(show));
  syncFilterChrome();
};

function resetAllFilters() {
  for (const id of [
    "min",
    "max",
    "genre",
    "ver",
    "availability",
    "displayLevel",
    "deltaKind",
    "q",
  ]) {
    $(id).value = "";
  }
  $("sort").value = "id";
  $("hideEmptyVersions").checked = false;
  dateView.kind = "";
  difficulty = "";
  for (const x of $("diff").children) {
    x.setAttribute("aria-pressed", String(x.dataset.d === ""));
  }
  $("diff").scrollLeft = 0;
  update({ resetX: true });
}

$("reset").onclick = resetAllFilters;
$("quickReset").onclick = resetAllFilters;

$("clearSearch").onclick = () => {
  $("q").value = "";
  $("q").focus();
  update();
};

$("q").addEventListener("compositionstart", () => {
  composing = true;
});
$("q").addEventListener("compositionend", () => {
  composing = false;
  update();
});

$("tools").oninput = (e) => {
  if (e.target === $("q") && composing) return;
  update({ resetX: e.target === $("ver") });
};

$("viewSwitch").onclick = (e) => {
  const btn = e.target.closest("button");
  if (btn) switchView(btn.dataset.view);
};

$("kind").onchange = () => {
  dateView.kind = $("kind").value;
  update();
};

$("eraJumps").onclick = (e) => {
  const btn = e.target.closest("button[data-era]");
  if (!btn) return;
  jumpToEra(Number(btn.dataset.era));
};

/* ==========================================================================
   Vertical Draggable Fisheye Quick-Index Rail (#vIndex) & Song Preview (#vPreview)
   ========================================================================== */

let vScrubbing = false;
let vLastPreviewGi = -1;

function groupQuickBadge(g) {
  if (g.tutorial) return "教程";
  // Pick highest present constant among filtered charts (or WE tag)
  let bestDiff = "";
  let bestVal = -1;
  let weLabel = "";
  for (const c of g.cs.length ? g.cs : g.s.charts) {
    if (c.d === "WE") {
      const cell = c.last !== -1 ? c.timeline[c.last] : null;
      if (cell) weLabel = `WE ${value(cell, true)}`;
    } else if (c.last !== -1 && c.timeline[c.last]?.[1] != null) {
      const v = c.timeline[c.last][1];
      if (v >= bestVal) {
        bestVal = v;
        bestDiff = c.d;
      }
    }
  }
  if (bestVal > 0) return `${bestDiff} ${formatConst(bestVal)}`;
  if (weLabel) return weLabel;
  return `#${g.s.num}`;
}

function nodeLabelForGroup(g, sort) {
  if (!g) return "";
  if (sort === "level") {
    return g.level > 0 ? formatConst(g.level) : g.s.isWeOnly ? "WE" : "—";
  }
  if (sort === "levelAsc") {
    return g.levelAsc < Infinity
      ? formatConst(g.levelAsc)
      : g.s.isWeOnly
        ? "WE"
        : "—";
  }
  if (sort === "debutDesc" || sort === "debutAsc") {
    if (g.s.debutDate) return `'${g.s.debutDate.slice(2, 7).replace("-", ".")}`;
    if (g.s.firstVer === -1) return "—";
    const vn = db.versions[g.s.firstVer][0];
    return SHORT_VER[vn] || vn.slice(0, 4);
  }
  if (sort === "delta") {
    return g.maxDelta > 0 ? `Δ${(g.maxDelta / 100).toFixed(1)}` : "0.0";
  }
  if (sort === "title") {
    const ch = [...g.s.title.trim()][0] || "#";
    return ch.toUpperCase();
  }
  return `#${g.s.num}`;
}

function buildVerticalIndex() {
  const rail = $("vIndex");
  const nodesHost = $("vNodes");
  if (!db || groups.length <= 6) {
    rail.hidden = true;
    $("vPreview").hidden = true;
    return;
  }
  rail.hidden = false;
  rail.setAttribute("aria-valuemax", String(groups.length));

  const stageH = $("matrixStage").clientHeight || table.clientHeight || 620;
  const nodeCount = Math.min(
    groups.length,
    Math.max(10, Math.min(26, Math.floor((stageH - 18) / 23))),
  );
  const sort = $("sort").value;

  const frag = document.createDocumentFragment();
  for (let k = 0; k < nodeCount; k++) {
    const gi = Math.min(
      groups.length - 1,
      Math.round((k / Math.max(1, nodeCount - 1)) * (groups.length - 1)),
    );
    const node = document.createElement("div");
    node.className = "v-node";
    node.dataset.gi = String(gi);
    const lbl = document.createElement("span");
    lbl.textContent = nodeLabelForGroup(groups[gi], sort);
    const tick = document.createElement("i");
    node.append(lbl, tick);
    frag.append(node);
  }
  nodesHost.replaceChildren(frag);
  vLastPreviewGi = -1;
}

function currentTopGroupIndex() {
  if (!groups.length) return 0;
  const topY = table.scrollTop / zoom;
  let l = 0,
    r = groups.length - 1;
  while (l < r) {
    const m = (l + r) >> 1;
    if (groups[m].end <= topY + 4) l = m + 1;
    else r = m;
  }
  return l;
}

function updateVerticalThumb() {
  lastTop = table.scrollTop;
  const rail = $("vIndex");
  if (!db || rail.hidden || !groups.length) return;
  const maxTop = Math.max(0, table.scrollHeight - table.clientHeight);
  if (maxTop <= 4) {
    rail.hidden = true;
    $("vPreview").hidden = true;
    return;
  }
  const railH = rail.clientHeight - 12;
  const thumb = $("vThumb");
  const ratio = Math.min(
    1,
    Math.max(0.04, table.clientHeight / Math.max(1, table.scrollHeight)),
  );
  const thumbH = Math.max(14, Math.round(railH * ratio));
  const progress = Math.min(1, Math.max(0, table.scrollTop / maxTop));
  const offset = Math.round(progress * Math.max(0, railH - thumbH));
  const gi = currentTopGroupIndex();
  thumb.style.height = `${thumbH}px`;
  thumb.style.transform = `translateY(${offset}px)`;
  const value = String(gi + 1);
  if (rail.getAttribute("aria-valuenow") !== value) {
    rail.setAttribute("aria-valuenow", value);
  }
}

function applyFisheye(normRatio) {
  const nodes = $("vNodes").children;
  const N = nodes.length;
  if (!N) return;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const RADIUS = 4.2;
  for (let k = 0; k < N; k++) {
    const el = nodes[k];
    const nodePos = N > 1 ? k / (N - 1) : 0.5;
    const dist = Math.abs(nodePos - normRatio) * Math.max(1, N - 1);
    const inf =
      dist < RADIUS
        ? Math.pow(Math.cos((dist / RADIUS) * (Math.PI / 2)), 1.6)
        : 0;
    el.classList.toggle("v-peak", dist <= 0.62);
    el.classList.toggle("v-near", dist > 0.62 && inf > 0.28);
    if (!reduced && inf > 0.01) {
      const sc = 1 + inf * 0.48;
      const tx = -inf * 8;
      el.style.transform = `translate3d(${tx.toFixed(1)}px, 0, 0) scale(${sc.toFixed(3)})`;
    } else {
      el.style.transform = "";
    }
  }
}

function resetFisheye() {
  $("vIndex").classList.remove("v-active", "v-scrubbing");
  for (const el of $("vNodes").children) {
    el.classList.remove("v-peak", "v-near");
    el.style.transform = "";
  }
  $("vPreview").hidden = true;
  vLastPreviewGi = -1;
}

function renderVerticalPreview(targetGi, clientY) {
  if (!groups.length) return;
  const host = $("vPreview");
  const stageRect = $("matrixStage").getBoundingClientRect();

  if (targetGi !== vLastPreviewGi) {
    vLastPreviewGi = targetGi;
    host.replaceChildren();

    for (const offset of [-2, -1, 0, 1, 2]) {
      const idx = targetGi + offset;
      if (idx < 0 || idx >= groups.length) continue;
      const g = groups[idx];

      if (offset === 0) {
        const focus = document.createElement("div");
        focus.className = "vp-item vp-focus";
        if (g.s.genres[0]) focus.dataset.genre = g.s.genres[0];

        if (g.s.cover) {
          const img = document.createElement("img");
          img.className = "cover";
          img.src = `data/jackets/${g.s.cover}.webp`;
          img.alt = "";
          img.decoding = "async";
          focus.append(img);
        }

        const body = document.createElement("div");
        body.className = "vp-body";
        const title = document.createElement("div");
        title.className = "vp-title";
        title.lang = "ja";
        title.textContent = g.s.title;

        const artist = document.createElement("div");
        artist.className = "vp-artist";
        artist.lang = "ja";
        artist.textContent = g.s.artist || "曲师未知";

        const meta = document.createElement("div");
        meta.className = "vp-meta";
        const badge = document.createElement("span");
        badge.className = "vp-badge";
        const debutVi =
          g.s.debutVer !== -1 ? g.s.debutVer : g.s.firstVer;
        const verShort =
          debutVi !== -1
            ? SHORT_VER[db.versions[debutVi][0]] ||
              db.versions[debutVi][0]
            : "未实装";
        badge.textContent = g.s.debutDate
          ? `${groupQuickBadge(g)} · ${verShort} ${g.s.debutDate}`
          : `${groupQuickBadge(g)} · ${verShort}`;

        const pos = document.createElement("span");
        pos.className = "vp-pos";
        pos.textContent = `${format(targetGi + 1)} / ${format(groups.length)}`;

        meta.append(badge, pos);
        body.append(title, artist, meta);
        focus.append(body);
        host.append(focus);
      } else {
        const nb = document.createElement("div");
        nb.className = `vp-item vp-neighbor ${Math.abs(offset) === 1 ? "vp-d1" : "vp-d2"}`;
        if (g.s.cover) {
          const nimg = document.createElement("img");
          nimg.className = "vp-n-cover";
          nimg.src = `data/jackets/${g.s.cover}.webp`;
          nimg.alt = "";
          nimg.decoding = "async";
          nb.append(nimg);
        }
        const nt = document.createElement("span");
        nt.className = "vp-n-title";
        nt.lang = "ja";
        nt.textContent = g.s.title;
        const ntag = document.createElement("span");
        ntag.className = "vp-n-tag";
        ntag.textContent = groupQuickBadge(g);
        nb.append(nt, ntag);
        host.append(nb);
      }
    }
  }

  host.hidden = false;
  const h = host.offsetHeight || 160;
  const rawY = clientY - stageRect.top - h / 2;
  const clampedY = Math.max(4, Math.min(stageRect.height - h - 4, rawY));
  host.style.transform = `translate3d(0, ${clampedY.toFixed(1)}px, 0)`;
}

function vIndexRatioFromClientY(clientY) {
  const rect = $("vNodes").getBoundingClientRect();
  if (!rect.height) return 0;
  return Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
}

function scrubVerticalToRatio(ratio, clientY) {
  if (!groups.length) return;
  const targetGi = Math.min(
    groups.length - 1,
    Math.max(0, Math.round(ratio * (groups.length - 1))),
  );
  cancelInertia();
  const maxTop = Math.max(0, table.scrollHeight - table.clientHeight);
  const targetTop =
    ratio >= 0.996
      ? maxTop
      : Math.min(maxTop, groups[targetGi].y * zoom);
  // The scroll handler renders the final position once per frame.
  table.scrollTop = targetTop;
  applyFisheye(ratio);
  renderVerticalPreview(targetGi, clientY);
}

$("vIndex").addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !groups.length) return;
  vScrubbing = true;
  $("vIndex").classList.add("v-active", "v-scrubbing");
  $("vIndex").setPointerCapture(e.pointerId);
  const ratio = vIndexRatioFromClientY(e.clientY);
  scrubVerticalToRatio(ratio, e.clientY);
});

$("vIndex").addEventListener("pointermove", (e) => {
  if (!groups.length) return;
  const ratio = vIndexRatioFromClientY(e.clientY);
  if (vScrubbing) {
    scrubVerticalToRatio(ratio, e.clientY);
  } else if (e.pointerType !== "touch") {
    $("vIndex").classList.add("v-active");
    const targetGi = Math.min(
      groups.length - 1,
      Math.max(0, Math.round(ratio * (groups.length - 1))),
    );
    applyFisheye(ratio);
    renderVerticalPreview(targetGi, e.clientY);
  }
});

function stopVScrub(e) {
  if (!vScrubbing) return;
  vScrubbing = false;
  $("vIndex").classList.remove("v-scrubbing");
  if (e?.pointerId != null && $("vIndex").hasPointerCapture(e.pointerId)) {
    $("vIndex").releasePointerCapture(e.pointerId);
  }
  if (e?.pointerType === "touch") {
    resetFisheye();
  }
}

$("vIndex").addEventListener("pointerup", stopVScrub);
$("vIndex").addEventListener("pointercancel", stopVScrub);
$("vIndex").addEventListener("pointerleave", () => {
  if (!vScrubbing) resetFisheye();
});
$("vIndex").addEventListener("blur", () => {
  if (!vScrubbing) resetFisheye();
});

$("vIndex").addEventListener(
  "wheel",
  (e) => {
    if (!groups.length) return;
    e.preventDefault();
    const step = e.deltaY > 0 ? 8 : -8;
    const nextGi = Math.min(
      groups.length - 1,
      Math.max(0, currentTopGroupIndex() + step),
    );
    const ratio = groups.length > 1 ? nextGi / (groups.length - 1) : 0;
    const nodesRect = $("vNodes").getBoundingClientRect();
    const synthY = nodesRect.top + ratio * nodesRect.height;
    $("vIndex").classList.add("v-active");
    scrubVerticalToRatio(ratio, synthY);
  },
  { passive: false },
);

$("vIndex").addEventListener("keydown", (e) => {
  if (!groups.length) return;
  if (e.key === "Escape" && !$("vPreview").hidden) {
    e.preventDefault();
    e.stopPropagation();
    resetFisheye();
    return;
  }
  let nextGi = null;
  const cur = currentTopGroupIndex();
  if (e.key === "ArrowDown") nextGi = Math.min(groups.length - 1, cur + 1);
  else if (e.key === "ArrowUp") nextGi = Math.max(0, cur - 1);
  else if (e.key === "PageDown") nextGi = Math.min(groups.length - 1, cur + 30);
  else if (e.key === "PageUp") nextGi = Math.max(0, cur - 30);
  else if (e.key === "Home") nextGi = 0;
  else if (e.key === "End") nextGi = groups.length - 1;
  if (nextGi == null) return;
  e.preventDefault();
  const ratio = groups.length > 1 ? nextGi / (groups.length - 1) : 0;
  const nodesRect = $("vNodes").getBoundingClientRect();
  scrubVerticalToRatio(ratio, nodesRect.top + ratio * nodesRect.height);
});

/* Scroll, Resize & Scrubber */
let lastLeft = 0, lastTop = 0;
table.onscroll = () => {
  const { scrollLeft, scrollTop } = table;
  if (view !== "matrix" || !scrubLayout) return;
  if (scrollLeft !== lastLeft) syncHorizontalScroll(scrollLeft);
  if (scrollTop !== lastTop) {
    const deltaY = scrollTop - lastTop;
    updateVerticalThumb();
    draw(vScrubbing ? 0 : deltaY);
  }
};

let lastStageH = 0;
new ResizeObserver(() => {
  if (!table.clientWidth) return;
  const { col } = layoutDims();
  if (matrixWidth && matrixWidth !== table.clientWidth) {
    table.scrollLeft = atLastVersion
      ? contentMaxScrollLeft()
      : table.scrollLeft * col / columnWidth;
  }
  matrixWidth = table.clientWidth;
  columnWidth = col;
  draw();
  const sh = $("matrixStage").clientHeight;
  if (Math.abs(sh - lastStageH) > 24) {
    lastStageH = sh;
    buildVerticalIndex();
  }
  updateScrubberAndEra();
  updateVerticalThumb();
}).observe(table);

let scrubbing = false;
function scrubToClientX(clientX) {
  const rect = $("scrubber").getBoundingClientRect();
  if (!rect.width) return;
  const thumbW = $("scrubThumb").getBoundingClientRect().width || 0;
  const usable = Math.max(1, rect.width - thumbW);
  const ratio = Math.min(
    1,
    Math.max(0, (clientX - rect.left - thumbW / 2) / usable),
  );
  cancelInertia();
  clearExplicitEra();
  table.scrollLeft = ratio * scrubLayout.maxScroll;
}

$("scrubber").addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !scrubLayout) return;
  scrubbing = true;
  $("scrubber").classList.add("scrubbing");
  $("scrubber").setPointerCapture(e.pointerId);
  scrubToClientX(e.clientX);
});
$("scrubber").addEventListener("pointermove", (e) => {
  if (!scrubbing) return;
  scrubToClientX(e.clientX);
});
function stopScrub(e) {
  if (!scrubbing) return;
  scrubbing = false;
  $("scrubber").classList.remove("scrubbing");
  if (e?.pointerId != null && $("scrubber").hasPointerCapture(e.pointerId)) {
    $("scrubber").releasePointerCapture(e.pointerId);
  }
}
$("scrubber").addEventListener("pointerup", stopScrub);
$("scrubber").addEventListener("pointercancel", stopScrub);

/* Zoom Controls & Wheel */
function zoomAt(next, x, y, moveX = 0, moveY = 0) {
  cancelInertia();
  next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
  const ratio = next / zoom;
  const left = (table.scrollLeft + x) * ratio - x - moveX;
  const top = (table.scrollTop + y) * ratio - y - moveY;
  if (next !== zoom) {
    zoom = next;
    matrix.style.setProperty("--zoom", zoom);
    $("zoomReset").textContent = `${Math.round(zoom * 100)}%`;
    $("zoomOut").disabled = zoom === MIN_ZOOM;
    $("zoomIn").disabled = zoom === MAX_ZOOM;
  }
  table.scrollTo(left, top);
  draw();
  updateScrubberAndEra();
  updateVerticalThumb();
}

function zoomFromCenter(next) {
  zoomAt(next, table.clientWidth / 2, table.clientHeight / 2);
}

$("zoomOut").onclick = () => zoomFromCenter(zoom / 1.15);
$("zoomIn").onclick = () => zoomFromCenter(zoom * 1.15);
$("zoomReset").onclick = () => zoomFromCenter(1);

table.addEventListener(
  "wheel",
  (e) => {
    cancelInertia();
    if (e.ctrlKey) {
      e.preventDefault();
      const rect = table.getBoundingClientRect();
      const unit =
        e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? table.clientHeight : 1;
      zoomAt(
        zoom * Math.exp(-e.deltaY * unit * 0.002),
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
      return;
    }
    if (e.shiftKey && e.deltaX === 0 && e.deltaY !== 0) {
      e.preventDefault();
      clearExplicitEra();
      const unit =
        e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? table.clientWidth : 1;
      table.scrollLeft += e.deltaY * unit;
    }
  },
  { passive: false },
);

// Let the browser pan and coast with one finger. Only a second contact
// takes over the gesture for zooming the matrix around the pinch midpoint.
let pinch = null, pendingPinch = null, pinchFrame = 0;
function touchPair([a, b]) {
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  };
}

table.addEventListener("touchstart", (e) => {
  if (e.touches.length !== 2) return;
  if (e.cancelable) e.preventDefault();
  pinch = touchPair(e.touches);
  clearExplicitEra();
}, { passive: false });

table.addEventListener("touchmove", (e) => {
  if (!pinch || e.touches.length !== 2) return;
  pendingPinch = touchPair(e.touches);
  if (!pinchFrame) pinchFrame = requestAnimationFrame(applyPinch);
}, { passive: true });

function applyPinch() {
  pinchFrame = 0;
  const next = pendingPinch;
  pendingPinch = null;
  const rect = table.getBoundingClientRect();
  zoomAt(
    pinch.distance ? zoom * next.distance / pinch.distance : zoom,
    pinch.x - rect.left,
    pinch.y - rect.top,
    next.x - pinch.x,
    next.y - pinch.y,
  );
  pinch = next;
}

function endPinch() {
  if (pinchFrame) {
    cancelAnimationFrame(pinchFrame);
    applyPinch();
  }
  pinch = null;
}
table.addEventListener("touchend", endPinch);
table.addEventListener("touchcancel", endPinch);

/* Mouse and pen drag-to-pan */
let pointer = null;
let dragging = false;
let dragPosition = null;
let suppressClick = false;
let suppressTimer = 0;
let inertiaFrame = 0;
let velX = 0,
  velY = 0,
  lastSampleTs = 0;

function cancelInertia() {
  if (inertiaFrame) {
    cancelAnimationFrame(inertiaFrame);
    inertiaFrame = 0;
  }
  velX = 0;
  velY = 0;
}

function startInertia() {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced || Math.hypot(velX, velY) < 0.32) return;
  // Integrate the decay from release, keeping subpixel motion at high refresh rates.
  const friction = -Math.log(0.92) / 16;
  const duration = Math.log(Math.hypot(velX, velY) / 0.08) / friction;
  const start = performance.now();
  const left = table.scrollLeft, top = table.scrollTop;
  function step(now) {
    const elapsed = Math.min(duration, Math.max(0, now - start));
    const distance = -Math.expm1(-friction * elapsed) / friction;
    table.scrollTo(left - velX * distance, top - velY * distance);
    inertiaFrame = elapsed < duration ? requestAnimationFrame(step) : 0;
  }
  inertiaFrame = requestAnimationFrame(step);
}

function startDrag() {
  dragging = true;
  suppressClick = true;
  clearExplicitEra();
  clearTimeout(suppressTimer);
  table.classList.add("dragging");
  table.setPointerCapture(pointer.id);
}

table.addEventListener("pointerdown", (e) => {
  cancelInertia();
  if (e.button !== 0 || pointer) return;
  suppressClick = false;
  if (e.pointerType === "touch") return;
  lastSampleTs = e.timeStamp;
  pointer = { id: e.pointerId, x: e.clientX, y: e.clientY };
  dragPosition = null;
});

table.addEventListener("pointermove", (e) => {
  if (e.pointerType === "touch") return;
  if (!pointer || pointer.id !== e.pointerId) {
    if (!dragging) {
      const cellEl = e.target.closest(".cell");
      if (cellEl && cellEl.dataset.sid) {
        const vi = Number(cellEl.dataset.vi);
        const rowKey = cellEl.dataset.rkey || "";
        if (vi === activeColIdx && rowKey === activeRowKey) return;
        setCrosshair(vi, rowKey);
        if (!pinnedState) {
          renderCellInspectorByData(
            cellEl.dataset.sid,
            Number(cellEl.dataset.ci),
            Number(cellEl.dataset.vi),
            { announce: false, pinned: false },
          );
        }
      } else {
        restorePinnedOrClear();
      }
    }
    return;
  }
  const x = e.clientX,
    y = e.clientY;
  const dx = x - pointer.x,
    dy = y - pointer.y;
  if (!dragging) {
    if (Math.hypot(dx, dy) < 5) return;
    startDrag();
  }
  pointer.x = x;
  pointer.y = y;

  // Keep fractional deltas even if the browser rounds each scroll offset.
  dragPosition ??= { left: table.scrollLeft, top: table.scrollTop };
  const maxX = table.scrollWidth - table.clientWidth;
  const maxY = table.scrollHeight - table.clientHeight;
  dragPosition.left = Math.max(0, Math.min(maxX, dragPosition.left - dx));
  dragPosition.top = Math.max(0, Math.min(maxY, dragPosition.top - dy));
  table.scrollTo(dragPosition.left, dragPosition.top);
  const dt = e.timeStamp - lastSampleTs;
  if (dt > 0 && dt < 90) {
    // Time-based smoothing keeps the same response at different input rates.
    const weight = 1 - Math.pow(0.35, dt / 16);
    velX += (dx / dt - velX) * weight;
    velY += (dy / dt - velY) * weight;
  } else if (dt >= 90) {
    velX = velY = 0;
  }
  lastSampleTs = e.timeStamp;
});

function endPointer(e) {
  if (e.pointerType === "touch" && e.type === "pointercancel" && table.contains(e.target)) {
    clearExplicitEra();
  }
  if (pointer?.id !== e.pointerId) return;
  pointer = null;
  const wasDragging = dragging;
  dragging = false;
  table.classList.remove("dragging");
  if (suppressClick) {
    clearTimeout(suppressTimer);
    suppressTimer = setTimeout(() => {
      suppressClick = false;
    }, 80);
  }
  if (wasDragging && e.type === "pointerup" && e.timeStamp - lastSampleTs < 75) {
    startInertia();
  }
}

window.addEventListener("pointerup", endPointer);
window.addEventListener("pointercancel", endPointer);
table.addEventListener("lostpointercapture", (e) => {
  if (e.target === table) endPointer(e);
});
table.addEventListener("pointerleave", (e) => {
  if (e.pointerType === "touch") return;
  if (!dragging) {
    endPointer(e);
    restorePinnedOrClear();
  }
});
table.addEventListener("dragstart", (e) => e.preventDefault());
table.addEventListener(
  "click",
  (e) => {
    if (!suppressClick || e.detail === 0) return;
    suppressClick = false;
    clearTimeout(suppressTimer);
    e.preventDefault();
    e.stopPropagation();
  },
  { capture: true },
);

/* Matrix Body Click: Open Song Modal or Pin/Inspect Cell */
$("body").onclick = (e) => {
  const b = e.target.closest(".song");
  if (b) {
    const song = db?.songMap.get(b.dataset.id);
    if (song) openSong(song, b);
    return;
  }
  const cellEl = e.target.closest(".cell");
  if (cellEl && cellEl.dataset.sid) {
    const sid = cellEl.dataset.sid;
    const ci = Number(cellEl.dataset.ci);
    const vi = Number(cellEl.dataset.vi);
    const key = `${sid}|${ci}|${vi}`;
    if (pinnedState?.key === key) {
      clearCellInspector(true);
    } else {
      pinCell(sid, ci, vi, { announce: true });
    }
  }
};

/* Modal Interactions & Clickable Notes Designer Filtering */
$("detail").onclick = (e) => {
  const ndBtn = e.target.closest(".nd-chip");
  if (!ndBtn) return;
  const nd = ndBtn.dataset.nd;
  if (!nd) return;
  close(() => {
    $("q").value = nd;
    update();
  });
};

modal.querySelector(".close").onclick = () => close();
modal.oncancel = (e) => {
  e.preventDefault();
  close();
};
modal.onclick = (e) => {
  if (e.target === modal) {
    const r = modal.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      close();
  }
};

/* Keyboard Cell Cursor & Matrix Navigation */
function flatChartRows() {
  const list = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    if (g.tutorial || !g.cs.length) continue;
    for (let rp = 0; rp < g.cs.length; rp++) {
      const c = g.cs[rp];
      const ci = g.s.charts.indexOf(c);
      list.push({
        sid: g.s.id,
        ci,
        top: g.y + rp * ROW_H,
      });
    }
  }
  return list;
}

function stepPinnedCell(dRow, dCol) {
  if (!columns.length || !groups.length) return false;
  const rows = flatChartRows();
  if (!rows.length) return false;

  const { col } = layoutDims();
  if (!pinnedState) {
    const topY = table.scrollTop / zoom;
    let rIdx = rows.findIndex((r) => r.top + ROW_H > topY);
    if (rIdx === -1) rIdx = 0;
    const cPos = Math.min(
      columns.length - 1,
      Math.max(0, Math.round(table.scrollLeft / Math.max(1, col * zoom))),
    );
    pinCell(rows[rIdx].sid, rows[rIdx].ci, columns[cPos], { announce: true });
    return true;
  }

  let rIdx = rows.findIndex(
    (r) => r.sid === pinnedState.sid && r.ci === pinnedState.ci,
  );
  if (rIdx === -1) rIdx = 0;
  let cPos = columns.indexOf(pinnedState.vi);
  if (cPos === -1) cPos = 0;

  rIdx = Math.min(rows.length - 1, Math.max(0, rIdx + dRow));
  cPos = Math.min(columns.length - 1, Math.max(0, cPos + dCol));

  const targetRow = rows[rIdx];
  const targetVi = columns[cPos];

  const headH = ($("head").offsetHeight || 66) * zoom;
  const rowTop = targetRow.top * zoom;
  const rowBottom = (targetRow.top + ROW_H) * zoom;
  if (rowTop < table.scrollTop) {
    table.scrollTop = rowTop;
  } else if (rowBottom + headH > table.scrollTop + table.clientHeight) {
    table.scrollTop = rowBottom + headH - table.clientHeight;
  }

  const colLeft = cPos * col * zoom;
  const colRight = (cPos + 1) * col * zoom;
  const { pin, diff } = layoutDims();
  const availW = Math.max(col * zoom, table.clientWidth - (pin + diff) * zoom);
  if (colLeft < table.scrollLeft) {
    clearExplicitEra();
    table.scrollLeft = colLeft;
  } else if (colRight > table.scrollLeft + availW) {
    clearExplicitEra();
    table.scrollLeft = colRight - availW;
  }

  draw();
  updateScrubberAndEra();
  pinCell(targetRow.sid, targetRow.ci, targetVi, { announce: true });
  return true;
}

table.addEventListener("keydown", (e) => {
  cancelInertia();
  const { col } = layoutDims();
  const colPx = col * zoom;
  const rowPx = ROW_H * zoom * 2;

  if (e.key === "Enter" || e.key === " ") {
    if (e.target !== table) return;
    e.preventDefault();
    if (e.key === "Enter" && pinnedState) {
      const song = db?.songMap.get(pinnedState.sid);
      if (song)
        openSong(song, findLiveSongButton(song.id), { fromMatrixKey: true });
    } else if (e.key === " " && pinnedState) {
      clearCellInspector(true);
    } else {
      stepPinnedCell(0, 0);
    }
    return;
  }

  switch (e.key) {
    case "ArrowRight":
      e.preventDefault();
      if (pinnedState) stepPinnedCell(0, 1);
      else {
        clearExplicitEra();
        table.scrollBy({ left: colPx });
      }
      break;
    case "ArrowLeft":
      e.preventDefault();
      if (pinnedState) stepPinnedCell(0, -1);
      else {
        clearExplicitEra();
        table.scrollBy({ left: -colPx });
      }
      break;
    case "ArrowDown":
      e.preventDefault();
      if (pinnedState) stepPinnedCell(1, 0);
      else table.scrollBy({ top: rowPx });
      break;
    case "ArrowUp":
      e.preventDefault();
      if (pinnedState) stepPinnedCell(-1, 0);
      else table.scrollBy({ top: -rowPx });
      break;
    case "PageDown":
      e.preventDefault();
      table.scrollBy({ top: table.clientHeight * 0.85 });
      break;
    case "PageUp":
      e.preventDefault();
      table.scrollBy({ top: -table.clientHeight * 0.85 });
      break;
    case "Home":
      e.preventDefault();
      if (e.shiftKey) {
        clearExplicitEra();
        table.scrollTo({ left: 0 });
      } else {
        table.scrollTo({ top: 0 });
      }
      break;
    case "End":
      e.preventDefault();
      if (e.shiftKey) {
        clearExplicitEra();
        table.scrollTo({ left: contentMaxScrollLeft() });
      } else {
        table.scrollTo({ top: table.scrollHeight });
      }
      break;
    case "+":
    case "=":
      if (e.ctrlKey || e.metaKey || e.altKey) break;
      e.preventDefault();
      zoomFromCenter(zoom * 1.15);
      break;
    case "-":
      if (e.ctrlKey || e.metaKey || e.altKey) break;
      e.preventDefault();
      zoomFromCenter(zoom / 1.15);
      break;
    case "0":
      if (e.ctrlKey || e.metaKey || e.altKey) break;
      e.preventDefault();
      zoomFromCenter(1);
      break;
    case "Escape":
      if (pinnedState) {
        e.preventDefault();
        e.stopPropagation();
        clearCellInspector(true);
      }
      break;
  }
});

document.addEventListener("keydown", (e) => {
  if (modal.open) return;
  if (
    e.key === "/" &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)
  ) {
    e.preventDefault();
    $("q").focus();
    $("q").select();
    return;
  }
  if (e.key === "Escape") {
    if (document.activeElement === $("q")) {
      if ($("q").value) {
        $("q").value = "";
        update();
      } else {
        $("q").blur();
      }
    } else if (pinnedState) {
      clearCellInspector(true);
    } else if (!$("extra").hidden) {
      $("filters").click();
    }
  }
});

init().catch((err) => {
  $("count").textContent = `档案载入失败（${err.message}），请刷新重试。`;
});
