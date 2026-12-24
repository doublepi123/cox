import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { mFallback, type M } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject } from "./models.ts";
import {
  buildProjectGroups,
  deriveLogicalProjectKeyFromSettings,
  isRepositoryRootProject,
  isSubfolderOfRepositoryGroup,
  groupIconFallbacks,
  memberIconFallbacks,
  projectIconFallbacksByKey,
  pickableProjectGroups,
  derivePhysicalProjectKey,
  resolveGroupDefaultProject,
  resolveScratchProjectScopeKey,
  sameProjectGroupOrder,
  sameProjects,
  sortProjectsByGroupOrder,
  type ProjectGroupingSettings,
} from "./projectGrouping.ts";
import { projectHasReadyProvider, resolveNewThreadProject } from "./newThreadProject.ts";

const environmentId = EnvironmentId.make("environment");

const repositoryIdentity = {
  canonicalKey: "github.com/t3tools/t3code",
  locator: {
    source: "git-remote" as const,
    remoteName: "upstream",
    remoteUrl: "https://github.com/t3tools/t3code.git",
  },
  provider: SourceControlProviderKind.make("github"),
  owner: "t3tools",
  name: "t3code",
  displayName: "Cox",
};

function makeProject(
  id: string,
  workspaceRoot: string,
  overrides: Partial<EnvironmentProject> = {},
): EnvironmentProject {
  return {
    environmentId,
    id: ProjectId.make(id),
    title: id,
    workspaceRoot,
    repositoryIdentity,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function settings(
  mode: ProjectGroupingSettings["sidebarProjectGroupingMode"],
  overrides: ProjectGroupingSettings["sidebarProjectGroupingOverrides"] = {},
): ProjectGroupingSettings {
  return {
    sidebarProjectGroupingMode: mode,
    sidebarProjectGroupingOverrides: overrides,
  };
}

describe("sameProjects", () => {
  it("compares fallback lists by element identity and length", () => {
    const first = makeProject("first", "/work/first");
    const second = makeProject("second", "/work/second");
    expect(sameProjects([first, second], [first, second])).toBe(true);
    expect(sameProjects([first], [first, second])).toBe(false);
    expect(sameProjects([first, second], [second, first])).toBe(false);
    expect(sameProjects(undefined, [first])).toBe(false);
    expect(sameProjects(undefined, undefined)).toBe(true);
  });
});

describe("buildProjectGroups", () => {
  it("labels whole-repository groups from repository identity", () => {
    const subfolder = makeProject("design-study", "/work/NewCo/reference/design-study", {
      title: "Design Study",
      updatedAt: "2026-07-03T00:00:00.000Z",
      repositoryIdentity: {
        ...repositoryIdentity,
        canonicalKey: "github.com/t3tools/newco",
        origin: { canonicalKey: repositoryIdentity.canonicalKey, displayName: "T3 Code" },
      },
    });
    const root = makeProject("NewCo", "/work/NewCo", {
      updatedAt: "2026-07-02T00:00:00.000Z",
      repositoryIdentity: {
        ...repositoryIdentity,
        canonicalKey: "github.com/t3tools/newco",
        origin: { canonicalKey: repositoryIdentity.canonicalKey, displayName: "T3 Code" },
      },
    });
    const lowercasedIdentity = {
      ...repositoryIdentity,
      canonicalKey: "github.com/t3tools/newco",
      name: "T3CODE",
      displayName: "T3 Code",
      origin: { canonicalKey: repositoryIdentity.canonicalKey, displayName: "T3 Code" },
    };
    const clone = makeProject("NewCo", "/remote/NewCo", {
      environmentId: EnvironmentId.make("remote"),
      updatedAt: "2026-07-01T00:00:00.000Z",
      repositoryIdentity: lowercasedIdentity,
    });

    const groups = buildProjectGroups({
      projects: [subfolder, root, clone],
      settings: settings("repository"),
      preferredEnvironmentId: environmentId,
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]?.label).toBe("T3 Code");

    const pathGroups = buildProjectGroups({
      projects: [
        makeProject("design", "/work/t3code/design", {
          title: "Design docs",
          repositoryIdentity: { ...repositoryIdentity, rootPath: "/work/t3code" },
        }),
        makeProject("design", "/remote/t3code/design", {
          environmentId: EnvironmentId.make("remote"),
          title: "design",
          repositoryIdentity: { ...repositoryIdentity, rootPath: "/remote/t3code" },
        }),
        makeProject("t3code", "/work/t3code", {
          repositoryIdentity: { ...repositoryIdentity, rootPath: "/work/t3code" },
        }),
      ],
      settings: settings("repository_path"),
      preferredEnvironmentId: environmentId,
    });
    expect(pathGroups.map((group) => group.label)).toEqual(["Design docs", "t3code"]);
  });

  it.each(["repository", "repository_path", "separate"] as const)(
    "keeps scratch project ownership separate by default in %s mode",
    (mode) => {
      const projects = [
        makeProject("scratch-local", "/local/scratch", {
          isScratch: true,
          repositoryIdentity: null,
        }),
        makeProject("scratch-remote", "/remote/scratch", {
          environmentId: EnvironmentId.make("remote"),
          isScratch: true,
          repositoryIdentity: null,
        }),
      ];
      const groups = buildProjectGroups({ projects, settings: settings(mode) });
      expect(groups.map((group) => group.key)).toEqual(projects.map(derivePhysicalProjectKey));
      expect(groups.map((group) => group.memberProjectRefs)).toEqual(
        projects.map((project) => [
          { environmentId: project.environmentId, projectId: project.id },
        ]),
      );
      expect(
        buildProjectGroups({ projects, settings: settings(mode), groupScratchProjects: true }),
      ).toHaveLength(1);
    },
  );

  it.each(["repository", "repository_path", "separate"] as const)(
    "migrates a pre-config %s scratch selection and retains it after the original host is removed",
    (mode) => {
      const local = makeProject("scratch-local", "/local/repo/scratch", {
        repositoryIdentity: { ...repositoryIdentity, rootPath: "/local/repo" },
      });
      const remote = makeProject("scratch-remote", "/remote/scratch", {
        environmentId: EnvironmentId.make("remote"),
        repositoryIdentity: null,
        isScratch: true,
      });
      const groupingSettings = settings(mode);
      const selectedBeforeConfig = deriveLogicalProjectKeyFromSettings(local, groupingSettings);
      const loaded = [{ ...local, isScratch: true as const }, remote];
      const migrated = resolveScratchProjectScopeKey(
        selectedBeforeConfig,
        loaded,
        groupingSettings,
      );
      const scratchKey = buildProjectGroups({
        projects: loaded,
        settings: groupingSettings,
        groupScratchProjects: true,
      })[0]!.key;
      expect(migrated).toBe(scratchKey);
      expect(resolveScratchProjectScopeKey(migrated, [remote], groupingSettings)).toBe(scratchKey);
      expect(
        buildProjectGroups({
          projects: [remote],
          settings: groupingSettings,
          groupScratchProjects: true,
        })[0]?.memberProjectRefs,
      ).toEqual([{ environmentId: remote.environmentId, projectId: remote.id }]);
    },
  );

  it("retains a repository filter that still belongs to an ordinary project", () => {
    const scratch = makeProject("scratch", "/scratch", { isScratch: true });
    const ordinary = makeProject("ordinary", "/ordinary");
    const key = deriveLogicalProjectKeyFromSettings(ordinary, settings("repository"));
    expect(resolveScratchProjectScopeKey(key, [scratch, ordinary])).toBe(key);
  });

  it.each(["repository", "repository_path", "separate"] as const)(
    "coalesces scratch homes in %s mode without merging ordinary same-title projects",
    (mode) => {
      const remoteEnvironmentId = EnvironmentId.make("remote");
      const projects = [
        makeProject("scratch-local", "/local/scratch", {
          title: "No project",
          isScratch: true,
          repositoryIdentity: null,
        }),
        makeProject("scratch-remote", "/remote/scratch", {
          title: "No project",
          environmentId: remoteEnvironmentId,
          isScratch: true,
        }),
        makeProject("scratch-duplicate", "/remote/scratch/", {
          title: "No project",
          environmentId: remoteEnvironmentId,
          isScratch: true,
          repositoryIdentity: null,
          updatedAt: "2026-07-02T00:00:00.000Z",
        }),
        makeProject("ordinary", "/ordinary", { title: "No project" }),
        makeProject("reserved-collision", "/other", {
          title: "No project",
          repositoryIdentity: { ...repositoryIdentity, canonicalKey: "\0no-project" },
        }),
      ];
      const groups = buildProjectGroups({
        projects,
        groupScratchProjects: true,
        settings: settings(mode, { [derivePhysicalProjectKey(projects[0]!)]: "separate" }),
        preferredEnvironmentId: remoteEnvironmentId,
      });
      expect(groups).toHaveLength(3);
      const scratch = groups.find((group) => group.representative.isScratch)!;
      expect(scratch.label).toBe("No project");
      expect(scratch.representative.id).toBe(projects[2]?.id);
      expect(scratch.members).toHaveLength(2);
      expect(scratch.memberProjectRefs).toEqual(
        projects.slice(0, 3).map((project) => ({
          environmentId: project.environmentId,
          projectId: project.id,
        })),
      );
      expect(resolveScratchProjectScopeKey(derivePhysicalProjectKey(projects[1]!), projects)).toBe(
        scratch.key,
      );
      expect(resolveScratchProjectScopeKey(derivePhysicalProjectKey(projects[3]!), projects)).toBe(
        derivePhysicalProjectKey(projects[3]!),
      );
      expect(groups.filter((group) => !group.representative.isScratch)).toHaveLength(2);
    },
  );

  it("translates default scratch names in separate groups and keeps custom titles", () => {
    const bracketed: M = (encodedMsg, options) => {
      const english = mFallback(encodedMsg, options);
      return `[${english}]` as typeof english;
    };
    const groups = buildProjectGroups(
      {
        projects: [
          makeProject("scratch-default", "/scratch/a", {
            title: "No project",
            isScratch: true,
            repositoryIdentity: null,
          }),
          makeProject("scratch-named", "/scratch/b", {
            title: "Sketches",
            hasCustomTitle: true,
            isScratch: true,
            repositoryIdentity: null,
          }),
          makeProject("scratch-reset", "/scratch/c", {
            title: "No project",
            hasCustomTitle: true,
            isScratch: true,
            repositoryIdentity: null,
          }),
        ],
        settings: settings("repository"),
      },
      bracketed,
    );
    expect(groups.map((group) => group.label)).toEqual([
      "[No project]",
      "Sketches",
      "[No project]",
    ]);
  });

  it("preserves every physical clone as a selectable member in repository modes", () => {
    const projects = [
      makeProject("t3code", "/work/t3code"),
      makeProject("t3code-2", "/work/t3code-2"),
      makeProject("t3code-3", "/work/t3code-3"),
    ];

    for (const mode of ["repository", "repository_path"] as const) {
      const groups = buildProjectGroups({ projects, settings: settings(mode) });
      expect(groups).toHaveLength(1);
      expect(groups[0]?.members.map((member) => member.project.id)).toEqual([
        "t3code",
        "t3code-2",
        "t3code-3",
      ]);
      expect(groups[0]?.memberProjectRefs).toHaveLength(3);
    }
  });

  it("represents a repository group by its root checkout, even when it was added last", () => {
    const remoteEnvironmentId = EnvironmentId.make("remote");
    const local = { ...repositoryIdentity, rootPath: "/work/workspace" };
    const remote = { ...repositoryIdentity, rootPath: "/srv/workspace" };
    const archivedTool = makeProject("old-tool", "/work/workspace/_archive/old-tool", {
      repositoryIdentity: local,
    });
    const app = makeProject("app-a", "/work/workspace/app-a", { repositoryIdentity: local });
    const remoteApp = makeProject("remote-app", "/srv/workspace/app-a", {
      environmentId: remoteEnvironmentId,
      repositoryIdentity: remote,
    });
    const remoteRoot = makeProject("remote-root", "/srv/workspace", {
      environmentId: remoteEnvironmentId,
      repositoryIdentity: remote,
    });
    const root = makeProject("workspace", "/work/workspace", { repositoryIdentity: local });
    const representativeOf = (
      projects: ReadonlyArray<EnvironmentProject>,
      preferredEnvironmentId: EnvironmentId | null = null,
    ) =>
      buildProjectGroups({ projects, settings: settings("repository"), preferredEnvironmentId })[0]
        ?.representative.id;

    expect(representativeOf([archivedTool, app, root])).toBe("workspace");
    expect(representativeOf([archivedTool, app, remoteApp, remoteRoot, root], environmentId)).toBe(
      "workspace",
    );
    expect(
      representativeOf([archivedTool, app, remoteApp, remoteRoot, root], remoteEnvironmentId),
    ).toBe("remote-root");
    // A local root is not worth leaving the current environment for.
    expect(representativeOf([archivedTool, root, remoteApp], remoteEnvironmentId)).toBe(
      "remote-app",
    );
    expect(representativeOf([archivedTool, app])).toBe("old-tool");

    // A new thread with no current or last-used project starts from the first project's group.
    const all = [archivedTool, app, remoteApp, remoteRoot, root];
    expect(resolveGroupDefaultProject(archivedTool, all, settings("repository")).id).toBe(
      "workspace",
    );
    expect(resolveGroupDefaultProject(remoteApp, all, settings("repository")).id).toBe(
      "remote-root",
    );
    expect(resolveGroupDefaultProject(archivedTool, all, settings("separate")).id).toBe("old-tool");
  });

  it("groups UNC checkouts against git's forward-slash UNC repository root", () => {
    const uncIdentity = {
      ...repositoryIdentity,
      rootPath: "//localhost/C$/work/workspace",
    };
    const root = makeProject("workspace", "\\\\localhost\\C$\\work\\workspace", {
      repositoryIdentity: uncIdentity,
    });
    const web = makeProject("web", "\\\\LOCALHOST\\C$\\WORK\\WORKSPACE\\apps\\web", {
      repositoryIdentity: uncIdentity,
    });
    const api = makeProject("api", "\\\\localhost\\C$\\work\\workspace\\apps\\api", {
      repositoryIdentity: uncIdentity,
    });

    const groups = buildProjectGroups({
      projects: [root, web, api],
      settings: settings("repository_path"),
    });
    expect(groups.map((group) => group.key)).toEqual([
      "github.com/t3tools/t3code",
      "github.com/t3tools/t3code::apps/web",
      "github.com/t3tools/t3code::apps/api",
    ]);
    expect(isRepositoryRootProject(root)).toBe(true);
    expect(isRepositoryRootProject(web)).toBe(false);
    expect(isSubfolderOfRepositoryGroup("github.com/t3tools/t3code", web)).toBe(true);
  });

  it("does not treat other shares, sibling folders or POSIX `//` roots as UNC repository members", () => {
    const uncIdentity = { ...repositoryIdentity, rootPath: "//localhost/C$/work/workspace" };
    const cases = [
      makeProject("other-share", "\\\\localhost\\D$\\work\\workspace\\apps\\web", {
        repositoryIdentity: uncIdentity,
      }),
      makeProject("sibling-prefix", "\\\\localhost\\C$\\work\\workspace-extra\\apps\\web", {
        repositoryIdentity: uncIdentity,
      }),
      makeProject("posix-double-slash", "/work/workspace/apps/web", {
        repositoryIdentity: { ...repositoryIdentity, rootPath: "//work/workspace" },
      }),
    ];
    for (const project of cases) {
      expect(isSubfolderOfRepositoryGroup("github.com/t3tools/t3code", project)).toBe(false);
    }
  });

  it("keeps a fork apart from its upstream checkout and labels it by its own remote", () => {
    const fork = makeProject("fork", "/work/t3code-fork", {
      repositoryIdentity: {
        ...repositoryIdentity,
        origin: {
          canonicalKey: "github.com/julius/t3code-fork",
          displayName: "julius/t3code-fork",
        },
      },
    });
    const forkWorktree = makeProject("fork-2", "/work/t3code-fork-2", {
      repositoryIdentity: fork.repositoryIdentity,
    });
    const projects = [makeProject("t3code", "/work/t3code"), fork, forkWorktree];

    const groups = buildProjectGroups({ projects, settings: settings("repository") });
    expect(groups.map((group) => group.key)).toEqual([
      "github.com/t3tools/t3code",
      "github.com/julius/t3code-fork",
    ]);
    expect(groups[1]?.members.map((member) => member.project.id)).toEqual(["fork", "fork-2"]);
    expect(groups[1]?.label).toBe("julius/t3code-fork");
  });

  it("labels a renamed group by its title even when it matches the repository name", () => {
    const folderTitles = [
      makeProject("t3code", "/work/t3code", { title: "t3code" }),
      makeProject("t3code-2", "/work/t3code-2", { title: "t3code" }),
    ];
    const renamed = folderTitles.map((project) => ({ ...project, hasCustomTitle: true }));
    const label = (projects: ReadonlyArray<EnvironmentProject>) =>
      buildProjectGroups({ projects, settings: settings("repository") })[0]?.label;
    expect(label(folderTitles)).toBe("Cox");
    expect(label(renamed)).toBe("t3code");
  });

  it("keeps a group rename when another checkout or subfolder joins", () => {
    const checkout = (id: string, root: string, overrides: Partial<EnvironmentProject> = {}) =>
      makeProject(id, root, {
        title: "t3code",
        repositoryIdentity: { ...repositoryIdentity, rootPath: root },
        ...overrides,
      });
    const renamed = checkout("renamed", "/work/t3code", { title: "T3", hasCustomTitle: true });
    const joined = checkout("joined", "/remote/t3code", {
      environmentId: EnvironmentId.make("remote"),
    });
    const renamedSubfolder = makeProject("web", "/remote/t3code/apps/web", {
      title: "Web",
      hasCustomTitle: true,
      repositoryIdentity: { ...repositoryIdentity, rootPath: "/remote/t3code" },
    });
    const label = (projects: ReadonlyArray<EnvironmentProject>) =>
      buildProjectGroups({ projects, settings: settings("repository") })[0]?.label;
    expect(label([renamed, joined])).toBe("T3");
    expect(label([joined, renamedSubfolder])).toBe("Cox");
    expect(label([{ ...renamed, repositoryIdentity }, joined])).toBe("T3");
    const joinedSubfolder = makeProject("web", "/work/t3code/apps/web", {
      title: "web",
      repositoryIdentity: { ...repositoryIdentity, rootPath: "/work/t3code" },
    });
    const folderGroupLabel = buildProjectGroups({
      projects: [renamedSubfolder, joinedSubfolder],
      settings: settings("repository_path"),
    })[0]?.label;
    expect(folderGroupLabel).toBe("Web");
  });

  it.each([
    ["/", ["/", "/app", "/tools"]],
    ["D:\\", ["D:/", "D:/app", "D:/tools"]],
  ] as const)("keeps folder groups apart in a repository checked out at %s", (rootPath, paths) => {
    const identity = { ...repositoryIdentity, rootPath };
    const groups = buildProjectGroups({
      projects: paths.map((path, index) =>
        makeProject(`project-${index}`, path, { repositoryIdentity: identity }),
      ),
      settings: settings("repository_path"),
    });

    const key = repositoryIdentity.canonicalKey;
    expect(groups.map((group) => group.key)).toEqual([key, `${key}::app`, `${key}::tools`]);
  });

  it("keeps a POSIX folder name ending in a backslash as part of the repository root", () => {
    const identity = { ...repositoryIdentity, rootPath: "/work/repo\\" };
    const groups = buildProjectGroups({
      projects: [
        makeProject("app", "/work/repo\\/app", { repositoryIdentity: identity }),
        makeProject("sibling", "/work/repo\\other", { repositoryIdentity: identity }),
      ],
      settings: settings("repository_path"),
    });

    const key = repositoryIdentity.canonicalKey;
    expect(groups.map((group) => group.key)).toEqual([`${key}::app`, key]);
  });

  it("keeps literal POSIX backslashes distinct from repository path separators", () => {
    const identity = { ...repositoryIdentity, canonicalKey: "host/org/repo", rootPath: "/repo" };
    const groups = buildProjectGroups({
      projects: [
        makeProject("literal", String.raw`/repo/a\b`, { repositoryIdentity: identity }),
        makeProject("nested", "/repo/a/b", { repositoryIdentity: identity }),
        makeProject("windows", String.raw`C:\repo\a\b`, {
          environmentId: EnvironmentId.make("windows"),
          repositoryIdentity: { ...identity, rootPath: String.raw`C:\repo` },
        }),
      ],
      settings: settings("repository_path"),
    });

    expect(groups.map((group) => group.key)).toEqual([
      String.raw`host/org/repo::a\b`,
      "host/org/repo::a/b",
    ]);
    expect(groups.map((group) => group.members.map(({ project }) => project.id))).toEqual([
      ["literal"],
      ["nested", "windows"],
    ]);
  });

  it("applies a physical-project override without dropping its siblings", () => {
    const first = makeProject("t3code", "/work/t3code");
    const second = makeProject("t3code-2", "/work/t3code-2");
    const third = makeProject("t3code-3", "/work/t3code-3");
    const groups = buildProjectGroups({
      projects: [first, second, third],
      settings: settings("repository", {
        [derivePhysicalProjectKey(second)]: "separate",
      }),
    });

    expect(groups).toHaveLength(2);
    expect(groups.flatMap((group) => group.members.map((member) => member.project.id))).toEqual([
      "t3code",
      "t3code-3",
      "t3code-2",
    ]);
  });

  it("dedupes stale registrations at one physical path using the freshest project", () => {
    const stale = makeProject("stale", "/work/t3code", {
      repositoryIdentity: null,
      updatedAt: "2026-07-01T00:00:00.000Z",
    });
    const fresh = makeProject("fresh", "/work/t3code/", {
      updatedAt: "2026-07-02T00:00:00.000Z",
    });

    const groups = buildProjectGroups({
      projects: [stale, fresh],
      settings: settings("repository"),
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members).toHaveLength(1);
    expect(groups[0]?.representative.id).toBe("fresh");
    expect(groups[0]?.memberProjectRefs).toHaveLength(2);
  });

  it("uses the freshest winner's repository identity when stale duplicates disagree", () => {
    const staleIdentity = {
      ...repositoryIdentity,
      canonicalKey: "github.com/t3tools/old-repository",
      name: "old-repository",
      displayName: "Old Repository",
    };
    const stale = makeProject("stale", "/work/t3code", {
      repositoryIdentity: staleIdentity,
      updatedAt: "2026-07-01T00:00:00.000Z",
    });
    const fresh = makeProject("fresh", "/work/t3code/", {
      updatedAt: "2026-07-02T00:00:00.000Z",
    });
    const sibling = makeProject("sibling", "/work/t3code-2");

    const groups = buildProjectGroups({
      projects: [stale, fresh, sibling],
      settings: settings("repository"),
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map((member) => member.project.id)).toEqual(["fresh", "sibling"]);
  });

  it("uses the freshest identity-bearing duplicate when the winner lacks identity", () => {
    const staleIdentity = {
      ...repositoryIdentity,
      canonicalKey: "github.com/t3tools/old-repository",
      name: "old-repository",
      displayName: "Old Repository",
    };
    const staleIdentified = makeProject("stale-identified", "/work/t3code", {
      repositoryIdentity: staleIdentity,
      updatedAt: "2026-07-01T00:00:00.000Z",
    });
    const freshIdentified = makeProject("fresh-identified", "/work/t3code/", {
      updatedAt: "2026-07-02T00:00:00.000Z",
    });
    const winner = makeProject("winner", "/work/t3code", {
      repositoryIdentity: null,
      updatedAt: "2026-07-03T00:00:00.000Z",
    });
    const sibling = makeProject("sibling", "/work/t3code-2");

    const groups = buildProjectGroups({
      projects: [staleIdentified, freshIdentified, winner, sibling],
      settings: settings("repository"),
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map((member) => member.project.id)).toEqual(["winner", "sibling"]);
  });
});

describe("project pins and archives", () => {
  const at = "2026-07-02T00:00:00.000Z";
  const remote = EnvironmentId.make("remote");
  const group = (...projects: EnvironmentProject[]) =>
    buildProjectGroups({ projects, settings: settings("repository") })[0]!;

  it("keeps a project visible while its machines disagree", () => {
    const local = makeProject("local", "/work/t3code");
    const other = makeProject("remote", "/work/t3code", { environmentId: remote });
    const partial = group({ ...local, pinnedAt: at, archivedAt: at }, other);
    expect(partial).toMatchObject({ pinned: true, archived: false });
    expect(group({ ...local, archivedAt: at }, { ...other, archivedAt: at }).archived).toBe(true);
  });

  it("offers pinned projects first and leaves archived ones out", () => {
    const pickable = pickableProjectGroups([
      { key: "a", pinned: false, archived: false },
      { key: "b", pinned: true, archived: true },
      { key: "c", pinned: true, archived: false },
      { key: "d", pinned: false, archived: true },
    ]);
    expect(pickable.map((entry) => entry.key)).toEqual(["c", "a"]);
  });
});

describe("sortProjectsByGroupOrder", () => {
  const remote = EnvironmentId.make("remote");
  const ref = (projectId: string, env = environmentId) => ({
    environmentId: env,
    projectId: ProjectId.make(projectId),
  });
  const project = (id: string, env: string = environmentId) => ({ id, environmentId: env });

  it("tells the same project id on two environments apart", () => {
    const sorted = sortProjectsByGroupOrder(
      [project("shared"), project("shared", remote)],
      [{ memberProjectRefs: [ref("shared", remote)] }, { memberProjectRefs: [ref("shared")] }],
    );
    expect(sorted.map((entry) => entry.environmentId)).toEqual([remote, environmentId]);
  });
});

describe("groupIconFallbacks", () => {
  it("lists the group's other members in order, leaving out its representative", () => {
    const remote = EnvironmentId.make("remote");
    const root = makeProject("root", "/work/cox");
    const web = makeProject("web", "/work/cox/apps/web");
    const remoteRoot = makeProject("root", "/work/cox", { environmentId: remote });
    expect(groupIconFallbacks([web, root, remoteRoot], root)).toEqual([web, remoteRoot]);
  });
});

describe("memberIconFallbacks", () => {
  it("tries the representative first and never the member itself", () => {
    const remote = EnvironmentId.make("remote");
    const root = makeProject("root", "/work/t3code");
    const web = makeProject("web", "/work/t3code/apps/web", {
      projectIcon: { kind: "emoji", emoji: "🌐" },
    });
    const server = makeProject("server", "/work/t3code/apps/server");
    const remoteRoot = makeProject("root", "/work/t3code", { environmentId: remote });
    const members = [web, server, root, remoteRoot];
    expect(memberIconFallbacks(members, root, server)).toEqual([root, web, remoteRoot]);
    expect(memberIconFallbacks(members, root, root)).toEqual([web, server, remoteRoot]);
  });
});

describe("projectIconFallbacksByKey", () => {
  it("gives each grouped checkout its member fallbacks and skips single-project groups", () => {
    const root = makeProject("root", "/work/t3code");
    const clone = makeProject("clone", "/work/t3code-clone", {
      projectIcon: { kind: "emoji", emoji: "🌐" },
    });
    const alone = makeProject("alone", "/work/alone", { repositoryIdentity: null });
    const byKey = projectIconFallbacksByKey({
      projects: [root, clone, alone],
      settings: settings("repository"),
      preferredEnvironmentId: environmentId,
    });
    expect(byKey.get(`${environmentId}:clone`)?.map((project) => project.id)).toEqual(["root"]);
    expect(byKey.get(`${environmentId}:root`)?.map((project) => project.id)).toEqual(["clone"]);
    expect(byKey.has(`${environmentId}:alone`)).toBe(false);
  });
});

describe("sameProjectGroupOrder", () => {
  it("compares group identity and project order", () => {
    const group = (projectId: string, pinned = false) => ({
      pinned,
      archived: false,
      memberProjectRefs: [{ environmentId, projectId: ProjectId.make(projectId) }],
    });
    expect(sameProjectGroupOrder([group("a")], [group("a")])).toBe(true);
    expect(sameProjectGroupOrder([group("a")], [group("b")])).toBe(false);
    expect(sameProjectGroupOrder([group("a")], [group("a", true)])).toBe(false);
  });
});

describe("resolveNewThreadProject", () => {
  it("moves a new thread off a machine only once none of its providers can run it", () => {
    const local = makeProject("local", "/work/demo");
    const remote = makeProject("remote", "/srv/demo", {
      environmentId: EnvironmentId.make("remote"),
    });
    const provider: ServerProvider = {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-04-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    };
    const opensOn = (localProvider: ServerProvider, remoteConnected = true) =>
      resolveNewThreadProject({
        project: local,
        projects: [local, remote],
        settings: settings("repository"),
        hasReadyProvider: (project) =>
          project === local
            ? projectHasReadyProvider(true, { providers: [localProvider] }, project.id)
            : projectHasReadyProvider(remoteConnected, { providers: [provider] }, project.id),
      }).id;

    const disabled = { ...provider, enabled: false };
    expect(opensOn(provider)).toBe("local");
    expect(opensOn(disabled)).toBe("remote");
    expect(opensOn(disabled, false)).toBe("local");
    const unchecked = { installed: false, status: "warning", auth: { status: "unknown" } } as const;
    expect(opensOn({ ...provider, ...unchecked })).toBe("local");
    const model = { slug: "old", name: "Old", isCustom: false, capabilities: null };
    const checked = { ...provider, ...unchecked, installed: true, version: "1.0.0" };
    expect(opensOn(checked)).toBe("remote");
    expect(opensOn({ ...checked, models: [model] })).toBe("remote");
  });
});
