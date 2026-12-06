#!/usr/bin/env python3
"""E2E: поиск по телефону на вкладках «Водители» и «Заявки» в админке.
Правки только у водителей/заявок в «Тестополь-ВЕЗУ». Живые строки — только чтение."""
import sys, os, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from vg_common_20261206 import *

CITY = "Тестополь-ВЕЗУ"


def formats(ph):
    """ph is 11 digits 77XXXXXXXXX. Return query variants that must match."""
    rest = ph[1:] if ph.startswith("7") else ph  # 7XXXXXXXXX (10)
    mobile = ph[2:] if ph.startswith("77") else rest  # 0XXXXXXXX or XXXXXXXXX — for KZ 701...
    return {
        "partial": ph[-6:],
        "spaces": " ".join([ph[2:5], ph[5:8], ph[8:10], ph[10:12]]) if len(ph) >= 12 else (ph[2:5] + " " + ph[5:]),
        "eight": "8" + ph[1:],
        "plus": "+7 (" + ph[1:4] + ") " + ph[4:7] + "-" + ph[7:9] + "-" + ph[9:11],
    }


def type_search(page, text):
    inp = page.locator("#adm-phone")
    inp.wait_for()
    inp.fill("")
    inp.fill(text)
    page.locator("#adm-phone-count, #drivers-empty, #requests-empty").first.wait_for(timeout=10000)


def main():
    drv = make_driver()
    other = make_driver()
    ph = drv["phone"]  # 11 digits, no plus
    print("testdriver", drv["id"], "other", other["id"])
    fm = formats(ph)
    # заявка тестового клиента с уникальным телефоном
    cph = "7700092" + ph[-4:]
    rq = rpc("vg_create_request", {
        "p_dev": "cdtestsrch" + ph[-6:] + "abcdefgh",
        "p_phone": "+" + cph, "p_tonnage": 1000, "p_city": CITY,
        "p_cargo": "ТЕСТ поиск по телефону", "p_price": 4000, "p_route": None
    })
    rid = rq["id"]

    with sync_playwright() as p:
        br, ctx, adm = launch(p, admin_extra(), w=390, h=844)
        open_admin(adm, "?tab=drivers")
        adm.locator("#tab-drivers.btn-grad").wait_for(timeout=15000)
        adm.wait_for_selector("#adm-phone")
        check(adm.locator("#adm-phone").get_attribute("type") == "tel", "поле type=tel")
        check(adm.locator("label[for=adm-phone]").inner_text().find("Поиск по телефону") >= 0, "подпись «Поиск по телефону»")
        shot(adm, "admin-search-drivers-empty")

        # частичный набор
        type_search(adm, fm["partial"])
        check("Найдено:" in adm.locator("#adm-phone-count").inner_text(), "есть счётчик найденных")
        n = int(adm.locator("#adm-phone-count").inner_text().replace("Найдено:", "").strip())
        check(n >= 1, "частичный набор нашёл хотя бы одного")
        check(adm.locator('[data-driver="%s"]' % drv["id"]).count() == 1, "целевой водитель в выдаче")
        check(adm.locator("#adm-phone-clear").is_visible(), "видна кнопка очистки")
        shot(adm, "admin-search-drivers-partial")

        # форматы 8… и +7 (…)
        type_search(adm, fm["eight"])
        check(adm.locator('[data-driver="%s"]' % drv["id"]).count() == 1, "поиск с 8… находит водителя")
        type_search(adm, fm["plus"])
        check(adm.locator('[data-driver="%s"]' % drv["id"]).count() == 1, "поиск с +7 ( ) - находит водителя")
        type_search(adm, fm["spaces"])
        check(adm.locator('[data-driver="%s"]' % drv["id"]).count() == 1, "поиск с пробелами находит водителя")

        # другой тестовый водитель не обязан совпасть с уникальным хвостом, если хвосты разные
        if other["phone"][-6:] != ph[-6:]:
            check(adm.locator('[data-driver="%s"]' % other["id"]).count() == 0,
                  "другой тестовый водитель не попал в узкий поиск")

        # ничего не найдено
        type_search(adm, "00011998877")
        check(adm.locator("#adm-phone-count").inner_text().strip() == "Ничего не найдено", "счётчик «Ничего не найдено»")
        check(adm.locator("#drivers-empty").inner_text().find("Ничего не найдено") >= 0, "заглушка «Ничего не найдено»")
        shot(adm, "admin-search-drivers-none")

        # очистка
        adm.locator("#adm-phone-clear").click()
        adm.wait_for_function("() => !document.getElementById('adm-phone-count') && document.getElementById('adm-phone') && !document.getElementById('adm-phone').value")
        check(adm.locator("#adm-phone").input_value() == "", "поле очищено")
        check(adm.locator("#adm-phone-clear").is_hidden() or not adm.locator("#adm-phone-clear").is_visible(), "кнопка ✕ скрыта")
        check(adm.locator('[data-driver]').count() >= 2, "после очистки снова виден список")

        # поиск и правка открытой карточки (только тестовый город)
        type_search(adm, fm["plus"])
        card = adm.locator('[data-driver="%s"]' % drv["id"])
        card.wait_for()
        check(card.locator("[data-driver-save]").count() == 1, "есть «Сохранить правки»")
        check(card.locator("[data-block]").count() == 1, "есть блокировка")
        check(card.locator("[data-admin-photo]").count() == 1, "есть загрузка фото")
        check(card.locator("[data-paid-set]").count() == 1, "есть оплата")
        new_name = "Поиск Тест"
        card.locator('[data-f="name"]').fill(new_name)
        card.locator("[data-driver-save]").click()
        adm.wait_for_selector("#admin-notice")
        # поиск должен сохраниться после перерисовки
        check(adm.locator("#adm-phone").input_value() == fm["plus"], "после сохранения запрос поиска на месте")
        card = adm.locator('[data-driver="%s"]' % drv["id"])
        card.wait_for()
        check(card.locator('[data-f="name"]').input_value() == new_name, "имя тестового водителя сохранилось")
        shot_el(card, "admin-search-drivers-editable")

        # вкладка «Заявки»: поиск по телефону клиента
        adm.locator("#tab-requests").click()
        adm.locator("#tab-requests.btn-grad").wait_for()
        adm.wait_for_selector("#adm-phone")
        type_search(adm, "+7 " + cph[1:4] + " " + cph[4:])
        check("Найдено:" in adm.locator("#adm-phone-count").inner_text(), "счётчик на заявках")
        check(adm.locator('[data-request="%s"]' % rid).count() == 1, "заявка клиента найдена по телефону")
        shot(adm, "admin-search-requests")
        # несуществующий
        type_search(adm, "00011998877")
        check("Ничего не найдено" in adm.locator("#adm-phone-count").inner_text(), "на заявках тоже «Ничего не найдено»")

        check(not adm.errs, "admin: нет JS-ошибок " + str(adm.errs[:2]))
        br.close()
    print("ADMIN_PHONE_SEARCH_E2E_OK")


main()
