import json
import importlib.metadata
import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

EXPECTED_PLAYWRIGHT_VERSION = "1.58.0"
EXPECTED_CHROME_PATH = "/opt/google/chrome/chrome"
EXPECTED_CHROME_VERSION = "Google Chrome 156.0.8078.47"


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: browser_example_playwright.py URL EVIDENCE_DIR")

    url = sys.argv[1]
    evidence_dir = Path(sys.argv[2])
    evidence_dir.mkdir(parents=True, exist_ok=True)
    console_messages: list[dict[str, str]] = []
    failed_requests: list[dict[str, str]] = []
    requests: list[dict[str, str]] = []
    responses: list[dict[str, object]] = []
    page_errors: list[str] = []
    playwright_version = importlib.metadata.version("playwright")
    assert playwright_version == EXPECTED_PLAYWRIGHT_VERSION, (
        f"expected Playwright {EXPECTED_PLAYWRIGHT_VERSION}, got {playwright_version}"
    )
    chrome_path = os.environ.get("CHROME_PATH", EXPECTED_CHROME_PATH)
    chrome_version = subprocess.run(
        [chrome_path, "--version"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    assert chrome_version == EXPECTED_CHROME_VERSION, (
        f"expected {EXPECTED_CHROME_VERSION}, got {chrome_version}"
    )

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=chrome_path,
            headless=True,
            args=[
                "--disable-background-networking",
                "--disable-extensions",
                "--no-default-browser-check",
                "--no-first-run",
                "--no-sandbox",
            ],
        )
        try:
            page = browser.new_page()
            page.on(
                "console",
                lambda message: console_messages.append(
                    {"type": message.type, "text": message.text}
                ),
            )
            page.on(
                "requestfailed",
                lambda request: failed_requests.append(
                    {
                        "url": request.url,
                        "failure": request.failure or "unknown",
                    }
                ),
            )
            page.on("pageerror", lambda error: page_errors.append(str(error)))
            page.on(
                "response",
                lambda response: responses.append(
                    {
                        "url": response.url,
                        "status": response.status,
                        "contentType": response.headers.get("content-type", ""),
                    }
                ),
            )
            page.on(
                "request",
                lambda request: requests.append(
                    {
                        "url": request.url,
                        "resourceType": request.resource_type,
                    }
                ),
            )

            page.goto(url, wait_until="networkidle")
            page.wait_for_timeout(250)
            page.locator("html[data-status='passed'], html[data-status='failed']").wait_for(
                timeout=120_000
            )
            status = page.locator("html").get_attribute("data-status")
            report = page.evaluate("window.__CDR3PO_BROWSER_REPORT__")
            page.get_by_role("heading", name="cdr3po Direct + Worker Annotators").wait_for()
            assert page.get_by_role("note").count() == 1
            status_text = page.get_by_role("status").inner_text()
            assert status == "passed", json.dumps(
                {
                    "statusText": status_text,
                    "report": report,
                    "console": console_messages,
                    "requests": requests,
                    "responses": responses,
                    "failedRequests": failed_requests,
                    "pageErrors": page_errors,
                },
                indent=2,
            )
            assert status_text == "Passed", json.dumps(report, indent=2)
            assert report["status"] == "passed"

            expected_error_codes = {
                "ASSET_LOAD_FAILED",
                "REFERENCE_INTEGRITY_MISMATCH",
                "PROFILE_SCOPE_MISMATCH",
                "WORKER_START_FAILED",
                "WORKER_CAPACITY_EXCEEDED",
                "ANNOTATOR_DISPOSED",
            }
            actual_error_codes = {entry["code"] for entry in report["errors"].values()}
            assert expected_error_codes.issubset(actual_error_codes)
            assert report["profiles"]["human-bcr"]["qualification"]["reason"] == "PROFILE_NOT_QUALIFIED"
            assert report["profiles"]["mouse-bcr"]["qualification"]["reason"] == "PROFILE_NOT_QUALIFIED"

            local_origin = page.evaluate("location.origin")
            assert all(response["url"].startswith(local_origin) for response in responses)
            assert not failed_requests, json.dumps(
                {"failedRequests": failed_requests, "requests": requests, "responses": responses},
                indent=2,
            )
            assert not page_errors, json.dumps({"pageErrors": page_errors, "console": console_messages}, indent=2)
            unexpected_console = [
                message
                for message in console_messages
                if message["type"] in {"error", "warning"}
            ]
            assert not unexpected_console, json.dumps(
                {
                    "unexpectedConsole": unexpected_console,
                    "requests": requests,
                    "responses": responses,
                    "failedRequests": failed_requests,
                },
                indent=2,
            )

            wasm_responses = [entry for entry in responses if entry["url"].endswith(".wasm")]
            gzip_responses = [entry for entry in responses if entry["url"].endswith(".fa.gz")]
            assert wasm_responses
            assert gzip_responses
            assert all(entry["status"] == 200 for entry in wasm_responses + gzip_responses)
            assert all(entry["contentType"].startswith("application/wasm") for entry in wasm_responses)
            assert all(entry["contentType"].startswith("application/gzip") for entry in gzip_responses)

            root_wasm = f"{local_origin}/vendor/cdr3po/npm/dist/cdr3po.wasm"
            relocated_wasm = f"{local_origin}/assets/cdr3po/cdr3po.wasm"
            default_human = f"{local_origin}/vendor/cdr3po/references/human-bcr@1.fa.gz"
            default_mouse = f"{local_origin}/vendor/cdr3po/references/mouse-bcr@1.fa.gz"
            relocated_human = f"{local_origin}/assets/cdr3po/references/human-bcr@1.fa.gz"
            relocated_mouse = f"{local_origin}/assets/cdr3po/references/mouse-bcr@1.fa.gz"
            response_urls = {entry["url"] for entry in responses}
            assert {
                root_wasm,
                relocated_wasm,
                default_human,
                default_mouse,
                relocated_human,
                relocated_mouse,
            }.issubset(response_urls)
            assert any(
                entry["url"].endswith("/vendor/cdr3po/npm/dist/worker-runtime.js")
                for entry in responses
            )

            page.screenshot(path=str(evidence_dir / "browser-example.png"), full_page=True)
            (evidence_dir / "report.json").write_text(
                json.dumps(
                    {
                        "status": status,
                        "report": report,
                        "console": console_messages,
                        "requests": requests,
                        "pageErrors": page_errors,
                        "failedRequests": failed_requests,
                        "responses": responses,
                        "toolchain": {
                            "playwright": playwright_version,
                            "chromePath": chrome_path,
                            "chromeVersion": chrome_version,
                        },
                    },
                    indent=2,
                    sort_keys=True,
                )
                + "\n",
                encoding="utf-8",
            )
        finally:
            browser.close()


if __name__ == "__main__":
    main()
