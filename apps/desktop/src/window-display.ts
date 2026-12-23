export type WindowBounds = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type WindowState = {
  readonly bounds: WindowBounds;
  readonly isMaximized: boolean;
};

export interface RestorableWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  getBounds(): WindowBounds;
  getNormalBounds(): WindowBounds;
  setBounds(bounds: WindowBounds): void;
  unmaximize(): void;
  maximize(): void;
  on(event: "minimize" | "restore", listener: () => void): unknown;
}

const SAVED_BOUNDS_EDGE_TOLERANCE_PX = 1;

function validBounds(bounds: WindowBounds): boolean {
  return (
    [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) &&
    bounds.width > 0 &&
    bounds.height > 0
  );
}

function windowFitsWithinDisplay(windowBounds: WindowBounds, displayBounds: WindowBounds): boolean {
  const tolerance = SAVED_BOUNDS_EDGE_TOLERANCE_PX;
  return (
    windowBounds.x >= displayBounds.x - tolerance &&
    windowBounds.y >= displayBounds.y - tolerance &&
    windowBounds.x + windowBounds.width <= displayBounds.x + displayBounds.width + tolerance &&
    windowBounds.y + windowBounds.height <= displayBounds.y + displayBounds.height + tolerance
  );
}

function overlapArea(left: WindowBounds, right: WindowBounds): number {
  const width = Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
  const height = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
  return width > 0 && height > 0 ? width * height : 0;
}

export function displayMatching(
  bounds: WindowBounds,
  displays: readonly WindowBounds[],
): WindowBounds | undefined {
  let match: WindowBounds | undefined;
  let matchArea = 0;
  for (const display of displays) {
    const area = overlapArea(bounds, display);
    if (area > matchArea) {
      match = display;
      matchArea = area;
    }
  }
  return match;
}

function normalBoundsOnWindowDisplay(
  normalBounds: WindowBounds,
  windowBounds: WindowBounds,
  displays: readonly WindowBounds[],
): WindowBounds {
  const target = displayMatching(windowBounds, displays);
  if (target === undefined || windowFitsWithinDisplay(normalBounds, target)) {
    return normalBounds;
  }
  const source = displayMatching(normalBounds, displays) ?? target;
  const width = Math.min(normalBounds.width, target.width);
  const height = Math.min(normalBounds.height, target.height);
  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
  return {
    x: clamp(target.x + normalBounds.x - source.x, target.x, target.x + target.width - width),
    y: clamp(target.y + normalBounds.y - source.y, target.y, target.y + target.height - height),
    width,
    height,
  };
}

export function makeWindowStateReader(
  window: RestorableWindow,
  initialState: WindowState | null,
  readDisplays: () => readonly WindowBounds[],
): () => WindowState | null {
  let lastState = initialState;
  return () => {
    if (window.isDestroyed()) {
      return null;
    }
    if (window.isMinimized()) {
      return lastState;
    }
    const isMaximized = window.isMaximized();
    const bounds =
      window.isFullScreen() || isMaximized
        ? normalBoundsOnWindowDisplay(window.getNormalBounds(), window.getBounds(), readDisplays())
        : window.getBounds();
    const normalizedBounds = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
    lastState = validBounds(normalizedBounds) ? { bounds: normalizedBounds, isMaximized } : null;
    return lastState;
  };
}

function restoredOnAnotherDisplay(
  previousBounds: WindowBounds,
  currentBounds: WindowBounds,
  displays: readonly WindowBounds[],
): boolean {
  const previousDisplay = displayMatching(previousBounds, displays);
  return (
    previousDisplay !== undefined &&
    windowFitsWithinDisplay(previousBounds, previousDisplay) &&
    displayMatching(currentBounds, displays) !== previousDisplay
  );
}

export function returnToDisplayAfterRestore(
  window: RestorableWindow,
  readState: () => WindowState | null,
  readDisplays: () => readonly WindowBounds[],
): void {
  let minimizedState: WindowState | null = null;
  const returnToDisplay = () => {
    const previous = minimizedState;
    minimizedState = null;
    if (
      previous === null ||
      window.isDestroyed() ||
      window.isMinimized() ||
      window.isFullScreen() ||
      !restoredOnAnotherDisplay(previous.bounds, window.getBounds(), readDisplays())
    ) {
      return;
    }
    if (window.isMaximized()) window.unmaximize();
    window.setBounds(previous.bounds);
    if (previous.isMaximized) window.maximize();
  };
  window.on("minimize", () => {
    minimizedState = readState();
  });
  window.on("restore", () => {
    setImmediate(returnToDisplay);
  });
}
