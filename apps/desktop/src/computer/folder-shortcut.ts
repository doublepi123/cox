// A shortcut is only an intent hint. It cannot prove an attached file panel
// exists or identify the sheet that would receive the input.
export function isGoToFolderShortcut(keys: readonly string[]) {
  return (
    keys.length === 3 &&
    keys.some((key) => /^g$/i.test(key)) &&
    keys.some((key) => /^(cmd|command|meta)$/i.test(key)) &&
    keys.some((key) => /^shift$/i.test(key))
  );
}
