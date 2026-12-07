---
title: Browser & Static Hosting
description: Serve cdr3po.wasm, module workers, and .fa.gz reference packs with correct MIME types, Content-Encoding, CSP, and Vite config.
---

Browser integration requires explicit static asset hosting for three artifact classes: ES modules (including `worker-runtime.js`), `cdr3po.wasm`, and exact `.fa.gz` reference packs.

## Critical HTTP Header Rules

| Asset | Required `Content-Type` | `Content-Encoding` | Why |
|---|---|---|---|
| `*.js` | `text/javascript; charset=utf-8` | Optional | Required for ES modules and `new Worker(..., { type: "module" })` |
| `cdr3po.wasm` | `application/wasm` | Optional | Required for WebAssembly instantiation |
| `*.fa.gz` | `application/gzip` | **MUST NOT be `gzip`** | Rust verifies the exact gzip byte SHA-256 and decompresses inside WASM. If a web server or CDN sends `Content-Encoding: gzip`, the browser transparently decompresses the response and verification fails with `REFERENCE_DECOMPRESSION_FAILED` or `REFERENCE_INTEGRITY_MISMATCH`! |
| `*.fa` | `text/plain; charset=utf-8` | Optional | Custom raw FASTA references |

:::danger[Never auto-decompress `.fa.gz` reference packs]
Disable `Content-Encoding: gzip` on `human-bcr@1.fa.gz` and `mouse-bcr@1.fa.gz` in Nginx, Cloudflare, S3/CloudFront, or Vite dev servers. Serve them as raw `application/gzip` bytes.
:::

### Example Nginx Configuration

```nginx
location /assets/cdr3po/ {
  # Required for WebAssembly compilation and same-origin module workers
  add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self';" always;

  location ~* \.wasm$ {
    types { application/wasm wasm; }
    default_type application/wasm;
  }

  location ~* \.fa\.gz$ {
    # Serve exact compressed bytes without transparent browser decompression
    gzip off;
    types { application/gzip gz; }
    default_type application/gzip;
    add_header Cache-Control "private, no-cache" always;
  }
}
```

## Asset Hosting Strategies

### Option A: Package-Relative Static Copy + Import Map (Recommended for Vite)

Copy the installed package's `npm/dist/` and `references/` trees into your static output (for example `vendor/cdr3po/npm/dist/` and `vendor/cdr3po/references/`), keep them sibling directories, externalize `@obenno/cdr3po*` in your bundler, and map them with an HTML import map:

```html
<script type="importmap">
  {
    "imports": {
      "@obenno/cdr3po": "./vendor/cdr3po/npm/dist/index.js",
      "@obenno/cdr3po/direct": "./vendor/cdr3po/npm/dist/direct.js",
      "@obenno/cdr3po/worker": "./vendor/cdr3po/npm/dist/worker.js"
    }
  }
</script>
```

```js
// vite.config.js
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    rollupOptions: {
      external: [
        "@obenno/cdr3po",
        "@obenno/cdr3po/direct",
        "@obenno/cdr3po/worker",
      ],
    },
  },
});
```

With sibling `vendor/cdr3po/npm/dist/` and `vendor/cdr3po/references/`, default package-relative URLs work automatically without a custom `locateAsset`.

### Option B: Relocated Assets via `locateAsset`

If you host `cdr3po.wasm` and `.fa.gz` packs under a custom asset prefix (such as `./assets/cdr3po/`), pass `locateAsset`:

```ts
import { createWorkerAnnotator } from "@obenno/cdr3po/worker";

const annotator = await createWorkerAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
  locateAsset: (asset) => {
    if (asset === "wasm") {
      return new URL("./assets/cdr3po/cdr3po.wasm", document.baseURI);
    }
    return new URL(`./assets/cdr3po/references/${asset}.fa.gz`, document.baseURI);
  },
});
```

Remember: `worker-runtime.js` is still resolved relative to `worker.js` (`new URL("./worker-runtime.js", import.meta.url)`), so keep the ESM files in `npm/dist/` together.

## Content Security Policy (CSP)

A strict CSP works with `cdr3po` without `unsafe-inline` or general `unsafe-eval`:

```http
Content-Security-Policy:
  default-src 'self';
  script-src 'self' 'wasm-unsafe-eval' 'sha256-<import-map-sha256>';
  worker-src 'self';
  connect-src 'self';
```

- `'wasm-unsafe-eval'` permits WebAssembly compilation without enabling JavaScript `eval()`.
- `worker-src 'self'` permits the same-origin module worker.
- `connect-src 'self'` permits fetching `.wasm` and `.fa.gz` assets (widen to your CDN origin if assets are cross-origin, with CORS enabled).

## Teardown & Cleanup

Always dispose annotators when leaving the page or unmounting a component so background workers and WebAssembly memory are released immediately:

```ts
// Vanilla browser teardown
window.addEventListener("pagehide", () => {
  annotator.dispose();
});
```

### Example Framework Component Lifecycle (React)

```tsx
import { useEffect, useRef, useState } from "react";
import { isCdr3poError, type AnnotationRecord } from "@obenno/cdr3po";
import { createWorkerAnnotator, type WorkerAnnotator } from "@obenno/cdr3po/worker";

export function useHumanBcrAnnotator() {
  const annotatorRef = useRef<WorkerAnnotator | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;

    createWorkerAnnotator({
      reference: { kind: "profile", profile: "human-bcr" },
      locateAsset: (asset) =>
        asset === "wasm"
          ? new URL("/assets/cdr3po/cdr3po.wasm", window.location.origin)
          : new URL(`/assets/cdr3po/references/${asset}.fa.gz`, window.location.origin),
    }).then((instance) => {
      if (cancelled) {
        instance.dispose();
        return;
      }
      annotatorRef.current = instance;
      setReady(true);
    });

    const onPageHide = () => annotatorRef.current?.dispose();
    window.addEventListener("pagehide", onPageHide);

    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", onPageHide);
      annotatorRef.current?.dispose();
      annotatorRef.current = null;
    };
  }, []);

  async function annotateIgh(sequence: string): Promise<AnnotationRecord> {
    if (!annotatorRef.current) throw new Error("Annotator is still initializing");
    try {
      return await annotatorRef.current.annotate({
        sequence,
        scope: { kind: "known", organism: "human", locus: "IGH" },
      });
    } catch (err) {
      if (isCdr3poError(err)) {
        console.error(`Annotation failed (${err.code})`, err.details);
      }
      throw err;
    }
  }

  return { ready, annotateIgh };
}
```

## Runnable Browser Example in the Repository

The source repository includes a complete runnable Vite + Playwright localhost browser example in [`examples/browser/`](https://github.com/obenno/cdr3po/tree/dev/examples/browser) (documented in [`docs/browser-example.md`](https://github.com/obenno/cdr3po/blob/dev/docs/browser-example.md)) that exercises:

- Both package-relative and `locateAsset`-relocated Direct and Worker annotators,
- Built-in `human-bcr` and `mouse-bcr` profiles,
- Strict MIME, `Content-Encoding`, CSP, cache (`private, no-cache` for canonical packs, `no-store` elsewhere), and disposal checks in real Chromium.
