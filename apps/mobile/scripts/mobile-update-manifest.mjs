import { createPrivateKey, sign } from "node:crypto";
import { readFile, writeFile, rename } from "node:fs/promises";

const channels = ["android", "sideload", "testflight"];
const localizedNotes = (version) => ({
  en: "Cox Mobile " + version + ". See the release notes for details.",
  "zh-CN": "Cox Mobile " + version + "。详情请参阅发行说明。",
});

function validEntry(entry) {
  return (
    entry !== null &&
    typeof entry === "object" &&
    typeof entry.version === "string" &&
    typeof entry.build === "string" &&
    entry.build.length > 0 &&
    entry.notes !== null &&
    typeof entry.notes === "object" &&
    typeof entry.notes.en === "string" &&
    typeof entry.notes["zh-CN"] === "string"
  );
}

function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value);
  if (!match) throw new Error("Invalid mobile release version: " + value);
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? ""];
}

function compareVersion(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  if (left[3] === right[3]) return 0;
  if (left[3] === "") return 1;
  if (right[3] === "") return -1;
  return left[3].localeCompare(right[3], undefined, { numeric: true });
}

function compareBuild(a, b) {
  const left = a.split(/[. +_-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  const right = b.split(/[. +_-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const x = left[index] ?? 0;
    const y = right[index] ?? 0;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    return String(x).localeCompare(String(y), undefined, { numeric: true });
  }
  return 0;
}

function readManifest(value) {
  if (value === undefined) return { schema: 1, channels: {} };
  const manifest = JSON.parse(value);
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    manifest.schema !== 1 ||
    manifest.channels === null ||
    typeof manifest.channels !== "object" ||
    Array.isArray(manifest.channels)
  ) {
    throw new Error("Existing mobile update manifest must use schema 1");
  }
  for (const [channel, entry] of Object.entries(manifest.channels)) {
    if (!channels.includes(channel) || !validEntry(entry))
      throw new Error("Invalid existing mobile update channel: " + channel);
    parseVersion(entry.version);
  }
  return manifest;
}

function merge(manifest, candidates) {
  if (candidates === null || typeof candidates !== "object" || Array.isArray(candidates)) {
    throw new Error("Candidates must be a JSON object");
  }
  for (const channel of channels) {
    const candidate = candidates[channel];
    if (candidate === undefined || candidate === null || candidate.available === false) continue;
    if (!validEntry(candidate)) throw new Error("Invalid " + channel + " candidate");
    parseVersion(candidate.version);
    const current = manifest.channels[channel];
    if (
      current === undefined ||
      compareVersion(candidate.version, current.version) > 0 ||
      (compareVersion(candidate.version, current.version) === 0 &&
        compareBuild(candidate.build, current.build) > 0)
    ) {
      manifest.channels[channel] = {
        version: candidate.version,
        build: candidate.build,
        notes: { en: candidate.notes.en, "zh-CN": candidate.notes["zh-CN"] },
      };
    }
  }
  return manifest;
}

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

let privateKeyCache;
function createToken() {
  const keyId = process.env.APPLE_API_KEY_ID;
  const issuer = process.env.APPLE_API_ISSUER;
  if (!keyId || !issuer || !privateKeyCache)
    throw new Error("App Store Connect credentials are incomplete");
  const now = Math.floor(Date.now() / 1000);
  const unsigned =
    encode({ alg: "ES256", kid: keyId, typ: "JWT" }) +
    "." +
    encode({ iss: issuer, iat: now, exp: now + 900, aud: "appstoreconnect-v1" });
  const signature = sign("sha256", Buffer.from(unsigned), {
    key: createPrivateKey(privateKeyCache),
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return unsigned + "." + signature;
}

async function ascGet(url, token) {
  const response = await fetch(url, { headers: { Authorization: "Bearer " + token } });
  if (!response.ok)
    throw new Error("App Store Connect returned " + response.status + " for " + url);
  return response.json();
}

async function ascGetOptional(url, token) {
  const response = await fetch(url, { headers: { Authorization: "Bearer " + token } });
  if (response.status === 404) return null;
  if (!response.ok)
    throw new Error("App Store Connect returned " + response.status + " for " + url);
  return response.json();
}

function candidateFromAppStoreConnect(buildResponse, prereleaseResponse, betaDetailResponse) {
  const attributes = buildResponse?.data?.attributes;
  const version = prereleaseResponse?.data?.attributes?.version;
  const build = attributes?.version;
  const beta = betaDetailResponse?.data?.attributes;
  if (
    attributes?.processingState !== "VALID" ||
    attributes.expired !== false ||
    typeof version !== "string" ||
    typeof build !== "string" ||
    !beta
  )
    return null;
  const readyStates = ["READY_FOR_BETA_TESTING", "IN_BETA_TESTING"];
  if (
    !readyStates.includes(beta.internalBuildState) &&
    !readyStates.includes(beta.externalBuildState)
  )
    return null;
  const normalizedVersion = /^\d+\.\d+$/.test(version) ? version + ".0" : version;
  parseVersion(normalizedVersion);
  return { version: normalizedVersion, build, notes: localizedNotes(normalizedVersion) };
}

async function availableTestFlightCandidate() {
  privateKeyCache = await readFile(process.env.APPLE_API_PRIVATE_KEY_PATH, "utf8");
  const token = createToken();
  const base = "https://api.appstoreconnect.apple.com/v1";
  const appQuery = new URLSearchParams({
    "filter[bundleId]": "dev.doublepi.cox.mobile",
    limit: "200",
  });
  const apps = await ascGet(base + "/apps?" + appQuery, token);
  const appId = apps.data?.[0]?.id;
  if (!appId) throw new Error("App Store Connect app dev.doublepi.cox.mobile was not found");
  const buildQuery = new URLSearchParams({
    "filter[app]": appId,
    "filter[processingState]": "VALID",
    sort: "-uploadedDate",
    limit: "50",
    "fields[builds]": "version,uploadedDate,processingState,expired",
  });
  const builds = await ascGet(base + "/builds?" + buildQuery, token);
  const eligible = [];
  for (const build of builds.data ?? []) {
    const id = encodeURIComponent(build.id);
    const [prerelease, betaDetail] = await Promise.all([
      ascGetOptional(base + "/builds/" + id + "/preReleaseVersion", token),
      ascGetOptional(base + "/builds/" + id + "/buildBetaDetail", token),
    ]);
    const candidate = candidateFromAppStoreConnect(build, prerelease, betaDetail);
    if (candidate !== null) eligible.push(candidate);
  }
  eligible.sort((a, b) => compareVersion(b.version, a.version) || compareBuild(b.build, a.build));
  return eligible[0] ?? null;
}

async function runFixtures() {
  const buildResponse = {
    data: {
      type: "builds",
      id: "build-155",
      attributes: { version: "155", processingState: "VALID", expired: false },
    },
  };
  const prereleaseResponse = {
    data: {
      type: "preReleaseVersions",
      id: "prerelease-1-5",
      attributes: { version: "1.5.0", platform: "IOS" },
    },
  };
  const notReadyBetaDetail = {
    data: {
      type: "buildBetaDetails",
      id: "beta-detail-155",
      attributes: {
        internalBuildState: "PROCESSING",
        externalBuildState: "WAITING_FOR_BETA_REVIEW",
      },
    },
  };
  if (
    candidateFromAppStoreConnect(buildResponse, prereleaseResponse, notReadyBetaDetail) !== null
  ) {
    throw new Error("processing TestFlight build was considered available");
  }

  const previous = {
    schema: 1,
    channels: {
      android: { version: "1.4.0", build: "10400", notes: localizedNotes("1.4.0") },
      sideload: { version: "1.4.0", build: "1.40", notes: localizedNotes("1.4.0") },
      testflight: { version: "1.4.0", build: "140", notes: localizedNotes("1.4.0") },
    },
  };
  const merged = merge(structuredClone(previous), {
    android: { available: false, version: "1.5.0", build: "10500", notes: localizedNotes("1.5.0") },
    sideload: { version: "1.5.0", build: "1.50", notes: localizedNotes("1.5.0") },
    testflight: candidateFromAppStoreConnect(buildResponse, prereleaseResponse, notReadyBetaDetail),
  });
  if (merged.channels.android.version !== "1.4.0")
    throw new Error("unsigned Android candidate changed the manifest");
  if (merged.channels.testflight.version !== "1.4.0")
    throw new Error("not-ready TestFlight build replaced the prior ready release");
  if (merged.channels.sideload.version !== "1.5.0")
    throw new Error("new sideload candidate was not merged");

  const readyBetaDetail = {
    data: {
      type: "buildBetaDetails",
      id: "beta-detail-155",
      attributes: {
        internalBuildState: "READY_FOR_BETA_TESTING",
        externalBuildState: "WAITING_FOR_BETA_REVIEW",
      },
    },
  };
  const readyCandidate = candidateFromAppStoreConnect(
    buildResponse,
    prereleaseResponse,
    readyBetaDetail,
  );
  if (readyCandidate?.version !== "1.5.0" || readyCandidate.build !== "155") {
    throw new Error(
      "App Store Connect build relationships were not mapped to marketing version and build number",
    );
  }
  merge(merged, { testflight: readyCandidate });
  if (
    merged.channels.testflight.version !== "1.5.0" ||
    merged.channels.testflight.build !== "155"
  ) {
    throw new Error("ready TestFlight build did not advance the channel");
  }
  const stale = merge(structuredClone(merged), {
    sideload: { version: "1.3.9", build: "99999", notes: localizedNotes("1.3.9") },
  });
  if (stale.channels.sideload.version !== "1.5.0")
    throw new Error("stale release moved the rolling channel backwards");
  console.log("mobile update manifest API fixtures passed");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--fixtures")) return runFixtures();
  const option = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const manifestPath = option("--manifest");
  const outputPath = option("--output");
  if (!manifestPath || !outputPath)
    throw new Error(
      "Usage: mobile-update-manifest.mjs --manifest PATH --output PATH [--candidates PATH | --refresh-testflight]",
    );
  let manifest;
  try {
    manifest = readManifest(await readFile(manifestPath, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    manifest = readManifest(undefined);
  }
  let candidates;
  if (args.includes("--refresh-testflight")) {
    const candidate = await availableTestFlightCandidate();
    candidates = candidate === null ? {} : { testflight: candidate };
  } else {
    const candidatesPath = option("--candidates");
    if (!candidatesPath) throw new Error("Provide --candidates or --refresh-testflight");
    candidates = JSON.parse(await readFile(candidatesPath, "utf8"));
  }
  const result = merge(manifest, candidates);
  const temporary = outputPath + ".tmp";
  await writeFile(temporary, JSON.stringify(result, null, 2) + "\n");
  await rename(temporary, outputPath);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
