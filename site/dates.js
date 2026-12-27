/** Date log: every dated change in the archive, grouped by day.
    Three views of one vertical time axis: a rail showing how much changed when,
    a list of days, and a feed with the contents. Narrow screens open a day in the list. */

const KINDS = [
  ["new", "新曲"],
  ["chart", "新谱面"],
  ["up", "上调"],
  ["down", "下调"],
  ["back", "复活"],
  ["gone", "删除"],
  ["nr", "谱面修正"],
  ["misc", "其他"],
];
const KIND_ORDER = new Map(KINDS.map(([kind], i) => [kind, i]));
const WEEKDAYS = "日一二三四五六";
const DAY_MS = 86400000;
const time = (day) => Date.parse(`${day}T00:00:00Z`);
const range = (text) => text.replace("..", "～");

export function isKind(kind) {
  return KIND_ORDER.has(kind);
}

/** A query such as 2024-12 or 2024/12/12 selects days, not songs. */
function dayQuery(text) {
  const m = /^(20\d\d)[-/.](\d{1,2})(?:[-/.](\d{1,2}))?$/.exec(text);
  return m
    ? [m[1], m[2].padStart(2, "0"), m[3]?.padStart(2, "0")]
        .filter(Boolean)
        .join("-")
    : "";
}

function buildEvents(db, { verIndexOfDate, constDate }) {
  const items = new Map();
  const add = (day, kind, s, part) => {
    const key = `${day}|${kind}|${s.id}`;
    if (!items.has(key)) {
      items.set(key, { day, kind, s, vi: verIndexOfDate(day), parts: [] });
    }
    items.get(key).parts.push(part);
  };

  for (const s of db.songs) {
    if (s.tutorial) continue;
    const reissue = s.from?.[2] === "we_reissue";
    for (const c of s.charts) {
      if (c.first === -1) continue;
      const present = (i) => c.timeline[i]?.[0] === "present";
      const cellAt = (day) => {
        let i = verIndexOfDate(day);
        while (i > c.first && !present(i)) i--;
        return c.timeline[Math.max(i, c.first)];
      };
      const flagOf = (ev) =>
        ev[4] === "i" ? "推断" : ev[4] === "w" ? "日期不详" : "";

      const isNew = c.debutDate === s.debutDate;
      const reissueNote =
        reissue && c.events.find((ev) => ev[0] === "rs" && ev[3])?.[3];
      add(c.debutDate, isNew ? "new" : "chart", s, {
        c,
        cell: cellAt(c.debutDate),
        note: reissueNote || "",
      });

      if (s.isAprilFools) {
        for (const [start, end] of db.aprilFools) {
          if (start < c.debutDate) continue;
          add(start, start === c.debutDate ? "new" : "misc", s, {
            c: start === c.debutDate ? null : c,
            cell: cellAt(start),
            note: `愚人节限时 ${start}～${end}`,
          });
        }
      } else if (c.removedDate) {
        // The day itself is the first one without the chart.
        let i = verIndexOfDate(c.removedDate);
        while (i > c.first && !present(i)) i--;
        add(c.removedDate, "gone", s, {
          c,
          cell: c.timeline[i],
          flag: c.removedInferred ? "推断" : "",
        });
      }

      for (const ev of c.events) {
        const [kind, date, , meta] = ev;
        const day = date.split("..")[0];
        const part = { c, cell: cellAt(day), flag: flagOf(ev) };
        if (kind === "rm") add(day, "gone", s, { ...part, note: "暂时删除" });
        else if (kind === "rs" && !reissue) add(day, "back", s, part);
        else if (kind === "nr")
          add(day, "nr", s, {
            ...part,
            note: ev[4] === "w" ? `只能确定在 ${range(date)} 之间` : "",
          });
        else if (kind === "cm")
          add(day, "misc", s, {
            ...part,
            note: `课程 / 段位可玩 ${range(date)}`,
          });
        else if (kind === "nd")
          add(day, "misc", s, { ...part, note: `署名更新${meta ? ` ${meta}` : ""}` });
        else if (kind === "wt")
          add(day, "misc", s, { ...part, note: `属性变更 ${meta}` });
      }

      c.deltas.forEach((delta, i) => {
        if (!delta) return;
        add(constDate(c, i), delta > 0 ? "up" : "down", s, {
          c,
          cell: c.timeline[i],
          delta,
          before: c.prevPresent[i][1],
        });
      });
    }
  }
  return [...items.values()].sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      KIND_ORDER.get(a.kind) - KIND_ORDER.get(b.kind) ||
      a.s.num - b.s.num,
  );
}

/** Highest constant first; WORLD'S END charts have none and go last. */
const topValue = (item) =>
  Math.max(
    -1,
    ...item.parts.map(({ c, cell }) => (c && c.d !== "WE" && cell?.[1]) || -1),
  );

export function createDateView(ctx) {
  const { $, escape, norm, format, formatConst, formatDelta, value, cover } = ctx;
  const { shortVer, openSong, onDay } = ctx;
  const list = $("dayList"),
    feed = $("dayFeed"),
    rail = $("dayRail"),
    tip = $("railTip"),
    detail = $("dayDetail");
  let db,
    events,
    days = new Map(), // Shown days, oldest first: day -> { day, vi, items }
    kind = "",
    newestFirst = true,
    current = "",
    collapsed = false, // Narrow screens: the open day was tapped shut
    observer = null,
    sections = [], // Day sections of the feed, in display order
    jumpTop = null, // Feed position set by a jump, until the reader scrolls
    cols = null,
    dayIndex = new Map(),
    rows = [],
    resizeTimer = 0,
    t0 = 0,
    t1 = 1;

  function init(data) {
    db = data;
    events = null;
    t0 = time(db.versions[0][1]);
    t1 = time(db.versions.at(-1)[2]) + DAY_MS;
  }

  function partMatches({ c, cell }, f) {
    if (!c) return true;
    if (f.difficulty && c.d !== f.difficulty) return false;
    if (f.dispLvl) {
      if (c.d === "WE" || !cell?.[5]) return false;
      if (
        f.dispLvl === "1-11"
          ? parseInt(cell[5], 10) > 11
          : cell[5] !== f.dispLvl
      )
        return false;
    }
    if (f.loNum != null || f.hiNum != null) {
      if (c.d === "WE" || cell?.[1] == null) return false;
      if (f.loNum != null && cell[1] < f.loNum) return false;
      if (f.hiNum != null && cell[1] > f.hiNum) return false;
    }
    return f.songMatch || c.search.includes(f.query);
  }

  function render(f) {
    events ??= buildEvents(db, ctx);
    const wantedDay = dayQuery(f.rawQuery);
    const query = wantedDay ? "" : norm(f.rawQuery);
    const counts = new Map(KINDS.map(([k]) => [k, 0]));
    let total = 0,
      shown = 0;
    days = new Map();
    for (const item of events) {
      const { s } = item;
      if (wantedDay && !item.day.startsWith(wantedDay)) continue;
      if (f.vi !== "" && item.vi !== +f.vi) continue;
      if (!f.songFilter(s)) continue;
      const songMatch =
        f.exactNum != null
          ? s.num === f.exactNum || Boolean(s.nums?.includes(f.exactNum))
          : !query || s.search.includes(query);
      if (f.exactNum != null && !songMatch) continue;
      const parts = item.parts.filter((p) =>
        partMatches(p, { ...f, query, songMatch }),
      );
      if (!parts.some((p) => p.c)) continue;
      counts.set(item.kind, counts.get(item.kind) + 1);
      total++;
      if (kind && item.kind !== kind) continue;
      shown++;
      if (!days.has(item.day)) {
        days.set(item.day, { day: item.day, vi: item.vi, items: [] });
      }
      days.get(item.day).items.push({ ...item, parts });
    }
    for (const d of days.values()) {
      d.items.sort(
        (a, b) =>
          KIND_ORDER.get(a.kind) - KIND_ORDER.get(b.kind) ||
          topValue(b) - topValue(a),
      );
    }

    $("kind").replaceChildren(
      ...[["", "全部变动"], ...KINDS].map(([k, label]) => {
        const n = k ? counts.get(k) : total;
        const option = new Option(`${label}（${format(n)}）`, k);
        option.disabled = !n && k !== kind;
        return option;
      }),
    );
    $("kind").value = kind;
    draw(days.has(current) ? current : ordered()[0]?.day || "");
    return `${format(days.size)} 个日期 · ${format(shown)} 条变动`;
  }

  function draw(day) {
    cols = columns();
    drawRail();
    drawList();
    drawFeed();
    select(day, { scroll: "center" });
  }

  function ordered() {
    const all = [...days.values()];
    return newestFirst ? all.reverse() : all;
  }

  function countsOf(items) {
    const counts = new Map();
    for (const { kind: k } of items) counts.set(k, (counts.get(k) || 0) + 1);
    return [...counts];
  }

  const label = (k) => KINDS[KIND_ORDER.get(k)][1];
  const isLaunch = ({ day, vi }) => day === db.versions[vi][1];
  const weekday = (day) => `周${WEEKDAYS[new Date(time(day)).getUTCDay()]}`;

  /* The time axis: versions, and the days within them. */
  function drawList() {
    list.after(detail); // Out of the list before it is replaced
    let html = "",
      lastVi = -1,
      last = "";
    for (const d of ordered()) {
      if (d.vi !== lastVi) {
        const [name] = db.versions[d.vi];
        html += `${lastVi === -1 ? "" : "</section>"}<section class="ver-days" aria-label="${escape(name)}"><h2><img src="assets/v${d.vi}.webp" alt="" width="40" height="20">${escape(name)}</h2>`;
        lastVi = d.vi;
        last = "";
      }
      // Months and years are written once, where they start.
      const [year, month, date] = d.day.split("-");
      const starts =
        (last.slice(0, 7) === d.day.slice(0, 7) ? "" : " month-start") +
        (last.slice(0, 4) === year ? "" : " year-start");
      last = d.day;
      const summary = countsOf(d.items)
        .map(([k, n]) => `${label(k)} ${format(n)}`)
        .join(" · ");
      html += `<button type="button" class="day-row${isLaunch(d) ? " launch" : ""}${starts}" data-day="${d.day}" title="${summary}" tabindex="-1"><time datetime="${d.day}"><span class="month"><i>${year}</i> ${+month}月</span><b>${date}</b></time><span class="day-sum">${isLaunch(d) ? "版本上线" : summary}</span></button>`;
    }
    list.innerHTML = html
      ? `${html}</section>`
      : '<p class="empty">没有符合条件的变动。请调整筛选或搜索词。</p>';
    rows = [...list.querySelectorAll(".day-row")];
    dayIndex = new Map(rows.map((row, i) => [row.dataset.day, i]));
  }

  const rowOf = (day) => rows[dayIndex.get(day)];

  function select(day, { scroll = "nearest", focus = false, feedMoved = false } = {}) {
    const old = rowOf(current);
    old?.removeAttribute("aria-current");
    if (old) old.tabIndex = -1;
    const previous = sectionOf(current);
    previous?.classList.remove("current");
    previous?.closest(".ver-span").classList.remove("current");
    current = day;
    markRail();
    if (!day) {
      detail.hidden = true;
      detail.innerHTML = "";
      return;
    }
    const row = rowOf(day);
    row.setAttribute("aria-current", "date");
    row.tabIndex = 0;
    if (cols.inline) {
      detail.innerHTML = bodyHtml(days.get(day));
      collapsed = false;
      place();
    } else {
      const section = sectionOf(day);
      section.classList.add("current");
      section.closest(".ver-span").classList.add("current");
      if (!feedMoved) jumpFeed(day);
    }
    if (scroll) reveal(row, scroll);
    if (focus) row.focus({ preventScroll: true });
    onDay(days.get(day).vi);
  }

  /** Narrow screens: the day opens below its row. */
  function place() {
    const row = rowOf(current);
    row.after(detail);
    detail.hidden = collapsed;
    row.classList.toggle("open", !collapsed);
  }

  function reveal(row, how) {
    const box = list.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const head = row.parentElement.querySelector("h2").offsetHeight;
    if (cols.inline || how === "top") {
      list.scrollTop += r.top - box.top - head;
    } else if (how === "center") {
      list.scrollTop += r.top - box.top - (box.height - r.height) / 2;
    } else if (r.top < box.top + head) {
      list.scrollTop += r.top - box.top - head;
    } else if (r.bottom > box.bottom) {
      list.scrollTop += r.bottom - box.bottom;
    }
  }

  /* The rail: one bar per day on a linear time scale, length on a log scale. */
  const pos = (day) => {
    const ratio = (time(day) - t0) / (t1 - t0);
    return (newestFirst ? 1 - ratio : ratio) * 100;
  };

  function drawRail() {
    const years = [];
    for (let y = 2016; time(`${y}-01-01`) < t1; y++) {
      years.push(`<span style="top:${pos(`${y}-01-01`).toFixed(3)}%">${y}</span>`);
    }
    $("railScale").innerHTML =
      db.versions
        .map(([name, start, end], i) => {
          const a = pos(start),
            b = pos(end);
          return `<i class="${i & 1 ? "odd" : ""}" style="top:${Math.min(a, b).toFixed(3)}%;height:${Math.abs(b - a).toFixed(3)}%"><b>${escape(shortVer(name))}</b></i>`;
        })
        .join("") + years.join("");
    const top = Math.log2(1 + Math.max(1, ...[...days.values()].map((d) => d.items.length)));
    $("railBars").innerHTML = [...days.values()]
      .map(
        (d) =>
          `<i class="${isLaunch(d) ? "launch" : ""}" style="top:${pos(d.day).toFixed(3)}%;width:${((Math.log2(1 + d.items.length) / top) * 100).toFixed(1)}%"></i>`,
      )
      .join("");
    rail.setAttribute("aria-valuemax", String(Math.max(0, days.size - 1)));
  }

  const describe = ({ day, vi, items }) =>
    `${day} · ${db.versions[vi][0]} · ${format(items.length)} 条`;

  function markRail() {
    const mark = $("railMark");
    mark.hidden = !current;
    if (current) mark.style.top = `${pos(current).toFixed(3)}%`;
    rail.setAttribute(
      "aria-valuenow",
      String(dayIndex.get(current) ?? 0),
    );
    rail.setAttribute(
      "aria-valuetext",
      current ? describe(days.get(current)) : "没有日期",
    );
  }

  /** Nearest day to the pointer; its details show beside the rail. */
  function railDay(e) {
    const box = $("railBars").getBoundingClientRect();
    const y = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height));
    const t = t0 + (newestFirst ? 1 - y : y) * (t1 - t0);
    let best = null;
    for (const d of days.values()) {
      if (!best || Math.abs(time(d.day) - t) < Math.abs(time(best.day) - t)) best = d;
    }
    tip.hidden = !best;
    if (!best) return "";
    tip.textContent = describe(best);
    tip.style.top = `${box.top - rail.getBoundingClientRect().top + (pos(best.day) / 100) * box.height}px`;
    return best.day;
  }

  let dragging = false;
  rail.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    dragging = true;
    rail.setPointerCapture(e.pointerId);
    const day = railDay(e);
    if (day) select(day, { scroll: "center" });
  });
  rail.addEventListener("pointermove", (e) => {
    const day = railDay(e);
    if (dragging && day && day !== current) select(day, { scroll: "center" });
  });
  for (const type of ["pointerup", "pointercancel"]) {
    rail.addEventListener(type, (e) => {
      dragging = false;
      if (e.pointerType !== "mouse") tip.hidden = true;
    });
  }
  rail.addEventListener("pointerleave", () => {
    if (!dragging) tip.hidden = true;
  });

  /* The feed: only days near the viewport get their contents. */
  const sectionOf = (day) => sections[dayIndex.get(day)];

  /** How many items fit side by side, for large and small entries. */
  function columns() {
    const inline = !feed.clientWidth;
    const style = getComputedStyle(feed);
    const gutter = (name) => parseFloat(style.getPropertyValue(name));
    const width = inline ? list.clientWidth - 20 :
      feed.clientWidth - gutter("--line-width") - gutter("--day-left") - gutter("--day-right");
    const fit = (min) => Math.max(1, Math.floor((width + 14) / (min + 14)));
    return { inline, large: fit(270), small: fit(250), change: fit(340) };
  }

  function drawFeed() {
    observer?.disconnect();
    detail.hidden = true;
    detail.replaceChildren();
    jumpTop = null;
    if (cols.inline) {
      sections = [];
      feed.innerHTML = "";
      return;
    }
    // Each version is a span: its logo stays in view while the line covers its days.
    let lastVi = -1;
    const html = ordered()
      .map((d) => {
        const { day, vi, items } = d;
        const open =
          vi === lastVi
            ? ""
            : `${lastVi === -1 ? "" : "</div></div>"}<div class="ver-span"><div class="ver-line" aria-hidden="true"><img src="assets/v${vi}.webp" alt="" width="68" height="34"></div><div>`;
        lastVi = vi;
        const [name, start] = db.versions[vi];
        const nth = Math.round((time(day) - time(start)) / DAY_MS) + 1;
        const launch = isLaunch(d);
        return `${open}<section data-pending="1" class="day${launch ? " launch" : ""}" data-day="${day}" aria-labelledby="d${day}">
      <div class="day-head"><h2 id="d${day}"><time datetime="${day}"><span>${day.slice(0, 5)}</span>${day.slice(5)}</time><small>${weekday(day)}</small></h2><p>${escape(name)} · ${launch ? "版本上线" : `上线第 ${nth} 天`}</p></div>
      <div class="day-body" style="min-height:${estimate(items)}px"></div>
    </section>`;
      })
      .join("");
    feed.innerHTML = html && `${html}</div></div>`;
    feed.classList.toggle("oldest-first", !newestFirst);
    sections = [...feed.querySelectorAll(".day")];
    if (!days.size) return;
    observer = new IntersectionObserver(
      (entries) => fill(entries.filter((e) => e.isIntersecting).map((e) => e.target)),
      { root: feed, rootMargin: "700px 0px" },
    );
    for (const el of sections) observer.observe(el);
  }

  function estimate(items) {
    let height = 20;
    for (const [k, n] of countsOf(items)) {
      const perRow = k === "new" ? cols.large : cols.small;
      const shown = shownCount(k, n);
      height += 58 + Math.ceil(shown / perRow) * (k === "new" ? 72 : 50);
      if (shown < n) height += 40;
    }
    return height;
  }

  /** Fill day bodies without moving what is on screen. */
  function fill(wanted) {
    const pending = wanted.filter((el) => el.dataset.pending);
    if (!pending.length) return;
    // After a jump the target stays on top; otherwise whatever is on top does.
    const held = atJump();
    const anchor = held ? sectionOf(current) : sections[firstVisible(1)];
    // Filling later days cannot move the anchor. Avoid a synchronous layout
    // on the common path of scrolling forward through the feed.
    const index = dayIndex.get(anchor.dataset.day);
    const above = pending.some((el) => dayIndex.get(el.dataset.day) < index);
    const before = above && !held ? anchor.getBoundingClientRect().top : 0;
    for (const el of pending) {
      delete el.dataset.pending;
      observer.unobserve(el);
      const body = el.querySelector(".day-body");
      body.innerHTML = bodyHtml(days.get(el.dataset.day));
      body.style.minHeight = "";
    }
    if (held) align(anchor);
    else if (above) feed.scrollTop += anchor.getBoundingClientRect().top - before;
  }

  const atJump = () => jumpTop != null && Math.abs(feed.scrollTop - jumpTop) < 2;

  function align(el) {
    feed.scrollTop += el.getBoundingClientRect().top - feed.getBoundingClientRect().top;
    jumpTop = feed.scrollTop;
  }

  /** Index of the first day that ends below the given offset in the feed. */
  function firstVisible(offset) {
    const y = feed.getBoundingClientRect().top + offset;
    let l = 0,
      r = sections.length - 1;
    while (l < r) {
      const m = (l + r) >> 1;
      if (sections[m].getBoundingClientRect().bottom <= y) l = m + 1;
      else r = m;
    }
    return l;
  }

  function jumpFeed(day) {
    const el = sectionOf(day);
    jumpTop = null;
    const at = dayIndex.get(day);
    fill(sections.slice(at, at + 8));
    align(el);
  }

  feed.addEventListener("scroll", () => {
    if (!sections.length || !feed.clientHeight || atJump()) return;
    jumpTop = null;
    const { day } = sections[firstVisible(60)].dataset;
    if (day !== current) select(day, { feedMoved: true });
  });

  /* One day */
  function bodyHtml(d) {
    const launch = isLaunch(d);
    const groups = countsOf(d.items);
    const summary = groups
      .map(
        ([k, n]) =>
          `<button type="button" data-goto="${k}"><b>${format(n)}</b> ${label(k)}</button>`,
      )
      .join("");
    return `${groups.length > 2 ? `<div class="day-summary">${summary}</div>` : ""}<div class="kinds">${groups
      .map(([k]) =>
        groupHtml(
          k,
          d.items.filter((it) => it.kind === k),
          launch,
        ),
      )
      .join("")}</div>`;
  }

  /** Long groups are cut to about two rows, unless they are only up to twice as long. */
  function shownCount(k, n) {
    const limit =
      k === "up" || k === "down"
        ? 8
        : Math.max(6, (k === "new" ? cols.large : cols.small) * 2);
    return n > limit * 2 ? limit : n;
  }

  function groupHtml(k, group, launch) {
    const cut = shownCount(k, group.length);
    const byValue =
      cut < group.length && !["back", "gone", "nr", "misc"].includes(k);
    const note =
      k === "nr" && launch
        ? "从本版首发文件起与之前不同，实际修改可能更早"
        : byValue
          ? "定数从高到低"
          : "";
    return `<section class="kind k-${k}" data-kind="${k}">
      <h3 tabindex="-1">${label(k)}<b>${format(group.length)}</b>${note ? `<small>${note}</small>` : ""}</h3>
      <div class="items">${group.slice(0, cut).map(itemHtml).join("")}</div>
      ${cut < group.length ? `<button type="button" class="more">显示全部 ${format(group.length)} 条</button>` : ""}
    </section>`;
  }

  const badge = (c) => `<b class="lv ${c.d}">${c.d}</b>`;

  function itemHtml({ kind: k, s, parts }) {
    const charts = parts.filter((p) => p.c);
    const notes = [
      ...new Set(
        parts.flatMap((p) => [p.note, p.flag && `（${p.flag}）`]).filter(Boolean),
      ),
    ].join(" ");
    let sub = "",
      side = "";
    if (k === "new") {
      // The hardest chart, plus MASTER next to ULTIMA; the rest is in the dossier.
      const top = charts.at(-1);
      const second = top.c.d === "ULT" && charts.at(-2);
      sub = s.artist ? `<em lang="ja">${escape(s.artist)}</em>` : "";
      side = [second, top].filter(Boolean).map(valueHtml).join("");
    } else if (k === "up" || k === "down") {
      const { c, cell, delta, before } = charts.at(-1);
      side = `<span>${badge(c)}<s>${formatConst(before)} →</s><strong>${value(cell)}</strong><u>${formatDelta(delta)}</u></span>`;
      const rest = charts
        .slice(0, -1)
        .reverse()
        .map((p) => `${p.c.d} ${formatConst(p.before)}→${value(p.cell)}`);
      if (rest.length) sub = `<small>${rest.join(" · ")}</small>`;
    } else if (k === "chart") {
      side = charts.map(valueHtml).join("");
    } else {
      // Which charts, unless it is simply the whole song.
      const whole =
        k !== "nr" && charts.length === s.charts.filter((c) => c.first !== -1).length;
      sub = whole
        ? ""
        : `<span class="lvs">${charts.map(({ c }) => badge(c)).join("")}</span>`;
    }
    return `<button type="button" class="entry" data-id="${escape(s.id)}" title="${escape(`${s.title} — ${s.artist || "曲师未知"}`)}">${cover(s).replace("<img ", '<img loading="lazy" ')}<span class="entry-copy"><strong lang="ja">${escape(s.title)}</strong>${sub}${notes ? `<small>${escape(notes)}</small>` : ""}</span>${side ? `<span class="entry-side">${side}</span>` : ""}</button>`;
  }

  function valueHtml({ c, cell }) {
    return `<span>${badge(c)}<strong>${escape(value(cell, c.d === "WE"))}</strong></span>`;
  }

  function step(n, options) {
    const all = ordered();
    const at = all.findIndex((d) => d.day === current);
    const next = all[Math.min(all.length - 1, Math.max(0, at + n))];
    if (next && next.day !== current) select(next.day, options);
  }

  /** Version launches always carry changes, but filters may have removed that day. */
  function jumpToVersion(vi) {
    const start = db.versions[vi][1];
    const all = [...days.values()];
    const target = all.find((d) => d.day >= start) || all.at(-1);
    if (target) select(target.day, { scroll: "top" });
  }

  list.addEventListener("click", (e) => {
    const row = e.target.closest(".day-row");
    if (!row) return;
    if (cols.inline && row.dataset.day === current) {
      collapsed = !collapsed;
      place();
      return;
    }
    select(row.dataset.day);
  });

  function moveByKey(e, options) {
    const moves = {
      ArrowDown: 1,
      ArrowUp: -1,
      PageDown: 10,
      PageUp: -10,
      Home: -Infinity,
      End: Infinity,
    };
    if (!(e.key in moves)) return;
    e.preventDefault();
    step(moves[e.key], options);
  }
  list.addEventListener("keydown", (e) => {
    if (e.target.closest(".day-row")) moveByKey(e, { focus: true });
  });
  rail.addEventListener("keydown", (e) => moveByKey(e, { scroll: "center" }));

  function onBodyClick(e) {
    const btn = e.target.closest("button");
    if (!btn) return;
    const root = btn.closest(".day, .day-detail");
    if (btn.dataset.goto) {
      const title = root.querySelector(`[data-kind="${btn.dataset.goto}"] h3`);
      title.scrollIntoView({ block: "start" });
      title.focus({ preventScroll: true });
    } else if (btn.matches(".more")) {
      const group = btn.closest(".kind");
      const box = group.querySelector(".items");
      const shown = box.children.length;
      box.insertAdjacentHTML(
        "beforeend",
        days
          .get(root.dataset.day || current)
          .items.filter((it) => it.kind === group.dataset.kind)
          .slice(shown)
          .map(itemHtml)
          .join(""),
      );
      btn.remove();
      box.children[shown].focus({ preventScroll: true });
    } else if (btn.matches(".entry")) {
      openSong(db.songMap.get(btn.dataset.id), btn);
    }
  }
  feed.addEventListener("click", onBodyClick);
  detail.addEventListener("click", onBodyClick);

  $("dateOrder").addEventListener("click", () => {
    newestFirst = !newestFirst;
    const text = newestFirst ? "最新在前" : "最早在前";
    $("dateOrder").querySelector("span").textContent = text;
    $("dateOrder").title = `${text}，点击切换`;
    draw(current);
  });

  // The number of items shown depends on the width, so redraw when the columns change.
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!cols || !list.clientWidth) return;
      if (JSON.stringify(columns()) !== JSON.stringify(cols)) draw(current);
    }, 150);
  }).observe($("dateStage"));

  return {
    init,
    render,
    jumpToVersion,
    refreshEra() {
      if (current) onDay(days.get(current).vi);
    },
    get kind() {
      return kind;
    },
    set kind(next) {
      kind = isKind(next) ? next : "";
    },
    /** The open day, or "" while it is just the first one listed. */
    get day() {
      return current === ordered()[0]?.day ? "" : current;
    },
    set day(next) {
      current = next;
    },
  };
}
