import { lstat, open, stat, unlink } from "node:fs/promises";
import { dirname, sep } from "node:path";

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
}

function existsError(): Error {
  return new Error("--output file already exists. Choose a new file path.");
}

/** Fail before diagnostics when the destination is already unavailable. */
export async function checkDiagnosticOutput(path: string): Promise<void> {
  if (
    !path.trim() ||
    path === "-" ||
    path.includes("\0") ||
    path.endsWith("/") ||
    path.endsWith(sep)
  )
    throw new Error("--output requires a new file path.");
  let exists = false;
  try {
    await lstat(path);
    exists = true;
  } catch (error) {
    if (errorCode(error) !== "ENOENT")
      throw new Error("Cannot create the --output file.");
  }
  if (exists) throw existsError();
  try {
    if (!(await stat(dirname(path))).isDirectory()) throw new Error();
  } catch {
    throw new Error("--output parent directory must already exist.");
  }
}

/** Create a private file exclusively; never overwrite an existing path. */
export async function writeDiagnosticOutput(
  path: string,
  content: string,
): Promise<void> {
  let file;
  try {
    file = await open(path, "wx", 0o600);
  } catch (error) {
    if (errorCode(error) === "EEXIST") throw existsError();
    throw new Error("Could not write the --output file.");
  }
  let identity;
  try {
    identity = await file.stat();
    await file.writeFile(content + "\n", "utf8");
    await file.close();
  } catch {
    await file.close().catch(() => {});
    try {
      const current = await lstat(path);
      if (
        identity &&
        current.ino === identity.ino &&
        current.dev === identity.dev
      )
        await unlink(path);
    } catch {
      // Preserve the original write error if cleanup is not possible.
    }
    throw new Error("Could not write the --output file.");
  }
}
