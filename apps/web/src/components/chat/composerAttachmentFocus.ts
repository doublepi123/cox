export function focusAfterComposerAttachmentPick(input: {
  readonly add: () => Promise<boolean>;
  readonly targetKey: string;
  readonly currentTargetKey: () => string;
  readonly isMounted: () => boolean;
  readonly focus: () => void;
}): void {
  void input.add().then((inserted) => {
    if (!inserted && input.isMounted() && input.currentTargetKey() === input.targetKey) {
      input.focus();
    }
  });
}
