"""Browser smoke test. Run after tools/build.py, or pass --url to test Pages."""

import argparse
import functools
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import perf_counter
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check_touch(page, viewport):
    session = page.context.new_cdp_session(page)
    box = viewport.bounding_box()
    x, y = round(box["x"] + 220), round(box["y"] + 130)

    def touch(kind, *points):
        session.send("Input.dispatchTouchEvent", {
            "type": kind,
            "touchPoints": [
                {"x": px, "y": py, "id": i} for i, (px, py) in enumerate(points)
            ],
        })

    viewport.evaluate("v => v.scrollTo(0, 0)")
    touch("touchStart", (x, y))
    touch("touchMove", (x - 55, y - 65))
    touch("touchEnd")
    assert viewport.evaluate("v => v.scrollLeft >= 50 && v.scrollTop >= 60")
    touch("touchStart", (x - 40, y), (x + 40, y))
    touch("touchMove", (x - 60, y), (x + 60, y))
    touch("touchEnd")
    assert page.locator("#zoomReset").inner_text() == "150%"
    page.locator("#zoomReset").click()
    assert page.locator("#zoomReset").inner_text() == "100%"
    session.detach()


def exercise(url):
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for width, height in [(1440, 900), (390, 844)]:
            page = browser.new_page(
                viewport={"width": width, "height": height}, has_touch=width < 760
            )
            errors = []
            history_requests = []
            gz_requests = []
            page.on("request", lambda request: history_requests.append(request.url)
                    if "/data/history" in request.url else None)
            page.on("request", lambda request: gz_requests.append(request.url)
                    if request.url.endswith(".gz") else None)
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            start = perf_counter()
            page.goto(url)
            page.wait_for_selector(".song")
            load = perf_counter() - start
            print(
                width,
                "initial matrix:",
                round(load, 2),
                "s",
                page.locator("#count").inner_text(),
            )
            initial_values = page.locator(".cell.released,.cell.first")
            assert initial_values.count() and initial_values.locator("i").count() == 0
            assert all(not text.startswith(("+", "＋", "◇")) for text in initial_values.all_text_contents())
            viewport = page.locator("#viewport")
            viewport.scroll_into_view_if_needed()
            assert viewport.evaluate("v => getComputedStyle(v).scrollbarWidth") == "none"
            assert page.locator(".hero,#wall").count() == 0
            assert viewport.bounding_box()["height"] > height * 0.60
            assert page.evaluate("""() => {
                const root = document.scrollingElement;
                return root.scrollHeight === root.clientHeight &&
                  document.querySelector('.foot').getBoundingClientRect().bottom <= innerHeight;
            }""")
            assert page.locator("#sort option:checked").inner_text() == "默认排序"
            assert page.locator("#stats,#guide,#compare,#change").count() == 0
            box = page.locator(".song").first.bounding_box()
            x, y = box["x"] + 90, box["y"] + 55
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x - 65, y - 50, steps=5)
            page.mouse.up()
            assert viewport.evaluate("v => v.scrollLeft >= 60 && v.scrollTop >= 45")
            assert not page.locator("dialog").is_visible()
            if width < 760:
                check_touch(page, viewport)
            else:
                page.keyboard.down("Control")
                page.mouse.wheel(0, -120)
                page.keyboard.up("Control")
                page.wait_for_function("document.querySelector('#zoomReset').textContent !== '100%'")
                page.locator("#zoomReset").click()
            page.locator("#zoomIn").click()
            assert page.locator("#zoomReset").inner_text() == "115%"
            viewport.evaluate("v => v.scrollTo(650, 70000)")
            page.wait_for_function("document.querySelector('.block').offsetTop > 50000")
            box = viewport.bounding_box()
            assert abs(page.locator(".song").first.bounding_box()["x"] - box["x"]) < 2
            assert abs(page.locator("#head").bounding_box()["y"] - box["y"]) < 2
            pin = page.locator(".song-cell").first.bounding_box()
            for selector in (".diffhead", ".block > .badge"):
                frozen = page.locator(selector).first.bounding_box()
                assert abs(frozen["x"] - (pin["x"] + pin["width"])) < 2
                assert frozen["x"] + frozen["width"] < box["x"] + box["width"]
            assert page.locator(".cell").count() < 1400
            page.locator("#zoomReset").click()
            viewport.evaluate("v => v.scrollTo(0, 0)")
            page.wait_for_function("document.querySelector('.block').offsetTop === 0")
            initial = page.locator(".song").first.bounding_box()["x"]
            viewport.evaluate("(v)=>v.scrollLeft=650")
            page.wait_for_timeout(100)
            assert abs(page.locator(".song").first.bounding_box()["x"] - initial) < 2
            viewport.evaluate("(v)=>v.scrollTop=70000")
            page.wait_for_timeout(150)
            assert page.locator(".cell").count() < 1400
            assert (
                page.locator("#head").bounding_box()["y"]
                >= viewport.bounding_box()["y"] - 2
            )
            viewport.evaluate("(v)=>{v.scrollLeft=0;v.scrollTop=0}")
            page.wait_for_timeout(80)
            page.locator("#q").fill("World Vanquisher")
            page.wait_for_function(
                "document.querySelector('.song strong')?.textContent==='World Vanquisher'"
            )
            assert page.locator(".song").count() > 0
            song_cell = page.locator(".song-cell").first
            links = song_cell.locator(".song-links a")
            for link, destination in zip(links.all(), [
                "https://wikiwiki.jp/chunithmwiki/World%20Vanquisher",
                "https://sdvx.in/chunithm/_/viewer.php?id=03038&diff=mst",
            ], strict=True):
                assert link.get_attribute("href") == destination
                assert link.get_attribute("target") == "_blank"
            wiki, score = [link.bounding_box() for link in links.all()]
            assert abs(wiki["x"] - score["x"]) < 1
            assert wiki["y"] + wiki["height"] <= score["y"]
            page.context.route("https://sdvx.in/**", lambda route: route.fulfill(body="SDVX.IN"))
            with page.expect_popup() as popup:
                links.nth(1).click()
            popup.value.wait_for_load_state()
            assert popup.value.url == links.nth(1).get_attribute("href")
            popup.value.close()
            assert not page.locator("dialog").is_visible()
            page.locator(".song").first.click()
            page.wait_for_selector("dialog[open] .mini")
            assert page.locator(".mini tbody tr").count() == 22
            assert page.locator("#detail > :last-child").evaluate(
                "element => element.classList.contains('mini')"
            )
            assert page.locator("#events,#eventCount,.event").count() == 0
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")
            page.wait_for_timeout(400)
            page.locator("#q").fill("xyzzynothing")
            assert page.locator(".empty").is_visible()
            page.locator("#q").fill("")
            page.locator('#diff [data-d="WE"]').click()
            assert "★" in page.locator("#body").inner_text()
            height_without_filters = viewport.bounding_box()["height"]
            page.locator("#filters").click()
            assert 250 < viewport.bounding_box()["height"] < height_without_filters
            assert page.evaluate("document.scrollingElement.scrollHeight === innerHeight")
            page.locator("#reset").click()
            page.locator("#ver").select_option("20")
            assert page.locator(".vhead").count() == 1
            page.locator("#ver").select_option("0")
            page.locator("#q").fill("情熱大陸")
            page.locator('#diff [data-d="EXP"]').click()
            page.locator("#min").fill("8.3")
            page.locator("#max").fill("8.3")
            assert page.locator(".cell").first.inner_text() == "8.3"
            page.locator("#reset").click()
            page.locator("#min").fill("14")
            page.locator("#max").fill("15")
            assert page.locator(".cell").count() > 0
            page.locator("#reset").click()
            ignore = page.get_by_role("switch", name="忽略未实装版本")
            assert not ignore.is_checked()
            page.locator("#q").fill("Dual Fractal")
            headers = page.locator(".vhead strong")
            assert headers.count() == 22
            ignore.check()
            assert 0 < headers.count() < 22
            assert headers.first.inner_text() == "STAR PLUS"
            assert "—" not in page.locator(".cell").all_text_contents()
            page.locator("#q").fill("Sinfonie Nr. 9 d-moll op. 125")
            assert headers.count() == 0
            assert page.locator(".song").count() == 2
            assert page.locator(".diffhead").is_visible()
            ignore.uncheck()
            assert headers.count() == 22
            ignore.check()
            page.locator("#reset").click()
            assert not ignore.is_checked() and headers.count() == 22
            page.locator("#filters").click()
            page.locator("#q").fill("天体観測")
            page.locator(".song").first.click()
            page.wait_for_function("document.querySelector('dialog[open] h2')?.textContent === '天体観測'")
            assert "Techno Kitchen" in page.locator(".detailmeta").first.inner_text()
            first_td_title = page.locator(".mini tbody tr").first.locator("td").first.get_attribute("title")
            assert first_td_title and "Techno Kitchen" in first_td_title and "2015-07-16" in first_td_title
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")
            page.locator("#q").fill("")
            page.emulate_media(reduced_motion="reduce")
            page.locator("#q").fill("Sinfonie Nr. 9 d-moll op. 125")
            tutorials = page.locator(".block").filter(has=page.locator(".song"))
            assert tutorials.count() == 2
            for block in tutorials.all():
                values = block.locator(".cell").all_text_contents()
                assert values and set(values) == {"-"}
                block.locator(".song").click()
                page.wait_for_selector("dialog[open] .mini")
                values = page.locator("dialog .mini td").all_text_contents()
                assert values and set(values) == {"-"}
                page.keyboard.press("Escape")
                page.wait_for_function("!document.querySelector('dialog').open")
            page.locator("#q").fill("")
            page.evaluate("window.scrollTo(0,0)")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            assert not errors, errors
            assert not history_requests, history_requests
            assert not gz_requests, gz_requests
            assert page.locator("#coverage").inner_text() == "日服 · MATE"
            assert page.locator("#coverage").get_attribute("title") == "收录至 2026-12-09"
            page.locator("#filters").click()
            page.locator("#ver").select_option(label="MATE")
            page.locator("#q").fill("星界のプレアデス")
            page.locator('#diff [data-d="ULT"]').click()
            assert page.locator(".cell").inner_text() == "15.6"
            pleiades_title = page.locator(".cell").get_attribute("title") or ""
            assert "标级 15+" in pleiades_title and "首次收录 2026-11-26" in pleiades_title
            page.locator("#q").fill("シル・ヴ・プレジデント")
            assert page.locator(".cell").inner_text() == "14.5"
            assert "首次收录 2026-10-22" in (page.locator(".cell").get_attribute("title") or "")
            page.locator("#q").fill("Aleph-0")
            page.locator('#diff [data-d="WE"]').click()
            assert page.locator(".cell").inner_text() == "両★3"
            assert page.locator(".score-link").get_attribute("href") == (
                "https://sdvx.in/chunithm/_/viewer.php?id=317&diff=we"
            )
            page.wait_for_function("document.querySelector('.song img.cover').naturalWidth > 0")
            # Verify single-row WCAG target size (>= 24x24px) on WE row links
            single_link_box = page.locator(".single .score-link").first.bounding_box()
            assert single_link_box is not None
            assert single_link_box["width"] >= 24 and single_link_box["height"] >= 24
            # Verify new filters: availability (exact 93 genuine MATE debuts), displayLevel, deltaKind
            page.locator("#reset").click()
            page.locator("#availability").select_option("latestNew")
            assert page.locator("#count").inner_text().startswith("93 首曲目")
            page.locator("#availability").select_option("")
            page.locator("#displayLevel").select_option("15+")
            assert page.locator("#filterBadge").inner_text() == "1"
            assert page.locator(".song").count() > 0
            page.locator("#deltaKind").select_option("changedNonNew")
            assert page.locator("#filterBadge").inner_text() == "2"
            page.locator("#reset").click()
            assert page.locator("#filterBadge").is_hidden()
            # Verify one row per chart across the NEW rescale & responsive keyboard-accessible trajectory SVG
            page.locator("#filters").click()
            page.locator("#q").fill("Trackless wilderness")
            badges = page.locator(".block").first.locator(".badge").all_text_contents()
            assert badges == ["BAS", "ADV", "EXP", "MAS"]
            new_mas = page.locator('.block').first.locator('.cell[data-ci="3"][data-vi="12"]')
            assert "14.7" in new_mas.inner_text() and "+0.9" in (new_mas.get_attribute("title") or "")
            page.locator(".song").first.click()
            page.wait_for_selector("dialog[open] .traj-svg")
            assert page.locator("dialog .traj-pt-label").count() >= 3
            assert page.locator("dialog .traj-chains .traj-step").count() >= 4
            traj_vb = page.locator("dialog .traj-svg").get_attribute("viewBox")
            assert traj_vb is not None
            vb_w = float(traj_vb.split()[2])
            if width < 760:
                assert vb_w < 420
            else:
                assert vb_w > 500
            initial_readout = page.locator(".traj-readout").inner_text()
            page.locator("dialog .traj-svg").focus()
            page.keyboard.press("ArrowLeft")
            assert page.locator(".traj-readout").inner_text() != initial_readout
            # Clickable Notes Designer chip filters matrix and closes modal cleanly
            page.locator("dialog .nd-chip").first.click()
            page.wait_for_function("!document.querySelector('dialog').open")
            assert page.locator("#q").input_value() != ""
            assert page.locator(".song").count() > 0
            page.locator("#quickReset").click()
            assert page.locator("#q").input_value() == ""
            # Verify chart-specific timestamps: BEMANI revival + mid-NEW const date, late-OPT SUN debut, ULT general open, retired & April Fools WE
            page.locator("#q").fill("凛として咲く花の如く")
            assert page.locator(".cell.restored").count() >= 4
            page.locator(".song").first.click()
            page.wait_for_function("document.querySelector('dialog[open] h2')?.textContent === '凛として咲く花の如く'")
            kpis_text = page.locator("dialog .dossier-kpis").inner_text()
            assert "2016-08-25" in kpis_text and "2021-12-09" in kpis_text
            ult_card = page.locator("dialog .detailmeta.ULT").inner_text()
            assert "追加 2021-12-09" in ult_card
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")

            page.locator("#q").fill("Alice's Suitcase")
            debut_cell = page.locator('.cell.first[data-vi="14"][data-ci="3"]')
            assert debut_cell.inner_text() not in ("", "—")
            assert "首次收录 2023-03-23" in (debut_cell.get_attribute("title") or "")
            page.locator(".song").first.click()
            page.wait_for_function("document.querySelector('dialog[open] h2')?.textContent === \"Alice's Suitcase\"")
            assert "SUN · 2023-03-23" in page.locator("dialog .dossier-kpis").inner_text()
            assert "8 / 22" in page.locator("dialog .dossier-kpis").inner_text()
            assert page.locator("dialog .mini tbody tr:not(.row-collapsed)").count() == 8
            assert "'23-03-23" in page.locator('dialog .mini tr[data-vi="14"]').inner_text()
            if width < 760:
                mini_w = page.locator("dialog .mini").evaluate("el => el.clientWidth")
                th_w = page.locator("dialog .mini tbody th").first.evaluate("el => el.offsetWidth")
                assert th_w <= mini_w * 0.42
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")

            page.locator("#q").fill("Angel dust")
            page.locator('#diff [data-d="WE"]').click()
            page.locator(".song").first.click()
            page.wait_for_selector("dialog[open] .detailmeta.WE")
            assert "狂★4→狂★5" in page.locator("dialog .detailmeta.WE").inner_text()
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")

            page.locator("#q").fill("#8306")
            page.locator(".song").first.click()
            page.wait_for_selector("dialog[open] .detailmeta.WE")
            assert page.locator("dialog .cdate-tag.tag-rs").count() == 1
            assert "复活" not in page.locator("dialog .dossier-kpis").inner_text()
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")
            page.locator('#diff [data-d=""]').click()

            page.locator("#q").fill("Teriqma")
            page.locator(".song").first.click()
            page.wait_for_function("document.querySelector('dialog[open] h2')?.textContent === 'Teriqma'")
            teriqma_ult = page.locator("dialog .detailmeta.ULT").inner_text()
            assert "追加 2025-09-13" in teriqma_ult and "通常开放 2025-10-30" in teriqma_ult
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")

            page.locator("#q").fill("Help me, あーりん！")
            page.locator('#diff [data-d="WE"]').click()
            page.locator(".song").first.click()
            page.wait_for_selector("dialog[open] .detailmeta.WE")
            assert "愚人节限定" in page.locator("#modalCrumb").inner_text()
            assert page.locator("dialog .cdate-tag.tag-af").count() == 11
            assert "课程 / 段位可玩 2017-05-11～2022-10-12" in page.locator("dialog .detailmeta.WE").inner_text()
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")

            # A yearly chart is blank between April Fools events and marked as restored afterwards
            page.locator("#q").fill("#8146")
            assert [page.locator(f'.cell[data-vi="{v}"]').inner_text() for v in (11, 13)] == ["—", "—"]
            for v in (12, 14):
                assert "restored" in (page.locator(f'.cell[data-vi="{v}"]').get_attribute("class") or "")
            page.locator('#diff [data-d=""]').click()

            # Songs once split by artist credit, revival or music ID are single rows again
            for query, title in [("#343", "Daydream café"), ("ノマ", "Brain Power"), ("#723", "GO"), ("#808", "GO")]:
                page.locator("#q").fill(query)
                titles = page.locator(".song strong").all_text_contents()
                assert titles.count(title) == 1, (query, titles)
            page.locator(".song").first.click()
            page.wait_for_function("document.querySelector('dialog[open] h2')?.textContent === 'GO'")
            go = page.locator("dialog").inner_text()
            assert "2019-04-11" in go and "通常开放 2019-06-06" in go and "2021-11-04" in go and "#723" in go
            assert "2019-10-24 删除" not in go
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")

            # A mid-version removal keeps its constant and shows when it left
            page.locator("#q").fill("Dig Delight!")
            gone = page.locator('.cell.mid-removed[data-vi="18"][data-ci="3"]')
            assert gone.inner_text() == "12.7"
            assert "版本中途删除 2025-04-10" in (gone.get_attribute("title") or "")

            page.locator("#quickReset").click()
            total = page.locator("#count").inner_text()
            assert total.startswith("2,316 首曲目"), total
            page.locator("#filters").click()
            counts = []
            for state in ("active", "archived"):
                page.locator("#availability").select_option(state)
                counts.append(int(page.locator("#count").inner_text().split()[0].replace(",", "")))
            assert sum(counts) == 2314, counts
            page.locator("#availability").select_option("")
            page.locator("#filters").click()
            page.locator("#q").fill("2026-11-26")
            assert page.locator(".song").count() >= 4
            page.locator("#quickReset").click()
            # Verify Era Quick-Jump round-trip (MATE -> NEW -> 初代) & keyboard cell inspection
            page.locator('#eraJumps [data-era="21"]').click()
            assert page.locator('#eraJumps [data-era="21"]').get_attribute("aria-pressed") == "true"
            page.locator('#eraJumps [data-era="12"]').click()
            assert page.locator('#eraJumps [data-era="12"]').get_attribute("aria-pressed") == "true"
            page.locator('#eraJumps [data-era="0"]').click()
            page.wait_for_function("document.querySelector('#viewport').scrollLeft === 0")
            viewport.focus()
            page.keyboard.press("Enter")
            assert page.locator("#cellInspector").is_visible()
            page.keyboard.press("ArrowRight")
            assert page.locator(".cell-selected").first.get_attribute("data-vi") == "1"
            page.keyboard.press("Enter")
            page.wait_for_selector("dialog[open] .mini")
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")
            assert page.evaluate("document.activeElement?.id === 'viewport'")
            page.keyboard.press("Space")
            assert page.locator("#cellInspector").is_hidden()
            # Verify vertical draggable fisheye index rail & floating song preview
            v_index = page.locator("#vIndex")
            assert v_index.is_visible()
            vbox = v_index.bounding_box()
            assert vbox is not None
            vx, vy = vbox["x"] + vbox["width"] / 2, vbox["y"] + vbox["height"] * 0.45
            page.mouse.move(vx, vy)
            page.mouse.down()
            page.mouse.move(vx, vbox["y"] + vbox["height"] * 0.55, steps=4)
            assert page.locator("#vPreview").is_visible()
            assert page.locator("#vPreview .vp-focus").count() == 1
            assert page.locator("#vNodes .v-peak").count() >= 1
            assert viewport.evaluate("v => v.scrollTop > 20000")
            page.mouse.up()
            page.mouse.move(10, 10)
            viewport.evaluate("v => v.scrollTo(0, 0)")
            page.wait_for_timeout(80)
            out = ROOT / "test-results"
            out.mkdir(exist_ok=True)
            page.screenshot(path=str(out / f"{width}.png"))
            page.set_viewport_size({"width": 844, "height": 390})
            assert page.evaluate("document.querySelector('header').scrollWidth <= innerWidth")
            repo_box = page.locator(".repo").bounding_box()
            assert repo_box is not None and repo_box["x"] + repo_box["width"] <= 844
            page.locator("#filters").click()
            assert viewport.bounding_box()["height"] > 100
            page.locator("#reset").scroll_into_view_if_needed()
            assert page.locator("#tools").evaluate("form => form.scrollTop > 0")
            assert page.evaluate("document.scrollingElement.scrollHeight === innerHeight")
            zoom_button = page.locator("#zoomIn").bounding_box()
            assert zoom_button["y"] + zoom_button["height"] <= 390
            page.close()
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url")
    args = parser.parse_args()
    if args.url:
        exercise(args.url)
    else:
        with ThreadingHTTPServer(
            ("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT / "dist"))
        ) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                exercise(f"http://127.0.0.1:{server.server_port}/")
            finally:
                server.shutdown()
