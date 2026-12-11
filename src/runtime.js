// The oldest Node that runs the hub. The database uses node:sqlite, which
// Node 22.5 added behind a flag and 22.13 (and 23.4) made available without
// one. This file imports nothing, so it can be checked on any Node.
export const MIN_NODE = '22.13';

export function nodeTooOld(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  if (major === 23) return minor < 4;
  return major < 22 || (major === 22 && minor < 13);
}
