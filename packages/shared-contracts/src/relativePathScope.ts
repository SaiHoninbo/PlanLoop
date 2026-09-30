/**
 * Returns whether a canonical repository-relative requested path is covered
 * by a canonical allowed path. Callers remain responsible for canonicalizing
 * and validating paths, including realpath and symlink containment.
 */
export function isRelativePathWithinAllowedPath(
  requestedPath: string,
  allowedPath: string,
): boolean {
  return requestedPath === allowedPath || requestedPath.startsWith(`${allowedPath}/`);
}
