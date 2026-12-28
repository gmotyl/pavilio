import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { registerPlayerSlot, usePlayerSlot } from "../playerSlots";

const element = () => document.createElement("div");

it("a slot registers and unregisters by source key", () => {
  const { result, rerender } = renderHook(({ key }) => usePlayerSlot(key), {
    initialProps: { key: "cell-a" as string | null },
  });
  expect(result.current).toBeNull();

  const a = element();
  let unregister = (): void => {};
  act(() => void (unregister = registerPlayerSlot("cell-a", a)));
  expect(result.current).toBe(a);
  rerender({ key: "cell-b" });
  expect(result.current).toBeNull();
  rerender({ key: null });
  expect(result.current).toBeNull();
  rerender({ key: "cell-a" });
  act(() => unregister());
  expect(result.current).toBeNull();
});

it("a key held twice answers its newest slot, and an old unregister leaves that one", () => {
  const { result } = renderHook(() => usePlayerSlot("cell-a"));
  const [older, newer] = [element(), element()];
  let dropOlder = (): void => {};
  let dropNewer = (): void => {};
  act(() => {
    dropOlder = registerPlayerSlot("cell-a", older);
    dropNewer = registerPlayerSlot("cell-a", newer);
  });
  expect(result.current).toBe(newer);
  act(() => dropOlder());
  expect(result.current).toBe(newer);
  act(() => dropNewer());
  expect(result.current).toBeNull();
});
