#!/usr/bin/env python3
"""Firefox (движок Gecko, UA Firefox Android): выбор русского голоса (Firefox игнорирует lang — нужен voice),
и без русского голоса — молчим + подсказка «откройте в Chrome». Голоса подставляются в getVoices()."""
import os, sys, json
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
from playwright_e2e import ls_init, goto, close_overlays
from playwright_mic_e2e import VOICES

STAMP = datetime.now(ZoneInfo("Asia/Almaty")).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
UA = "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0"
PRE = "try{ localStorage.removeItem('vg-muted'); }catch(e){}\n"


def run(p, mode, clear):
    br = p.firefox.launch(headless=True)
    ctx = br.new_context(viewport={"width": 412, "height": 915}, has_touch=True, user_agent=UA, locale="ru-RU", service_workers="block")
    init = ls_init(PRE + VOICES % json.dumps(mode)).replace("localStorage.setItem('vg-muted', '1');", "")
    if not clear:
        init += "\ntry{ localStorage.setItem('vg-tts-hint', JSON.stringify(Date.now())); }catch(e){}\n"
    ctx.add_init_script(init)
    page = ctx.new_page(); errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    return br, ctx, page, errs


def main():
    with sync_playwright() as p:
        br, ctx, page, errs = run(p, "ru", False)
        goto(page); page.wait_for_timeout(1500); close_overlays(page)
        page.locator("[data-role=client]").first.click(); page.wait_for_timeout(600)
        page.locator("[data-ton='3000']").click(); page.wait_for_timeout(600)
        uv = page.evaluate("() => window.__uttVoices")
        print("FF voices used:", uv)
        assert uv and all(v == ['Google русский', 'ru-RU'] for v in uv), uv
        assert not errs, errs
        print("OK firefox: Russian voice set explicitly (Google русский), lang ru-RU")
        ctx.close(); br.close()

        br, ctx, page, errs = run(p, "noru", True)
        goto(page); page.wait_for_timeout(3300)
        body = page.inner_text(".sheet") if page.locator(".sheet").count() else ""
        assert "нет русского голоса" in body.lower() and "Chrome" in body, body
        path = os.path.join(OUT, f"{STAMP}-voice-firefox-no-ru-hint.png"); page.screenshot(path=path); print("SHOT", path)
        close_overlays(page)
        page.locator("[data-role=client]").first.click(); page.wait_for_timeout(600)
        uv = page.evaluate("() => window.__uttVoices")
        assert not uv, f"spoke with foreign voice: {uv}"
        assert not errs, errs
        print("OK firefox no-ru: silent + hint «откройте в Chrome»")
        ctx.close(); br.close()
    print("ALL OK firefox")


if __name__ == "__main__":
    main()
