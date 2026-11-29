#!/usr/bin/env python3
"""Первый запуск: обязательная галочка согласия. Свежий контекст, без предзаписи в localStorage."""
import json, os, re, urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = os.environ.get("VG_BASE", "https://avtomaster24bot-lab.github.io/vezu-golos/").rstrip("/") + "/"
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
CITY = "Тестополь-ВЕЗУ"
TZ = ZoneInfo("Asia/Almaty")
os.makedirs(OUT, exist_ok=True)
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")


def shot(page, name, full=True):
    path = os.path.join(OUT, f"{STAMP}-{name}.png")
    page.screenshot(path=path, full_page=full)
    print("SHOT", path)
    return path


def cfg():
    text = Path("/workspace/vezu-golos/config.js").read_text(encoding="utf-8")
    return {
        "url": re.search(r"SUPABASE_URL:\s*'([^']+)'", text).group(1),
        "key": re.search(r"SUPABASE_KEY:\s*'([^']+)'", text).group(1),
    }


def rpc(fn, args):
    c = cfg()
    req = urllib.request.Request(
        c["url"].rstrip("/") + "/rest/v1/rpc/" + fn,
        data=json.dumps(args).encode(),
        headers={"apikey": c["key"], "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        raw = r.read().decode()
    return json.loads(raw) if raw else None


def launch(p):
    br = p.chromium.launch(
        executable_path=CHROME, headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"],
    )
    ctx = br.new_context(
        viewport={"width": 390, "height": 844}, device_scale_factor=2,
        is_mobile=True, has_touch=True, locale="ru-RU", service_workers="block",
        geolocation=None, permissions=[],
    )
    ctx.add_init_script("""
      window.open = function(){ return null; };
      try { navigator.geolocation.getCurrentPosition = function(s, e){ if (e) e({code:1, message:'denied'}); }; } catch (e) {}
    """)
    page = ctx.new_page()
    page.set_default_timeout(30000)
    page.on("dialog", lambda d: d.dismiss())
    return br, ctx, page


def goto(page, q=""):
    url = BASE + q
    last = None
    for attempt in range(3):
        try:
            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_timeout(400)
            return
        except Exception as e:
            last = e
            page.wait_for_timeout(1000 * (attempt + 1))
    raise last


def main():
    print("BASE", BASE, "STAMP", STAMP, "CITY", CITY)
    with sync_playwright() as p:
        br, ctx, page = launch(p)
        goto(page)
        page.locator("#vg-pd-gate").wait_for(state="visible", timeout=15000)
        cb = page.locator("#vg-pd-cb")
        btn = page.locator("#vg-pd-go")
        assert cb.count() == 1 and not cb.is_checked()
        assert btn.is_disabled()
        assert page.get_by_text("Я соглашаюсь на сбор и обработку персональных данных", exact=False).count()
        assert page.locator('#vg-pd-gate a[href="privacy.html"]').count() >= 1
        shot(page, "consent-gate")

        btn.click(force=True, timeout=2000)
        page.wait_for_timeout(300)
        assert page.locator("#vg-pd-gate").is_visible()
        assert not cb.is_checked()
        shot(page, "consent-blocked")

        cb.check()
        page.wait_for_timeout(150)
        assert not btn.is_disabled()
        btn.click()
        page.locator("#vg-pd-gate").wait_for(state="detached", timeout=10000)
        page.wait_for_timeout(600)
        # После согласия можно выбрать роль — без ввода заявки.
        assert page.locator("#vg-pd-gate").count() == 0
        assert page.locator("#sw-cli, #sw-drv, [data-role]").count() > 0
        rec = page.evaluate("() => { try { return JSON.parse(localStorage.getItem('vg-consent')||'null'); } catch(e){ return null; } }")
        assert rec and rec.get("v") == "pd_v1" and rec.get("at"), rec
        dev = page.evaluate("() => { try { return JSON.parse(localStorage.getItem('vg-dev')||'null'); } catch(e){ return null; } }")
        assert dev and len(str(dev)) >= 16, dev
        shot(page, "consent-accepted")

        # Запись на сервере
        status = None
        for i in range(8):
            try:
                status = rpc("vg_consent_status", {"p_dev": dev, "p_version": "pd_v1"})
            except Exception as e:
                status = {"error": str(e)}
            if isinstance(status, dict) and status.get("ok"):
                break
            page.wait_for_timeout(500)
        print("STATUS", status)
        assert isinstance(status, dict) and status.get("ok") is True, status
        assert status.get("version") == "pd_v1"
        assert status.get("accepted_at")
        assert status.get("source") == "explicit"

        page.reload(wait_until="domcontentloaded")
        page.wait_for_timeout(800)
        assert page.locator("#vg-pd-gate").count() == 0
        rec2 = page.evaluate("() => { try { return JSON.parse(localStorage.getItem('vg-consent')||'null'); } catch(e){ return null; } }")
        assert rec2 and rec2.get("v") == "pd_v1"
        shot(page, "consent-reload")

        ctx.close(); br.close()
    print("OK consent e2e")


if __name__ == "__main__":
    main()
