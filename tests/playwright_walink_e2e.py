#!/usr/bin/env python3
"""390px E2E: WhatsApp prefilled text ends with a separate-line app link. No real WA sends."""
import os, sys, json, re
from datetime import datetime
from urllib.parse import unquote, urlparse, parse_qs
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as e2e
from playwright_e2e import launch, goto, close_overlays, fill_client_request, open_driver, register_driver, rpc

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
os.environ["VG_SHOTS"] = OUT

CITY = "Тестополь-ВЕЗУ"
DRV_PHONE = os.environ.get("VG_WALINK_DRV", "+7 700 091 06 48")
CLI_PHONE = os.environ.get("VG_WALINK_CLI", "+7 700 091 06 49")
DRV_DIGITS = "77000910648"
CLI_DIGITS = "77000910649"
PLATE = "WA%05dKZ" % __import__("random").randint(0, 99999)
APP = "https://avtomaster24bot-lab.github.io/vezu-golos/"
KEY_FILE = "/tmp/vg-walink-drv-key.txt"
SESSION_FILE = "/workspace/secrets/vg-admin-session-e2e.txt"
FOOTER_PREFIX = "Приложение ВЕЗУ — груз: "
UUID_RE = re.compile(r"^[0-9a-f-]{36}$", re.I)

e2e.CLI_PHONE = CLI_PHONE
e2e.DRV_PHONE = DRV_PHONE
e2e.CITY = CITY

WA_HOOK = r"""
  window.__waOpens = [];
  window.__recWa = function(u){
    u = String(u || '');
    if (/wa\.me|whatsapp/i.test(u)) window.__waOpens.push(u);
  };
  window.open = function(u){ window.__recWa(u); return null; };
  try {
    var hrefDesc = Object.getOwnPropertyDescriptor(Location.prototype, 'href') || Object.getOwnPropertyDescriptor(window.location, 'href');
    if (hrefDesc && hrefDesc.set) {
      var origSet = hrefDesc.set, origGet = hrefDesc.get;
      Object.defineProperty(window.location, 'href', {
        configurable: true,
        get: function(){ return origGet ? origGet.call(window.location) : window.location.toString(); },
        set: function(v){ window.__recWa(v); if (!/wa\.me|whatsapp/i.test(String(v||''))) origSet.call(window.location, v); }
      });
    }
  } catch (e) {}
  document.addEventListener('click', function(e){
    var a = e.target && e.target.closest && e.target.closest('a[href*="wa.me"], a[href*="whatsapp"]');
    if (a) { e.preventDefault(); e.stopPropagation(); window.__recWa(a.href); }
  }, true);
"""



def admin_session():
    env = os.environ.get("VG_ADMIN_SESSION") or ""
    if env:
        return env.strip()
    if os.path.isfile(SESSION_FILE):
        return open(SESSION_FILE).read().strip()
    return ""


def approve_test_driver(plate, phone_digits):
    sess = admin_session()
    if not sess:
        print("APPROVE_SKIP no admin session")
        return False
    st, rows = rpc("vg_admin_pending", {"p_session": sess})
    target = None
    for d in (rows or []):
        pend = d.get("pending") or {}
        pl = (pend.get("plate") or d.get("plate") or "").upper()
        ph = "".join(ch for ch in str(pend.get("phone") or d.get("phone") or "") if ch.isdigit())
        if pl == plate.upper() or ph.endswith(phone_digits[-10:]):
            target = d
            break
    if not target:
        print("APPROVE already not pending")
        return True
    pend = target.get("pending") or {}
    patch = {
        "phone": pend.get("phone") or target.get("phone"),
        "plate": pend.get("plate") or target.get("plate") or plate,
        "city": pend.get("city") or target.get("city") or CITY,
        "tonnage_kg": pend.get("tonnage_kg") or target.get("tonnage_kg") or 3000,
    }
    st, res = rpc("vg_admin_decide", {
        "p_session": sess,
        "p_driver": target["id"],
        "p_decide": "ok",
        "p_reason": None,
        "p_patch": patch,
    })
    print("APPROVE_OK", plate, st)
    return True


def shot(page, name, full=True):
    path = os.path.join(OUT, f"{STAMP}-walink-{name}.png")
    page.screenshot(path=path, full_page=full)
    print("SHOT", path)
    return path


def block_wa(ctx):
    def abort_wa(route):
        route.abort()
    ctx.route("https://wa.me/**", abort_wa)
    ctx.route("https://api.whatsapp.com/**", abort_wa)
    ctx.route("https://www.whatsapp.com/**", abort_wa)
    ctx.route("whatsapp://**", abort_wa)


def parse_wa(url):
    assert url, "empty WhatsApp url"
    assert "wa.me" in url or "whatsapp" in url.lower(), url
    u = urlparse(url)
    host_ok = u.netloc in ("wa.me", "api.whatsapp.com", "www.whatsapp.com")
    assert host_ok, url
    phone = ""
    if u.netloc == "wa.me":
        phone = u.path.strip("/")
    qs = parse_qs(u.query)
    if not phone and qs.get("phone"):
        phone = qs["phone"][0]
    text = unquote(qs.get("text", [""])[0])
    return phone, text, url


def assert_footer(text, *, role=None, req_id=None, allow_empty_body=False):
    assert FOOTER_PREFIX in text, text
    parts = text.split("\n\n")
    assert len(parts) >= (1 if allow_empty_body and text.startswith(FOOTER_PREFIX) else 2), text
    foot = parts[-1].strip()
    assert foot.startswith(FOOTER_PREFIX), foot
    link = foot[len(FOOTER_PREFIX):].strip()
    assert link.startswith(APP), link
    # link only in the footer, not in the body
    body = "\n\n".join(parts[:-1])
    if body:
        assert APP.rstrip("/") not in body, body
        assert not body.endswith("\n")
    if req_id:
        assert UUID_RE.match(req_id), req_id
        assert "req=" + req_id in link, link
        if role:
            assert "role=" + role in link, link
    else:
        assert "req=" not in link, link
    return link


def wa_href(page, sel="a.btn-wa"):
    page.wait_for_selector(sel, timeout=20000)
    return page.locator(sel).first.get_attribute("href")


def click_and_capture(page, sel="a.btn-wa"):
    page.evaluate("() => { window.__waOpens = []; }")
    page.locator(sel).first.click()
    page.wait_for_timeout(200)
    opens = page.evaluate("() => window.__waOpens.slice()")
    href = page.locator(sel).first.get_attribute("href")
    assert opens, "click did not record a WhatsApp url"
    assert href in opens or opens[0] == href, (href, opens)
    return opens[0]


def install_extras():
    return (
        "try{ localStorage.setItem('vg-installed', '1'); }catch(e){}\n" + WA_HOOK
    )


def main():
    shots = []
    errors = []
    e2e.CLI_PHONE = CLI_PHONE

    with sync_playwright() as p:
        # 1) Share sheet: one message, link on its own line after a blank line, no phone.
        br, ctx, page = launch(p, extras=install_extras())
        block_wa(ctx)
        goto(page)
        close_overlays(page)
        page.wait_for_timeout(500)
        if page.locator("#sharebtn").count() == 0 or page.locator("#sharebtn").is_hidden():
            page.evaluate("() => { try { localStorage.setItem('vg-installed', JSON.stringify(1)); } catch(e){} }")
            page.reload(wait_until="domcontentloaded")
            close_overlays(page)
        if page.locator("#sharebtn").is_hidden():
            page.evaluate("() => { var b=document.getElementById('sharebtn'); if(b){ b.hidden=false; } }")
        page.locator("#sharebtn").click()
        page.wait_for_selector(".sheet a.btn-wa")
        shots.append(shot(page, "share"))
        share_url = click_and_capture(page, ".sheet a.btn-wa")
        phone, text, raw = parse_wa(share_url)
        assert phone in ("", None) or phone == "", "share should have no recipient, got " + str(phone)
        assert_footer(text, allow_empty_body=False)
        assert "найти грузовую машину" in text, text
        print("OK share", raw[:180], "TEXT=", json.dumps(text, ensure_ascii=False))
        ctx.close(); br.close()

        # 2) Client ↔ driver contact buttons after a take, test city only.
        # каждый прогон — свежий одобренный тестовый водитель (сохранённый мог остаться с заявкой в работе)
        global DRV_DIGITS
        if os.environ.get("VG_UI_REGISTER"):
            drv_key = register_driver(p, phone=DRV_PHONE, plate=PLATE)
            approve_test_driver(PLATE, DRV_DIGITS)
        else:
            import vg_common_20261206 as C
            d = C.make_driver(approve=True, plate=PLATE)
            drv_key, DRV_DIGITS = json.dumps(d["key"]), d["phone"]

        cbr, cctx, cli = launch(p, extras=WA_HOOK)
        block_wa(cctx)
        fill_client_request(cli, cargo="мебель", price=10000)
        close_overlays(cli)
        shots.append(shot(cli, "client-wait"))
        req_id = cli.evaluate("""() => {
          try { var s = JSON.parse(localStorage.getItem('vg-active-req')||'null'); return (s && s.id) || ''; }
          catch (e) { return ''; }
        }""")
        print("REQ_ID", req_id)
        assert req_id, "client request id missing"

        dbr, dctx, drv = open_driver(p, drv_key)
        block_wa(dctx)
        drv.evaluate(WA_HOOK)
        close_overlays(drv)
        if drv.locator("#sw-drv").count():
            drv.locator("#sw-drv").click()
            close_overlays(drv)
        take_sel = "[data-take-at='%s']" % req_id
        try:
            drv.wait_for_selector(take_sel, timeout=20000)
        except Exception:
            shots.append(shot(drv, "driver-feed-miss"))
            print("DRIVER_BODY:", drv.inner_text("body")[:2000])
            drv.reload(wait_until="domcontentloaded")
            close_overlays(drv)
            drv.evaluate(WA_HOOK)
            drv.wait_for_selector(take_sel, timeout=20000)
        shots.append(shot(drv, "driver-feed"))
        drv.locator(take_sel).first.click()
        drv.wait_for_selector("a.btn-wa", timeout=20000)
        close_overlays(drv)
        shots.append(shot(drv, "driver-work"))

        cli.bring_to_front()
        cli.wait_for_function(
            "() => document.querySelector('a.btn-wa') && document.body.innerText.indexOf('в работе') >= 0",
            timeout=20000,
        )
        close_overlays(cli)
        shots.append(shot(cli, "client-work"))

        # Client → driver
        cli_href = wa_href(cli)
        phone, text, raw = parse_wa(cli_href)
        assert phone == DRV_DIGITS, (phone, raw)
        # extract req
        m = re.search(r"req=([0-9a-f-]{36})", text, re.I)
        assert m and m.group(1) == req_id, (text, req_id)
        assert_footer(text, role="driver", req_id=req_id)
        assert "Здравствуйте! Пишу по заявке ВЕЗУ — груз." in text.split("\n\n")[0], text
        clicked = click_and_capture(cli)
        p2, t2, _ = parse_wa(clicked)
        assert p2 == DRV_DIGITS and t2 == text
        print("OK client→driver", req_id, raw[:220])

        # Driver → client
        drv.bring_to_front()
        drv_href = wa_href(drv)
        phone, text, raw = parse_wa(drv_href)
        assert phone == CLI_DIGITS, (phone, raw)
        assert_footer(text, role="client", req_id=req_id)
        assert "Здравствуйте! Пишу по заявке ВЕЗУ — груз." in text.split("\n\n")[0], text
        clicked = click_and_capture(drv)
        p2, t2, _ = parse_wa(clicked)
        assert p2 == CLI_DIGITS and t2 == text
        print("OK driver→client", raw[:220])

        # Close the test request (mark/cancel, do not delete).
        cli.bring_to_front()
        if cli.locator("#cancelreq").count():
            cli.locator("#cancelreq").click()
            if cli.locator("#cancok").count():
                cli.locator("#cancok").click()
            cli.wait_for_timeout(800)
            shots.append(shot(cli, "cancelled"))

        cctx.close(); cbr.close()
        dctx.close(); dbr.close()

    print("ALL_OK", "shots=", len(shots))
    for s in shots:
        print(s)


if __name__ == "__main__":
    main()
