#!/usr/bin/env python3
"""E2E поддержки: клиент и водитель пишут, админ отвечает в панели, пользователь видит ответ в приложении.
Telegram админу не уходит (cdtest*-устройства и тестовые водители)."""
import sys, os, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from vg_common_20261206 import *


def main():
    suffix = str(int(time.time()))[-6:]
    cdev = "cdtestclient" + suffix + "abcd"
    ddev = "cdtestdriver" + suffix + "abcd"
    drv = make_driver()
    print("driver", drv["plate"])
    with sync_playwright() as p:
        # ---- заказчик ----
        brC, ctxC, cli = launch(p, client_extra(cdev, "+7 700 091 09 09"))
        open_app(cli)
        # заявка клиента, чтобы проверить прикрепление
        rq = rpc("vg_create_request", {"p_dev": cdev, "p_phone": "+7 700 091 09 09", "p_tonnage": 1000, "p_city": CITY, "p_cargo": "ТЕСТ диван", "p_price": 7000, "p_route": None})
        cli.reload(); cli.wait_for_selector("#supbtn"); cli.wait_for_timeout(1500)
        check(cli.locator("#supbtn").is_visible(), "кнопка «Написать в поддержку» видна у заказчика")
        cli.locator("#supbtn").click()
        cli.wait_for_selector("#suptext")
        check(cli.locator("#supreq").count() == 1, "у заказчика с открытой заявкой есть галочка «Прикрепить заявку»")
        cli.fill("#suptext", "ТЕСТ: не вижу водителя, помогите")
        shot(cli, "support-client-sheet")
        cli.locator("#supsend").click()
        cli.wait_for_selector(".supmsg.in")
        check("ТЕСТ: не вижу водителя" in cli.locator(".supmsg.in").first.inner_text(), "сообщение заказчика появилось в переписке")
        shot(cli, "support-client-sent")
        cli.keyboard.press("Escape"); cli.wait_for_timeout(400)

        # ---- водитель (через профиль) ----
        brD, ctxD, dr = launch(p, driver_extra(drv, ddev))
        open_app(dr)
        dr.wait_for_selector("#profbtn:not([hidden])", timeout=20000)
        dr.locator("#profbtn").click()
        dr.wait_for_selector("[data-vg-support]")
        dr.wait_for_function("() => { const i=document.querySelector('#app img'); return !i || (i.complete && i.naturalWidth>0); }")
        dr.locator("[data-vg-support]").first.scroll_into_view_if_needed(); dr.wait_for_timeout(400)
        shot(dr, "support-driver-profile")
        dr.locator("[data-vg-support]").first.click()
        dr.wait_for_selector("#suptext")
        dr.fill("#suptext", "ТЕСТ: вопрос по оплате сервиса")
        dr.locator("#supsend").click()
        dr.wait_for_selector(".supmsg.in")
        check(True, "водитель отправил сообщение из профиля")
        dr.keyboard.press("Escape"); dr.wait_for_timeout(400)

        # ---- админ ----
        brA, ctxA, adm = launch(p, admin_extra(), w=900, h=900)
        open_admin(adm)
        adm.locator("#tab-support").click(); adm.wait_for_timeout(600)
        adm.wait_for_selector("[data-thread]")
        n_threads = adm.locator("[data-thread]").count()
        check(n_threads >= 2, f"в админке есть переписки ({n_threads})")
        check(adm.locator("#tab-support .tabn").count() == 1, "на вкладке «Поддержка» бейдж новых")
        shot(adm, "support-admin-list")
        # заявка прикреплена к сообщению заказчика
        card = adm.locator("[data-thread]", has_text="не вижу водителя").first
        card.locator("[data-sup-open]").click()
        adm.wait_for_selector("[data-sup-text]")
        card.locator(".adm-msg").first.wait_for(); check("заявка " in card.inner_text(), "в сообщении заказчика прикреплена заявка")
        card.locator("[data-sup-text]").fill("ТЕСТ ответ админа: проверяем, ждите звонка")
        shot_el(card, "support-admin-thread")
        card.locator("[data-sup-send]").click()
        adm.wait_for_selector(".adm-msg.out")
        check(True, "админ ответил заказчику из панели")
        # ответ водителю
        adm.wait_for_timeout(600)
        card2 = adm.locator("[data-thread]", has_text="вопрос по оплате").first
        card2.locator("[data-sup-open]").click()
        adm.wait_for_selector("[data-thread] [data-sup-text]")
        card2.locator("[data-sup-text]").fill("ТЕСТ ответ админа водителю")
        card2.locator("[data-sup-send]").click()
        adm.wait_for_timeout(1200)

        # ---- пользователи видят ответ ----
        cli.evaluate("() => window.VGSupport.poll()")
        cli.wait_for_function("() => { const b=document.getElementById('supbadge'); return b && !b.hidden && b.textContent.trim()==='1'; }")
        check(True, "у заказчика на кнопке бейдж «1» и пришло уведомление")
        cli.wait_for_function("() => document.body.innerText.indexOf('Ответ поддержки') >= 0")
        check(True, "у заказчика всплыл toast «Ответ поддержки…»")
        shot(cli, "support-client-reply-toast")
        cli.locator("#supbtn").click()
        cli.wait_for_selector(".supmsg.out")
        check("проверяем, ждите звонка" in cli.locator(".supmsg.out").first.inner_text(), "заказчик читает ответ в переписке")
        shot(cli, "support-client-reply")
        dr.evaluate("() => window.VGSupport.poll()")
        dr.wait_for_function("() => { const b=document.getElementById('supbadge'); return b && !b.hidden; }")
        check(True, "у водителя тоже пришёл ответ (бейдж)")
        for pg, nm in ((cli, "client"), (dr, "driver")):
            check(not pg.errs, f"{nm}: нет JS-ошибок " + str(pg.errs[:2]))
        check(not adm.errs, "admin: нет JS-ошибок " + str(adm.errs[:2]))
        for b in (brC, brD, brA):
            b.close()
    print("SUPPORT_E2E_OK")


main()
