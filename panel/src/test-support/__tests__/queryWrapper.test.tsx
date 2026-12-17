import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, type ReactNode } from "react";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderHookWithQuery, renderWithQuery } from "../queryWrapper";

function Reader({ fetcher, staleTime }: { fetcher: () => Promise<string>; staleTime?: number }) {
  const { data } = useQuery({ queryKey: ["helper-test"], queryFn: fetcher, staleTime });
  return <p>{data ?? "loading"}</p>;
}

describe("renderWithQuery", () => {
  it("each render gets a fresh cache", async () => {
    const first = renderWithQuery(<Reader fetcher={() => Promise.resolve("one")} />);
    await screen.findByText("one");
    first.unmount();

    const fetcher = vi.fn(() => Promise.resolve("two"));
    const second = renderWithQuery(<Reader fetcher={fetcher} />);

    expect(second.client).not.toBe(first.client);
    expect(second.client.getQueryData(["helper-test"])).toBeUndefined();
    await screen.findByText("two");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("per-query staleTime overrides the test default", async () => {
    const fetcher = vi.fn(() => Promise.resolve("cached"));
    const { client, unmount } = renderWithQuery(
      <Reader fetcher={fetcher} staleTime={Number.POSITIVE_INFINITY} />,
    );
    await screen.findByText("cached");
    unmount();

    // Remount against the same cache: the query is still fresh, so no second request.
    renderWithQuery(<Reader fetcher={fetcher} staleTime={Number.POSITIVE_INFINITY} />, { client });
    await screen.findByText("cached");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

const Caller = createContext("unset");

/** A caller-supplied wrapper, as a test passes one in `opts.wrapper`. */
function CallerWrapper({ children }: { children: ReactNode }) {
  return <Caller.Provider value="from-caller">{children}</Caller.Provider>;
}

describe("wrapper nesting", () => {
  it("a caller's wrapper context and the query client are both reachable", () => {
    const { client, result } = renderHookWithQuery(
      () => ({ caller: useContext(Caller), client: useQueryClient() }),
      { wrapper: CallerWrapper },
    );
    expect(result.current.caller).toBe("from-caller");
    expect(result.current.client).toBe(client);
  });

  it("renderWithQuery nests the caller's wrapper inside the provider", () => {
    function Probe() {
      const client = useQueryClient();
      return <p>{`${useContext(Caller)}:${client ? "client" : "none"}`}</p>;
    }
    renderWithQuery(<Probe />, { wrapper: CallerWrapper });
    expect(screen.getByText("from-caller:client")).toBeTruthy();
  });
});

describe("renderHookWithQuery", () => {
  it("renders a hook against a fresh client and returns it", async () => {
    const { client, result } = renderHookWithQuery(() =>
      useQuery({ queryKey: ["hook-test"], queryFn: () => Promise.resolve(42) }),
    );
    await waitFor(() => expect(result.current.data).toBe(42));
    expect(client.getQueryData(["hook-test"])).toBe(42);
  });
});
