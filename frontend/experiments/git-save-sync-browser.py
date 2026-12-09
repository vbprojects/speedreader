"""Exercise the library sync UI with two clean Chromium profiles and a local Gitea host."""
import argparse
from pathlib import Path
import secrets
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--repo", required=True)
parser.add_argument("--token-file", required=True, type=Path)
parser.add_argument("--app", default="http://localhost:5173")
parser.add_argument("--passphrase-file", type=Path, help="Reuse an existing test vault")
args = parser.parse_args()
token = args.token_file.read_text().strip()
password = args.passphrase_file.read_text().strip() if args.passphrase_file else secrets.token_urlsafe(24)
fixture = Path(__file__).parent / "sugarcube-runtime-spike" / "fixture-current.html"
html = fixture.read_bytes() + f"<!-- {secrets.token_hex(12)} -->".encode()
title = "Speedreader SugarCube Runtime Spike"


def device(browser):
    page = browser.new_context().new_page()
    cdp = page.context.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
        "protocol": "ctap2", "ctap2Version": "ctap2_1", "transport": "internal",
        "hasResidentKey": True, "hasUserVerification": True, "isUserVerified": True, "hasPrf": True,
    }})
    page.goto(args.app + "/sugarcube-host.html")
    page.evaluate("async () => { await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready; }")
    page.goto(args.app)
    with page.expect_file_chooser() as picker:
        page.get_by_role("button", name="Import file", exact=True).first.click()
    picker.value.set_files(dict(name="story.html", mimeType="text/html", buffer=html))
    page.get_by_role("button", name="Back to library").click()
    return page


def play_story(page):
    page.get_by_text(title, exact=True).last.click()
    page.get_by_role("button", name="Play published story").click()
    passages = page.frame_locator("iframe").frame_locator("iframe").locator("#passages")
    passages.wait_for()
    return passages


def sync(page, result, first=False):
    page.get_by_role("button", name="Sync saves", exact=True).click()
    if first:
        page.get_by_label("Private repository URL").fill(args.repo)
        page.get_by_label("Repository access token").fill(token)
    page.get_by_label("Vault passphrase").fill(password)
    page.get_by_role("button", name="Sync now").click()
    page.get_by_text(title + " — " + result, exact=True).wait_for()
    page.get_by_role("button", name="Close", exact=True).click()


with sync_playwright() as client:
    browser = client.chromium.launch()
    first, second = device(browser), device(browser)
    passage = play_story(first)
    passage.get_by_text("Take the forest path", exact=True).click()
    passage.locator(".spike-widget").wait_for()
    first.frames[-1].evaluate("SugarCube.Save.browser.slot.save(0, 'Forest checkpoint')")
    first.get_by_role("button", name="Library", exact=True).click()
    sync(first, "Uploaded", first=True)
    first.reload()
    sync(first, "Up to date")
    sync(second, "Downloaded", first=True)
    for page, marker in [(second, "device-b"), (first, "device-a")]:
        play_story(page).locator(".spike-widget").wait_for()
        frame = page.frames[-1]
        assert frame.evaluate("self.origin") == "null"
        assert frame.evaluate("SugarCube.State.variables.score") == 2
        assert frame.evaluate("SugarCube.Save.browser.slot.get(0).desc") == "Forest checkpoint"
        frame.evaluate("value => localStorage.setItem('two-devices', value)", marker)
        page.get_by_role("button", name="Library", exact=True).click()
    sync(first, "Uploaded")
    # Playwright dismisses the overwrite confirmation.
    sync(second, "Conflict — kept both versions")
    browser.close()
    print("Passed two-device encrypted save sync and conflict checks.")
