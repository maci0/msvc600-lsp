<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo-light.svg" alt="msvc600-lsp" width="420">
  </picture>
</h1>

An LSP server that provides real-time C/C++ syntax checking using Microsoft Visual C++ 6.0 (MSVC6) running under Wine on Linux/macOS.

## How It Works

The server intercepts `textDocument/didOpen`, `textDocument/didChange`, and `textDocument/didSave` events from your editor. For each change it:

1. Writes the buffer to a temp file
2. Invokes `CL.EXE /Zs` (syntax-check only) through Wine
3. Parses MSVC's diagnostic output into LSP `Diagnostic` objects
4. Publishes them back to the editor

Debouncing (300 ms) and abort-on-stale ensure only the latest edit triggers a check.

## Prerequisites

- **Bun 1.4.0** — runs every script in `package.json`, including `build`, `test`, and `start`. The
  version is pinned by `packageManager` in `package.json`, which is what wrote `bun.lock`; `bun run
  doctor` reports a mismatch.
- **Node.js ≥ 18**
- **ShellCheck** — lints `scripts/*.sh` as part of `bun run check`, which is the one command that needs a POSIX shell and ShellCheck; `typecheck`, `test`, and `build` run everywhere CI runs them.
- **Wine** (Linux/macOS) or native Windows
- **MSVC 6.0 installation**: `VC/VC98/{BIN,INCLUDE,LIB}` must be present at the package root, since that path is the default `msvcBasePath`. On Linux, `bun run setup` mirrors the tree into the Wine prefix (`$WINEPREFIX/drive_c/msvc6`, or `~/.wine/drive_c/msvc6` when `WINEPREFIX` is unset) with a lowercased copy of every file, because MSVC headers use mixed-case `#include` lines that do not resolve on a case-sensitive filesystem. The script is Linux-only (it writes to the prefix's `drive_c`), so on macOS point `includePaths` at `VC/VC98/INCLUDE` instead.

Part of the test suite is an integration suite: the `describeWithToolchain` blocks in
`tests/compiler.test.ts` and `tests/server.test.ts` spawn the real `CL.EXE` through Wine, so Wine
and an MSVC 6.0 install are needed for those. Without them they skip themselves with a
`[skip] MSVC6 integration tests disabled:` line naming the missing piece, and `bun run test` still
passes on the remaining files; `bun run test:unit` runs the subset that needs neither, which is
the fast check on a machine with no toolchain.

## Installation

```bash
bun install
bun run build
```

CI installs with `bun install --frozen-lockfile`, so a stale `bun.lock` fails the build rather than
resolving to something new. Use the same flag when you want to know your tree matches the lockfile.

## Usage

```bash
# Start the LSP server on stdio
bun run start
```

Configure your editor's LSP client to launch `bun dist/server.js --stdio`.

### Command Line

```
Usage: msvc600-lsp [options]

Options:
      --stdio           communicate over stdin/stdout
      --node-ipc        communicate over the Node IPC channel
      --socket=<port>   connect to a TCP server on <port>
      schema [command]  print the clispec 0.3 document and exit
  -o, --output=<format> auto, text, or json
  -h, --help            print this help and exit
  -V, --version         print the version and exit
```

`schema` prints one JSON document and exits 0. It does not open Wine and it does not read
configuration. `schema serve` keeps that command; an unknown path leaves the command list empty.
The document says `serve` is non-idempotent and opaque (`application/vscode-jsonrpc`): the process
compiles buffers and does not edit sources. `schema`, `help`, and `version` are read-only.

`-o` / `--output` is `auto` (the default), `text`, or `json`. It applies to schema, help, version,
and usage errors. schema is always JSON. `auto` is text on a terminal and JSON when stdout is not
a terminal. While the server is running, `-o` is ignored and stdout is LSP frames only.

`--help` also lists every `MSVC600_*` variable and ends with the running version, so it is the
one command to read when setting a client up. `help` and `version` are accepted as words too.

The server has no default transport, so a bare `msvc600-lsp` is a usage error rather than a
crash, and naming two transports is a usage error rather than a silent choice of the first.
`--socket` takes a port from 1 to 65535; anything else is rejected before the connection is
opened, because a bad port otherwise surfaces as a stack trace and exit 1. Exit codes: `0`
success, `1` the server failed to start, `2` bad argument. `--help` and `--version` write to
stdout; a usage error writes to stderr and leaves stdout empty, so a script capturing stdout never
reads an error page as server output. With `-o json` that stderr is one line,
`{"error":{"kind":"usage","message":"...","hint":"..."}}`. Nothing else is configurable on the
command line: configuration comes from the environment and from `initializationOptions`, described
below. No secrets are accepted on argv.

The transport decides who is on the other end of the protocol, and only one of them is your
editor. `--stdio` speaks to the process that launched the server. `--node-ipc` and `--socket`
hand the channel to another identity the launcher names, and the server authenticates neither,
so they are only safe against a peer you control: loopback, or a socket inside a container it
shares with you. See `docs/THREAT_MODEL.md` section 2.

### Configuration

Values come from three sources. Later wins:

1. Built-in defaults (below)
2. `MSVC600_*` environment variables
3. The client's `initializationOptions`

Two fields, `includePaths` and `warnLevel`, can also be changed while the server runs; see
Runtime Configuration.

A value that fails validation is dropped and reported on the server's log channel
(`window/logMessage` in VS Code, the LSP client's log) naming the field and the reason, so a
misspelled key or a value of the wrong type is visible instead of leaving a default in place
unexplained. The effective configuration is logged once on `initialize`, together with a warning
when `clPath` or a path-form `wineExecutable` does not exist on this machine. Nothing in this
configuration is secret, so the log is not redacted, but control, format, and bidi characters
are stripped from every logged line: the field names and paths come from the client, and a
newline or a bidi override in one would otherwise forge or reorder a log line.

### Initialization Options

Pass these in your client's `initializationOptions`:

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `msvcBasePath` | `string` | `<pkg>/VC/VC98` | Root of the MSVC 6.0 installation |
| `clPath` | `string` | `<base>/BIN/CL.EXE` | Absolute path to CL.EXE. Derived from `msvcBasePath` when omitted |
| `includePaths` | `string[]` | `["C:\\msvc6\\include"]` under Wine, `[<base>/INCLUDE]` on Windows, following `msvcBasePath` when it is set | Directories passed as `/I` to CL.EXE, where absolute POSIX entries are converted to Wine paths |
| `warnLevel` | `0-4` | `4` | Warning level (`/W0`–`/W4`) |
| `additionalFlags` | `string[]` | `[]` | Extra flags forwarded verbatim |
| `wineExecutable` | `string` | `"wine"` | Path to the Wine binary |
| `outputEncoding` | `string` | `"utf8"` | Code page CL.EXE writes diagnostics in; see [Diagnostic Encoding](#diagnostic-encoding) |
| `useWine` | `boolean` | `true` on non-Windows | Whether to invoke CL.EXE through Wine |
| `outputEncoding` | `string` | `"utf8"` | Label `TextDecoder` uses on CL.EXE output. Use the toolchain's console code page (e.g. `cp1252`) if diagnostics come out as mojibake. An unknown label is rejected at load, since it would otherwise throw at decode time |
| `checkTimeoutMs` | `number` | `30000` | Milliseconds before a check is killed. A hung Wine is worse than no diagnostics. A value above `600000` is rejected |
| `maxOutputBytes` | `number` | `1048576` | Cap on captured CL.EXE output. Past it the tail of the diagnostic list is lost. A value above `67108864` is rejected |

`outputEncoding` defaults to `utf8` because Wine's UTF-8 console already passes ASCII-safe
CL.EXE output through unchanged. Switch it if diagnostics carry characters above U+007F.

### Environment Variables

Every option above has an environment variable, so a launch that cannot pass
`initializationOptions` (a remote session, a container, an editor that only sets an environment)
configures the same way:

| Variable | Value |
|----------|-------|
| `MSVC600_MSVC_BASE_PATH` | path |
| `MSVC600_CL_PATH` | path |
| `MSVC600_INCLUDE_PATHS` | `;`-separated list (a semicolon, because the entries carry Windows drive letters) |
| `MSVC600_WARN_LEVEL` | `0`-`4` |
| `MSVC600_ADDITIONAL_FLAGS` | `;`-separated list |
| `MSVC600_WINE_EXECUTABLE` | path |
| `MSVC600_USE_WINE` | `true`, `false`, `1`, `0` |
| `MSVC600_OUTPUT_ENCODING` | `TextDecoder` label |
| `MSVC600_CHECK_TIMEOUT_MS` | positive integer |
| `MSVC600_MAX_OUTPUT_BYTES` | positive integer |

```bash
MSVC600_WARN_LEVEL=2 MSVC600_INCLUDE_PATHS='C:\msvc6\include;/opt/msvc/INCLUDE' bun dist/server.js --stdio
```

A variable that is left unset is not applied. A variable set to an empty string is rejected and
logged, because "no include paths" and "no include paths configured" are different setups and
only one of them is what was meant.

### Diagnostic Encoding

CL.EXE writes diagnostics in the console code page of the toolchain, not in UTF-8. `outputEncoding` names that code page; the server decodes the raw bytes with it before parsing, and bytes the code page cannot map become U+FFFD instead of aborting the check. Any label `TextDecoder` accepts is valid, and an unknown label is rejected at startup rather than at decode time.

The default `utf8` is correct when Wine is passing UTF-8 through. A native Windows install, or a Wine prefix on a non-English locale, emits the legacy code page instead, and leaving the default there garbles every message and every path. Set it to the code page of the Windows install:

| Windows locale | `outputEncoding` |
|----------------|------------------|
| Western European (cp1252) | `cp1252` |
| Cyrillic (cp1251 / cp866) | `cp1251` / `cp866` |
| Greek (cp1253) | `cp1253` |
| Turkish (cp1254) | `cp1254` |
| Hebrew (cp1255) | `cp1255` |
| Arabic (cp1256) | `cp1256` |
| Baltic (cp1257) | `cp1257` |
| Thai (cp874) | `cp874` |
| Japanese (cp932) | `cp932` |
| Korean (cp949) | `cp949` |
| Chinese, Simplified (cp936) | `cp936` |
| Chinese, Traditional (cp950) | `cp950` |

Source files are read and written as UTF-8 regardless, so the encoding setting affects only what CL.EXE prints.

### Runtime Configuration

Only `includePaths` and `warnLevel` can be changed at runtime via `workspace/didChangeConfiguration`. The payload is read from the `msvc6` key, and anything else in the settings object is ignored:

```json
{
  "msvc6": {
    "includePaths": ["C:\\msvc6\\include"],
    "warnLevel": 3
  }
}
```

Other fields (especially `additionalFlags`) cannot be changed at runtime, so a runtime notification cannot inject CL.EXE flags. They are still set freely at startup, where the client also picks `clPath` and `wineExecutable`, so anything able to speak the server's stdio channel can choose the binary that runs and the flags it receives. See `docs/THREAT_MODEL.md`. Rejected fields are dropped and logged, and a field that validated but cannot change at runtime is named in the same log, so a bad or misplaced value never leaves the previous one in place without a reason. Changing the config re-validates every open document.

## Architecture

```
src/
├── cli.ts               # Command-line parsing, help text, exit codes
├── compiler.ts          # CL.EXE invocation (syntax-check mode)
├── concurrency.ts       # Counting semaphore bounding CL.EXE children
├── config.ts            # Configuration types and validation
├── debounce.ts          # Keyed debounce coalescing edit bursts into one check
├── diagnostics.ts       # MSVC output parser → LSP Diagnostic conversion
├── encoding.ts          # Source preparation: BOM strip, lone surrogates, UTF-8 bytes
├── logging.ts           # Control-character stripping for the client log
├── scheduler.ts         # Timer seam: per-URI debounce over the platform timer
├── server.ts            # LSP server lifecycle, debouncing, abort handling
├── task-queue.ts        # Bounded per-URI cancellation queue for validations
├── tempfile.ts          # Scratch-source boundary: staging, 0600 writes, stale-file sweep
├── validation-state.ts  # Per-URI generation counter deciding which result may publish
└── wine-path.ts         # POSIX ↔ Wine path conversion
```

**Key design decisions:**

- **Temp files + abort controllers**: Each validation writes to a unique temp file and tracks an `AbortController`. New edits abort stale in-flight checks, and a startup sweep removes scratch files left behind by a crashed run. The file is created exclusively with mode `0600`, so a file or symlink another local user planted at that path is never written through.
- **Validation generations**: A process-wide counter hands each validation a number that is never reused. A result is published only while its number is still the newest one for its URI, so a check that finishes late, or one belonging to a document that was closed and reopened, is discarded.
- **Security boundary**: Runtime config changes cannot touch `additionalFlags` or the executable paths, which are fixed at initialization. That limits a notification to include paths and warning level; it does not constrain what the client sends at startup, and it does not constrain who the client is: over `--node-ipc` and `--socket` the peer is whatever the launcher pointed the server at.

## Supported File Types

| Extension | Language | Staged as | CL.EXE Flag |
|-----------|----------|-----------|-------------|
| `.c` | C | `.c` | `/TC` |
| `.cpp`, `.cxx`, `.cc` | C++ | `.cpp` | `/TP` |
| `.hpp`, `.hxx` | C++ header | `.cpp` | `/TP` |
| `.h` | C/C++ header | `.c` | `/TC` |

A buffer is written to a scratch file before CL.EXE sees it, and the `/TC` or `/TP`
flag follows that scratch name, not the name the editor gave the buffer. A `.h`
buffer is therefore checked as C, and a header meant for C++ is reported through
its own errors rather than through the extension.

## Limits

The open buffer is checked as a standalone translation unit, so a header that relies on types or include guards supplied by a `.c` file reports errors a real build would not.

Diagnostics are line-scoped: each one spans columns 0 to the end of the reported line, because CL.EXE gives no column numbers for these messages. A check is killed after `checkTimeoutMs` (30 s by default), and output past `maxOutputBytes` (1 MiB by default) is truncated, which drops the tail of the diagnostic list.

At most two `CL.EXE` children run at once; the rest queue, so a large revalidation after a settings change cannot spawn a process per open document. Buffers above 8 MiB are not written to the temp directory at all, and the editor shows a single `msvc6-too-large` note in their place.

A check that did not finish never reads as a clean file. One that could not be spawned, or whose scratch source could not be written, publishes one `msvc600-check-failed` diagnostic at the top of the file saying so. One killed by `checkTimeoutMs`, or terminated by any other signal, is reported the same way. Truncated output keeps the diagnostics that did fit and adds a note that the list is incomplete. A non-zero exit with no diagnostic for this file, a rejected command line or a Wine failure being the usual cause, adds a note carrying the exit code and CL.EXE's first line of output.

## Development

```bash
bun run doctor        # Preflight: name every missing prerequisite before a test fails on it (POSIX shell)
bun run setup         # Mirror MSVC6 into the Wine prefix with lowercased copies (Linux only)
bun run build         # Compile TypeScript
bun run typecheck     # Type-check src/ and tests/
bun run test          # Run test suite (CL.EXE integration tests skip without Wine or MSVC 6.0)
bun run test:unit     # Fast loop: every test file that needs no Wine, MSVC 6.0 or tsc emit
bun run test:watch    # Watch mode
bun run watch         # Watch + compile
bun run check         # The pre-push gate: shellcheck, typecheck, build, then the full test suite (needs a POSIX shell)
bun run verify:repro  # Build twice under different locale and timezone, diff the output (POSIX shell)
bun run ci            # What CI runs: frozen-lockfile install, then check; CI also runs verify:repro
```

`bun run check` is what `CONTRIBUTING.md` asks you to run before every push. For running a
single file or a single test by name, see "Test layout" in `CONTRIBUTING.md`.

Both shell scripts take `--help`. `doctor.sh` writes each missing prerequisite to stderr and
exits 1; `setup-includes.sh` takes `--dest DIR` to mirror the overlay somewhere other than
`$HOME/.wine/drive_c/msvc6`. A bad argument to either is exit code 2.

## License

None granted yet. `package.json` declares `"license": "UNLICENSED"` and the repository ships no
license file, so no permission to use or redistribute the code has been granted.
