#!/usr/bin/env python3
"""E2E t169u: водитель взял заявку и не нажал «Доставил».
Через 10 ч — подсказка с обратным отсчётом; через 12 ч — автозакрытие
expired + 'auto: not delivered 12h' (не done), лента снова открыта,
клиент видит текст про 12 часов. Только Тестополь-ВЕЗУ.
Бэкдатирование taken_at делает оркестратор (флаги в /tmp)."""
import os, sys, json, time
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
from playwright_e2e import BASE, launch, goto, close_overlays, fill_client_request, register_driver

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
SHOTS = []

DRV = ("+7 700 091 62 01", "T062A01", "/tmp/vg-undel-drv.txt")
CLI_A = "+7 700 091 62 02"
CLI_B = "+7 700 091 62 03"
WAIT = Path(os.environ.get("VG_UNDEL_WAIT", "/tmp/vg-undel-rid.txt"))
GO_HINT = Path(os.environ.get("VG_UNDEL_GO_HINT", "/tmp/vg-undel-go-hint.txt"))
GO_CLOSE = Path(os.environ.get("VG_UNDEL_GO_CLOSE", "/tmp/vg-undel-go-close.txt"))
E.CLI_PHONE = CLI_A

CLIENT_TXT = "Водитель не отметил доставку за 12 часов, заявка закрыта"


def shot(page, name):
    page.evaluate("() => window.scrollTo(0, 0)")
    page.wait_for_timeout(200)
    path = os.path.join(OUT, f"{STAMP}-undel-{len(SHOTS)+1:02d}-{name}.png")
    __import__("vg_rand").screenshot(page, path)
    SHOTS.append(path)
    print("SHOT", path)
    return path


def req_id(page):
    return page.evaluate("""() => {
      try {
        const a = JSON.parse(localStorage.getItem('vg-active-req')||'null');
        if (a && a.id) return a.id;
      } catch (e) {}
      return '';
    }""")


def body(page):
    return page.inner_text("body")


def wait_flag(path, timeout=90):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if path.exists():
            print("FLAG", path, path.read_text().strip()[:200])
            return
        time.sleep(1)
    raise SystemExit(f"flag not set in time: {path}")


def main():
    for p in (WAIT, GO_HINT, GO_CLOSE):
        if p.exists():
            p.unlink()
    with sync_playwright() as p:
        key = Path(DRV[2]).read_text().strip() if Path(DRV[2]).exists() else ""
        if not key:
            key = register_driver(p, phone=DRV[0], plate=DRV[1])
            Path(DRV[2]).write_text(key)
            os.chmod(DRV[2], 0o600)
        print("BASE", BASE, "KEY_LEN", len(key), "STAMP", STAMP)

        E.CLI_PHONE = CLI_B
        brB, ctxB, cliB = launch(p)
        fill_client_request(cliB, cargo="мебель", price=7000)
        close_overlays(cliB)
        ridB = req_id(cliB)
        print("REQ_B", ridB)
        if not ridB:
            raise SystemExit("no ridB")

        E.CLI_PHONE = CLI_A
        brA, ctxA, cliA = launch(p)
        fill_client_request(cliA, cargo="мебель", price=8000)
        close_overlays(cliA)
        ridA = req_id(cliA)
        print("REQ_A", ridA)
        if not ridA:
            raise SystemExit("no ridA")

        brD, ctxD, drv = E.open_driver(p, key)
        close_overlays(drv)
        drv.wait_for_selector(f"#rq-{ridA} [data-take-at], [data-take-at]", timeout=25000)
        take = drv.locator(f"#rq-{ridA} [data-take-at]")
        if not take.count():
            take = drv.locator("[data-take-at]")
        take.first.click()
        drv.wait_for_selector("#dodeliver", timeout=20000)
        shot(drv, "driver-taken")
        assert "Доставил" in body(drv)
        # Вторая заявка не в ленте, пока текущая в работе
        assert f"rq-{ridB}" not in drv.content()

        WAIT.write_text(json.dumps({"ridA": ridA, "ridB": ridB, "stamp": STAMP}))
        print("WAIT_BACKDATE", str(WAIT), ridA)

        import vg_common_20261206 as C
        if not os.environ.get("VG_MANUAL_BACKDATE"):
            C.rpc("vg_admin_qa_shift", {"p_session": C.ADMIN, "p_request": ridA, "p_minutes": 605})
            GO_HINT.write_text("auto-shift 10h05m")
        wait_flag(GO_HINT)
        drv.wait_for_timeout(800)
        for _ in range(12):
            txt = body(drv)
            if "Отметьте «Доставил»" in txt or "Отметьте «Доставил»" in txt or "закроется через" in txt:
                break
            drv.wait_for_timeout(2000)
        shot(drv, "driver-hint")
        txt = body(drv)
        assert "Отметьте" in txt and "Доставил" in txt and "закроется через" in txt, txt[:800]

        if not os.environ.get("VG_MANUAL_BACKDATE"):
            C.rpc("vg_admin_qa_shift", {"p_session": C.ADMIN, "p_request": ridA, "p_minutes": 120})
            GO_CLOSE.write_text("auto-shift +2h")
        wait_flag(GO_CLOSE)
        drv.wait_for_timeout(800)
        for _ in range(16):
            txt = body(drv)
            if "не отметили доставку" in txt or (ridB and drv.locator(f"#rq-{ridB}").count()):
                break
            drv.wait_for_timeout(3000)
        shot(drv, "driver-autclosed")
        txt = body(drv)
        if "не отметили доставку" in txt and drv.locator("#tofeed").count():
            drv.locator("#tofeed").click()
            drv.wait_for_timeout(1500)
            shot(drv, "driver-feed-after-click")
        drv.wait_for_selector(f"#rq-{ridB}", timeout=25000)
        shot(drv, "driver-feed-reopened")

        cliA.wait_for_function(
            "() => document.body.innerText.indexOf('не отметил доставку за 12 часов') >= 0"
            " || document.body.innerText.indexOf('заявка закрыта') >= 0",
            timeout=25000,
        )
        shot(cliA, "client-closed")
        assert CLIENT_TXT in body(cliA) or "не отметил доставку за 12 часов" in body(cliA)

        for b in (brD, brA, brB):
            b.close()
    print("UNDEL_E2E_OK", STAMP, len(SHOTS))
    print("SHOTS", json.dumps(SHOTS, ensure_ascii=False))


if __name__ == "__main__":
    main()
