#!/usr/bin/env python3
"""Take the app screenshots the README graphics show (docs/screenshots/*.png), from dist/discpress.html.

Needs Playwright with Chromium (pip install playwright && playwright install chromium) and the
synthetic test discs (python3 tests/fixtures/make_fixtures.py). Then run render.py.

- desktop-<theme>.png: 1060x900 at 2x, two compact rows and a verified CHD ready to save
- phone-start-<theme>.png: 390x680 at 3x, the empty start screen
- phone-ident-<theme>.png: 390x680 at 3x, a PlayStation disc identified, with its version picker
- phone-progress-<theme>.png: 390x680 at 3x, a live PSP conversion
- phone-queue-<theme>.png: 390x876 at 3x, one ready, one missing a track and one to save
- phone-psp-<theme>.png and phone-auto-<theme>.png: 390x790 at 3x, PSP compression and device settings

The page is told that the device has eight cores, so the captures don't depend on the machine that takes them.
Install the Nunito font where the system has no rounded one (Linux): the app asks for it by name, after
Apple's, and its headings look as they do on an iPhone.

Pass --controls-only to refresh just the PSP and device screenshots.
"""
import functools, http.server, os, sys, threading
from playwright.sync_api import expect, sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..', '..')
DIST = os.path.abspath(os.path.join(ROOT, 'dist'))
FIX = os.path.abspath(os.path.join(ROOT, 'tests', '.cache', 'fixtures'))
OUT = os.path.join(ROOT, 'docs', 'screenshots')
DREAMCAST = ['aerowings.gdi', 'track01.bin', 'track02.raw', 'track03.bin']
PS1 = ['twine.cue', 'twine.bin']
MGS = ['mgs disc1.cue', 'mgs disc1 (Track 1).bin', 'mgs disc1 (Track 2).bin']
PS2 = ['agent.iso']
MISSING = ['ax101.cue', 'ax101.bin']  # deliberately leave out ax101 audio.bin
if not os.path.exists(os.path.join(FIX, 'agent.iso')):
    sys.exit('no test discs in %s: run tests/fixtures/make_fixtures.py first' % FIX)

SETTLED = '''n => {
  const cards = [...document.querySelectorAll('#jobs article.job')];
  return cards.length === n && cards.every(c => /^(ready|blocked|done)$/.test(c.dataset.state) &&
    ![...c.querySelectorAll('.note')].some(x => /Identifying|Checking against/.test(x.textContent)));
}'''


def open_page(browser, theme, phone, agent=None):
    ctx = browser.new_context(viewport={'width': 390, 'height': 680} if phone else {'width': 1060, 'height': 900},
                              device_scale_factor=3 if phone else 2, is_mobile=phone, has_touch=phone, color_scheme=theme,
                              user_agent=(agent or phone_agent) if phone else None)
    pg = ctx.new_page()
    ctx.new_cdp_session(pg).send('Emulation.setHardwareConcurrencyOverride', {'hardwareConcurrency': 8})
    pg.goto(PAGE)
    pg.wait_for_function("/ready/i.test(document.querySelector('#chipEngine').textContent)", timeout=60000)
    return ctx, pg


def add(pg, names):
    count = pg.locator('#jobs article.job').count()
    with pg.expect_file_chooser() as fc:
        pg.click('#addFiles')
    fc.value.set_files([os.path.join(FIX, n) for n in names])
    pg.wait_for_function(SETTLED, arg=count + 1, timeout=120000)


def queue(pg, phone):
    # Add separately to keep the same order even if identification finishes out of order.
    for files in (DREAMCAST, MISSING if phone else PS2, PS1):
        add(pg, files)
    game = pg.locator('#jobs article.job').last
    game.get_by_role('button', name='Create CHD', exact=True).click()
    expect(game).to_have_attribute('data-state', 'done', timeout=120000)
    expect(pg.locator('.compact-job .row-options')).to_have_count(1 if phone else 2)
    if phone:
        expect(pg.locator('#queueTarget')).to_be_visible()
        expect(pg.locator('#queueMissing')).to_have_text('Missing ax101 audio.bin')
        expect(pg.locator('#startAll')).to_have_text('Start 1 game')
        expect(pg.locator('#dockText')).to_have_text('1 ready · 1 needs files · 1 to save')
    else:
        game.get_by_role('button', name='Verify', exact=True).click()
        expect(game.locator('.verify-note.ok')).to_be_visible(timeout=30000)
        expect(pg.locator('#startAll')).to_have_text('Start all (2)')
        expect(pg.locator('#dockText')).to_contain_text('1 to save')


def live_conversion(pg, theme):
    # Repeat the synthetic disc in a Blob so even a fast machine has time
    # to capture the actual compressor and its real progress messages.
    pg.evaluate("""() => document.addEventListener('change', e => {
        const input = e.target, disc = input.files[0], files = new DataTransfer();
        files.items.add(new File(Array(20).fill(disc), disc.name));
        input.files = files.files;
    }, {capture: true, once: true})""")
    add(pg, ['frwl.iso'])
    pg.get_by_role('button', name='Create CHD', exact=True).click()
    pg.wait_for_function("""() => {
        const meter = document.querySelector('.job .bar');
        return meter && +meter.getAttribute('aria-valuenow') >= 35 &&
          meter.getAttribute('aria-valuetext').startsWith('Compressing');
    }""")
    shot(pg, 'phone-progress-%s.png' % theme)
    expect(pg.locator('.bar:visible')).to_have_count(1, timeout=1000)
    expect(pg.locator('.job')).to_have_attribute('data-state', 'done', timeout=60000)


def shot(pg, name):
    # Let notifications expire and return to the top after the last click.
    pg.wait_for_function("!document.querySelector('#toasts .toast')")
    pg.mouse.move(2, 2)
    pg.evaluate("window.scrollTo({top: 0, behavior: 'instant'})")
    pg.evaluate("document.fonts.ready")
    pg.screenshot(path=os.path.join(OUT, name), animations='disabled')
    print(name)


# served from localhost, as online: a page opened as a file gets no private storage in Chromium,
# and says so in a notice
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=DIST))
threading.Thread(target=srv.serve_forever, daemon=True).start()
PAGE = 'http://127.0.0.1:%d/discpress.html' % srv.server_address[1]

os.makedirs(OUT, exist_ok=True)
with sync_playwright() as p:
    phone_agent = p.devices['iPhone 13']['user_agent']
    b = p.chromium.launch()
    for theme in ('light', 'dark'):
        # Use a Chromium phone profile so the device summary reflects the engine
        # that reports the hardware hints. Leave Auto and its probes untouched.
        ctx, pg = open_page(b, theme, phone=True, agent=p.devices['Pixel 7']['user_agent'])
        pg.set_viewport_size({'width': 390, 'height': 790})
        add(pg, ['frwl.iso'])
        pg.click('.job details.opts summary')
        compression = pg.locator('.job label.field').filter(has_text='Compression').locator('select')
        expect(compression).to_have_value('auto')
        expect(compression.locator('option:checked')).to_have_text('Automatic · Balanced')
        pg.locator('.job').evaluate("card => card.scrollIntoView({block: 'start', behavior: 'instant'})")
        shot(pg, 'phone-psp-%s.png' % theme)
        pg.click('#settingsBtn')
        pg.click('#deviceProfile summary')
        expect(pg.locator('#deviceStatus')).to_contain_text('Browser storage')
        expect(pg.locator('#deviceEngine')).to_contain_text('WebAssembly')
        shot(pg, 'phone-auto-%s.png' % theme)
        ctx.close()

        if '--controls-only' in sys.argv:
            continue
        ctx, pg = open_page(b, theme, phone=False)
        queue(pg, phone=False)
        shot(pg, 'desktop-%s.png' % theme)
        ctx.close()

        ctx, pg = open_page(b, theme, phone=True)
        shot(pg, 'phone-start-%s.png' % theme)
        add(pg, MGS)
        shot(pg, 'phone-ident-%s.png' % theme)
        ctx.close()

        ctx, pg = open_page(b, theme, phone=True)
        live_conversion(pg, theme)
        ctx.close()

        ctx, pg = open_page(b, theme, phone=True)
        pg.set_viewport_size({'width': 390, 'height': 876})
        queue(pg, phone=True)
        shot(pg, 'phone-queue-%s.png' % theme)
        ctx.close()
    b.close()
srv.shutdown()
