"""Browser regression tests for Resonance Studio 2.
Run from this folder:  python test_resonance.py
Needs:  pip install playwright  and a Chrome/Chromium (set CHROMIUM_PATH if not /usr/bin/google-chrome).
Starts a local web server, loads the app at desktop and phone sizes, imports a test tone
with 60 Hz hum, plays it, runs Auto restore and exports MP3 and WAV.
"""
import math, os, random, struct, tempfile, threading, wave, functools
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).parent

def make_tone(path, secs=4.0, sr=44100):
    with wave.open(str(path), 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr)
        pcm = bytearray()
        for i in range(int(sr * secs)):
            t = i / sr
            v = .25 * math.sin(2 * math.pi * 440 * t) + .12 * math.sin(2 * math.pi * 60 * t) + .02 * (random.random() - .5)
            pcm += struct.pack('<hh', int(v * 30000), int(v * .8 * 30000))
        w.writeframes(pcm)

def run():
    class Quiet(SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    handler = functools.partial(Quiet, directory=str(ROOT))
    srv = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f'http://127.0.0.1:{srv.server_address[1]}/index.html'
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
        tone = Path(tmp) / 'hum_test.wav'; make_tone(tone)
        browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH', '/usr/bin/google-chrome'), headless=True,
                                    args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
        for label, vp, phone in [('desktop', {'width': 1440, 'height': 900}, False), ('phone', {'width': 390, 'height': 844}, True)]:
            ctx = browser.new_context(viewport=vp, is_mobile=phone, has_touch=phone, accept_downloads=True)
            page = ctx.new_page(); errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(url)
            assert page.locator('.band').count() == 7
            assert page.locator('#playBtn').is_disabled()
            page.locator('#fileInput').set_input_files(str(tone))
            page.wait_for_function('Boolean(window.__RESONANCE_TEST__.getBuffer())')
            assert 'hum_test' in page.locator('#trackName').inner_text()
            play = page.locator('#dockPlay' if phone else '#playBtn')
            play.click(); page.wait_for_timeout(300)
            assert play.get_attribute('aria-label') == 'Pause'
            play.click(); assert play.get_attribute('aria-label') == 'Play'
            page.locator('[data-preset="Voice focus"]').click()
            assert page.evaluate('window.__RESONANCE_TEST__.config().eq[4]') == 3
            page.locator('#undoBtn').click()
            assert page.evaluate('window.__RESONANCE_TEST__.config().eq[4]') == 0
            page.locator('#redoBtn').click()
            assert page.evaluate('window.__RESONANCE_TEST__.config().eq[4]') == 3
            page.locator('[data-preset="Auto restore"]').click(); page.wait_for_timeout(300)
            assert page.evaluate('window.__RESONANCE_TEST__.config().hum') == '60', 'Auto restore should find 60 Hz hum'
            (page.locator('#tabbar [data-view=export]') if phone else page.locator('#exportBtn')).click()
            for fmt, magic in [('mp3-192', (b'\xff\xfb', b'ID3')), ('wav-16', (b'RIFF',))]:
                page.locator(f'[data-fmt="{fmt}"]').click()
                with page.expect_download(timeout=60000) as d:
                    page.locator('#exportGo').click()
                out = Path(tmp) / d.value.suggested_filename; d.value.save_as(out)
                assert out.stat().st_size > 1000 and out.read_bytes()[:4].startswith(magic) or any(out.read_bytes().startswith(m) for m in magic), fmt
            assert not errors, errors
            print(f'{label}: PASS')
            ctx.close()
        browser.close()
    srv.shutdown()

if __name__ == '__main__':
    run()
