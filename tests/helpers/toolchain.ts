import { describe } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
export const MSVC_ROOT = path.join(PROJECT_ROOT, 'VC', 'VC98');
export const CL_EXE = path.join(MSVC_ROOT, 'BIN', 'CL.EXE');

/** Why a real CL.EXE run cannot happen on this machine, or null when it can. */
export type ToolchainBlocker = 'msvc6-missing' | 'wine-missing';

const BLOCKER_HINT: Record<ToolchainBlocker, string> = {
  'msvc6-missing': `CL.EXE not found at ${CL_EXE}; put the MSVC 6.0 tree in VC/VC98`,
  'wine-missing': 'wine not found on PATH; install Wine or run natively on Windows',
};

/**
 * Whether `command` is on `PATH`, resolved the way the platform resolves it:
 * `PATHEXT` supplies the suffixes a Windows lookup tries, everything else gets
 * the bare name. Scans the directory list directly rather than shelling out to
 * `sh -c`, which does not exist on a Windows host.
 */
function which(command: string): boolean {
  return whichPath(command) !== null;
}

/** The full path `command` resolves to on `PATH`, or null when it is absent. */
function whichPath(command: string): string | null {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const suffixes =
    process.platform === 'win32' ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const candidate = path.join(dir, command + suffix);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** Blocker for spawning the real compiler, or null when CL.EXE can run. */
export function compilerBlocker(): ToolchainBlocker | null {
  if (!fs.existsSync(CL_EXE)) return 'msvc6-missing';
  if (process.platform !== 'win32' && !which('wine')) return 'wine-missing';
  return null;
}

/** `describe` that skips when the real MSVC6 toolchain is unavailable. */
const blocker = compilerBlocker();
if (blocker) {
  console.warn(`[skip] MSVC6 integration tests disabled: ${BLOCKER_HINT[blocker]}`);
}

export const describeWithToolchain = describe.skipIf(blocker !== null);

/**
 * Config fields that make the compiler under test a fixture script instead of
 * CL.EXE. The fixtures are `.mjs` files with a shebang, which a POSIX host runs
 * directly; a Windows host has neither shebang handling nor an exec bit for
 * `execFile`, and raises EFTYPE.
 *
 * On Windows the fixture is run through a generated `.cmd` shim. `execFile` has
 * no interpreter argument, so the `node` binary has to be the executable, and
 * its first non-option argument would then be the script — but `buildArgs` puts
 * `/nologo` first, and node reads a leading `/` argument as a path once the
 * command line is quoted, answering `Cannot find module 'D:\nologo'` and
 * exiting before the script runs. The shim names the script itself, so only
 * compiler arguments reach node, and `compiler.ts` starts a `.cmd` through the
 * shell.
 *
 * `node` is taken from `PATH` rather than from `process.execPath`: the suite is
 * launched with Bun, and the Bun binary does not run the fixture on a Windows
 * host. A missing `node` is reported rather than papered over, because the same
 * silence would return.
 */
export function spyCompiler(script: string): {
  clPath: string;
  additionalFlags: string[];
} {
  if (process.platform === 'win32') {
    const node = whichPath('node');
    if (node === null) throw new Error('node is not on PATH; the fixture scripts need it');
    const shim = path.join(os.tmpdir(), `msvc6_lsp_spy_${path.basename(script)}.cmd`);
    fs.writeFileSync(shim, `@echo off\r\n"${node}" "${script}" %*\r\n`);
    return { clPath: shim, additionalFlags: [] };
  }
  return { clPath: script, additionalFlags: [] };
}
