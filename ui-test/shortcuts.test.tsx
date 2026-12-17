// Keyboard shortcuts: the defaults, going between sessions, and changing them.
import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import App from "../src/App";
import { handlers } from "./tauri";

const term = (address: string, title: string, cwd: string, extra: any = {}) => ({
  address, state: "live", agent: "claude", title, labels: {}, foreground: { name: "claude", pid: address.length + 7, cwd }, status: { state: "idle" }, ...extra,
});
function serve() {
  handlers.terminals = () => ({ terminals: [term("t1", "Tune cache", "/srv/api"), term("t2", "Fix build", "/srv/api"), term("t3", "Write docs", "/srv/shop")] });
  handlers.machines = () => ({ machines: [] });
  handlers.ssh_hosts = () => [];
  handlers.models = () => [];
  handlers.discover = () => ({ sessions: [] });
  handlers.locate = () => null;
}
const side = () => within(document.querySelector("aside.sidebar") as HTMLElement);
const title = () => document.querySelector(".chat-title")?.textContent;
const press = (key: string, mods: any = {}, target: any = window) => fireEvent.keyDown(target, { key, ...mods });
const panel = () => within(screen.getByRole("dialog", { name: "Keyboard shortcuts" }));
// The sidebar's sessions, top to bottom.
const listed = () => [...document.querySelectorAll("aside.sidebar button.row .label")].map((e) => e.textContent);

beforeEach(() => { localStorage.clear(); serve(); });

describe("keyboard shortcuts", () => {
  it("⌃Tab and ⌃⇧Tab go down and up the sidebar, round at the ends; ⌘1 and ⌘9 to the first and last", async () => {
    render(<App />);
    await side().findByText("Write docs");
    const order = listed();
    expect(order).toHaveLength(3);
    press("1", { metaKey: true });
    await waitFor(() => expect(title()).toBe(order[0]));
    press("Tab", { ctrlKey: true });
    await waitFor(() => expect(title()).toBe(order[1]));
    press("}", { metaKey: true, shiftKey: true, code: "BracketRight" });
    await waitFor(() => expect(title()).toBe(order[2]));
    press("Tab", { ctrlKey: true });
    await waitFor(() => expect(title()).toBe(order[0]), { timeout: 2000 });
    press("Tab", { ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(title()).toBe(order[2]));
    press("2", { metaKey: true });
    await waitFor(() => expect(title()).toBe(order[1]));
    press("9", { metaKey: true });
    await waitFor(() => expect(title()).toBe(order[2]));
  });

  it("⌥⌘A goes to the next unread session", async () => {
    localStorage.setItem("seen", JSON.stringify({ t1: { at: 1, turn: 1 }, t2: { at: 1, turn: 1 }, t3: { at: 1, turn: 1 } }));
    handlers.terminals = () => ({ terminals: [
      term("t1", "Tune cache", "/srv/api", { turn: 1, status_ms: 0 }),
      term("t2", "Fix build", "/srv/api", { turn: 1, status_ms: 0 }),
      term("t3", "Write docs", "/srv/shop", { turn: 4, status: { state: "done" }, status_ms: 5000 }),
    ] });
    render(<App />);
    await side().findByText("Write docs");
    press("1", { metaKey: true });
    const first = listed()[0];
    await waitFor(() => expect(title()).toBe(first));
    press("å", { metaKey: true, altKey: true, code: "KeyA" });
    await waitFor(() => expect(title()).toBe("Write docs"));
  });

  it("⌘N starts a new session, ⌘/ lists the shortcuts", async () => {
    render(<App />);
    await side().findByText("Write docs");
    press("n", { metaKey: true });
    expect(await screen.findByLabelText("Folder")).toBeTruthy();
    press("Escape", {}, screen.getByLabelText("Folder"));
    press("/", { metaKey: true });
    expect(panel().getByText("Next session")).toBeTruthy();
    expect(panel().getAllByText("⌃⇥").length).toBe(1);
  });

  it("a shortcut set in the list runs its action, and the old one stops; kept across restarts; Reset brings it back", async () => {
    const { unmount } = render(<App />);
    await side().findByText("Write docs");
    press("/", { metaKey: true });
    fireEvent.click(panel().getByRole("button", { name: "Change the shortcut for Show commands" }));
    expect(panel().getByText(/Press the keys/)).toBeTruthy();
    press("p", { metaKey: true });
    await waitFor(() => expect(panel().getByText("⌘P")).toBeTruthy());
    expect(JSON.parse(localStorage.getItem("keys")!)).toEqual({ palette: ["cmd+p"] });
    fireEvent.click(panel().getByRole("button", { name: "Done" }));

    press("k", { metaKey: true });
    expect(screen.queryByRole("dialog", { name: "Commands" })).toBeNull();
    press("p", { metaKey: true });
    expect(await screen.findByRole("dialog", { name: "Commands" })).toBeTruthy();
    press("p", { metaKey: true });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Commands" })).toBeNull());

    unmount();
    render(<App />);
    await side().findByText("Write docs");
    press("p", { metaKey: true });
    expect(await screen.findByRole("dialog", { name: "Commands" })).toBeTruthy();
    press("p", { metaKey: true });
    press("/", { metaKey: true });
    fireEvent.click(panel().getByRole("button", { name: "Reset the shortcut for Show commands" }));
    expect(localStorage.getItem("keys")).toBe("{}");
    fireEvent.click(panel().getByRole("button", { name: "Done" }));
    press("k", { metaKey: true });
    expect(await screen.findByRole("dialog", { name: "Commands" })).toBeTruthy();
  });

  it("taking another action's shortcut says so; one the Mac needs is refused; Escape cancels", async () => {
    render(<App />);
    await side().findByText("Write docs");
    press("/", { metaKey: true });
    fireEvent.click(panel().getByRole("button", { name: "Set the shortcut for Fork this session" }));
    press("n", { metaKey: true });
    expect(await panel().findByText("⌘N now runs “Fork this session”; it was “New session…”'s.")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("keys")!)).toEqual({ "fork-session": ["cmd+n"], new: [] });

    fireEvent.click(panel().getByRole("button", { name: "Set the shortcut for Restart this session" }));
    press("q", { metaKey: true });
    expect(panel().getByRole("alert").textContent).toBe("⌘Q quits Sheepy in every Mac app.");
    expect(panel().getByText(/Press the keys/)).toBeTruthy();
    press("Escape");
    expect(panel().queryByText(/Press the keys/)).toBeNull();
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("keys")!)).toEqual({ "fork-session": ["cmd+n"], new: [] });

    fireEvent.click(panel().getByRole("button", { name: "Reset all" }));
    expect(localStorage.getItem("keys")).toBe("{}");
  });

  it("a palette command without a shortcut can take one, and the palette shows it", async () => {
    render(<App />);
    await side().findByText("Write docs");
    press("/", { metaKey: true });
    fireEvent.change(panel().getByLabelText("Find an action or a shortcut"), { target: { value: "appearance dark" } });
    fireEvent.click(panel().getByRole("button", { name: "Set the shortcut for Appearance: Dark" }));
    press("d", { metaKey: true, ctrlKey: true });
    await waitFor(() => expect(panel().getByText("⌃⌘D")).toBeTruthy());
    fireEvent.click(panel().getByRole("button", { name: "Done" }));
    press("d", { metaKey: true, ctrlKey: true });
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    press("k", { metaKey: true });
    const dark = (await screen.findByText("Appearance: Dark")).closest("button") as HTMLElement;
    expect(within(dark).getByText("⌃⌘D")).toBeTruthy();
  });

  it("while typing, only shortcuts with ⌘ or ⌃ run; a terminal keeps ⌃ keys", async () => {
    localStorage.setItem("keys", JSON.stringify({ "next-session": ["j"] }));
    render(<App />);
    await side().findByText("Write docs");
    press("1", { metaKey: true });
    const order = listed();
    await waitFor(() => expect(title()).toBe(order[0]));
    const box = await waitFor(() => { const el = document.querySelector(".composer-wrap textarea") as HTMLTextAreaElement | null; expect(el).toBeTruthy(); return el!; });
    press("j", {}, box);
    expect(title()).toBe(order[0]);
    press("j");
    await waitFor(() => expect(title()).toBe(order[1]));
    // The new session's own message box: ⌘ keys run from it.
    const box2 = await waitFor(() => { const el = document.querySelector(".composer-wrap textarea") as HTMLTextAreaElement | null; expect(el?.isConnected).toBe(true); return el!; });
    press("k", { metaKey: true }, box2);
    expect(await screen.findByRole("dialog", { name: "Commands" })).toBeTruthy();
    press("k", { metaKey: true });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Commands" })).toBeNull());

    // A terminal: ⌃ keys are the shell's.
    const xterm = document.createElement("div");
    xterm.className = "xterm";
    const input = document.createElement("textarea");
    xterm.appendChild(input);
    document.body.appendChild(xterm);
    press("Tab", { ctrlKey: true, shiftKey: true }, input);
    expect(title()).toBe(order[1]);
    // …but ⌃` is the panel's own, and ⌘ keys still run.
    press("`", { ctrlKey: true, code: "Backquote" }, input);
    await waitFor(() => expect((document.querySelector(".shell-panel") as HTMLElement).hidden).toBe(false));
    press("k", { metaKey: true }, input);
    expect(await screen.findByRole("dialog", { name: "Commands" })).toBeTruthy();
    xterm.remove();
  });
});
