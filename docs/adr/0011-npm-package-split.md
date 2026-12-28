# Give the native CLI and WASM SDK distinct npm names in 1.3.0

The original npm name `@obenno/cdr3po` becomes the native command launcher. JavaScript and TypeScript callers install `@obenno/cdr3po-wasm`, which retains the SDK's root, `/direct` and `/worker` exports. This intentionally breaks existing imports in a minor release. Announce the [pin and migration instructions](../release-notes/v1.3.0.md) before publishing because `^1.2.0` permits 1.3.0.

Keep the SDK build and qualification entry point at the repository root. The launcher in `npm/cli/` depends on that exact SDK for its reference assets and on four optional platform packages at the same version. Each platform package reuses the executables from its verified GitHub archive. Native packages contain no reference data. The launcher runs a local executable and preserves explicit reference overrides. No install-time downloads or fallback to a different engine.

Verify the SDK and native packages separately. Publish the four platform tarballs and SDK before the launcher. A partial retry must verify any already published bytes. Prior approval of the 1.2.0 SDK under the old name does not authorize the new distribution.
