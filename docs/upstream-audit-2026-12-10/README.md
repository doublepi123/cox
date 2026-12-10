# T3 upstream port audit, 2026-12-10

The range `590b24ce4dd309d8a2711f0da2fe1fa88aa3ba50..6d1ccfd173d10703c8376164c7476f6ac89af83d` contains 278 commits and zero merges. The Cox base is `373def606b3a7264e1b48f2f1825d53359eac43f`.

[Commit dispositions](commits.tsv) account for all 278 SHAs. Cox ports or adapts 219 changes, already provides equivalent behavior for nine, and excludes 50. For the 52 commits touching multiple areas, each area has its own rationale. [Local commits](cox-commits.tsv) identifies the implementation commits.

## Verified behavior

- Chromium exercises literal filenames ending in a colon and digits in file previews, the commit dialog and the diff view. Launcher tests record arguments passed to real fixture executables for VS Code, Zed and IntelliJ.
- Migration 118 backfills rendered message text in a version 117 database. Projection, search and migration tests check edited and settled messages, FTS and fallback matching.
- Direct attachment limits are negotiated in the Web UI and enforced by the server on upload. The bilingual settings, provider usage display and project picker have browser coverage. The picker can search all 200 fixture projects while rendering fewer than 45 options.
- The shared-package run passed 6,501 tests. The Web integration selection passed 1,484 tests, with 36 additional passes after final UI primitive fixes. The desktop suite passed 545 tests. OMO 5.1.69 was exercised against a local model fixture.

The Windows process-job cleanup path requires Windows for a native check. The Ghostty compiler-path tests exercise a compiler fixture.
