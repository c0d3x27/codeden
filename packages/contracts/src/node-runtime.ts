/**
 * The oldest Node.js CodeDen runs on.
 *
 * Node.js 24.5.0 is the first 24.x built on OpenSSL 3.5, whose default TLS key shares include the
 * hybrid `X25519MLKEM768`. On 24.0 to 24.4 (OpenSSL 3.0) the TLS connections the server and the
 * runner make (to the agents' providers, npm and the rest) use classical key exchange only. The
 * CLI refuses an older Node.js and the setup check reports it; `engines.node` in `package.json`
 * says the same.
 */
export const MIN_NODE_VERSION = "24.5.0";

/** `major.minor.patch` of a Node.js version string (`v24.5.0`, `24.5.0-pre`), or undefined. */
export function parseNodeVersion(version: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whether `version` is at or above `MIN_NODE_VERSION`. An unreadable version is not. */
export function meetsMinNodeVersion(version: string): boolean {
  const found = parseNodeVersion(version);
  const floor = parseNodeVersion(MIN_NODE_VERSION);
  if (!found || !floor) return false;
  for (let i = 0; i < 3; i += 1) {
    if (found[i] !== floor[i]) return (found[i] ?? 0) > (floor[i] ?? 0);
  }
  return true;
}
