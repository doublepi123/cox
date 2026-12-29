import { expect, it } from "vite-plus/test";

it("installs browser polyfills missing from Safari before 17.4", async () => {
  const originalResolvers = Promise.withResolvers;
  const originalGroupBy = Map.groupBy;
  const originalAny = AbortSignal.any;
  try {
    Object.defineProperty(Promise, "withResolvers", { value: undefined, configurable: true });
    Object.defineProperty(Map, "groupBy", { value: undefined, configurable: true });
    Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
    await import("./browserPolyfills");
    expect(typeof Promise.withResolvers).toBe("function");
    expect(typeof Map.groupBy).toBe("function");
    expect(typeof AbortSignal.any).toBe("function");
    const deferred = Promise.withResolvers<number>();
    deferred.resolve(4);
    expect(await deferred.promise).toBe(4);
    expect([...Map.groupBy([1, 2, 3], (value) => value % 2)]).toEqual([
      [1, [1, 3]],
      [0, [2]],
    ]);
  } finally {
    Object.defineProperty(Promise, "withResolvers", {
      value: originalResolvers,
      configurable: true,
    });
    Object.defineProperty(Map, "groupBy", { value: originalGroupBy, configurable: true });
    Object.defineProperty(AbortSignal, "any", { value: originalAny, configurable: true });
  }
});
