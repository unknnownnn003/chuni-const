"""Apply the last four Mate OPTs to the existing JP catalog."""

import argparse
import gzip
import hashlib
import json
import xml.etree.ElementTree as ET
from datetime import date
from pathlib import Path

from export import write_jacket, write_pack

DIFFICULTIES = ("BAS", "ADV", "EXP", "MAS", "ULT", "WE")
# Release dates verified against the Japanese announcements. A111 was held back
# during maintenance, and A102 also adds a chart to a song released in 2022.
RELEASES = {
    "A102": "2026-10-22",  # https://info-chunithm.sega.jp/12772/
    "A103": "2026-10-29",  # https://info-chunithm.sega.jp/13029/
    "A111": "2026-11-26",  # https://info-chunithm.sega.jp/13043/
    "A112": "2026-11-26",  # https://info-chunithm.sega.jp/13060/
}
BASE_END = "2026-10-08"
MATE_END = "2026-12-09"  # https://info-chunithm.sega.jp/12901/


def read_pack(path):
    return json.loads(gzip.decompress(path.read_bytes()))


def chart_data(directory, music, fumen):
    slot = int(fumen.findtext("type/id"))
    difficulty = DIFFICULTIES[slot]
    filename = fumen.findtext("file/path")
    designer = (fumen.findtext("notesDesigner") or "").strip()
    if not designer:
        with (directory / filename).open(encoding="utf-8-sig") as chart:
            for line in chart:
                if line.startswith("CREATOR\t"):
                    designer = line.split("\t", 1)[1].strip()
                    break
                if not line.strip() or line.startswith("TIL\t"):
                    break
    if difficulty == "WE":
        stars = (int(music.findtext("starDifType")) + 1) // 2
        return slot, [
            "present",
            stars,
            music.findtext("worldsEndTagName/str"),
            None,
            designer or None,
            None,
        ]
    level = int(fumen.findtext("level"))
    decimal = int(fumen.findtext("levelDecimal"))
    label = f"{level}{'+' if level >= 7 and decimal >= 50 else ''}"
    return slot, [
        "present",
        level * 100 + decimal,
        None,
        "hdd_observed",
        designer or None,
        label,
    ]


def record_release(events, kind, released):
    row = [
        kind,
        "MATE",
        released,
        released,
        released,
        "released",
        "availability",
        None,
        "released",
        f"day:{released}",
    ]
    if row not in events:
        events.append(row)


def apply_options(options, out):
    manifest_path = out / "manifest.json"
    manifest = json.loads(manifest_path.read_bytes())
    catalog = read_pack(out / manifest["index"])
    version_index = len(catalog["versions"]) - 1
    version = catalog["versions"][version_index]
    if version[0] != "MATE" or version[2] not in (BASE_END, MATE_END):
        raise ValueError(f"Unexpected latest version: {version}")

    songs, cells, packs = (catalog[k] for k in ("songs", "cells", "history"))
    codes = {tuple(cell): i for i, cell in enumerate(cells) if cell}
    songs_by_id = {s["id"]: s for s in songs}
    active = {}
    for song in songs:
        if any(
            c["cells"] and c["cells"][-1] and cells[c["cells"][-1]][0] == "present"
            for c in song["charts"]
        ):
            if song["num"] in active:
                raise ValueError(f"Ambiguous Mate music ID: {song['num']}")
            active[song["num"]] = song

    history, jackets = {}, {}
    chart_count = manifest["charts"]
    for package, released in RELEASES.items():
        files = sorted((options / package / "music").glob("*/Music.xml"))
        if not files:
            raise ValueError(f"{package} has no Music.xml records under {options}")
        for path in files:
            music = ET.parse(path).getroot()
            number = int(music.findtext("name/id"))
            ex_type = music.findtext("exType")
            identity = f"sdhd:{package}:MATE:{ex_type}:{number}"
            added_song = date.fromisoformat(
                music.findtext("releaseDate")
            ) > date.fromisoformat(BASE_END)
            song = (songs_by_id.get(identity) or active.get(number)) if added_song else active.get(number)
            if not song:
                if not added_song:
                    raise ValueError(f"Cannot match music {number} in {package}")
                source = path.parent / music.findtext("jaketFile/path")
                cover = hashlib.sha256(source.read_bytes()).hexdigest()[:20]
                jackets[cover] = source
                title, artist = (
                    music.findtext("name/str"),
                    music.findtext("artistName/str"),
                )
                aliases = sorted(
                    {music.findtext("sortName")} - {None, "", title, artist}
                )
                song = dict(
                    id=identity,
                    num=number,
                    title=title,
                    artist=artist,
                    genres=[
                        g.text for g in music.findall("genreNames/list/StringID/str")
                    ],
                    cover=cover,
                    aliases=aliases,
                    charts=[],
                    group=len(songs) // 16,
                    r=released,
                )
                songs.append(song)
                songs_by_id[identity] = song
                active[number] = song
            group = song["group"]
            if group not in history:
                history[group] = (
                    read_pack(out / packs[group]) if group < len(packs) else {}
                )
            events = history[group].setdefault(song["id"], [])
            if added_song:
                record_release(events, "SONG", released)

            charts = {c["d"]: c for c in song["charts"]}
            for fumen in music.findall("fumens/MusicFumenData"):
                if (
                    not fumen.findtext("file/path")
                    or fumen.findtext("enable") != "true"
                ):
                    continue
                slot, cell = chart_data(path.parent, music, fumen)
                difficulty = DIFFICULTIES[slot]
                chart = charts.get(difficulty)
                if chart:
                    if not chart["cells"] or cells[chart["cells"][-1]] != cell:
                        raise ValueError(f"Unexpected changed chart: {chart['id']}")
                    if added_song:
                        record_release(events, difficulty, released)
                    continue
                code = codes.setdefault(tuple(cell), len(cells))
                if code == len(cells):
                    cells.append(cell)
                song["charts"].append(
                    dict(
                        id=f"{song['id']}:sdhd:MATE:{number}:{slot}:{difficulty}",
                        d=difficulty,
                        designers=[cell[4]] if cell[4] else [],
                        cells=[version_index, code],
                        marks={str(version_index): ["released"]},
                        **({"r": released} if song.get("r") and song["r"] != released else {}),
                    )
                )
                song["charts"].sort(key=lambda c: DIFFICULTIES.index(c["d"]))
                record_release(events, difficulty, released)
                chart_count += 1

    for cover, source in jackets.items():
        target = out / "jackets" / f"{cover}.webp"
        if not target.exists():
            write_jacket(source, target)
    old_packs = {manifest["index"], *packs}
    for group, events in sorted(history.items()):
        name = write_pack(out / f"history{group}", events)
        if group == len(packs):
            packs.append(name)
        else:
            packs[group] = name
    songs.sort(key=lambda s: (s["num"], s["id"]))
    version[2] = MATE_END
    index = write_pack(out / "catalog", catalog)
    manifest.update(index=index, songs=len(songs), charts=chart_count)
    staged_manifest = manifest_path.with_suffix(".tmp")
    staged_manifest.write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    staged_manifest.replace(manifest_path)
    for name in old_packs - {index, *packs}:
        (out / name).unlink()
    print(f"{len(songs)} songs, {chart_count} charts, MATE through {MATE_END}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "options", type=Path, help="Directory containing A102 through A112"
    )
    parser.add_argument("--out", type=Path, default=Path("site/data"))
    args = parser.parse_args()
    apply_options(args.options, args.out)
