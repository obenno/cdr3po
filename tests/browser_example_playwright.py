import json
import hashlib
import importlib.metadata
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


def command_version(argv: list[str]) -> str:
    result = subprocess.run(argv, check=True, capture_output=True, text=True, timeout=30)
    return result.stdout.strip() or result.stderr.strip()


def file_identity(path: str, version: str, identity_path: str) -> dict[str, object]:
    execution_path = Path(os.path.abspath(path))
    payload = execution_path.read_bytes()
    return {
        "path": identity_path,
        "bytes": len(payload),
        "sha256": hashlib.sha256(payload).hexdigest(),
        "version": version,
    }


def directory_identity(
    path: str, version: str, identity_path: str
) -> dict[str, object]:
    canonical = Path(os.path.abspath(path))
    assert not canonical.is_symlink(), f"Playwright package root must not be a symlink: {canonical}"
    files: list[tuple[str, int, str]] = []
    for candidate in canonical.rglob("*"):
        assert not candidate.is_symlink(), f"Playwright package contains symlink: {candidate}"
        assert candidate.is_dir() or candidate.is_file(), (
            f"Playwright package contains unsupported entry: {candidate}"
        )
        if candidate.is_file():
            payload = candidate.read_bytes()
            files.append(
                (
                    candidate.relative_to(canonical).as_posix(),
                    len(payload),
                    hashlib.sha256(payload).hexdigest(),
                )
            )
    files.sort(key=lambda entry: entry[0].encode("utf-8"))
    aggregate = "".join(
        f"{relative}\0{size}\0{digest}\n" for relative, size, digest in files
    ).encode()
    return {
        "path": identity_path,
        "bytes": sum(size for _, size, _ in files),
        "files": len(files),
        "sha256": hashlib.sha256(aggregate).hexdigest(),
        "version": version,
    }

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
    node_path = os.environ.get("BROWSER_NODE_PATH")
    npm_cli_path = os.environ.get("BROWSER_NPM_CLI_PATH")
    python_path = os.environ.get("BROWSER_PYTHON_PATH")
    playwright_package_root = os.environ.get("PLAYWRIGHT_PACKAGE_ROOT")
    toolchain_identity = json.loads(os.environ["BROWSER_TOOLCHAIN_IDENTITY_JSON"])
    assert node_path and Path(node_path).is_absolute(), "BROWSER_NODE_PATH must be absolute"
    assert npm_cli_path and Path(npm_cli_path).is_absolute(), "BROWSER_NPM_CLI_PATH must be absolute"
    assert python_path and Path(python_path).is_absolute(), "BROWSER_PYTHON_PATH must be absolute"
    assert playwright_package_root and Path(playwright_package_root).is_absolute(), (
        "PLAYWRIGHT_PACKAGE_ROOT must be absolute"
    )
    chrome_path = os.environ.get("CHROME_PATH")
    assert chrome_path and Path(chrome_path).is_absolute(), "CHROME_PATH must be absolute"
    assert isinstance(toolchain_identity, dict)
    assert set(toolchain_identity) == {"chrome", "node", "npmCli", "playwright", "python"}
    assert all(Path(value).is_absolute() for value in toolchain_identity.values())
    chrome_version = command_version([chrome_path, "--version"])
    assert chrome_version.startswith("Google Chrome "), chrome_version
    node_version = command_version([node_path, "--version"])
    npm_version = command_version([node_path, npm_cli_path, "--version"])
    python_version = command_version([python_path, "--version"])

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

            page.goto(url, wait_until="domcontentloaded", timeout=120_000)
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
                "RESOURCE_LIMIT_EXCEEDED",
                "WORKER_START_FAILED",
                "WORKER_CAPACITY_EXCEEDED",
                "WORKER_PROTOCOL_ERROR",
                "ANNOTATOR_DISPOSED",
            }
            actual_error_codes = {entry["code"] for entry in report["errors"].values()}
            assert expected_error_codes.issubset(actual_error_codes)
            assert report["profiles"]["human-bcr"]["qualification"] == {
                "status": "qualified",
                "evidenceId": "cdr3po-1.0.0-bcr-qualification-2026-12-06",
                "reason": None,
            }
            assert report["profiles"]["mouse-bcr"]["qualification"] == {
                "status": "qualified",
                "evidenceId": "cdr3po-1.0.0-bcr-qualification-2026-12-06",
                "reason": None,
            }
            assert report["errors"]["queryBytes"]["details"]["resource"] == "query_bytes"
            assert report["errors"]["queryTransportBytes"]["details"]["resource"] == "query_transport_bytes"
            assert report["errors"]["workerQueryBytes"]["details"]["resource"] == "query_bytes"
            assert report["errors"]["workerQueryTransportBytes"]["details"]["resource"] == "query_transport_bytes"
            assert report["errors"]["scopeOrganism"] == {
                "schema": "cdr3po.error/1",
                "code": "PROFILE_SCOPE_MISMATCH",
                "operation": "annotation.annotate",
                "message": "query organism is outside the selected compatibility profile",
                "details": {
                    "profile": "human-bcr",
                    "expectedOrganism": "human",
                    "actualOrganism": "mouse",
                    "locus": "IGH",
                },
            }
            assert report["errors"]["scopeLocus"] == {
                "schema": "cdr3po.error/1",
                "code": "PROFILE_SCOPE_MISMATCH",
                "operation": "annotation.annotate",
                "message": "query receptor locus is outside the selected compatibility profile",
                "details": {
                    "profile": "human-bcr",
                    "organism": "human",
                    "locus": "TRA",
                },
            }
            assert report["workerProtocol"]["pendingShared"] is True
            assert report["workerProtocol"]["futureShared"] is True
            assert report["cleanup"]["complete"] is True
            assert report["cleanup"]["unsettled"] == 0
            assert report["cleanup"]["resources"]["activeDirect"] == 0
            assert report["cleanup"]["resources"]["activeWorkers"] == 0
            assert report["cleanup"]["resources"]["pendingWorkerRequests"] == 0
            assert report["cleanup"]["nativeWorkers"]["active"] == 0

            local_origin = page.evaluate("location.origin")
            expected_origin = urlsplit(local_origin)
            assert expected_origin.scheme in {"http", "https"} and expected_origin.netloc, (
                f"unexpected local origin: {local_origin}"
            )

            def same_origin(target_url: str, *, allow_empty_data: bool = False) -> bool:
                if allow_empty_data and target_url == "data:,":
                    return True
                parsed = urlsplit(target_url)
                return (parsed.scheme, parsed.netloc) == (
                    expected_origin.scheme,
                    expected_origin.netloc,
                )

            assert all(same_origin(response["url"]) for response in responses), json.dumps(
                {"localOrigin": local_origin, "responses": responses},
                indent=2,
            )
            assert all(
                same_origin(request["url"], allow_empty_data=True) for request in requests
            ), json.dumps(
                {"localOrigin": local_origin, "requests": requests},
                indent=2,
            )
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
                            "node": file_identity(
                                node_path, node_version, toolchain_identity["node"]
                            ),
                            "npmCli": file_identity(
                                npm_cli_path,
                                npm_version,
                                toolchain_identity["npmCli"],
                            ),
                            "python": file_identity(
                                python_path,
                                python_version,
                                toolchain_identity["python"],
                            ),
                            "playwright": directory_identity(
                                playwright_package_root,
                                playwright_version,
                                toolchain_identity["playwright"],
                            ),
                            "chrome": file_identity(
                                chrome_path,
                                chrome_version,
                                toolchain_identity["chrome"],
                            ),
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
