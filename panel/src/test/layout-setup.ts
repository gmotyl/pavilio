// The shipped stylesheet, compiled by the Tailwind plugin exactly as in production,
// so measured boxes match what users see.
import "../index.css";

import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// No `globals` here, so RTL cannot register its own auto-cleanup.
afterEach(() => {
  cleanup();
});
