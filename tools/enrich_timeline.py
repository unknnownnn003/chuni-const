"""Repair chart identities and version cells, then add verified chart-level timestamps.

Every correction comes from tools/timeline_patches.json. Running it again is a no-op.
"""

import argparse
import gzip
import hashlib
import json
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DATA = ROOT / "site" / "data"
DEFAULT_PATCHES = ROOT / "tools" / "timeline_patches.json"
DIFFICULTIES = ("BAS", "ADV", "EXP", "MAS", "ULT", "WE")


def read_pack(path):
    return json.loads(gzip.decompress(path.read_bytes()))


def write_pack(path, data):
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    content = gzip.compress(raw, compresslevel=9, mtime=0)
    name = f"{path.stem}-{hashlib.sha256(content).hexdigest()[:12]}.json.gz"
    (path.parent / name).write_bytes(content)
    return name


def version_index_for_date(versions, day):
    if not day:
        return None
    d = day.split("..")[0]
    for i, (_, start, end) in enumerate(versions):
        if start <= d <= end:
            return i
    if d < versions[0][1]:
        return 0
    if d > versions[-1][2]:
        return len(versions) - 1
    # Fall back to earliest version starting on or after d
    for i, (_, start, _) in enumerate(versions):
        if d <= start:
            return i
    return len(versions) - 1


def decode_present_versions(chart, versions, cells):
    val = 0
    changes = dict(zip(chart["cells"][::2], chart["cells"][1::2]))
    present = []
    for vi in range(len(versions)):
        val = changes.get(vi, val)
        if val and cells[val][0] == "present":
            present.append(vi)
    return present


def decode_cells(chart, count):
    changes = dict(zip(chart["cells"][::2], chart["cells"][1::2]))
    val, codes = 0, []
    for vi in range(count):
        val = changes.get(vi, val)
        codes.append(val)
    return codes


def encode_cells(codes):
    runs, previous = [], 0
    for vi, code in enumerate(codes):
        if code != previous:
            runs.extend([vi, code])
            previous = code
    return runs


def merge_charts(older, newer, count):
    """Join two rows of the same chart; the newer row wins where both have a cell."""
    old, new = decode_cells(older, count), decode_cells(newer, count)
    return {
        **older,
        "designers": sorted({*older["designers"], *newer["designers"]}),
        "cells": encode_cells([b or a for a, b in zip(old, new)]),
    }


# Snapshot artefacts of an identity split: the song neither vanished nor debuted.
SPLIT_LOSS = {"missing_from_local_overlay", "removal_boundary_candidate", "observation_gap", "removed"}
SPLIT_GAIN = {"first_hdd_observation", "released"}


def merge_identities(catalog, history, patches):
    """Fold rows that are one song (or one chart) in the game back together."""
    versions, songs, cells = (catalog[k] for k in ("versions", "songs", "cells"))
    count = len(versions)
    by_id = {s["id"]: s for s in songs}
    gone = set()

    def drop(sid):
        history[by_id[sid]["group"]].pop(sid, None)
        gone.add(sid)

    for sid in patches["droppedPackageStubs"]:
        if sid in by_id:
            drop(sid)

    for merge in patches["mergedSongs"]:
        if merge["from"] not in by_id:
            continue
        keep, other = by_id[merge["into"]], by_id[merge["from"]]
        order = [keep, other]
        if merge["kind"] == "renumbered":  # The surviving music ID is the later one.
            order.reverse()
        older, newer = order
        day = merge["date"]
        old_events = history[older["group"]].pop(older["id"], [])
        new_events = history[newer["group"]].pop(newer["id"], [])
        if merge["kind"] in ("credit", "renumbered"):
            old_events = [e for e in old_events if e[5] not in SPLIT_LOSS]
            new_events = [e for e in new_events if e[5] not in SPLIT_GAIN]
        events = []
        for event in old_events + new_events:
            if event not in events:
                events.append(event)
        if older["artist"] != newer["artist"]:
            ver = versions[version_index_for_date(versions, day)][0]
            events.append(["SONG", ver, day, day, day, "revision", "artist", older["artist"], newer["artist"], f"day:{day}"])
            keep["credits"] = [[older["artist"], day]]
        if older["num"] != newer["num"]:
            keep["nums"] = [older["num"]]
        charts = {c["d"]: c for c in older["charts"]}
        for chart in newer["charts"]:
            before = charts.get(chart["d"])
            charts[chart["d"]] = merge_charts(before, chart, count) if before else chart
        aliases = {*older["aliases"], *newer["aliases"]}
        keep.update({k: newer[k] for k in ("num", "title", "artist", "genres", "cover")})
        keep["aliases"] = sorted(aliases - {keep["title"], keep["artist"]})
        keep["charts"] = [charts[d] for d in DIFFICULTIES if d in charts]
        history[keep["group"]][keep["id"]] = events
        gone.add(other["id"])

    for sid, diff in patches["mergedCharts"].items():
        song = by_id[sid]
        rows = [c for c in song["charts"] if c["d"] == diff]
        if len(rows) == 1:
            continue
        rows.sort(key=lambda c: c["cells"][0])
        older, newer = rows
        joined = merge_charts(older, newer, count)
        start = newer["cells"][0]
        ver, day, _ = versions[start]
        events = history[song["group"]][sid]
        events[:] = [
            e
            for e in events
            if not (e[0] == diff and e[1] == ver and e[5] in ("missing_from_local_overlay", "first_hdd_observation"))
        ]
        before, after = (cells[c][4] for c in decode_cells(joined, count)[start - 1 : start + 1])
        if before != after:
            events.append([diff, ver, day, day, day, "revision", "notes_designer", before, after, f"day:{day}"])
        song["charts"] = [joined if c is older else c for c in song["charts"] if c is not newer]

    songs[:] = [s for s in songs if s["id"] not in gone]
    songs.sort(key=lambda s: (s["num"], s["id"]))


def repair_cells(chart, debut, removed, playable, catalog, inherit_from):
    """Make each version cell mean "was playable in this version".

    HDD snapshots are taken at the end of a version, so they miss late option
    packages and blank out songs that were removed part-way through.
    """
    versions, cells = catalog["versions"], catalog["cells"]
    codes = decode_cells(chart, len(versions))

    def state(code):
        return cells[code][0] if code else None

    def inherited(code):
        cell = list(cells[code])
        if chart["d"] != "WE":
            cell[3] = "hdd_inherited"
        if cell not in cells:
            cells.append(cell)
        return cells.index(cell)

    for vi, (name, start, end) in enumerate(versions):
        if state(codes[vi]) == "not_released":
            codes[vi] = 0
        elif state(codes[vi]) == "removed":
            assert removed and start <= removed <= end, (chart["id"], name, removed)
            label = cells[codes[vi]][5]
            codes[vi] = inherited(codes[vi - 1]) if start < removed else 0
            assert not codes[vi] or cells[codes[vi]][5] == label, (chart["id"], name)
        elif playable is None and not codes[vi] and inherit_from.get(name, "9999") <= debut <= end:
            assert state(codes[vi + 1]) == "present", (chart["id"], name)
            codes[vi] = inherited(codes[vi + 1])
    if playable is not None:
        seen = {vi: code for vi, code in enumerate(codes) if state(code) == "present"}
        codes = [
            seen[min(seen, key=lambda other: (abs(other - vi), -other))] if vi in playable else 0
            for vi in range(len(versions))
        ]
    chart["cells"] = encode_cells(codes)


def ensure_history_event(events, row):
    # Match on (target, kind, field, effective_on) to stay strictly idempotent
    sig = (row[0], row[5], row[6], row[2])
    for existing in events:
        if (existing[0], existing[5], existing[6], existing[2]) == sig:
            return
    events.append(row)


def join_we_revivals(catalog, history, patches):
    """Combine verified reissues after each ID's release/removal dates are known."""
    songs, versions = catalog["songs"], catalog["versions"]
    by_id = {s["id"]: s for s in songs}
    for sid, rule in patches["weCrossIdRevivals"].items():
        old, new = by_id.get(rule["prevId"]), by_id.get(sid)
        if not old or not new:
            continue
        day = rule["revivedDate"]
        assert old["r"] == rule["origDate"] and old["x"] < day == new["r"]
        (before,) = old["charts"]
        (after,) = new["charts"]
        assert before["d"] == after["d"] == "WE"
        vi = version_index_for_date(versions, day)
        gap = version_index_for_date(versions, old["x"])
        chart = merge_charts(before, after, len(versions))
        chart["id"] = after["id"]
        chart["marks"] = {**before["marks"], **after["marks"], str(vi): ["restored"]}
        events = [*before.get("e", []), ["rm", old["x"], gap]]
        events.append(["rs", day, vi, f"旧谱 #{old['num']} 再录"])
        if rule.get("revision"):
            events.append(["nr", day, vi])
        cells = catalog["cells"]
        a = cells[decode_cells(before, len(versions))[gap - 1]]
        b = cells[decode_cells(after, len(versions))[vi]]
        if a[1:3] != b[1:3]:
            events.append(["wt", day, vi, f"{a[2]}★{a[1]} → {b[2]}★{b[1]}"])
        events.extend(e for e in after.get("e", []) if e[:2] != ["rs", day])
        chart["e"] = events
        new.update(r=old["r"], nums=[old["num"]], charts=[chart])
        new.pop("from", None)
        songs.remove(old)
        prior = history[old["group"]].pop(old["id"])
        current = history[new["group"]][sid]
        for e in current:
            if e[2] == day and e[5:7] == ["released", "availability"]:
                if any(r[0] == e[0] and r[2] == day and r[5] == "restored" for r in current):
                    continue
                e[5], e[7], e[8] = "restored", "removed", "restored"
            prior.append(e)
        history[new["group"]][sid] = prior


def enrich(data_dir=DEFAULT_DATA, patches_path=DEFAULT_PATCHES):
    patches = json.loads(patches_path.read_text("utf-8"))
    cutoff = patches["cutoff"]
    manifest_path = data_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text("utf-8"))
    old_index_name = manifest["index"]
    catalog = read_pack(data_dir / old_index_name)

    versions = catalog["versions"]
    songs = catalog["songs"]
    cells = catalog["cells"]
    old_pack_names = list(catalog["history"])

    ver_by_name = {v[0]: i for i, v in enumerate(versions)}

    # Load all history chunks
    history_groups = [read_pack(data_dir / name) for name in old_pack_names]
    merge_identities(catalog, history_groups, patches)
    song_group_idx = {s["id"]: s["group"] for s in songs}

    def get_events(sid):
        return history_groups[song_group_idx[sid]].setdefault(sid, [])

    af_songs = set(patches["aprilFoolsSongs"])
    af_windows = patches["aprilFoolsWindows"]
    courses = {sid: c["spans"] for sid, c in patches["courseAvailability"].items()}

    def normal_mode_windows(sid):
        """April Fools windows that opened or closed a chart not playable through a course."""
        return [
            w for w in af_windows if not any(first <= w[0] <= last for first, last in courses.get(sid, []))
        ]

    def course_changes(sid):
        """Days on which a course made the chart playable or took it away."""
        for first, last in courses.get(sid, []):
            yield first, "restored", "unavailable"
            yield (date.fromisoformat(last) + timedelta(days=1)).isoformat(), "removed", "present"


    # 1. Apply release date corrections in history
    for sid, corr in patches["releaseCorrections"].items():
        evs = get_events(sid)
        new_d = corr["newDate"]
        new_vi = version_index_for_date(versions, new_d)
        new_ver = versions[new_vi][0]
        for ev in evs:
            if ev[5] == "released" and ev[2] == corr["oldDate"]:
                ev[1] = new_ver
                ev[2] = ev[3] = ev[4] = new_d
                ev[9] = f"day:{new_d}"

    # 2. Apply release backfills in history
    for sid, bf in patches["releaseBackfills"].items():
        evs = get_events(sid)
        d = bf["date"]
        vi = version_index_for_date(versions, d)
        vname = versions[vi][0]
        for target in bf["diffs"]:
            ensure_history_event(
                evs,
                [target, vname, d, d, d, "released", "availability", None, "released", f"day:{d}"],
            )

    # 3. Apply normal removal patches & date corrections in history
    for sid, rem in patches["normalRemovalPatches"].items():
        evs = get_events(sid)
        d = rem["date"]
        vi = version_index_for_date(versions, d)
        vname = versions[vi][0]
        if "oldDate" in rem:
            for ev in evs:
                if ev[5] == "removed" and ev[2] == rem["oldDate"]:
                    ev[1] = vname
                    ev[2] = ev[3] = ev[4] = d
                    ev[9] = f"day:{d}"
        ensure_history_event(
            evs,
            ["SONG", vname, d, d, d, "removed", "availability", "present", "removed", f"day:{d}"],
        )

    # 4. Apply ULTIMA removal patches in history
    for sid, rem in patches["ultimaRemovalPatches"].items():
        evs = get_events(sid)
        d = rem["date"]
        vi = version_index_for_date(versions, d)
        vname = versions[vi][0]
        ensure_history_event(
            evs,
            ["ULT", vname, d, d, d, "removed", "availability", "present", "removed", f"day:{d}"],
        )

    # 5. Apply normal restoration patches & #306 date fix in history
    for sid, rst in patches["normalRestorationPatches"].items():
        evs = get_events(sid)
        d = rst["restoredDate"]
        vi = version_index_for_date(versions, d)
        vname = versions[vi][0]
        if "oldRestoredDate" in rst:
            for ev in evs:
                if ev[5] == "restored" and ev[2] == rst["oldRestoredDate"]:
                    ev[1] = vname
                    ev[2] = ev[3] = ev[4] = d
                    ev[9] = f"day:{d}"
        ensure_history_event(
            evs,
            ["SONG", vname, d, d, d, "restored", "availability", None, "restored", f"day:{d}"],
        )

    # 6. Re-anchor #999 AttraqtiA NEW constant changes (2021-11-25/15 -> 2021-11-04)
    #    and canonicalize pre-staging decimal_raw/level_raw/display_level dates to hdd_hundredths
    for ev in get_events("0:999:1"):
        if ev[1] == "NEW" and ev[6] in ("hdd_hundredths", "decimal_raw", "level_raw", "display_level"):
            if ev[2] in ("2021-11-25", "2021-11-15"):
                ev[2] = ev[3] = ev[4] = "2021-11-04"

    for s in songs:
        evs = get_events(s["id"])
        hundredths_dates = {
            (e[0], e[1], e[9]): e[2]
            for e in evs
            if e[6] == "hdd_hundredths" and e[2]
        }
        for e in evs:
            if e[6] in ("decimal_raw", "level_raw", "display_level"):
                target_d = hundredths_dates.get((e[0], e[1], e[9]))
                if target_d and e[2] != target_d:
                    e[2] = e[3] = e[4] = target_d
        # Normalize field="access" SONG:removed rows into canonical field="availability" events
        for e in list(evs):
            if e[0] == "SONG" and e[5] == "removed" and e[6] == "access" and e[2]:
                ensure_history_event(
                    evs,
                    ["SONG", e[1], e[2], e[2], e[2], "removed", "availability", "present", "removed", f"day:{e[2]}"],
                )

    # 7. Apply WORLD'S END lifecycle events in history
    for sid, lc_list in patches["weLifecycles"].items():
        evs = get_events(sid)
        for item in lc_list:
            d = item["date"]
            assert d <= cutoff, f"Post-cutoff WE event: {sid} {item}"
            vi = version_index_for_date(versions, d)
            vname = versions[vi][0]
            batch_prefix = "day" if item["evidence"] == "exact" else "inferred"
            for target in ("SONG", "WE"):
                ensure_history_event(
                    evs,
                    [
                        target,
                        vname,
                        d,
                        d,
                        d,
                        item["kind"],
                        "availability",
                        "present" if item["kind"] == "removed" else "unavailable",
                        item["kind"],
                        f"{batch_prefix}:{d}",
                    ],
                )

    # 8. Clean spurious HDD-overlay removal dates on April Fools recurring WE songs & record annual windows
    for sid in af_songs:
        evs = get_events(sid)
        rels = sorted(
            e[2] for e in evs if e[5] == "released" and e[2]
        )
        assert rels, f"April Fools WE song missing release date: {sid}"
        debut = rels[0]
        # Drop HDD-overlay removals and windows during which a course kept the chart playable
        windows = normal_mode_windows(sid)
        valid_dates = {d for w in windows for d in (w[0], w[2])} | {d for d, *_ in course_changes(sid)}
        evs[:] = [
            e
            for e in evs
            if e[6] != "availability"
            or e[5] not in ("removed", "restored")
            or e[2] in valid_dates
        ]
        for day, kind, before in course_changes(sid):
            ver = versions[version_index_for_date(versions, day)][0]
            ensure_history_event(
                evs,
                ["WE", ver, day, day, day, kind, "availability", before, kind, f"course:{day}"],
            )
        for w_start, _, w_rem in windows:
            if w_rem < debut:
                continue
            if w_start > debut:
                vi_s = version_index_for_date(versions, w_start)
                ensure_history_event(
                    evs,
                    [
                        "WE",
                        versions[vi_s][0],
                        w_start,
                        w_start,
                        w_start,
                        "restored",
                        "availability",
                        "unavailable",
                        "restored",
                        f"af:{w_start[:4]}",
                    ],
                )
            if w_rem <= cutoff:
                vi_r = version_index_for_date(versions, w_rem)
                ensure_history_event(
                    evs,
                    [
                        "WE",
                        versions[vi_r][0],
                        w_rem,
                        w_rem,
                        w_rem,
                        "removed",
                        "availability",
                        "present",
                        "removed",
                        f"af:{w_rem[:4]}",
                    ],
                )

    # Package timestamps outside a version are build or rip dates: keep only the version window
    windows_by_name = {name: (start, end) for name, start, end in versions}
    for group in history_groups:
        for evs in group.values():
            for e in evs:
                if e[1] and e[2] and not windows_by_name[e[1]][0] <= e[2] <= windows_by_name[e[1]][1]:
                    e[2] = None
                    e[3], e[4] = windows_by_name[e[1]]

    # Index lookup tables for compact catalog enrichment
    inherit_from = {r["version"]: r["from"] for r in patches["inheritedDebutCells"]}
    we_cross = patches["weCrossIdRevivals"]
    we_lc_map = patches["weLifecycles"]
    norm_rest_map = patches["normalRestorationPatches"]
    mid_new_cc = patches["midNewConstantChanges"]
    we_tag_changes = defaultdict(list)
    for item in patches["weTagStarChanges"]:
        we_tag_changes[item["songId"]].append(item)

    nr_rules = patches["notationRevisionRules"]
    nr_exclude_batches = set(nr_rules["excludeBatches"])
    nr_suppress = {tuple(x) for x in nr_rules["suppressPrelaunchSongs"]}
    nr_batch_overrides = nr_rules["batchDateOverrides"]
    nr_chart_overrides = nr_rules["chartBatchOverrides"]

    # Synchronize WE tag/star change dates & notation_sha256 override dates inside history packs
    for sid, wt_list in we_tag_changes.items():
        evs = get_events(sid)
        for wt in wt_list:
            wt_ver = versions[wt["vi"]][0]
            for e in evs:
                if e[1] == wt_ver and e[6] in ("tag", "worldsEndTagName", "stars", "starDifType") and e[7] != e[8]:
                    e[2] = e[3] = e[4] = wt["date"]

    for s in songs:
        sid = s["id"]
        evs = get_events(sid)
        for e in evs:
            if e[0] == "SONG" or e[6] not in ("notation_sha256", "c2s_sha256"):
                continue
            if e[7] is None or e[8] is None or e[7] == e[8]:
                continue
            b_str = str(e[9] or "")
            cb_key = f"{sid}|{e[0]}|{b_str}"
            ov = nr_chart_overrides.get(cb_key) or nr_batch_overrides.get(b_str)
            if not ov:
                continue
            ov_d = ov["date"]
            if ".." in ov_d:
                w_start, w_end = ov_d.split("..")
                e[2] = None
                e[3], e[4] = w_start, w_end
            else:
                e[2] = e[3] = e[4] = ov_d
                e[1] = versions[version_index_for_date(versions, ov_d)][0]

    # Attach top-level April Fools window table [start, lastPlayable]
    catalog["aprilFools"] = [[w[0], w[1]] for w in af_windows]

    # 10. Enrich every song and chart in catalog deterministically
    for s in songs:
        sid = s["id"]
        # A joined row already includes both lifecycles. The newer ID's
        # individual patch alone would discard the original release.
        if sid in we_cross and we_cross[sid]["prevId"] not in song_group_idx and s.get("nums"):
            continue
        evs = get_events(sid)
        is_we_only = len(s["charts"]) == 1 and s["charts"][0]["d"] == "WE"

        # Clear any previously enriched fields for strict idempotency
        for k in ("r", "x", "xe", "from", "af"):
            s.pop(k, None)
        for c in s["charts"]:
            for k in ("r", "x", "e"):
                c.pop(k, None)

        # Determine song debut date s["r"]
        song_rels = sorted(
            e[2] for e in evs if e[0] == "SONG" and e[5] == "released" and e[2]
        )
        any_rels = sorted(
            e[2] for e in evs if e[5] == "released" and e[2]
        )

        s["r"] = song_rels[0] if song_rels else any_rels[0]

        if sid in we_cross:
            wc = we_cross[sid]
            s["from"] = [wc["revivedDate"], wc["prevId"], "we_reissue"]

        # Determine song permanent removal date s["x"]
        if sid in af_songs:
            s["af"] = 1
        elif is_we_only:
            lc = we_lc_map.get(sid, [])
            p_vers = decode_present_versions(s["charts"][0], versions, cells)
            is_active = bool(p_vers and p_vers[-1] == len(versions) - 1)
            if not is_active and lc and lc[-1]["kind"] == "removed":
                s["x"] = lc[-1]["date"]
                if lc[-1]["evidence"] != "exact":
                    s["xe"] = "i"
        else:
            all_p = [
                vi
                for c in s["charts"]
                for vi in decode_present_versions(c, versions, cells)
            ]
            if all_p and max(all_p) < len(versions) - 1:
                rems = sorted(
                    e[2]
                    for e in evs
                    if e[0] == "SONG" and e[5] == "removed" and e[6] == "availability" and e[2] and e[2] <= cutoff
                )
                assert rems, f"Retired normal song missing exact removal: {sid} {s['title']}"
                s["x"] = rems[-1]

        assert "r" in s and s["r"] <= cutoff, f"Invalid song debut: {sid} {s.get('r')}"

        # Pre-collect genuine notation revisions & designer edits per difficulty for this song
        nr_by_diff = defaultdict(list)
        nd_by_diff = defaultdict(list)
        seen_nr = set()
        for e in evs:
            diff, ver_name, eff, _, _, _, field, before, after, batch = e
            if diff == "SONG":
                continue
            b_str = str(batch or "")
            if field == "notation_sha256" and before is not None and after is not None and before != after:
                if b_str in nr_exclude_batches:
                    continue
                if (sid, diff, b_str) in nr_suppress:
                    continue
                cb_key = f"{sid}|{diff}|{b_str}"
                ev_flag = None
                if cb_key in nr_chart_overrides:
                    ov = nr_chart_overrides[cb_key]
                    nr_date = ov["date"]
                    if ov["evidence"] == "window":
                        ev_flag = "w"
                    elif ov["evidence"] == "inferred":
                        ev_flag = "i"
                elif b_str in nr_batch_overrides:
                    ov = nr_batch_overrides[b_str]
                    nr_date = ov["date"]
                    if ov["evidence"] == "inferred":
                        ev_flag = "i"
                else:
                    nr_date = eff
                assert nr_date, f"Missing notation_sha256 date: {sid} {diff} {batch}"
                vi = ver_by_name.get(ver_name, version_index_for_date(versions, nr_date))
                dedup_k = (diff, nr_date, vi)
                if dedup_k not in seen_nr:
                    seen_nr.add(dedup_k)
                    nr_by_diff[diff].append((nr_date, vi, ev_flag))
            elif field == "notes_designer" and isinstance(before, str) and isinstance(after, str):
                b_clean, a_clean = before.strip(), after.strip()
                if not b_clean or not a_clean or b_clean == a_clean:
                    continue
                # Filter bulk 【Ex】 prefix strips
                if b_clean.startswith("【Ex】") and b_clean[4:].strip() == a_clean:
                    continue
                nd_date = eff or versions[ver_by_name[ver_name]][1]
                vi = ver_by_name.get(ver_name, version_index_for_date(versions, nd_date))
                nd_by_diff[diff].append((nd_date, vi, f"{b_clean}→{a_clean}"))

        for c in s["charts"]:
            d = c["d"]

            # Chart debut date
            c_rels = sorted(
                e[2] for e in evs if e[0] == d and e[5] == "released" and e[2]
            )
            c_debut = c_rels[0] if c_rels else s["r"]

            if c_debut != s["r"]:
                c["r"] = c_debut

            # Chart removal date
            if d == "ULT" and sid in patches["ultimaRemovalPatches"]:
                ult_x = patches["ultimaRemovalPatches"][sid]["date"]
                if ult_x != s.get("x"):
                    c["x"] = ult_x

            playable = None
            if sid in af_songs:
                spans = [w[:2] for w in af_windows if w[0] >= c_debut]
                spans += courses.get(sid, [])
                playable = {
                    vi
                    for vi, (_, start, end) in enumerate(versions)
                    if any(a <= end and b >= start for a, b in spans)
                }
            repair_cells(c, c_debut, c.get("x") or s.get("x"), playable, catalog, inherit_from)

            # Build chart milestones c["e"] and normalized c["marks"]
            milestones = []
            marks = defaultdict(list)

            debut_vi = version_index_for_date(versions, c_debut)
            if c["cells"]:
                marks[str(debut_vi)].append("released")

            # Normal song restorations & intermediate removals
            if sid in norm_rest_map and d != "ULT":
                rst = norm_rest_map[sid]
                rem_d = rst["removedDate"]
                rst_d = rst["restoredDate"]
                rem_vi = version_index_for_date(versions, rem_d)
                rst_vi = version_index_for_date(versions, rst_d)
                milestones.append(["rm", rem_d, rem_vi])
                marks[str(rem_vi)].append("removed")
                milestones.append(["rs", rst_d, rst_vi])
                marks[str(rst_vi)].append("restored")

            # Retired normal / ULT removal mark
            eff_x = c.get("x") or s.get("x")
            if eff_x and not is_we_only:
                x_vi = version_index_for_date(versions, eff_x)
                if "removed" not in marks[str(x_vi)]:
                    marks[str(x_vi)].append("removed")

            # WE lifecycles (intermediate removals, restorations, final removals, cross-ID revivals)
            if is_we_only:
                if sid in we_cross:
                    wc = we_cross[sid]
                    r_vi = version_index_for_date(versions, wc["revivedDate"])
                    milestones.append(["rs", wc["revivedDate"], r_vi, f"旧谱 #{songs_by_id_num(songs, wc['prevId'])} 再录"])
                for first, last in courses.get(sid, []):
                    row = ["cm", f"{first}..{last}", version_index_for_date(versions, first)]
                    if first == courses[sid][0][0] and "startEvidence" in patches["courseAvailability"][sid]:
                        row.extend([None, "i"])
                    milestones.append(row)
                for day, kind, _ in course_changes(sid):
                    slot = marks[str(version_index_for_date(versions, day))]
                    if kind not in slot:
                        slot.append(kind)
                if sid in af_songs:
                    for w_start, _, w_rem in normal_mode_windows(sid):
                        if w_rem < c_debut:
                            continue
                        if w_start > c_debut:
                            vi_s = version_index_for_date(versions, w_start)
                            if "restored" not in marks[str(vi_s)]:
                                marks[str(vi_s)].append("restored")
                        if w_rem <= cutoff:
                            vi_r = version_index_for_date(versions, w_rem)
                            if "removed" not in marks[str(vi_r)]:
                                marks[str(vi_r)].append("removed")
                elif sid in we_lc_map:
                    lc = we_lc_map[sid]
                    for idx_ev, item in enumerate(lc):
                        ev_d = item["date"]
                        ev_vi = version_index_for_date(versions, ev_d)
                        ev_flag = "i" if item["evidence"] != "exact" else None
                        if item["kind"] == "restored":
                            if not (sid in we_cross and ev_d == we_cross[sid]["revivedDate"]):
                                row = ["rs", ev_d, ev_vi]
                                if ev_flag:
                                    row.extend([None, ev_flag])
                                milestones.append(row)
                                if "restored" not in marks[str(ev_vi)]:
                                    marks[str(ev_vi)].append("restored")
                        elif item["kind"] == "removed":
                            if "removed" not in marks[str(ev_vi)]:
                                marks[str(ev_vi)].append("removed")
                            # Record intermediate removals in milestones (final removal is already in s["x"])
                            if idx_ev < len(lc) - 1 or not s.get("x"):
                                row = ["rm", ev_d, ev_vi]
                                if ev_flag:
                                    row.extend([None, ev_flag])
                                milestones.append(row)

            # Mid-NEW non-launch constant changes (9 charts)
            if sid in mid_new_cc and d in mid_new_cc[sid]:
                cc_date = mid_new_cc[sid][d]
                if cc_date != versions[12][1]:
                    milestones.append(["cc", cc_date, 12])

            # Genuine notation revisions (skip if on exact chart debut date)
            for nr_date, nr_vi, nr_ev in nr_by_diff.get(d, []):
                if nr_date == c_debut:
                    continue
                row = ["nr", nr_date, nr_vi]
                if nr_ev:
                    row.extend([None, nr_ev])
                milestones.append(row)

            # Genuine designer credit edits
            for nd_date, nd_vi, nd_meta in nd_by_diff.get(d, []):
                milestones.append(["nd", nd_date, nd_vi, nd_meta])

            # WE tag / star changes
            if is_we_only and sid in we_tag_changes:
                for wt in we_tag_changes[sid]:
                    row = ["wt", wt["date"], wt["vi"], wt["meta"]]
                    if wt["evidence"] != "exact":
                        row.append("i")
                    milestones.append(row)

            # Deduplicate by (kind, date, vi) preferring entries with metadata, then sort chronologically
            if milestones:
                by_slot = {}
                for m_row in milestones:
                    while len(m_row) > 3 and m_row[-1] is None:
                        m_row.pop()
                    slot = (m_row[0], m_row[1], m_row[2])
                    if slot not in by_slot or len(m_row) > len(by_slot[slot]):
                        by_slot[slot] = m_row
                c["e"] = sorted(
                    by_slot.values(),
                    key=lambda r: (r[1].split("..")[0], r[2], r[0]),
                )

            c["marks"] = {k: marks[k] for k in sorted(marks, key=int) if marks[k]}

    join_we_revivals(catalog, history_groups, patches)
    # Write updated history packs and catalog pack atomically
    new_pack_names = [
        write_pack(data_dir / f"history{i}", group_data)
        for i, group_data in enumerate(history_groups)
    ]
    catalog["history"] = new_pack_names
    new_index_name = write_pack(data_dir / "catalog", catalog)

    chart_count = sum(len(s["charts"]) for s in songs)
    manifest.update(index=new_index_name, songs=len(songs), charts=chart_count)

    links_path = data_dir / "sdvx-links.json"
    links = json.loads(links_path.read_text("utf-8"))
    ids = {s["id"] for s in songs}
    for sid, rule in patches["weCrossIdRevivals"].items():
        if sid in ids and rule["prevId"] in links:
            links.setdefault(sid, links[rule["prevId"]])
    for merge in patches["mergedSongs"]:
        if merge["from"] in links:
            links.setdefault(merge["into"], links[merge["from"]])
    kept = [f"  {json.dumps(k)}: {json.dumps(v)}" for k, v in sorted(links.items()) if k in ids]
    links_path.write_text("{\n" + ",\n".join(kept) + "\n}\n", encoding="utf-8", newline="\n")

    staged = manifest_path.with_suffix(".tmp")
    staged.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    staged.replace(manifest_path)

    keep = {new_index_name, *new_pack_names}
    for old in {old_index_name, *old_pack_names} - keep:
        (data_dir / old).unlink(missing_ok=True)

    new_size = (data_dir / new_index_name).stat().st_size
    print(
        f"Enriched {len(songs)} songs, {chart_count} charts -> {new_index_name} ({new_size:,} bytes gzipped)"
    )


def songs_by_id_num(songs, target_id):
    for s in songs:
        if s["id"] == target_id:
            return s["num"]
    return target_id


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--patches", type=Path, default=DEFAULT_PATCHES)
    args = parser.parse_args()
    enrich(args.data, args.patches)
