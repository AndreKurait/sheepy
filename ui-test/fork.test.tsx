// Forking a session: a new one with the conversation so far, opened in its place.
import { describe, expect, it } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import App from "../src/App";
import { handlers, callsOf } from "./tauri";

const LOG = "/h/.claude/projects/-srv-api/0412402d-2239-43de-b2a4-2e360538da88.jsonl";
function serve() {
  handlers.terminals = () => ({ terminals: [{ address: "t1", state: "live", agent: "claude", title: "Tune cache", labels: {},
    foreground: { name: "claude", pid: 7, cwd: "/srv/api" }, status: { state: "idle" } }] });
  handlers.machines = () => ({ machines: [] });
  handlers.ssh_hosts = () => [];
  handlers.models = () => [];
  handlers.discover = () => ({ sessions: [] });
  handlers.locate = () => LOG;
  handlers.fork_session = () => "t9";
}
const side = () => within(document.querySelector("aside.sidebar") as HTMLElement);

describe("forking a session", () => {
  it("starts a fork of this conversation, named as one, and opens it", async () => {
    localStorage.removeItem("target");
    serve();
    render(<App />);
    fireEvent.click(await side().findByText("Tune cache"));
    fireEvent.click(await screen.findByRole("button", { name: "Fork this session" }));
    await waitFor(() => expect(callsOf("fork_session")).toEqual([{ address: "t1", log: LOG, title: "Tune cache (fork)" }]));
    await waitFor(() => expect(document.querySelector(".chat-title")?.textContent).toBe("Tune cache (fork)"));
    expect(JSON.parse(localStorage.getItem("target") ?? "null")).toMatchObject({ kind: "session", address: "t9" });
  });

  it("from ⌘K too; a fork that fails says why and stays put", async () => {
    localStorage.removeItem("target");
    serve();
    handlers.fork_session = () => { throw "the fork didn't start: claude isn't installed there"; };
    render(<App />);
    fireEvent.click(await side().findByText("Tune cache"));
    await screen.findByRole("button", { name: "Fork this session" });
    window.dispatchEvent(new Event("sheepy:fork-session"));
    expect(await screen.findByText(/the fork didn't start/)).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("target") ?? "null")).toMatchObject({ address: "t1" });
  });
});
