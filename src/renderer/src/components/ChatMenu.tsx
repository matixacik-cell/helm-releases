/**
 * The task menu (right-click a chat row, its hover "...", or the header's "..."):
 * The task menu, cut down to what earns its place. Rename, Pin to top,
 * Mark as unread, Show in Finder/Explorer (when the task has a folder), then
 * Archive (hidden, everything kept) and Delete last, which asks once inline
 * before anything goes.
 */
import { useEffect, useState } from "react";
import {
  AppWindow,
  Archive,
  Columns2,
  Copy,
  GitFork,
  FolderInput,
  FolderOpen,
  MailOpen,
  Pencil,
  Pin,
  PinOff,
  MessageSquareX,
  History,
  Trash2,
  X,
} from "lucide-react";
import { RiArchiveLine, RiChatThreadLine, RiDeleteBinLine, RiEditBoxLine, RiLayoutColumnLine, RiMailOpenLine, RiMailUnreadLine, RiMoreLine, RiPushpinLine, RiUnpinLine } from "@remixicon/react";
import { searchableChat } from "@shared/chat-search";
import { useController } from "../state/controller";
import { canArchive, isDotChat } from "../state/store";
import type { Chat } from "../types";
import { Menu, MenuItem, MenuSeparator, MenuSub } from "./ui/Menu";
import { fileManager } from "../lib/platform";
import { paneOfChat } from "../lib/split-layout";
import { dotChatWords } from "../lib/dot-messages";
import { visibleItems } from "../lib/chat-window";
import { workspaceLook } from "../lib/workspace-look";
import { hueFill } from '../lib/hue'

const ICON = { size: 15, strokeWidth: 1.5 } as const;

/** The conversation as Markdown (Copy > Conversation): the user's messages and the answers, nothing else. */
export function chatMarkdown(chat: Chat): string {
  if (isDotChat(chat)) return [`# ${chat.title}`, dotChatWords(visibleItems(chat), chat.title)].filter(Boolean).join("\n\n");
  const out: string[] = [`# ${chat.title}`];
  for (const i of chat.timeline) {
    if (i.kind === "user" && i.text.trim()) out.push(`**You:** ${i.text.trim()}`);
    else if (i.kind === "text" && i.text.trim()) out.push(i.text.trim());
  }
  return out.join("\n\n");
}

/** Codex's grey letter on the right of a task-menu item; pressing it while the menu is open picks it. */
function Key({ k }: { k: string }) {
  return (
    <span data-menu-kbd className="ml-[10px] shrink-0 text-[13px] text-fg4">
      {k}
    </span>
  );
}

/** null = the normal menu; 'ask' = "Delete this task?"; 'files' = its folder holds files. */
type Confirm = null | "ask" | "files";

export function ChatMenu(props: {
  chat: Chat;
  open: boolean;
  onClose: () => void;
  anchor: React.RefObject<HTMLElement | null>;
  /** Open at this window point (right-click) instead of under the anchor. */
  point?: { x: number; y: number } | null;
  /** Open straight on the delete question (Delete key on a row). */
  confirmFirst?: boolean;
  onRename: () => void;
  align?: "start" | "end";
  /** Sidebar rows: "Open to the side" (split view). */
  openToSide?: boolean;
  /** The outline look's sidebar: the menu look. */
  look?: "soft";
}) {
  const ctl = useController();
  const { chat } = props;
  const codex = ctl.state.settings.appearance.layout === "codex";
  const workspace = workspaceLook(ctl.state.settings.appearance);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const dir = ctl.dirOf(chat);
  /** The folder project whose section the chat goes back to when it leaves a sidebar project. */
  const home = chat.projectId ? ctl.state.projects.find((p) => p.id === chat.projectId)?.name : undefined;
  const archivable = canArchive(chat);
  const searchOn = chat.chatSearch !== false;
  const search = searchableChat({ ...chat, chatSearch: true }) && (
    <MenuItem
      icon={<History {...ICON} />}
      label="Search past chats"
      selected={searchOn && ctl.state.settings.general.chatSearch}
      disabled={!ctl.state.settings.general.chatSearch}
      onSelect={() => {
        close();
        ctl.dispatch({ type: "chat/search", id: chat.id, enabled: !searchOn });
        ctl.showToast(searchOn ? "This chat can’t search or appear in other chats." : "Past chat search is on for this chat.");
      }}
    />
  );

  useEffect(() => {
    if (!props.open) return;
    setConfirm(props.confirmFirst ? "ask" : null);
    if (props.confirmFirst) ask();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open, props.confirmFirst]);
  // The items change under the keyboard: keep focus on the first one.
  useEffect(() => {
    if (!props.open || confirm === null) return;
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(
          `[data-chat-menu="${chat.id}"] [role^="menuitem"]:not([aria-disabled="true"])`,
        )
        ?.focus({ preventScroll: true }),
    );
  }, [props.open, confirm, chat.id]);

  const close = props.onClose;
  const del = (withFiles?: boolean) => {
    close();
    ctl.deleteChat(
      chat.id,
      withFiles === undefined ? undefined : { withFiles },
    );
  };
  /** First press: a no-folder chat that made files asks about them; anything else asks a plain yes. */
  const ask = () => {
    void ctl
      .chatHasFiles(chat.id)
      .then((has) => setConfirm(has ? "files" : "ask"));
  };

  const rename = () => {
    close();
    props.onRename();
  };
  const pin = () => {
    close();
    ctl.dispatch({ type: "chat/pin", id: chat.id, pinned: !chat.pinned });
  };
  const archive = () => {
    if (!archivable) return;
    close();
    ctl.archiveChat(chat.id);
  };
  const sideBySide = props.openToSide !== false && !paneOfChat(ctl.state.panes, chat.id);
  const openSide = () => {
    close();
    ctl.openSplit("right", chat.id);
  };
  /** Fork = Branch from the end: a new chat with this whole conversation, the first one unchanged. */
  const lastId = [...chat.timeline].reverse().find((i) => i.kind !== "user")?.id;
  const fork = () => {
    close();
    if (lastId) ctl.branchFrom(chat, lastId);
  };
  const copy = (text: string, done: string) => {
    close();
    const write = ctl.host.copyText ? ctl.host.copyText(text) : navigator.clipboard.writeText(text);
    void Promise.resolve(write).then(
      () => ctl.showToast(done),
      () => ctl.showToast("Tinihero could not copy that."),
    );
  };
  /** Codex: a letter picks its item while the menu is open (R, P, W, A). */
  const onKey = (e: React.KeyboardEvent) => {
    if (!codex || confirm !== null || e.metaKey || e.ctrlKey || e.altKey) return;
    const run = ({ r: rename, p: pin, w: sideBySide ? openSide : undefined, a: archive } as Record<string, (() => void) | undefined>)[e.key.toLowerCase()];
    if (run) {
      e.preventDefault();
      run();
    }
  };

  return (
    <Menu
      {...(workspace ? { className: "ws-task-menu", gap: 2 } : {})}
      open={props.open}
      onClose={close}
      anchor={props.anchor}
      point={props.point ?? null}
      align={props.align ?? "start"}
      label="Task options"
      width={workspace && !confirm ? 160 : codex ? (confirm ? 270 : 232) : confirm ? 240 : 210}
      {...(props.look ? { look: props.look } : {})}
    >
      <div data-chat-menu={chat.id} className="contents" onKeyDown={onKey}>
        {confirm === null && workspace ? (
          // The task menu, Helm's own actions: the everyday ones, More for the rest, then the two red ones.
          <>
            <MenuItem icon={<RiEditBoxLine size={14} />} label="Rename" onSelect={rename} />
            {sideBySide && <MenuItem icon={<RiLayoutColumnLine size={14} />} label="Open to the side" onSelect={openSide} />}
            <MenuItem icon={chat.pinned ? <RiUnpinLine size={14} /> : <RiPushpinLine size={14} />} label={chat.pinned ? "Unpin" : "Pin globally"} onSelect={pin} />
            <MenuItem
              icon={chat.needsYou ? <RiMailOpenLine size={14} /> : <RiMailUnreadLine size={14} />}
              label={chat.needsYou ? "Mark as read" : "Mark as unread"}
              onSelect={() => {
                close();
                ctl.dispatch(chat.needsYou ? { type: "chat/mark-done", id: chat.id } : { type: "chat/mark-unread", id: chat.id });
              }}
            />
            <MenuItem icon={<RiChatThreadLine size={14} />} label="Fork chat" disabled={chat.running || !lastId} onSelect={fork} />
            <MenuSub icon={<RiMoreLine size={14} />} label="More" width={192} className="ws-task-menu">
              {search}
              <MenuItem icon={<Copy {...ICON} />} label="Copy conversation" onSelect={() => copy(chatMarkdown(chat), "Copied the conversation.")} />
              <MenuItem icon={<Copy {...ICON} />} label="Copy name" onSelect={() => copy(chat.title, "Copied the name.")} />
              {dir && <MenuItem icon={<Copy {...ICON} />} label="Copy folder path" onSelect={() => copy(dir, "Copied the folder path.")} />}
              {dir && (
                <MenuItem
                  icon={<FolderOpen {...ICON} />}
                  label={`Show in ${fileManager()}`}
                  onSelect={() => {
                    close();
                    void ctl.host.openIn?.(dir, "finder").catch(() => ctl.showToast("This task has no files yet."));
                  }}
                />
              )}
            </MenuSub>
            <MenuSeparator />
            <MenuItem
              icon={<RiArchiveLine size={14} />}
              label="Archive"
              danger
              disabled={!archivable}
              {...(!archivable ? { hint: "Stop it first" } : {})}
              onSelect={archive}
            />
            <MenuItem
              icon={<RiDeleteBinLine size={14} />}
              label="Permanently delete"
              danger
              disabled={chat.running}
              {...(chat.running ? { hint: "Stop it first" } : {})}
              onSelect={ask}
            />
          </>
        ) : confirm === null && codex ? (
          <>
            <MenuItem icon={<Pencil {...ICON} />} label="Rename" trailing={<Key k="R" />} onSelect={rename} />
            <MenuItem
              icon={chat.pinned ? <PinOff {...ICON} /> : <Pin {...ICON} />}
              label={chat.pinned ? "Unpin chat" : "Pin chat"}
              trailing={<Key k="P" />}
              onSelect={pin}
            />
            <MenuItem icon={<GitFork {...ICON} />} label="Fork chat" disabled={chat.running || !lastId} onSelect={fork} />
            {search}
            <MenuSub icon={<Copy {...ICON} />} label="Copy" width={230}>
              <MenuItem label="Conversation as Markdown" onSelect={() => copy(chatMarkdown(chat), "Copied the conversation.")} />
              <MenuItem label="Chat name" onSelect={() => copy(chat.title, "Copied the name.")} />
              {dir && <MenuItem label="Folder path" onSelect={() => copy(dir, "Copied the folder path.")} />}
            </MenuSub>
            {sideBySide && <MenuItem icon={<AppWindow {...ICON} />} label="Open to the side" trailing={<Key k="W" />} onSelect={openSide} />}
            {props.look === "soft" && !isDotChat(chat) && (
              // The sections sidebar's projects: only where the chat is listed, never where it runs.
              <MenuSub icon={<FolderInput {...ICON} />} label="Move to project" width={220}>
                {ctl.state.groups.map((g) => (
                  <MenuItem
                    key={g.id}
                    icon={<span aria-hidden className="size-[9px] rounded-full" style={hueFill(g.color)} />}
                    label={g.name}
                    selected={chat.groupId === g.id}
                    onSelect={() => {
                      close();
                      ctl.dispatch({ type: "chat/move-group", id: chat.id, groupId: g.id });
                    }}
                  />
                ))}
                {ctl.state.groups.length > 0 && <MenuSeparator />}
                <MenuItem
                  label={home ? `Back to ${home}` : "No project (Chats)"}
                  disabled={!chat.groupId}
                  onSelect={() => {
                    close();
                    ctl.dispatch({ type: "chat/move-group", id: chat.id, groupId: null });
                  }}
                />
              </MenuSub>
            )}
            <MenuItem
              icon={<MailOpen {...ICON} />}
              label={chat.needsYou ? "Mark as read" : "Mark as unread"}
              onSelect={() => {
                close();
                ctl.dispatch(chat.needsYou ? { type: "chat/mark-done", id: chat.id } : { type: "chat/mark-unread", id: chat.id });
              }}
            />
            {dir && (
              <MenuItem
                icon={<FolderOpen {...ICON} />}
                label={`Show in ${fileManager()}`}
                onSelect={() => {
                  close();
                  void ctl.host.openIn?.(dir, "finder").catch(() => ctl.showToast("This task has no files yet."));
                }}
              />
            )}
            <MenuItem
              icon={<Archive {...ICON} />}
              label="Archive"
              disabled={!archivable}
              trailing={archivable ? <Key k="A" /> : undefined}
              {...(!archivable ? { hint: "Stop it first" } : {})}
              onSelect={archive}
            />
            <MenuItem
              icon={<Trash2 {...ICON} />}
              label="Delete"
              danger
              disabled={chat.running}
              {...(chat.running ? { hint: "Stop it first" } : {})}
              onSelect={ask}
            />
          </>
        ) : confirm === null ? (
          <>
            {props.openToSide && !paneOfChat(ctl.state.panes, chat.id) && (
              <>
                <MenuItem
                  icon={<Columns2 {...ICON} />}
                  label="Open to the side"
                  onSelect={() => {
                    close();
                    ctl.openSplit("right", chat.id);
                  }}
                />
                <MenuSeparator />
              </>
            )}
            <MenuItem
              icon={<Pencil {...ICON} />}
              label="Rename"
              onSelect={() => {
                close();
                props.onRename();
              }}
            />
            {search}
            <MenuItem
              icon={chat.pinned ? <PinOff {...ICON} /> : <Pin {...ICON} />}
              label={chat.pinned ? "Unpin" : "Pin to top"}
              onSelect={() => {
                close();
                ctl.dispatch({
                  type: "chat/pin",
                  id: chat.id,
                  pinned: !chat.pinned,
                });
              }}
            />
            <MenuItem
              icon={<MailOpen {...ICON} />}
              label={chat.needsYou ? "Mark as read" : "Mark as unread"}
              onSelect={() => {
                close();
                ctl.dispatch(
                  chat.needsYou
                    ? { type: "chat/mark-done", id: chat.id }
                    : { type: "chat/mark-unread", id: chat.id },
                );
              }}
            />
            {dir && (
              <MenuItem
                icon={<FolderOpen {...ICON} />}
                label={`Show in ${fileManager()}`}
                onSelect={() => {
                  close();
                  void ctl.host
                    .openIn?.(dir, "finder")
                    .catch(() => ctl.showToast("This task has no files yet."));
                }}
              />
            )}
            <MenuSeparator />
            <MenuItem
              icon={<Archive {...ICON} />}
              label="Archive"
              disabled={!archivable}
              {...(!archivable ? { hint: "Stop it first" } : {})}
              onSelect={() => {
                close();
                ctl.archiveChat(chat.id);
              }}
            />
            <MenuItem
              icon={<Trash2 {...ICON} />}
              label="Delete…"
              danger
              disabled={chat.running}
              {...(chat.running ? { hint: "Stop it first" } : {})}
              onSelect={ask}
            />
          </>
        ) : confirm === "files" ? (
          <>
            <MenuItem
              icon={<Trash2 {...ICON} />}
              label="Delete task and its files"
              hint="Also deletes the files this task made"
              danger
              onSelect={() => del(true)}
            />
            <MenuItem
              icon={<MessageSquareX {...ICON} />}
              label="Delete task, keep files"
              {...(dir ? { hint: `They stay in ${dir}` } : {})}
              onSelect={() => del(false)}
            />
            <MenuItem icon={<X {...ICON} />} label="Cancel" onSelect={close} />
          </>
        ) : (
          <>
            <MenuItem
              icon={<Trash2 {...ICON} />}
              label="Delete this task"
              hint="This cannot be undone"
              danger
              disabled={chat.running}
              onSelect={() => del()}
            />
            <MenuItem icon={<X {...ICON} />} label="Cancel" onSelect={close} />
          </>
        )}
      </div>
    </Menu>
  );
}
