import { createContext, memo, useContext, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { openUrl } from "@tauri-apps/plugin-opener";
import { linkPaths, linkTarget, resolvePath } from "../lib/artifacts.js";
import { searchOrder } from "../lib/workplaces.js";

/**
 * A file to show in the viewer beside the conversation (null machine: this
 * computer). `from`: the terminal address of the session it was opened
 * from, which comments on it are sent to. `written`: a relative path as the
 * agent wrote it, read from its session's folder.
 */
export type FileToOpen = {
  machine: string | null; path: string; anchor?: string | null; from?: string | null;
  // A relative path as the agent wrote it, and where to look for it when it
  // isn't in the session's folder (lib/workplaces.js searchOrder).
  written?: string | null; places?: string[] | null;
};
/** Opens a file in the viewer (App provides it). */
export const OpenFile = createContext<((f: FileToOpen) => void) | null>(null);
/**
 * Where the conversation's files are: its session's machine and folder
 * (Chat provides it), and its terminal's address when Sheepy can message
 * it. Where it's known, paths in an agent's messages are links that open
 * in the viewer, relative ones from the folder.
 */
export const FilePlace = createContext<{ machine: string | null; folder: string; address?: string | null; places?: () => string[] } | null>(null);

/** Text to the clipboard: the browser's way, else the old one. */
export async function copyToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const box = document.createElement("textarea");
    box.value = text;
    box.style.position = "fixed";
    box.style.opacity = "0";
    document.body.appendChild(box);
    box.select();
    document.execCommand("copy");
    box.remove();
  }
}

// A code block with a Copy button (shown on hover), copying the code as it
// is, without the Markdown fence.
export function CodeBlock({ children }: { children?: ReactNode }) {
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await copyToClipboard((pre.current?.innerText ?? "").replace(/\n$/, ""));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="code-block">
      <pre ref={pre}>{children}</pre>
      <button className={`code-copy ${copied ? "done" : ""}`} onClick={copy} title="Copy code">{copied ? "Copied" : "Copy"}</button>
    </div>
  );
}

// What the person typed, shown as they typed it: lists, code, links, quotes
// and tables are drawn, but nothing that would change their characters. No
// emphasis (a command's `*` and `_` stay), no headings from `#`, no
// backslash escapes or entities, no indented code, no images or rules.
const AS_TYPED = ["attention", "headingAtx", "setextUnderline", "codeIndented", "htmlFlow", "htmlText", "thematicBreak",
  "characterEscape", "characterReference", "hardBreakEscape", "definition", "labelStartImage", "strikethrough"];
function asTyped(this: any) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({ disable: { null: AS_TYPED } });
}

// Paths of text files in an agent's message as links (lib/artifacts.js).
function remarkFileLinks() {
  return (tree: any) => { linkPaths(tree); };
}

// A link in a message: web links open in the browser, files (paths in an
// agent's message, links to them) in the viewer, where the conversation's
// place is known. In the person's own message (`typed`), only web links.
function linkFor(typed: boolean) {
  return function Link({ href, children, className, ...rest }: any) {
    const place = useContext(FilePlace);
    const open = useContext(OpenFile);
    const files = !typed && place && open ? { ...place, open } : null;
    const path = (rest as Record<string, unknown>)["data-path"] as string | undefined;
    const click = () => {
      // A path found in the text: as written, from the session's folder (a
      // relative one with no folder to start from goes as it is, and the
      // viewer says why it can't be read).
      const from = files?.address ?? null;
      if (path && files) {
        const written = /^[/~]/.test(path) ? null : path;
        const places = written ? searchOrder(files.places?.() ?? [], files.folder) : null;
        return files.open({ machine: files.machine, path: resolvePath(path, files.folder) ?? path, from, written, places });
      }
      const to = linkTarget(href, files?.folder ?? null);
      if (to.kind === "web") openUrl(to.url);
      else if (to.kind === "file" && files) files.open({ machine: files.machine, path: to.path, anchor: to.anchor, from });
    };
    return (
      <a href={href} className={className} title={path ? `Open ${path} beside the conversation` : undefined}
        onClick={(e) => { e.preventDefault(); click(); }}>{children}</a>
    );
  };
}
const Pre = ({ children }: { children?: ReactNode }) => <CodeBlock>{children}</CodeBlock>;
const PARTS = { pre: Pre, a: linkFor(false) };
const PARTS_TYPED = { pre: Pre, a: linkFor(true) };

// Each message's Markdown, made once and kept (the most recent 600): the
// conversation draws only the messages near the view, so scrolling brings
// the same ones back again and again. Parsing and highlighting each anew
// is what made scrolling stutter. What's kept is the same whatever the
// conversation: links find their place when they're clicked.
const built = new Map<string, ReactNode>();
const BUILT_MAX = 600;
let builds = 0;
/** How many messages' Markdown has been made (not taken as kept), for tests. */
export const markdownBuilds = () => builds;
function build(text: string, typed: boolean, files: boolean): ReactNode {
  const key = `${typed ? "t" : files ? "f" : "p"}\u0000${text}`;
  const kept = built.get(key);
  if (kept !== undefined) {
    built.delete(key);
    built.set(key, kept);
    return kept;
  }
  builds += 1;
  const tree = ReactMarkdown({
    children: text,
    remarkPlugins: typed ? [[remarkGfm, { singleTilde: false }], asTyped] : files ? [remarkGfm, remarkFileLinks] : [remarkGfm],
    rehypePlugins: [[rehypeHighlight, { detect: false, ignoreMissing: true }]],
    components: typed ? PARTS_TYPED : PARTS,
  } as any);
  built.set(key, tree);
  if (built.size > BUILT_MAX) built.delete(built.keys().next().value as string);
  return tree;
}

// A message's Markdown. No raw HTML (react-markdown leaves it out), so what an
// agent or a tool printed can't run anything here.
// `typed`: the person's own message (asTyped), its line breaks kept and its
// paths left as text.
export const Markdown = memo(function Markdown({ text, typed = false }: { text: string; typed?: boolean }) {
  const place = useContext(FilePlace);
  const open = useContext(OpenFile);
  const files = !typed && Boolean(place && open);
  return <div className={typed ? "md typed" : "md"}>{build(text, typed, files)}</div>;
});
