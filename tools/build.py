"""Validate and build the static site. No runtime dependencies."""

import argparse
import gzip
import hashlib
import json
import re
import shutil
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
DATA = SITE / "data"
PATCHES = ROOT / "tools" / "timeline_patches.json"


def packed(name):
    data = (DATA / name).read_bytes()
    assert hashlib.sha256(data).hexdigest()[:12] in name
    return json.loads(gzip.decompress(data))


def version_for_date(versions, day):
    d = day.split("..")[0]
    for i, (_, start, end) in enumerate(versions):
        if start <= d <= end:
            return i
    return 0 if d < versions[0][1] else len(versions) - 1


def check_presence(song, chart, present, versions, april_fools):
    """A version cell exists exactly when the chart was playable during that version."""
    debut = chart.get("r") or song["r"]
    removed = chart.get("x") or song.get("x")
    if song.get("af"):
        spans = [w for w in april_fools if w[0] >= debut]
        spans += [e[1].split("..") for e in chart.get("e", []) if e[0] == "cm"]
        expected = {
            i for i, (_, start, end) in enumerate(versions) if any(a <= end and b >= start for a, b in spans)
        }
        assert present == expected, (chart["id"], sorted(present ^ expected))
        return
    # Removals and restorations may close and reopen the chart in between.
    changes = [(e[1].split("..")[0], e[0]) for e in chart.get("e", []) if e[0] in ("rm", "rs")]
    reissue = song.get("from", [None])[0]
    changes = sorted(c for c in changes if c != (reissue, "rs"))
    if removed and (removed, "rm") not in changes:
        changes.append((removed, "rm"))
    expected, open_from = set(), debut
    for day, kind in [*sorted(changes), ("9999", "rm")]:
        if kind == "rs":
            open_from = day
        elif open_from:
            expected |= {i for i, (_, start, end) in enumerate(versions) if start < day and end >= open_from}
            open_from = None
    assert present == expected, (chart["id"], sorted(present ^ expected))


def validate(database=None):
    m = json.loads((DATA / "manifest.json").read_text())
    db = packed(m["index"])
    versions = db["versions"]
    songs = db["songs"]
    cells = db["cells"]
    charts = {}
    assert len(versions) == m["versions"] and len(songs) == m["songs"]
    assert sorted(v[1] for v in versions) == [v[1] for v in versions]
    for i in range(len(versions)):
        assert (SITE / "assets" / f"v{i}.webp").is_file()
    chunks = [packed(n) for n in db["history"]]
    total_events = 0
    cutoff = versions[-1][2]
    iso_day = re.compile(r"^\d{4}-\d{2}-\d{2}$")
    iso_span = re.compile(r"^\d{4}-\d{2}-\d{2}(\.\.\d{4}-\d{2}-\d{2})?$")
    song_ids = {s["id"] for s in songs}
    assert len(song_ids) == len(songs) and len({s["num"] for s in songs}) == len(songs), "One row per song"
    is_enriched = "aprilFools" in db or any("r" in s for s in songs)
    if database is None:
        assert is_enriched, "Production build requires enriched chart timestamps (run tools/enrich_timeline.py)"
    for s in songs:
        total_events += len(chunks[s["group"]][s["id"]])
        assert s["title"]
        if is_enriched:
            assert iso_day.match(s.get("r", "")) and s["r"] <= cutoff, s["id"]
            if "x" in s:
                assert iso_day.match(s["x"]) and s["r"] < s["x"] <= cutoff, s["id"]
            if "from" in s:
                assert iso_day.match(s["from"][0]) and s["from"][0] <= cutoff, s["id"]
                assert s["from"][1] in song_ids, (s["id"], s["from"])
        if s["cover"]:
            assert (DATA / "jackets" / f"{s['cover']}.webp").is_file()
        assert len({c["d"] for c in s["charts"]}) == len(s["charts"]), f"One row per difficulty: {s['id']}"
        for c in s["charts"]:
            assert c["id"] not in charts
            if is_enriched:
                c_debut = c.get("r") or s["r"]
                assert iso_day.match(c_debut) and c_debut <= cutoff, c["id"]
                if "x" in c:
                    assert iso_day.match(c["x"]) and c_debut < c["x"] <= cutoff, c["id"]
                seen_milestones = set()
                for ev in c.get("e", []):
                    assert iso_span.match(ev[1]), (c["id"], ev)
                    parts = ev[1].split("..")
                    assert parts[0] <= parts[-1] <= cutoff, (c["id"], ev)
                    assert 0 <= ev[2] < len(versions) and ev[2] == version_for_date(versions, ev[1]), (c["id"], ev)
                    slot = (ev[0], ev[1])
                    assert slot not in seen_milestones, (c["id"], ev)
                    seen_milestones.add(slot)
            runs = c["cells"]
            starts = runs[::2]
            assert len(runs) % 2 == 0 and starts == sorted(set(starts))
            assert all(0 <= i < len(versions) for i in starts)
            decoded = {}
            val = 0
            changes = dict(zip(starts, runs[1::2]))
            present = set()
            for i, version in enumerate(versions):
                val = changes.get(i, val)
                if val:
                    decoded[version[0]] = cells[val]
                    if cells[val][0] == "present":
                        present.add(i)
            if is_enriched and present:
                check_presence(s, c, present, versions, db["aprilFools"])
            assert {cell[4] for cell in decoded.values() if cell[4]} <= set(c["designers"])
            charts[c["id"]] = decoded
    assert len(charts) == m["charts"]
    if database:
        patches = json.loads(PATCHES.read_text("utf-8"))
        merged = {m["from"]: m["into"] for m in patches["mergedSongs"]}
        cleared = set(patches["aprilFoolsSongs"])
        by_song = {(s["id"], c["d"]): charts[c["id"]] for s in songs for c in s["charts"]}
        conn = sqlite3.connect(Path(database).resolve().as_uri() + "?mode=ro", uri=True)
        designer = "coalesce(nullif(trim(ch.notes_designer), ''), c.creator)"
        for table, difficulty, fields in [
            (
                "chart_versions",
                "ch.difficulty",
                f"selected_hundredths,null,constant_status,{designer},display_level",
            ),
            ("worlds_end_versions", "'WE'", f"stars,tag,null,{designer},null"),
        ]:
            for song, diff, version, *cell in conn.execute(
                f"""select ch.identity,{difficulty},version,state,{fields} from {table} ch
                    left join c2s_sections c on c.sha256 = ch.c2s_sha256"""
            ):
                if cell[0] != "present" or song in cleared:
                    continue  # Repaired from verified dates instead of the snapshot
                assert by_song[merged.get(song, song), diff][version] == cell, (song, diff, version, cell)
        conn.close()
    print(
        f"{len(songs)} songs, {len(charts)} charts, {sum(map(len, charts.values()))} chart snapshots, {total_events} history events verified"
    )


def build():
    out = ROOT / "dist"
    out.mkdir(exist_ok=True)
    for stale in [
        *out.glob("style-*.css"),
        *out.glob("app-*.js"),
        *out.glob("dates-*.js"),
        *(out / "data").glob("catalog-*.json*"),
        *(out / "data").glob("history*.json.gz"),
    ]:
        stale.unlink(missing_ok=True)
    html = (SITE / "index.html").read_text("utf-8-sig")
    names = {}
    for filename in ["style.css", "dates.js", "app.js"]:
        source = SITE / filename
        content = source.read_bytes()
        if filename == "app.js":
            assert content.count(b'"./dates.js"') == 1
            content = content.replace(b'"./dates.js"', f'"./{names["dates.js"]}"'.encode())
        name = f"{source.stem}-{hashlib.sha256(content).hexdigest()[:12]}{source.suffix}"
        (out / name).write_bytes(content)
        names[filename] = name
        html = html.replace(f'"{filename}"', f'"{name}"')
    for dirname in ["assets", "data"]:
        shutil.copytree(SITE / dirname, out / dirname, dirs_exist_ok=True)
    manifest_path = out / "data" / "manifest.json"
    manifest = json.loads(manifest_path.read_text("utf8"))
    index_name = manifest["index"]
    catalog = packed(index_name)
    links = json.loads((DATA / "sdvx-links.json").read_text("utf8"))
    for song in catalog["songs"]:
        if song["id"] in links:
            song["sdvx"] = links[song["id"]]
    raw = json.dumps(catalog, ensure_ascii=False, separators=(",", ":")).encode()
    plain_name = f"catalog-{hashlib.sha256(raw).hexdigest()[:12]}.json"
    (out / "data" / plain_name).write_bytes(raw)
    (out / "data" / (plain_name + ".gz")).write_bytes(gzip.compress(raw, mtime=0))
    (out / "data" / index_name).unlink(missing_ok=True)
    manifest["index"] = plain_name
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", "utf8")
    html = html.replace(
        'id="catalog"', f'id="catalog" href="data/{plain_name}"',
    )
    (out / "index.html").write_text(html, "utf8")
    (out / ".nojekyll").touch()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--database")
    args = parser.parse_args()
    validate(args.database)
    build()
