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
            assert page.locator(".song").count() == 4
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
            assert page.locator(".mini tbody tr").first.locator("td").first.get_attribute("title") == "Techno Kitchen"
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")
            page.locator("#q").fill("")
            page.emulate_media(reduced_motion="reduce")
            page.locator("#q").fill("Sinfonie Nr. 9 d-moll op. 125")
            tutorials = page.locator(".block").filter(has=page.locator(".song"))
            assert tutorials.count() == 4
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
            assert "标级 15+" in page.locator(".cell").get_attribute("title")
            page.locator("#q").fill("シル・ヴ・プレジデント")
            assert page.locator(".cell").inner_text() == "14.5"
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
            # Verify dual-difficulty visible micro-tags & responsive keyboard-accessible trajectory SVG
            page.locator("#filters").click()
            page.locator("#q").fill("Trackless wilderness")
            badges = page.locator(".block").first.locator(".badge").all_text_contents()
            assert "MAS·旧" in badges and "MAS·新" in badges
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
            page.keyboard.press("Escape")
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
