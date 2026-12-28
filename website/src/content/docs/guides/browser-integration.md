---
title: Browser & Static Hosting
description: Run a cdr3po Worker from a local web page and check module paths, WASM, reference bytes, CSP and cleanup before deployment.
---

Run one annotation in a browser module Worker and display the V gene call and reference identity. Start with package-relative URLs so you can check the static files independently of your bundler.

## Prerequisites

Start in a fresh JavaScript project directory. [Install `@axonflux/cdr3po-wasm@1.4.0` with npm or Bun](/cdr3po/getting-started/installation/#javascript-sdk). The SDK includes the human reference pack. You need a POSIX shell with `cp`, Python 3 for the local server, and a browser with WebAssembly, import maps and module Workers. The standalone page needs no framework or build step.

## 1. Copy the installed assets

Run these commands from your project directory. Keep the entire `npm/dist/` tree together so the Worker can resolve its sibling modules. The `references/` directory belongs two levels above `dist/`.

```bash
pkg=node_modules/@axonflux/cdr3po-wasm
mkdir -p public/vendor/cdr3po/npm
cp -R "$pkg/npm/dist" public/vendor/cdr3po/npm/
cp -R "$pkg/references" public/vendor/cdr3po/
cp "$pkg/LICENSE" "$pkg/LICENSES.md" "$pkg/NOTICE" "$pkg/README.md" public/vendor/cdr3po/
```

The deployed URL prefix `vendor/cdr3po/` can stay the same when migrating from 1.2.0. Update the import map keys and the imports in your code. Replace the deployed tree with files from one SDK installation and invalidate cached files. Version 1.3.0 JavaScript requires `cdr3po.runtime-validation/4` and cannot initialize older WASM modules.

## 2. Map the package imports

Save this file as `public/index.html`. Place the import map before the module that uses it.

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <link rel="icon" href="data:,">
  <title>cdr3po Worker check</title>
  <script type="importmap">
  {
    "imports": {
      "@axonflux/cdr3po-wasm": "./vendor/cdr3po/npm/dist/index.js",
      "@axonflux/cdr3po-wasm/direct": "./vendor/cdr3po/npm/dist/direct.js",
      "@axonflux/cdr3po-wasm/worker": "./vendor/cdr3po/npm/dist/worker.js"
    }
  }
  </script>
</head>
<body>
  <p>cdr3po is for research use only and is not validated for clinical diagnosis or treatment.</p>
  <output id="result">Loading reference…</output>
  <script type="module" src="./app.js"></script>
</body>
</html>
```

## 3. Run a Worker and release it

Save this module as `public/app.js`. The `pagehide` handler covers a user leaving while work is pending. If initialization finishes after `pagehide`, `finally` still disposes the late instance.

```js
import { isCdr3poError } from "@axonflux/cdr3po-wasm";
import { createWorkerAnnotator } from "@axonflux/cdr3po-wasm/worker";

const output = document.querySelector("#result");
let worker;
let closed = false;
function close() {
  closed = true;
  worker?.dispose();
}
window.addEventListener("pagehide", close, { once: true });
try {
  worker = await createWorkerAnnotator({
    reference: { kind: "profile", profile: "human-bcr" },
  });
  if (!closed) {
    const { result, provenance } = await worker.annotate("CAGGTGCAGCTGGTGGAGTCTGGG");
    output.textContent = [result.vCall?.id, provenance.reference.packId,
      provenance.cdr3poVersion].join(" / ");
  }
} catch (err) {
  if (!isCdr3poError(err)) throw err;
  if (!closed) output.textContent = `${err.operation}: ${err.code}`;
} finally {
  window.removeEventListener("pagehide", close);
  close();
}
```

## 4. Verify the page over HTTP

Serve only `public/` from the project root:

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory public
```

Open `http://127.0.0.1:8000/`. Expect `IGHV3-11*01 / human-bcr@1 / 1.4.0`. The page shows the V gene call, reference pack ID and cdr3po version. Stop the local server with Ctrl+C.

If the page stays on “Loading reference…” or displays an error, first inspect the Network panel for module requests returning an HTML fallback. Then check [startup and integrity failures](/cdr3po/troubleshooting/).

## Production response headers

Check the responses at the browser, including any CDN or proxy. Use the following content types for this layout:

| Asset | `Content-Type` | Delivery check |
|---|---|---|
| `*.js` | `text/javascript; charset=utf-8` | Serve `worker-runtime.js` alongside `worker.js` from the same origin |
| `cdr3po.wasm` | `application/wasm` | Serve the binary from the same build as the modules |
| `*.fa.gz` | `application/gzip` | Omit `Content-Encoding: gzip`. Rust must receive the exact compressed bytes |

For Nginx, place this location in the server that serves `public/` to disable additional compression for the reference files. Also check that no upstream layer adds a content encoding.

```nginx
location ~ ^/vendor/cdr3po/references/.*\.fa\.gz$ {
  gzip off;
  types { application/gzip gz; }
  default_type application/gzip;
  add_header Cache-Control "private, no-cache" always;
}
```

### Content Security Policy

For same-origin hosting, the repository example allows `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'` and `connect-src 'self'`. Include the SHA-256 allowance for the exact inline import map in the document's `script-src` when enforcing CSP. Recompute the hash if whitespace changes. Allow WASM compilation and asset fetches in the Worker response policy as well. The [example server](https://github.com/obenno/cdr3po/blob/v1.4.0/scripts/serve-browser-example.mjs) computes the hash from the built HTML.

### Vite and relocated assets

For a Vite production build, keep the `public/vendor/` layout and externalize the three `@axonflux/cdr3po-wasm` imports in the [1.4.0 import map](/cdr3po/guides/browser-integration/#2-map-the-package-imports). The matching checkout's `examples/browser/vite.config.js` uses a relative base, disables module preloading and injects that map during the build. Use a single map per page.

If WASM and the packs are under `assets/` instead, add this option to `createWorkerAnnotator` or `createDirectAnnotator`:

```js
const locateAsset = asset => new URL(
  asset === "wasm" ? "./assets/cdr3po.wasm" : `./assets/references/${asset}.fa.gz`,
  document.baseURI,
);
```

Pass `{ reference, locateAsset }` with your chosen reference. The callback cannot relocate `worker-runtime.js`. During server-side rendering, wait for client mount before reading `document` or starting a browser Worker.

### Component teardown

For a long-lived UI, keep the annotator until unmount. The optional hook below assumes an existing React project with a TypeScript build that handles `.tsx` files and the package-relative asset layout. Initialize the Worker in an effect after mount:

```tsx
import { useEffect, useState } from "react";
import { isCdr3poError } from "@axonflux/cdr3po-wasm";
import { createWorkerAnnotator, type WorkerAnnotator } from "@axonflux/cdr3po-wasm/worker";

export function useHumanWorker() {
  const [worker, setWorker] = useState<WorkerAnnotator | null>(null);
  useEffect(() => {
    let closed = false;
    let instance: WorkerAnnotator | undefined;
    createWorkerAnnotator({ reference: { kind: "profile", profile: "human-bcr" } })
      .then(value => {
        if (closed) return value.dispose();
        instance = value;
        setWorker(value);
      })
      .catch(err => {
        if (!closed) console.error(isCdr3poError(err) ? err.code : err);
      });
    return () => {
      closed = true;
      instance?.dispose();
    };
  }, []);
  return worker;
}
```

Handle the returned value as unavailable while it is `null`. Handle rejected calls on teardown as described in [Worker lifecycle and queue limits](/cdr3po/guides/worker-annotator/). The repository's [browser validation harness](https://github.com/obenno/cdr3po/blob/v1.4.0/docs/browser-example.md) is a separate release check with additional inputs.
