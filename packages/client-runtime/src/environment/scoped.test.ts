import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { lazyScopedThreadKeySet, scopedThreadKey, scopeThreadRef } from "./scoped.ts";

it("answers thread key lookups like an eager key set", () => {
  const refs = [
    scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("one")),
    scopeThreadRef(EnvironmentId.make("remote"), ThreadId.make("one")),
  ];
  const keys = lazyScopedThreadKeySet(refs);
  expect(refs.every((ref) => keys.has(scopedThreadKey(ref)))).toBe(true);
  expect(
    keys.has(scopedThreadKey(scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("two")))),
  ).toBe(false);
  expect(lazyScopedThreadKeySet([]).has(scopedThreadKey(refs[0]!))).toBe(false);
});
