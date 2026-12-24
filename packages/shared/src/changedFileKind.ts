import type { PullRequestChangeBreakdown } from "@t3tools/contracts";

export type ChangedFileKind = keyof NonNullable<PullRequestChangeBreakdown>;

const GENERATED_FILES = new Set([
  ".terraform.lock.hcl",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "composer.lock",
  "deno.lock",
  "flake.lock",
  "gemfile.lock",
  "go.sum",
  "go.work.sum",
  "gradle.lockfile",
  "mix.lock",
  "module.bazel.lock",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "package.resolved",
  "packages.lock.json",
  "pdm.lock",
  "pipfile.lock",
  "pixi.lock",
  "pnpm-lock.yaml",
  "podfile.lock",
  "poetry.lock",
  "pubspec.lock",
  "uv.lock",
  "yarn.lock",
]);
const GENERATED_NAME =
  /(^zz_generated\.|\.generated\.|\.gen\.|\.(g|freezed)\.dart$|\.designer\.cs$|\.g(\.i)?\.cs$|\.pb\.(gw\.)?go$|\.(pb|grpc)\.swift$|\.pb(grpc|enum|json|server)?\.dart$|_pb2(_grpc)?\.pyi?$|_pb\.(js|ts|d\.ts)$|\.pb-c\.[ch]$|\.pb\.(cc|h)$|\.min\.(js|css)$|\.([cm]?js|jsx|d\.[cm]?ts|css)\.map$)/i;
const GENERATED_DIRS = new Set(["__generated__", "_generated", "generated"]);

const MOCK_NAME = /(\.snap$|\.(mocks?|fixtures?|stubs?|fakes?)\.[^.]+$)/i;
const DOTNET_SNAPSHOT_NAME = /\.(approved|verified)\.(cs|csv|html|json|md|sql|txt|xml|ya?ml)$/;
// Case-sensitive after the prefix: `MockClock.ts` is a mock, `Mockup.ts` is not.
const MOCK_PREFIX = /^([Mm]ocks?|[Ff]ixtures?|[Ss]tubs?|[Ff]akes?)([-_.A-Z]|$)/;
const MOCK_DIRS = new Set([
  "__fixtures__",
  "__mocks__",
  "__snapshots__",
  "fakes",
  "fixture",
  "fixtures",
  "mock",
  "mocks",
  "stubs",
  "testdata",
  "testfixtures",
]);

const TEST_NAME =
  /(\.(test|spec|e2e|eval|stories)\.[^.]+$|\.(?:(?:test|spec)-d|cy|story)\.[cm]?[jt]sx?$|_(tests?|spec)\.[^.]+$|^test_.+\.py$|^tests\.(py|rs)$|\.tftest\.(hcl|json)$|^conftest\.py$|^(vitest|jest)\.setup\.[^.]+$|\.bats$|\.tests\.ps1$)/i;
const CLASS_TEST_NAME = /((Tests?|Spec)\.(java|kt|kts|scala|groovy|cs|php|swift|m)|Tests?\.mm)$/;
const CPP_FILE = /\.(cc|cpp|cxx|mm|h|hpp)$/i;
const CPP_UNITTEST_NAME = /_unittests?\.[^.]+$/i;
const CPP_CLASS_TEST_NAME = /Tests?\.(cc|cpp|cxx)$/;
const CPP_CLASS_TEST_DIR = /^(ut|ft|unittests|localtests)_/;
const STANDALONE_JS_TEST = /^(test|spec)\.([cm]?[jt]s|[jt]sx)$/i;
const GRADLE_TEST_PATH =
  /(^|\/)src\/[a-z]\w*Test\/(assets|groovy|java|kotlin|res|resources|scala)\//;
const TEST_DIRS = new Set([
  "__tests__",
  "__test__",
  "cypress",
  "e2e",
  "evals",
  "spec",
  "specs",
  "test",
  "tests",
]);

const DOCS_NAME =
  /^(?:readme|changelog|contributing|authors|contributors|license|licence|copying|notice)$|\.(md|mdx|markdown|rst|adoc|txt)$/i;
const LICENSE_VARIANT_NAME = /^(?:LICEN[SC]E|Licen[sc]e|COPYING)[-_][\w-]+(?:\.\d+)*$/;
// Plain-text files that tools read as config or input, not prose.
const NOT_DOCS_NAME =
  /^(requirements.*|(dev|test)-requirements|constraints.*|CMakeLists|robots|llms)\.txt$/i;
const REQUIREMENTS_PATH = /(^|\/)requirements\/[^/]+\.txt$/i;

/**
 * Sorts a changed file by its path alone, using common naming conventions. Lockfiles and build
 * output count as generated, and test support (mocks, fixtures, snapshots) is kept apart from the
 * tests themselves, and prose (Markdown, plain text) is its own kind, so a reviewer can see how much of a change is logic.
 */
export function isTestChangedFile(path: string): boolean {
  const kind = classifyChangedFile(path);
  return kind === "tests" || kind === "mocks";
}

function isCppTest(name: string, lowerCaseDirs: ReadonlyArray<string>): boolean {
  if (!CPP_FILE.test(name)) return false;
  return (
    CPP_UNITTEST_NAME.test(name) ||
    lowerCaseDirs.includes("unittests") ||
    (CPP_CLASS_TEST_NAME.test(name) && lowerCaseDirs.some((dir) => CPP_CLASS_TEST_DIR.test(dir)))
  );
}

export function classifyChangedFile(path: string): ChangedFileKind {
  const segments = path.split("/");
  const name = segments.pop() ?? "";
  const dirs = segments.map((segment) => segment.toLowerCase());
  const inDir = (set: ReadonlySet<string>) => dirs.some((dir) => set.has(dir));
  if (GENERATED_FILES.has(name.toLowerCase()) || GENERATED_NAME.test(name) || inDir(GENERATED_DIRS))
    return "generated";
  if (
    MOCK_NAME.test(name) ||
    DOTNET_SNAPSHOT_NAME.test(name) ||
    MOCK_PREFIX.test(name) ||
    inDir(MOCK_DIRS)
  )
    return "mocks";
  if (
    TEST_NAME.test(name) ||
    CLASS_TEST_NAME.test(name) ||
    STANDALONE_JS_TEST.test(name) ||
    inDir(TEST_DIRS) ||
    GRADLE_TEST_PATH.test(path) ||
    isCppTest(name, dirs)
  )
    return "tests";
  if (
    (DOCS_NAME.test(name) || LICENSE_VARIANT_NAME.test(name)) &&
    !NOT_DOCS_NAME.test(name) &&
    !REQUIREMENTS_PATH.test(path)
  )
    return "docs";
  return "code";
}
