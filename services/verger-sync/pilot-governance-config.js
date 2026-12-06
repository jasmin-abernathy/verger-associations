import {constants, openSync, fstatSync, readFileSync, closeSync} from "node:fs";

// Passenger installations may not pass Apache SetEnv to the Node process.
// A private, database-specific marker is an explicit opt-in, never a public setting.
export function governanceHttpsEnabled(databaseFile, env = process.env) {
  if (env.VERGER_GOVERNANCE_HTTPS_TEST !== undefined) {
    return env.VERGER_GOVERNANCE_HTTPS_TEST === "true";
  }
  let fd;
  try {
    fd = openSync(databaseFile + ".governance-https.enabled",
      constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size !== 8 ||
        (typeof process.getuid === "function" && stat.uid !== process.getuid())) return false;
    return readFileSync(fd, "utf8") === "enabled\n";
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
