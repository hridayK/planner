const FILE = /^\*\*\* (Add File|Update File|Delete File|Move to): *(.*)$/;
const OTHER = /^\*\*\* (?:End of File|Environment ID:.*)$/;

// agent.GUARD.2, agent.CODEX.2
/**
 * Every file that a patch adds, changes, deletes or moves, with both names of a
 * moved one. Codex and OpenCode write patches in the same form. Null means that
 * the patch cannot be read, so nobody can say which files it changes.
 */
export function filesInPatch(patch: string): string[] | null {
  const lines = patch.trim().split(/\r?\n/);
  if (
    lines.shift()?.trim() !== "*** Begin Patch" ||
    lines.pop()?.trim() !== "*** End Patch"
  )
    return null;
  const files: string[] = [];
  let canMove = false;
  let needsBody = false;
  for (const line of lines) {
    // Both tools also accept a marker with spaces in front of it.
    const header = line.trim();
    const file = header.match(FILE);
    if (file) {
      const [, operation, path] = file;
      if (!path || path.includes("\0")) return null;
      // A marker in an indented context line can also be literal text.
      if (!line.startsWith(" ") && needsBody) return null;
      if (operation === "Move to" && !canMove && !line.startsWith(" "))
        return null;
      files.push(path);
    } else if (line.startsWith("*** ") && !OTHER.test(header)) {
      return null;
    }
    canMove = file?.[1] === "Update File";
    needsBody = line === "@@" || line.startsWith("@@ ");
  }
  return files.length > 0 && !needsBody ? files : null;
}
