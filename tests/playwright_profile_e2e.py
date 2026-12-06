#!/usr/bin/env python3
"""390px E2E (обновлён 06.12 под v37): водитель меняет телефон в профиле → заявка уходит админу →
админ одобряет → новый телефон в карточке; клиент видит сводку перед отправкой и список машин с новым телефоном.
Случайные телефоны, только «Тестополь-ВЕЗУ», Telegram никому не уходит."""
import os, sys, re, json, secrets
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from vg_common_20261206 import *
from vg_rand import phone
import playwright_e2e as E


def digits(s):
    return re.sub(r"\D", "", s or "")


def main():
    drv = make_driver()
    new_phone = phone("09")
    cli_phone = phone("08")
    with sync_playwright() as p:
        br, ctx, dr = launch(p, driver_extra(drv, "cdtestpf" + secrets.token_hex(8)))
        open_app(dr)
        dr.wait_for_selector("#profbtn:not([hidden])", timeout=20000)
        dr.locator("#profbtn").click()
        dr.wait_for_selector("[data-vg-profile-edit]")
        dr.locator("[data-vg-profile-edit]").first.click()
        dr.wait_for_selector("#pe-phone")
        check(digits(dr.input_value("#pe-phone")).endswith(drv["phone"][-7:]), "старый телефон подставлен")
        dr.fill("#pe-phone", new_phone)
        dr.locator("#pe-send").click()
        dr.wait_for_selector("#vg-pendnote", timeout=20000)
        shot(dr, "profile-old-pending")
        chs = rpc("vg_admin_profile_changes", {"p_session": ADMIN, "p_status": "pending"})
        mine = [x for x in (chs if isinstance(chs, list) else []) if (x.get("driver") or {}).get("id") == drv["id"]]
        check(bool(mine), "заявка на изменение у админа")
        rpc("vg_admin_profile_change_decide", {"p_session": ADMIN, "p_id": mine[0]["id"], "p_decide": "ok", "p_comment": None, "p_edit": None})
        me = rpc("vg_me", {"p_key": drv["key"]})
        check(digits(me.get("phone")) == digits(new_phone), "телефон обновлён после одобрения")
        ctx.close(); br.close()

        # клиент: сводка перед отправкой и список машин с новым телефоном
        brC, ctxC, cli = E.launch(p)
        E.goto(cli, "?wait=5"); E.close_overlays(cli)
        if cli.locator("[data-role=client]").count():
            cli.locator("[data-role=client]").click()
        E.close_overlays(cli)
        cli.wait_for_selector("[data-ton='3000']"); cli.locator("[data-ton='3000']").click()
        cli.wait_for_selector("[data-cargo]"); cli.locator("[data-cargo='мебель']").click()
        cli.wait_for_selector("#rt-skip, #rt-next, #price, [data-price], [data-price-neg]", timeout=15000)
        if cli.locator("#rt-skip").count() and not cli.locator("#price, [data-price], [data-price-neg]").count():
            cli.locator("#rt-skip").click()
        cli.wait_for_selector("#price, [data-price], [data-price-neg]")
        chip = cli.locator("[data-price='10000']")
        if chip.count():
            chip.click()
        else:
            cli.fill("#price", "10000"); cli.locator("#goprice").click()
        cli.wait_for_selector("#phone"); cli.fill("#phone", cli_phone); cli.locator("#gosend").click()
        cli.wait_for_selector("#goconfirm", timeout=15000)
        text = cli.inner_text("#app").replace("\xa0", " ")
        check("мебель" in text.lower() and digits(cli_phone)[-7:] in digits(text), "сводка: груз и телефон")
        check("10 000" in text or "10000" in text.replace(" ", ""), "сводка: цена")
        shot(cli, "profile-client-confirm")
        cli.locator("#goconfirm").click()
        cli.wait_for_selector(".clock", timeout=15000)
        cli.wait_for_function("() => /Все машины|звоните напрямую|пока нет/.test(document.body.innerText)", timeout=25000)
        lt = cli.inner_text("body")
        if digits(new_phone)[-7:] not in digits(lt):
            cli.wait_for_timeout(5000); lt = cli.inner_text("body")
        check(digits(new_phone)[-7:] in digits(lt), "в списке машин новый телефон водителя")
        check(drv["phone"][-7:] not in digits(lt), "старого телефона в списке нет")
        shot(cli, "profile-fallback-new-phone")
        try:  # уборка: отменить тестовую заявку
            E.close_overlays(cli)
            if cli.locator(".sheet [data-close]").count():
                cli.locator(".sheet [data-close]").first.click()
            if cli.locator("#cancelreq").count():
                cli.locator("#cancelreq").click(timeout=5000); cli.wait_for_timeout(500)
        except Exception as e:
            print("cleanup skip", str(e)[:80])
        ctxC.close(); brC.close()
    print("PROFILE_E2E_OK", STAMP)


if __name__ == "__main__":
    main()
