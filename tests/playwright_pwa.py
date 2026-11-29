#!/usr/bin/env python3
import json, os, tempfile
from urllib.parse import urljoin, urlparse
from playwright.sync_api import sync_playwright

BASE = os.environ.get("VG_BASE", "https://avtomaster24bot-lab.github.io/vezu-golos/").rstrip("/") + "/"
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")

def main():
    errors = []
    with sync_playwright() as p:
        tmp = tempfile.mkdtemp(prefix="vg-pwa-")
        ctx = p.chromium.launch_persistent_context(
            tmp, executable_path=CHROME, headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage"],
            locale="ru-RU", service_workers="allow",
            viewport={"width": 390, "height": 844}, device_scale_factor=2,
            is_mobile=True, has_touch=True,
        )
        page = ctx.new_page()
        page.goto(BASE, wait_until="networkidle", timeout=60000)
        page.wait_for_timeout(1500)
        man_href, man, status, ctype = page.evaluate("""async () => {
          const link = document.querySelector('link[rel=manifest]');
          const href = link && link.href;
          const r = await fetch(href);
          return [href, await r.json(), r.status, r.headers.get('content-type')];
        }""")
        print("MANIFEST", man_href, status, ctype)
        if status != 200: errors.append("manifest status")
        start = urljoin(man_href, man["start_url"])
        scope = urljoin(man_href, man["scope"])
        if not start.startswith(scope): errors.append("start_url not in scope")
        if man.get("display") != "standalone": errors.append("display")
        redir = page.evaluate("""async (u) => { const r = await fetch(u, {redirect:'manual'}); return {status:r.status, loc:r.headers.get('location')}; }""", start)
        if redir["status"] != 200: errors.append("start_url " + str(redir))
        try:
            page.wait_for_function("() => !!(navigator.serviceWorker && navigator.serviceWorker.controller)", timeout=15000)
        except Exception:
            errors.append("no SW controller")
        href = page.evaluate("() => (document.querySelector('link[rel=manifest]')||{}).href || ''")
        if "blob:" in href or not href.endswith("manifest.webmanifest"):
            errors.append("bad manifest href " + href)
        cdp = ctx.new_cdp_session(page)
        inst = cdp.send("Page.getInstallabilityErrors")
        print("INSTALLABILITY", json.dumps(inst, ensure_ascii=False))
        bad = [e.get("errorId") for e in inst.get("installabilityErrors") or [] if e.get("errorId") != "in-incognito"]
        if bad: errors.append("installability " + ", ".join(bad))
        ctx.close()
    if errors:
        print("PWA_FAIL");
        for e in errors: print(" -", e)
        raise SystemExit(1)
    print("PWA_OK", BASE)

if __name__ == "__main__":
    main()
