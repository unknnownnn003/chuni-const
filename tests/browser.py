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


def check_momentum(viewport):
    # Replay the same gesture with different input and animation frame intervals.
    distances = viewport.evaluate("""v => {
        const raf = window.requestAnimationFrame;
        let next;
        window.requestAnimationFrame = fn => { next = fn; return 1; };
        v.setPointerCapture = () => {};
        try {
            return [60, 90, 120, 144, 165, 200, 240].map(hz => {
                v.scrollTop = 0;
                const send = (type, ms) => {
                    const e = new PointerEvent(type, {
                        bubbles: true, pointerId: 10, clientY: 400 - ms / 2
                    });
                    Object.defineProperty(e, "timeStamp", {value: ms});
                    v.dispatchEvent(e);
                };
                send("pointerdown", 0);
                for (let i = 1; i <= hz; i++) send("pointermove", i * 1000 / hz);
                send("pointerup", 1000);
                const top = v.scrollTop, start = performance.now();
                if (Math.abs(top - 500) > 1) throw Error("Drag drift at " + hz + " Hz: " + top);
                for (let i = 1; next && i <= hz; i++) {
                    const step = next;
                    next = null;
                    step(start + i * 1000 / hz);
                }
                return v.scrollTop - top;
            });
        } finally {
            delete v.setPointerCapture;
            window.requestAnimationFrame = raf;
            v.scrollTop = 0;
        }
    }""")
    assert min(distances) > 70 and max(distances) - min(distances) <= 1, distances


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
    # Allow the native scroller to cross its gesture threshold before measuring.
    touch("touchMove", (x - 20, y - 24))
    touch("touchMove", (x - 55, y - 65))
    touch("touchMove", (x - 80, y - 95))
    touch("touchEnd")
    page.wait_for_function("""() => {
        const v = document.querySelector("#viewport");
        return v.scrollLeft >= 50 && v.scrollTop >= 60;
    }""")
    assert not page.locator("dialog").is_visible()
    touch("touchStart", (x - 40, y), (x + 40, y))
    touch("touchMove", (x - 60, y), (x + 60, y))
    touch("touchEnd")
    assert page.locator("#zoomReset").inner_text() == "150%"
    page.locator("#zoomReset").click()
    assert page.locator("#zoomReset").inner_text() == "100%"
    session.detach()


def check_date_log(page):
    """The same archive by day: density rail, list of days and feed stay in step."""
    narrow = page.viewport_size["width"] <= 760
    count = page.locator("#count")
    rows = page.locator(".day-row")
    # The current day: a section of the feed, or below its row on narrow screens.
    detail = page.locator("#dayDetail" if narrow else ".day.current")
    current = page.locator(".day-row[aria-current]")
    rail = page.locator("#dayRail")
    feed = page.locator("#dayFeed")

    def today():
        assert current.count() == 1
        day = current.get_attribute("data-day")
        assert rail.get_attribute("aria-valuetext").startswith(day)
        if not narrow:
            assert detail.get_attribute("data-day") == day
        return day

    def feed_offset():
        return detail.evaluate(
            "d => d.getBoundingClientRect().top - d.closest('#dayFeed').getBoundingClientRect().top")

    def listed():
        return rows.evaluate_all("rs => rs.map(r => r.dataset.day)")

    def group(kind):
        return detail.locator(f'.kind[data-kind="{kind}"]')

    def close_dossier():
        page.keyboard.press("Escape")
        page.wait_for_function("() => !document.querySelector('dialog').open")

    page.locator("#viewport").evaluate("v => v.scrollTo(200, 3000)")
    page.locator('#viewSwitch [data-view="date"]').click()
    for hidden in ["#viewport", "#footBar", "#sort"]:
        assert page.locator(hidden).is_hidden(), hidden
    assert count.inner_text() == "314 个日期 · 6,056 条变动", count.inner_text()
    assert "view=date" in page.url
    assert rows.count() == 314 and page.locator(".ver-days").count() == 23
    assert today() == listed()[0] == "2026-12-10"
    kinds = page.locator("#kind option").all_inner_texts()
    assert kinds == ["全部变动（6,056）", "新曲（2,340）", "新谱面（93）", "上调（1,731）", "下调（842）",
                     "复活（25）", "删除（566）", "谱面修正（363）", "其他（96）"], kinds

    # Months repeat at version boundaries and on the open day.
    months = page.locator(".day-row .month").evaluate_all(
        "ms => ms.slice(0, 4).map(m => [m.textContent, getComputedStyle(m).opacity])")
    assert months == [["2026 12月", "1"], ["2026 12月", "1"], ["2026 11月", "1"], ["2026 11月", "0"]], months

    # One bar per day, longest for the busiest one, and the same direction as the list.
    assert page.locator("#railBars i").count() == 314
    assert page.locator("#railBars i.launch").count() == 23
    bars = page.locator("#railBars i").evaluate_all(
        "bs => bs.map(b => [parseFloat(b.style.top), parseFloat(b.style.width)])")
    assert bars[0][0] > bars[-1][0] and max(bars, key=lambda b: b[1])[1] == 100

    rows.nth(2).click()
    assert today() == "2026-11-26"
    assert detail.locator(".entry").count() == 12
    assert "PEACE BREAKER" in detail.inner_text()
    first = detail.locator(".entry").first
    assert first.locator(".entry-side").inner_text().split() == ["MAS", "13.0", "ULT", "15.6"]
    if narrow:
        assert detail.evaluate("d => d.previousElementSibling.dataset.day") == "2026-11-26"
        rows.nth(2).click()
        assert detail.is_hidden()
        rows.nth(2).click()
        assert detail.is_visible()
    else:
        # The feed fills the width, and only days near the viewport have contents.
        stage = page.locator("#dateStage").bounding_box()
        box = feed.bounding_box()
        assert abs(box["x"] + box["width"] - stage["x"] - stage["width"]) < 3
        assert detail.bounding_box()["width"] > box["width"] - 110
        assert page.locator(".day").count() == 314
        assert page.locator(".day:not([data-pending])").count() < 40
        page.wait_for_timeout(200)
        assert abs(feed_offset()) < 3, feed_offset()
        # Date, weekday and version share a baseline.
        assert detail.locator(".day-head").evaluate("""head => {
            const base = el => {
                const mark = document.createElement('i');
                mark.style.cssText = 'display:inline-block;width:1px;height:0';
                el.append(mark);
                const y = mark.getBoundingClientRect().bottom;
                mark.remove();
                return y;
            };
            const ys = ['time', 'small', 'p'].map(s => base(head.querySelector(s)));
            return Math.max(...ys) - Math.min(...ys);
        }""") < 1
        # Scrolling the feed moves the list and the rail along.
        feed.evaluate("f => f.scrollBy(0, 2500)")
        page.wait_for_function("() => document.querySelector('.day.current').dataset.day < '2026-10-29'")
        assert today() < "2026-10-29" and current.is_visible()
        # The version logo stays in view beside its days, on a line that spans them.
        assert page.locator(".ver-span").count() == 23
        span = page.locator(".ver-span.current")
        logo = span.locator(".ver-line img").bounding_box()
        assert 0 <= logo["y"] - box["y"] < 20, (logo, box)
        assert abs(span.locator(".ver-line").bounding_box()["height"] - span.bounding_box()["height"]) < 2
        before = feed.evaluate("f => f.scrollTop")
        page.wait_for_timeout(200)
        assert abs(feed.evaluate("f => f.scrollTop") - before) < 400

    # Arrow keys walk the axis, and the day is kept when the order changes.
    page.locator('.day-row[data-day="2026-11-26"]').click()
    current.focus()
    page.keyboard.press("ArrowDown")
    assert today() == "2026-11-01" and "暂时删除" in detail.inner_text()
    assert page.evaluate("document.activeElement.dataset.day") == "2026-11-01"
    page.keyboard.press("End")
    page.wait_for_timeout(200)
    assert today() == "2015-07-16"
    page.keyboard.press("ArrowUp")
    kept = today()
    page.locator("#dateOrder").click()
    assert today() == kept == listed()[1]
    assert current.evaluate("""r => {
        const row = r.getBoundingClientRect(), box = r.closest('#dayList').getBoundingClientRect();
        return row.top >= box.top && row.bottom <= box.bottom;
    }""")
    page.locator("#dateOrder").click()

    # The rail jumps to the nearest day, by pointer or keyboard.
    box = page.locator("#railBars").bounding_box()
    page.mouse.move(box["x"] + 20, box["y"] + box["height"] / 2)
    assert page.locator("#railTip").inner_text()[:4] in ("2020", "2021")
    page.mouse.down()
    assert today()[:4] in ("2020", "2021"), today()
    page.mouse.move(box["x"] + 20, box["y"] + box["height"] + 6, steps=4)
    page.mouse.up()
    assert today() == "2015-07-16"
    rail.focus()
    page.keyboard.press("Home")
    assert today() == "2026-12-10"
    page.mouse.move(700, 5)

    # Era buttons land on launch days; long groups lead with the hardest charts and expand.
    page.locator('#eraJumps [data-era="12"]').click()
    assert today() == "2021-11-04"
    page.wait_for_function("() => location.search.includes('day=2021-11-04')")
    assert page.locator('#eraJumps [data-era="12"]').get_attribute("aria-pressed") == "true"
    ups = group("up")
    assert ups.locator(".entry").count() == 8
    assert ups.locator(".entry").first.locator(".entry-side").inner_text().split() == [
        "MAS", "14.1", "→", "15.4", "+1.3"]
    ups.locator(".more").click()
    assert ups.locator(".entry").count() == 737 and ups.locator(".more").count() == 0
    detail.locator('[data-goto="gone"]').click()
    assert group("gone").locator("h3").is_visible()
    assert page.evaluate("document.activeElement.parentElement.dataset.kind") == "gone"
    assert today() == "2021-11-04"

    # Going back and forth keeps the matrix position and the day.
    page.locator('#viewSwitch [data-view="matrix"]').click()
    assert page.locator("#viewport").evaluate("v => v.scrollTop") == 3000
    assert "view=" not in page.url and "day=" not in page.url
    page.locator('#viewSwitch [data-view="date"]').click()
    assert today() == "2021-11-04" and current.is_visible()

    # A date query selects days; song queries, kinds and difficulty combine.
    page.locator("#q").fill("2026-11")
    assert listed() == ["2026-11-26", "2026-11-01"]
    page.locator("#q").fill("#343")
    assert listed() == ["2024-06-20", "2023-05-11", "2022-01-20", "2019-10-24", "2017-02-09"]
    page.locator('.day-row[data-day="2023-05-11"]').click()
    group("nr").locator(".entry").click()
    page.wait_for_selector("dialog[open] .mini")
    assert page.locator("#detail .tag-nr").inner_text() == "谱面修正 2023-05-11"
    close_dossier()
    page.wait_for_function("() => document.activeElement.matches('.entry')")
    page.locator("#kind").select_option("down")
    assert count.inner_text() == "1 个日期 · 1 条变动" and "kind=down" in page.url
    assert today() == "2022-01-20"
    entry = group("down").locator(".entry")
    assert entry.locator(".entry-side").inner_text().split() == ["MAS", "11.6", "→", "11.4", "−0.2"]
    assert entry.locator("small").inner_text() == "EXP 8.5→8.0"
    page.locator('#diff [data-d="EXP"]').click()
    assert entry.locator(".entry-side").inner_text().split() == ["EXP", "8.5", "→", "8.0", "−0.5"]
    page.locator("#quickReset").click()
    assert count.inner_text() == "314 个日期 · 6,056 条变动"
    page.locator("#q").fill("no such song")
    assert page.locator("#dayList .empty").is_visible()
    assert page.locator(".entry:visible").count() == 0 and page.locator("#railBars i").count() == 0
    assert rail.get_attribute("aria-valuetext") == "没有日期"

    # Revisions known only to a version window say so; April Fools charts list each run.
    page.locator("#q").fill("#8024")
    page.locator("#kind").select_option("nr")
    page.locator('.day-row[data-day="2017-08-24"]').click()
    assert "只能确定在 2017-08-24～2018-03-07 之间" in detail.inner_text()
    page.locator("#q").fill("#8321")
    page.locator("#kind").select_option("")
    assert today() == "2026-04-01" and "愚人节限时 2026-04-01～2026-05-13" in detail.inner_text()

    # The view, kind, day and query survive a reload.
    page.locator("#q").fill("2026")
    page.locator("#q").fill("2026-11")
    page.locator("#kind").select_option("gone")
    assert today() == "2026-11-01"
    page.locator("#kind").select_option("")
    page.wait_for_function("() => location.search.includes('day=2026-11-01')")
    page.reload(wait_until="networkidle")
    assert today() == "2026-11-01" and listed() == ["2026-11-26", "2026-11-01"]
    assert page.locator('#viewSwitch [data-view="date"]').get_attribute("aria-pressed") == "true"
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.locator("#quickReset").click()
    page.locator('#viewSwitch [data-view="matrix"]').click()
    assert count.inner_text() == "2,342 首曲目 · 8,525 张谱面"


def check_rotation(page):
    page.locator('#viewSwitch [data-view="date"]').click()
    page.wait_for_selector("#dayDetail .entry")
    for width, height in [(844, 390), (667, 375), (568, 320)]:
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_selector("#dayFeed .current .entry")
        assert page.locator("#dayDetail").is_hidden()
        feed = page.locator("#dayFeed").bounding_box()
        assert feed["height"] >= height * 0.70 and feed["width"] >= width * 0.55
        assert page.locator("#dayFeed .current .entry").nth(1).bounding_box()["y"] < height - 40
        assert page.evaluate("document.querySelector('header').scrollWidth <= innerWidth")
    page.locator('.day-row[data-day="2026-11-26"]').click()
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_selector("#dayDetail .entry")
    assert page.locator(".day-row[aria-current]").get_attribute("data-day") == "2026-11-26"
    assert "PEACE BREAKER" in page.locator("#dayDetail").inner_text()


def exercise(url):
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for width, height in [(1440, 900), (390, 844)]:
            page = browser.new_page(
                viewport={"width": width, "height": height}, has_touch=width < 760
            )
            errors = []
            history_requests = []
            data_requests = []
            page.on("request", lambda request: history_requests.append(request.url)
                    if "/data/history" in request.url else None)
            page.on("request", lambda request: data_requests.append(request.url)
                    if "/data/" in request.url and "/jackets/" not in request.url else None)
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
            if width == 1440:
                check_momentum(page.locator("#viewport"))
            initial_values = page.locator(".cell.released,.cell.first")
            assert initial_values.count() and initial_values.locator("i").count() == 0
            assert all(not text.startswith(("+", "＋", "◇")) for text in initial_values.all_text_contents())
            viewport = page.locator("#viewport")
            viewport.scroll_into_view_if_needed()
            assert viewport.evaluate("v => getComputedStyle(v).scrollbarWidth") == "none"
            assert page.locator(".hero,#wall").count() == 0
            assert viewport.bounding_box()["height"] > height * 0.60
            if width == 390:
                third = page.locator(".vhead").nth(2).bounding_box()
                assert third["x"] + third["width"] <= viewport.bounding_box()["x"] + viewport.bounding_box()["width"]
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
            # One small scroll changes the window but keeps the overlapping rows.
            kept = page.locator(".block").nth(2).element_handle()
            viewport.evaluate("v => v.scrollTop = 350")
            page.wait_for_function("document.querySelector('.block').offsetTop > 0")
            assert kept.evaluate("row => row.isConnected")
            viewport.evaluate("v => v.scrollTop = 0")
            page.wait_for_function("document.querySelector('.block').offsetTop === 0")
            assert kept.evaluate("row => row.isConnected")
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
            assert page.locator(".mini tbody tr").count() == 23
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
            assert headers.count() == 23
            ignore.check()
            assert 0 < headers.count() < 23
            assert headers.first.inner_text() == "STAR PLUS"
            assert "—" not in page.locator(".cell").all_text_contents()
            page.locator("#q").fill("Sinfonie Nr. 9 d-moll op. 125")
            assert headers.count() == 0
            assert page.locator(".song").count() == 2
            assert page.locator(".diffhead").is_visible()
            ignore.uncheck()
            assert headers.count() == 23
            ignore.check()
            page.locator("#reset").click()
            assert not ignore.is_checked() and headers.count() == 23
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
            assert data_requests == [page.locator("#catalog").evaluate("el => el.href")], data_requests
            assert data_requests[0].endswith(".json"), data_requests
            assert page.locator("#coverage").inner_text() == "日服 · MATE PLUS"
            assert page.locator("#coverage").get_attribute("title") == "收录至 2026-12-10"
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
            # Verify new filters: availability (exact 29 genuine MATE PLUS debuts), displayLevel, deltaKind
            page.locator("#reset").click()
            page.locator("#availability").select_option("latestNew")
            assert page.locator("#count").inner_text().startswith("29 首曲目")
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
            # The curve and the list of numbers take turns.
            plot, numbers = page.locator("dialog .traj-svg"), page.locator("dialog .traj-chains")
            assert plot.is_visible() and numbers.is_hidden()
            page.locator("dialog .traj-seg button", has_text="数字").click()
            assert plot.is_hidden() and numbers.is_visible()
            assert numbers.locator(".traj-step").count() >= 4
            numbers.locator(".traj-step.step-up").first.click()
            assert "2021-11-04" in page.locator(".traj-readout").inner_text()
            # A chart copies as one line, whether selected by dragging or as a whole.
            copied = """() => new Promise(done => {
                document.addEventListener('copy', e => setTimeout(() => done(e.clipboardData.getData('text/plain'))),
                                          {once: true, capture: true});
                document.addEventListener('copy', e => done(e.clipboardData.getData('text/plain')), {once: true});
                document.execCommand('copy');
            })"""
            row = numbers.locator(".traj-chain-row", has_text="MAS")
            row.evaluate("r => getSelection().selectAllChildren(r)")
            line = page.evaluate(copied)
            assert line == "MAS CRYS 13.9 → CRYS+ ▼13.8 → NEW ▲14.7 → NEW+ ▲14.8 → VERSE ▲14.9", repr(line)
            numbers.evaluate("n => getSelection().selectAllChildren(n)")
            assert page.evaluate(copied).split("\n") == ["EXP CRYS 11.9", line]
            page.evaluate("getSelection().removeAllRanges()")
            page.locator("dialog .traj-seg button", has_text="曲线").click()
            assert plot.is_visible() and numbers.is_hidden()
            # Constants jump on a day: the line only runs level or straight up and down.
            lines = page.locator("dialog .traj-line").evaluate_all("ps => ps.map(p => p.getAttribute('d'))")
            assert lines and not any("L" in d for d in lines) and any(" V" in d for d in lines), lines
            # The axis dates the changes.
            assert "2021-11-04" in page.locator("dialog .traj-date").all_text_contents()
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
            # Designer credits are never cut off.
            assert page.locator("dialog .nd-chip").evaluate_all(
                "ns => ns.every(n => [n, n.querySelector('span')].every("
                "e => e.scrollWidth <= e.clientWidth || getComputedStyle(e).overflow === 'visible'))")
            assert page.locator("dialog .detailmeta").evaluate_all(
                "cs => cs.every(c => [...c.querySelectorAll('.nd-chip')].every("
                "n => n.getBoundingClientRect().right <= c.getBoundingClientRect().right))")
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
            assert "9 / 23" in page.locator("dialog .dossier-kpis").inner_text()
            assert page.locator("dialog .mini tbody tr:not(.row-collapsed)").count() == 9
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

            # A returning WE chart has one timeline searchable by either music ID.
            for old, new in [(8009, 8306), (8008, 8309), (8085, 8329), (8104, 8338)]:
                for number in (old, new):
                    page.locator("#q").fill(f"#{number}")
                    assert page.locator(".song").count() == 1
                    assert page.locator(".cell.restored").count() >= 1
            page.locator("#q").fill("#8306")
            page.locator(".song").first.click()
            page.wait_for_selector("dialog[open] .detailmeta.WE")
            assert page.locator("dialog .cdate-tag.tag-rs").count() == 1
            assert "复活" in page.locator("dialog .dossier-kpis").inner_text()
            page.keyboard.press("Escape")
            page.wait_for_function("!document.querySelector('dialog').open")
            page.locator('#diff [data-d=""]').click()

            page.locator("#q").fill("Teriqma")
            page.locator(".song").first.click()
            page.wait_for_function("document.querySelector('dialog[open] h2')?.textContent === 'Teriqma'")
            teriqma_ult = page.locator("dialog .detailmeta.ULT").inner_text()
            assert "追加 2025-09-13" in teriqma_ult and "通常开放" not in teriqma_ult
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
            assert "2019-04-11" in go and "2019-06-06" not in go and "2021-11-04" in go and "#723" in go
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
            assert total.startswith("2,342 首曲目"), total
            page.locator("#filters").click()
            counts = []
            for state in ("active", "archived"):
                page.locator("#availability").select_option(state)
                counts.append(int(page.locator("#count").inner_text().split()[0].replace(",", "")))
            assert counts == [1786, 554], counts
            page.locator("#availability").select_option("")
            page.locator("#filters").click()
            page.locator("#q").fill("2026-11-26")
            assert page.locator(".song").count() >= 4
            page.locator("#quickReset").click()
            # Verify Era Quick-Jump round-trip (MATE -> NEW -> 初代) & keyboard cell inspection
            page.locator('#eraJumps [data-era="22"]').click()
            assert page.locator('#eraJumps [data-era="22"]').get_attribute("aria-pressed") == "true"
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
            assert viewport.bounding_box()["y"] + page.locator("#head").bounding_box()["height"] <= 120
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

            dates = browser.new_page(
                viewport={"width": width, "height": height}, has_touch=width < 760
            )
            errors = []
            dates.on("pageerror", lambda error: errors.append(str(error)))
            dates.goto(url, wait_until="networkidle")
            check_date_log(dates)
            if width == 390:
                check_rotation(dates)
            dates.close()
            assert not errors, errors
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
