import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMatchMedia } from "../../../test-utils";
import { TerminalDrawerProvider } from "../../terminal/useTerminalDrawer";
import { FloatingActionProvider, Layout } from "../Layout";

vi.mock("../LeftSidebar", () => ({ __esModule: true, default: () => null }));
vi.mock("../RightSidebar", () => ({ __esModule: true, default: () => null }));

const nativeMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");

/** The breadcrumb bar at `path`, or null. */
function barAt(path: string, mobile: boolean) {
  installMatchMedia({ mobile });
  render(
    <MemoryRouter initialEntries={[path]}>
      <FloatingActionProvider>
        <TerminalDrawerProvider>
          <Layout>
            <div>page content</div>
          </Layout>
        </TerminalDrawerProvider>
      </FloatingActionProvider>
    </MemoryRouter>,
  );
  return screen.queryByRole("navigation", { name: "Breadcrumb" });
}

describe("Layout breadcrumb bar", () => {
  afterEach(() => {
    if (nativeMatchMedia) Object.defineProperty(window, "matchMedia", nativeMatchMedia);
    else delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it("gives its row to Home's tabs on a phone", () => {
    expect(barAt("/", true)).toBeNull();
  });

  it("stays on Home on a desktop", () => {
    expect(barAt("/", false)).toBeInTheDocument();
  });

  it("stays on every other page on a phone", () => {
    expect(barAt("/project/tailspin/iterm", true)).toBeInTheDocument();
  });
});
