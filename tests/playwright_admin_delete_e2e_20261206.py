#!/usr/bin/env python3
"""E2E: окончательное удаление карточки водителя в админке.
Только тестовые водители в «Тестополь-ВЕЗУ». Живых не трогаем."""
import sys, os, json, urllib.request, urllib.error
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from vg_common_20261206 import *

PHOTO_PUB = URL + "/storage/v1/object/public/vg_photos/"
CITY = "Тестополь-ВЕЗУ"


def photo_exists(path):
    """Проверка по origin, не по CF-кэшу (max-age=3600): уникальный query."""
    if not path:
        return False
    import time as _t
    req = urllib.request.Request(PHOTO_PUB + path + "?cb=" + str(_t.time_ns()), method="GET")
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            ctype = (r.headers.get("content-type") or "").lower()
            return r.status == 200 and "image" in ctype and len(r.read()) > 100
    except urllib.error.HTTPError:
        # Storage API: 400 JSON {statusCode:404, code:NoSuchKey} если объекта нет
        return False
    except Exception:
        return False


def bind_dialogs(page, mode):
    """mode: 'dismiss' | 'wrong' | ('ok', text). Один обработчик на страницу — только меняем режим."""
    page._vg_dialog_mode = mode
    if getattr(page, "_vg_dialog_bound", False):
        return

    def on_dialog(d):
        mode = page._vg_dialog_mode
        typ = d.type
        if typ == "confirm":
            if mode == "dismiss":
                d.dismiss()
            else:
                d.accept()
        elif typ == "prompt":
            if mode == "dismiss":
                d.dismiss()
            elif mode == "wrong":
                d.accept("НЕТ")
            elif isinstance(mode, tuple) and mode[0] == "ok":
                d.accept(mode[1])
            else:
                d.dismiss()
        else:
            d.dismiss()

    page.on("dialog", on_dialog)
    page._vg_dialog_bound = True


def launch_admin(p):
    # без авто-подтверждения диалогов из vg_common
    br = p.chromium.launch(executable_path=CHROME, headless=True,
                           args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"])
    ctx = br.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                         is_mobile=True, has_touch=True, locale="ru-RU", service_workers="block")
    ctx.add_init_script(ls_init(admin_extra()))
    page = ctx.new_page()
    page.set_default_timeout(30000)
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.errs = errs
    return br, ctx, page


def main():
    drv = make_driver()
    # контрольный второй тестовый — его не удаляем
    keep = make_driver()
    me = rpc("vg_me", {"p_key": drv["key"]})
    path = me.get("photo_path")
    check(bool(path) and photo_exists(path), "у тестового водителя есть фото в хранилище")
    print("testdriver", drv["id"], "keep", keep["id"])

    with sync_playwright() as p:
        br, ctx, adm = launch_admin(p)
        open_admin(adm, "?tab=drivers")
        adm.locator("#tab-drivers.btn-grad").wait_for(timeout=15000)
        adm.wait_for_selector("#adm-phone")
        adm.fill("#adm-phone", drv["phone"][-6:])
        card = adm.locator('[data-driver="%s"]' % drv["id"])
        card.wait_for(timeout=15000)
        check(card.locator("[data-driver-delete]").count() == 1, "кнопка «Удалить карточку» на карточке")
        shot_el(card, "admin-delete-btn")

        # 1. отказ на первом confirm — карточка остаётся
        bind_dialogs(adm, "dismiss")
        card.locator("[data-driver-delete]").click()
        adm.wait_for_timeout(400)
        check(adm.locator('[data-driver="%s"]' % drv["id"]).count() == 1, "после отказа карточка на месте")
        still = rpc("vg_me", {"p_key": drv["key"]})
        check(still and still.get("id") == drv["id"], "в базе водитель не удалён после отказа")

        # 2. confirm + неверный ввод
        bind_dialogs(adm, "wrong")
        card = adm.locator('[data-driver="%s"]' % drv["id"])
        card.locator("[data-driver-delete]").click()
        adm.wait_for_selector("#admin-err, #admin-notice", timeout=15000)
        err = (adm.locator("#admin-err").inner_text() if adm.locator("#admin-err").count() else "")
        check("УДАЛИТЬ" in err or "госномер" in err.lower() or "удалить" in err.lower(),
              "ошибка при неверном подтверждении")
        check(rpc("vg_me", {"p_key": drv["key"]}).get("id") == drv["id"], "после неверного ввода карточка жива")
        shot(adm, "admin-delete-bad-confirm")

        # 3. настоящее удаление словом УДАЛИТЬ
        bind_dialogs(adm, ("ok", "УДАЛИТЬ"))
        card = adm.locator('[data-driver="%s"]' % drv["id"])
        card.locator("[data-driver-delete]").click()
        # старый #admin-err от неверного ввода ещё на экране — ждём именно уведомление об успехе
        adm.locator("#admin-notice").wait_for(timeout=30000)
        check("удалена" in adm.locator("#admin-notice").inner_text().lower(), "уведомление об удалении")
        check(adm.locator('[data-driver="%s"]' % drv["id"]).count() == 0, "карточки нет в списке")
        shot(adm, "admin-delete-after")

        me2 = rpc("vg_me", {"p_key": drv["key"]})
        check(me2 is None or me2 == {} or not me2.get("id"), "vg_me больше не возвращает карточку")
        check(not photo_exists(path), "фото удалено из хранилища")

        # контрольный тестовый водитель на месте
        keep_me = rpc("vg_me", {"p_key": keep["key"]})
        check(keep_me and keep_me.get("id") == keep["id"], "другого тестового водителя не задело")

        # телефон свободен — повторная регистрация
        again = rpc("vg_register_driver", {
            "p_key": __import__("secrets").token_urlsafe(32),
            "p_phone": "+" + drv["phone"],
            "p_plate": "TST" + drv["phone"][-4:] + "ZZ",
            "p_tonnage": 3000, "p_city": CITY, "p_consent": "vg_driver_v1"
        })
        check(again and again.get("id") and again["id"] != drv["id"], "тот же телефон снова регистрируется")
        print("reregistered", again["id"])

        # журнал без телефона: только проверяем наличие записи action (через RPC списка, без печати PII)
        log = rpc("vg_admin_log_list", {"p_session": ADMIN, "p_limit": 20})
        hits = [x for x in (log or []) if x.get("action") == "driver_delete" and x.get("target_id") == drv["id"]]
        check(len(hits) >= 1, "в журнале есть запись об удалении")
        blob = json.dumps(hits[0], ensure_ascii=False)
        check(drv["phone"] not in blob and ("+" + drv["phone"]) not in blob, "в журнале нет телефона")
        check((hits[0].get("note") or "").find(drv["plate"]) >= 0 or
              str((hits[0].get("before") or {}).get("plate")) == drv["plate"], "в журнале есть госномер")

        check(not adm.errs, "admin: нет JS-ошибок " + str(adm.errs[:2]))
        br.close()
    # убрать контрольного тестового, чтобы не копить карточки
    try:
        body = json.dumps({"mode": "admin-delete", "session": ADMIN, "driver": keep["id"]}).encode()
        req = urllib.request.Request(URL + "/functions/v1/vg-photo", data=body,
                                     headers={"Content-Type": "application/json", "apikey": KEY}, method="POST")
        urllib.request.urlopen(req, timeout=30).read()
        rpc("vg_admin_driver_delete", {"p_session": ADMIN, "p_driver": keep["id"], "p_confirm": "УДАЛИТЬ"})
    except Exception as e:
        print("cleanup_keep", type(e).__name__)
    print("ADMIN_DELETE_E2E_OK")


main()
