// Back and forward between the conversations looked at.
import { describe, expect, it } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import App from "../src/App";
import { handlers } from "./tauri";

function serve() {
  const t = (address: string, title: string) => ({ address, state: "live", agent: "claude", title, labels: {}, foreground: { name: "claude", pid: 7, cwd: "/srv/api" }, status: { state: "idle" } });
  handlers.terminals = () => ({ terminals: [t("t1", "Tune cache"), t("t2", "Fix build"), t("t3", "Write docs")] });
  handlers.machines = () => ({ machines: [] });
  handlers.ssh_hosts = () => [];
  handlers.models = () => [];
  handlers.discover = () => ({ sessions: [] });
}
const side = () => within(document.querySelector("aside.sidebar") as HTMLElement);
const title = () => document.querySelector(".chat-title")?.textContent;
const back = () => screen.getByRole("button", { name: "Back" }) as HTMLButtonElement;
const forward = () => screen.getByRole("button", { name: "Forward" }) as HTMLButtonElement;

describe("back and forward", () => {
  it("walks the sessions looked at, with the header's buttons and ⌘[ ⌘]", async () => {
    localStorage.removeItem("target");
    serve();
    render(<App />);
    fireEvent.click(await side().findByText("Tune cache"));
    await waitFor(() => expect(title()).toBe("Tune cache"));
    expect(back().disabled).toBe(true);
    expect(forward().disabled).toBe(true);
    fireEvent.click(side().getByText("Fix build"));
    await waitFor(() => expect(title()).toBe("Fix build"));
    fireEvent.click(side().getByText("Write docs"));
    await waitFor(() => expect(title()).toBe("Write docs"));

    fireEvent.click(back());
    await waitFor(() => expect(title()).toBe("Fix build"));
    fireEvent.keyDown(window, { key: "[", metaKey: true });
    await waitFor(() => expect(title()).toBe("Tune cache"));
    expect(back().disabled).toBe(true);
    fireEvent.keyDown(window, { key: "]", metaKey: true });
    await waitFor(() => expect(title()).toBe("Fix build"));
    fireEvent.click(forward());
    await waitFor(() => expect(title()).toBe("Write docs"));
    expect(forward().disabled).toBe(true);
  });

  it("a new session after going back drops what was ahead", async () => {
    localStorage.removeItem("target");
    serve();
    render(<App />);
    fireEvent.click(await side().findByText("Tune cache"));
    fireEvent.click(side().getByText("Fix build"));
    await waitFor(() => expect(title()).toBe("Fix build"));
    fireEvent.click(back());
    await waitFor(() => expect(title()).toBe("Tune cache"));
    fireEvent.click(side().getByText("Write docs"));
    await waitFor(() => expect(title()).toBe("Write docs"));
    expect(forward().disabled).toBe(true);
    fireEvent.click(back());
    await waitFor(() => expect(title()).toBe("Tune cache"));
  });
});
