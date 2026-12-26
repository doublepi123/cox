/** Text from the server, with its `commands` and `paths` set as code. */
export function InlineCodeText({ children }: { readonly children: string }) {
  const parts = children.split("`");
  // An odd backtick is prose, not a delimiter.
  if (parts.length % 2 === 0) return children;
  let offset = 0;
  return parts.map((part, index) => {
    const start = offset;
    offset += part.length + 1;
    return index % 2 === 0 ? (
      part
    ) : (
      <code key={start} className="font-mono text-foreground">
        {part}
      </code>
    );
  });
}
