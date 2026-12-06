"""Админ загружает/заменяет фото тестового водителя из админки (vg-photo mode=admin).
Только Тестополь-ВЕЗУ: водитель создаётся тут же. VG_ENGINE=firefox — тот же сценарий в Firefox."""
import os, sys, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
import vg_common_20261206 as C

SESSION = open("/workspace/secrets/vg-admin-session-e2e.txt").read().strip()
IMG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "test-car.jpg")


def main():
    plate = "PH%05d" % __import__("random").randint(0, 99999)
    d = C.make_driver(approve=True, plate=plate)
    with sync_playwright() as p:
        br, ctx, page = C.launch(p, "try{ localStorage.setItem('vg-admin-session', %s); }catch(e){}" % json.dumps(json.dumps(SESSION)), w=1100, h=900)
        page.goto(C.BASE + "admin.html", wait_until="domcontentloaded")
        page.wait_for_selector("#tab-drivers", timeout=20000)
        page.locator("#tab-drivers").click()
        card = page.locator("article[data-driver]").filter(has_text=plate)
        for _ in range(40):
            if card.count():
                break
            page.wait_for_timeout(500)
        if not card.count():
            raise SystemExit("card not found " + plate)
        card = card.first
        before = card.locator("img.admin-photo").get_attribute("src") or ""
        card.locator("input[data-admin-photo]").set_input_files(IMG)
        page.wait_for_function("() => document.body.innerText.indexOf('Фото обновлено') >= 0", timeout=30000)
        print("PATH_ADMIN_PHOTO_TOAST_OK")
        page.wait_for_timeout(1500)
        card = page.locator("article[data-driver]").filter(has_text=plate).first
        after = card.locator("img.admin-photo").get_attribute("src") or ""
        assert "/a-" in after and after != before, (before, after)
        print("PATH_ADMIN_PHOTO_NEW_OK")
        C.shot_el(card, "qa-admin-photo-" + os.environ.get("VG_ENGINE", "chromium"))
        if page.errs:
            raise SystemExit("page errors: %s" % page.errs)
        br.close()
    print("ADMIN_PHOTO_E2E_OK", plate)


main()
