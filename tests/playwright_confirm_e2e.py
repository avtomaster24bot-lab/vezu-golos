#!/usr/bin/env python3
"""E2E t167u: после «Доставил» ждём подтверждение 60 минут, лента скрыта,
если клиент не подтвердил — автозакрытие, лента снова открывается.
Только Тестополь-ВЕЗУ. Два контекста + вторая открытая заявка другого клиента.
Бэкдатирование delivered_at делает оркестратор (флаги в /tmp)."""
import os, sys, json, time
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
from playwright_e2e import BASE, launch, goto, close_overlays, fill_client_request, register_driver, CITY

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
SHOTS = []

DRV = ("+7 700 091 61 01", "T061A01", "/tmp/vg-confirm-drv.txt")
CLI_A = "+7 700 091 61 02"
CLI_B = "+7 700 091 61 03"
WAIT = Path(os.environ.get("VG_CONFIRM_WAIT", "/tmp/vg-confirm-rid.txt"))
GO = Path(os.environ.get("VG_CONFIRM_GO", "/tmp/vg-confirm-go.txt"))
E.CLI_PHONE = CLI_A


def shot(page, name):
    page.evaluate("() => window.scrollTo(0, 0)")
    page.wait_for_timeout(200)
    path = os.path.join(OUT, f"{STAMP}-confirm-{len(SHOTS)+1:02d}-{name}.png")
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
      const el = document.querySelector('[data-req],[data-id]');
      return (window.__vgReqId) || (a && a.id) || '';
    }""") or page.evaluate("""() => {
      try { const a = JSON.parse(localStorage.getItem('vg-active-req')||'null'); return a && a.id || ''; }
      catch(e){ return ''; }
    }""")


def body(page):
    return page.inner_text("body")


def main():
    for p in (WAIT, GO):
        if p.exists():
            p.unlink()
    with sync_playwright() as p:
        key = Path(DRV[2]).read_text().strip() if Path(DRV[2]).exists() else ""
        if not key:
            key = register_driver(p, phone=DRV[0], plate=DRV[1])
            Path(DRV[2]).write_text(key)
            os.chmod(DRV[2], 0o600)
        print("BASE", BASE, "KEY_LEN", len(key))

        # Client B: вторая заявка, должна ждать, пока у водителя не закроется текущая
        E.CLI_PHONE = CLI_B
        brB, ctxB, cliB = launch(p)
        fill_client_request(cliB, cargo="мебель", price=7000)
        close_overlays(cliB)
        ridB = req_id(cliB)
        print("REQ_B", ridB)
        if not ridB:
            raise SystemExit("no ridB")

        # Client A: та, которую возьмёт водитель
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
        drv.locator("#dodeliver").click()
        drv.wait_for_function(
            "() => document.body.innerText.indexOf('Ждём подтверждения заказчика') >= 0",
            timeout=20000,
        )
        shot(drv, "driver-wait")
        assert "автоматически закроется через" in body(drv)
        assert "Новые заявки появятся после завершения текущей" in body(drv)
        # Лента скрыта: кнопка «К заявкам» не уводит с экрана ожидания
        if drv.locator("#tofeed").count():
            drv.locator("#tofeed").click()
            drv.wait_for_timeout(800)
        assert "Ждём подтверждения заказчика" in body(drv)
        assert f"rq-{ridB}" not in drv.content()
        shot(drv, "driver-feed-hidden")

        cliA.wait_for_function(
            "() => document.body.innerText.indexOf('подтвердите') >= 0 || document.querySelector('#dodone')",
            timeout=20000,
        )
        shot(cliA, "client-confirm")
        assert cliA.locator("#dodone").count()

        WAIT.write_text(json.dumps({"ridA": ridA, "ridB": ridB, "stamp": STAMP}))
        print("WAIT_BACKDATE", str(WAIT), ridA)
        if not os.environ.get("VG_MANUAL_BACKDATE"):
            import vg_common_20261206 as C  # сдвиг времени тестовой заявки RPC-ом (только Тестополь, сессия админа)
            C.rpc("vg_admin_qa_shift", {"p_session": C.ADMIN, "p_request": ridA, "p_minutes": 61})
            GO.write_text("auto-shift 61m")
        deadline = time.time() + 90
        while time.time() < deadline:
            if GO.exists():
                break
            time.sleep(1)
        else:
            raise SystemExit("backdate flag not set in time")
        print("BACKDATE_GO", GO.read_text().strip()[:200])

        # Ленивый settle: опрос ленты / активной заявки
        drv.wait_for_timeout(500)
        for _ in range(15):
            txt = body(drv)
            if "закрыта автоматически" in txt or "Новая заявка" in txt or (ridB and drv.locator(f"#rq-{ridB}").count()):
                break
            drv.wait_for_timeout(4000)
        shot(drv, "driver-autoclosed")
        txt = body(drv)
        if "закрыта автоматически" not in txt and "К заявкам" in txt and drv.locator("#tofeed").count():
            drv.locator("#tofeed").click()
            drv.wait_for_timeout(1500)
            shot(drv, "driver-feed-after-click")
            txt = body(drv)
        # Лента должна открыться и показать заявку B
        drv.wait_for_selector(f"#rq-{ridB}", timeout=20000)
        shot(drv, "driver-feed-reopened")
        assert "Новые заявки появятся после завершения текущей" not in body(drv) or drv.locator(f"#rq-{ridB}").count()

        cliA.wait_for_function(
            "() => document.body.innerText.indexOf('выполнена') >= 0 || document.body.innerText.indexOf('закрыта автоматически') >= 0 || document.querySelector('[data-star]')",
            timeout=25000,
        )
        shot(cliA, "client-autodone")
        assert "закрыта автоматически" in body(cliA) or "выполнена" in body(cliA) or cliA.locator("[data-star]").count()

        for b in (brD, brA, brB):
            b.close()
    print("CONFIRM_E2E_OK", STAMP, len(SHOTS))
    print("SHOTS", json.dumps(SHOTS, ensure_ascii=False))


if __name__ == "__main__":
    main()
