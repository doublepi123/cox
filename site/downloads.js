export const releaseVersions = {
  cox: "0.2.116",
  desktop: "0.2.58",
  desktopBundledCox: "0.2.115",
  mobile: "0.1.20",
  cocode: "1.0.13",
  cocodeIos: "1.0.4",
};

export const downloadUrls = {
  desktop: {
    bundled: {
      "mac-arm64":
        "https://github.com/doublepi123/cox/releases/download/cox-desktop-latest/Cox-Desktop-mac-arm64.dmg",
      "mac-x64":
        "https://github.com/doublepi123/cox/releases/download/cox-desktop-latest/Cox-Desktop-mac-x64.dmg",
      "win-x64":
        "https://github.com/doublepi123/cox/releases/download/cox-desktop-latest/Cox-Desktop-win-x64.exe",
    },
    "client-only": {
      "mac-arm64":
        "https://github.com/doublepi123/cox/releases/download/cox-desktop-latest/Cox-Desktop-client-only-mac-arm64.dmg",
      "mac-x64":
        "https://github.com/doublepi123/cox/releases/download/cox-desktop-latest/Cox-Desktop-client-only-mac-x64.dmg",
      "win-x64":
        "https://github.com/doublepi123/cox/releases/download/cox-desktop-latest/Cox-Desktop-client-only-win-x64.exe",
    },
    checksums:
      "https://github.com/doublepi123/cox/releases/download/cox-desktop-latest/DESKTOP-SHA256SUMS.txt",
    releasePage: "https://github.com/doublepi123/cox/releases/tag/cox-desktop-latest",
  },
  mobile: {
    android:
      "https://github.com/doublepi123/cox/releases/download/cox-mobile-latest/Cox-Mobile-android.apk",
    ios: "https://github.com/doublepi123/cox/releases/download/cox-mobile-latest/Cox-Mobile-ios.ipa",
    checksums:
      "https://github.com/doublepi123/cox/releases/download/cox-mobile-latest/MOBILE-SHA256SUMS.txt",
    releasePage: "https://github.com/doublepi123/cox/releases?q=%22Cox+Mobile%22",
  },
  cocode: {
    android: "https://github.com/doublepi123/co_code/releases/latest/download/CoCode.apk",
    ios: "https://github.com/doublepi123/co_code/releases/download/cocode-ios-latest/CoCode-unsigned.ipa",
    releasePage: "https://github.com/doublepi123/co_code/releases",
    iosReleasePage: "https://github.com/doublepi123/co_code/releases?q=%22CoCode+iOS%22",
  },
  coxReleases: "https://github.com/doublepi123/cox/releases/latest",
};

export function detectPlatform({
  userAgent = "",
  platform = "",
  maxTouchPoints = 0,
  uadPlatform = "",
  uadArchitecture = "",
} = {}) {
  const ua = String(userAgent);
  const plat = String(uadPlatform || platform);
  const arch = String(uadArchitecture).toLowerCase();

  if (
    /iPhone|iPad|iPod/i.test(ua) ||
    /^iOS$/i.test(plat) ||
    (/Mac/i.test(plat) && Number(maxTouchPoints) > 1)
  ) {
    return { os: "ios", target: "ios", archKnown: true };
  }
  if (/Android/i.test(ua) || /Android/i.test(plat)) {
    return { os: "android", target: "android", archKnown: true };
  }
  if (/Win/i.test(plat) || /Windows/i.test(ua)) {
    return { os: "windows", target: "win-x64", archKnown: true };
  }
  if (/Mac/i.test(plat) || /Macintosh|Mac OS X/i.test(ua)) {
    if (arch.includes("arm")) {
      return { os: "macos", target: "mac-arm64", archKnown: true };
    }
    if (arch.includes("x86") || arch.includes("amd") || arch.includes("ia32")) {
      return { os: "macos", target: "mac-x64", archKnown: true };
    }
    if (/ARM64|Apple Silicon/i.test(ua)) {
      return { os: "macos", target: "mac-arm64", archKnown: true };
    }
    return { os: "macos", target: "mac-arm64", archKnown: false };
  }
  if (/Linux|X11/i.test(plat) || /Linux|X11/i.test(ua)) {
    return { os: "linux", target: "linux", archKnown: true };
  }
  return { os: "unknown", target: null, archKnown: false };
}
