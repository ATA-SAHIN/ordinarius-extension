import {
  ArrowDownOnSquareIcon,
  CloudIcon,
  PencilSquareIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { BaseSessionMetadata } from "core";
import type { RemoteSessionMetadata } from "core/control-plane/client";
import { getUriPathBasename } from "core/util/uri";
import React, { useContext, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Input } from "..";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { exitEdit } from "../../redux/thunks/edit";
import {
  deleteSession,
  getSession,
  loadRemoteSession,
  loadSession,
  updateSession,
} from "../../redux/thunks/session";
import { isShareSessionSupported } from "../../util";
import HeaderButtonWithToolTip from "../gui/HeaderButtonWithToolTip";
import { ToolTip } from "../gui/Tooltip";

const shareSessionSupported = isShareSessionSupported();

export function HistoryTableRow({
  sessionMetadata,
  index,
}: {
  sessionMetadata: BaseSessionMetadata | RemoteSessionMetadata;
  index: number;
}) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const ideMessenger = useContext(IdeMessengerContext);

  const [hovered, setHovered] = useState(false);
  const [editing, setEditing] = useState(false);
  const [sessionTitleEditValue, setSessionTitleEditValue] = useState(
    sessionMetadata.title,
  );
  const currentSessionId = useAppSelector((state) => state.session.id);

  useEffect(() => {
    setSessionTitleEditValue(sessionMetadata.title);
  }, [sessionMetadata]);

  const shareSession = async (sessionId: string) => {
    // "session/share" is not supported in JetBrains yet
    if (shareSessionSupported) {
      await ideMessenger.request("session/share", {
        sessionId,
      });
    }
  };
  const isRemote = "isRemote" in sessionMetadata && sessionMetadata.isRemote;

  const handleKeyUp = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      if (sessionTitleEditValue !== sessionMetadata.title) {
        // Don't allow editing remote sessions
        if (isRemote) {
          setSessionTitleEditValue(sessionMetadata.title);
          setEditing(false);
          return;
        }

        // imperfect solution of loading session just to update it
        // but fine for now, pretty low latency
        const currentSession = await getSession(
          ideMessenger,
          sessionMetadata.sessionId,
        );
        await dispatch(
          updateSession({
            ...currentSession,
            title: sessionTitleEditValue,
          }),
        );
      }
      setEditing(false);
    } else if (e.key === "Escape") {
      setSessionTitleEditValue(sessionMetadata.title);
      setEditing(false);
    }
  };

  // Universal Agent Session Detection
  const agentMatch = sessionMetadata.title.match(/(?:[🤖🧭⚖️⚙️]\s*)?\[([A-Za-z0-9]+)\s+Task\]/i);
  const isAgentTask = !!agentMatch;
  const agentName = isAgentTask ? agentMatch[1] : null;

  const displayTitle = isAgentTask
    ? sessionMetadata.title.replace(/(?:[🤖🧭⚖️⚙️]\s*)?\[[A-Za-z0-9]+\s+Task\]/i, "").replace(/^[-:\s]+/, "").trim()
    : sessionMetadata.title;

  const getAgentTheme = (name: string | null) => {
    if (!name) return null;
    const n = name.toLowerCase();
    if (n === "librarian") {
      return {
        icon: "🤖",
        rowClass: "hover:bg-purple-900/10 dark:hover:bg-purple-900/20 bg-purple-50/50 dark:bg-purple-900/10 border border-purple-100 dark:border-purple-900/30",
        badgeClass: "bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300 border-purple-200 dark:border-purple-800/50"
      };
    }
    if (n === "columbus") {
      return {
        icon: "🧭",
        rowClass: "hover:bg-amber-900/10 dark:hover:bg-amber-900/20 bg-amber-50/50 dark:bg-amber-900/10 border border-amber-100 dark:border-amber-900/30",
        badgeClass: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border-amber-200 dark:border-amber-800/50"
      };
    }
    if (n === "tasdik" || n === "yargic") {
      return {
        icon: "⚖️",
        rowClass: "hover:bg-emerald-900/10 dark:hover:bg-emerald-900/20 bg-emerald-50/50 dark:bg-emerald-900/10 border border-emerald-100 dark:border-emerald-900/30",
        badgeClass: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/50"
      };
    }
    // Default Generic Agent
    return {
      icon: "⚙️",
      rowClass: "hover:bg-blue-900/10 dark:hover:bg-blue-900/20 bg-blue-50/50 dark:bg-blue-900/10 border border-blue-100 dark:border-blue-900/30",
      badgeClass: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300 border-blue-200 dark:border-blue-800/50"
    };
  };

  const agentTheme = getAgentTheme(agentName);

  return (
    <tr
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      data-testid={`history-row-${index}`}
      className={`relative mb-2 box-border flex w-full cursor-pointer overflow-hidden rounded-lg p-3 ${
        agentTheme ? agentTheme.rowClass : "hover:bg-input"
      }`}
      onClick={async () => {
        // Handle remote sessions - load remote session data
        if (isRemote) {
          const remoteSession = sessionMetadata as RemoteSessionMetadata;
          await dispatch(exitEdit({}));
          await dispatch(
            loadRemoteSession({
              remoteId: remoteSession.remoteId,
              saveCurrentSession: true,
            }),
          );
          navigate("/");
          return;
        }

        // Handle local sessions - load and navigate as before
        await dispatch(exitEdit({}));
        if (sessionMetadata.sessionId !== currentSessionId) {
          await dispatch(
            loadSession({
              sessionId: sessionMetadata.sessionId,
              saveCurrentSession: true,
            }),
          );
        }
        navigate("/");
      }}
    >
      <td className="flex-1 cursor-pointer space-y-1">
        {editing ? (
          <div>
            <Input
              type="text"
              className="w-full"
              ref={(titleInput) => titleInput && titleInput.focus()}
              value={sessionTitleEditValue}
              onChange={(e) => setSessionTitleEditValue(e.target.value)}
              onKeyUp={(e) => handleKeyUp(e)}
              onBlur={() => setEditing(false)}
            />
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {agentTheme && (
              <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide border uppercase ${agentTheme.badgeClass}`}>
                {agentTheme.icon} {agentName}
              </span>
            )}
            <span className="line-clamp-1 break-all text-sm font-semibold">
              {displayTitle}
            </span>
            {isRemote && (
              <span className="inline-flex items-center rounded-full bg-blue-100 px-2 py-1 text-xs font-medium text-blue-800 dark:bg-blue-900/20 dark:text-blue-300">
                Remote
              </span>
            )}

            {sessionMetadata.messageCount !== undefined && (
              <ToolTip
                content={`${sessionMetadata.messageCount} message${
                  sessionMetadata.messageCount === 1 ? " is" : "s are"
                } present in this session`}
              >
                <span className="bg-vsc-background text-secondary-foreground ml-auto inline-flex items-center rounded-full px-2 py-1 text-xs font-medium">
                  {sessionMetadata.messageCount}
                </span>
              </ToolTip>
            )}
          </div>
        )}

        <div className="text-description-muted flex">
          <span className="line-clamp-1 break-all text-xs">
            {getUriPathBasename(sessionMetadata.workspaceDirectory || "")}
          </span>
          {/* Uncomment to show the date */}
          {/* <span className="inline-block ml-auto">
                {date.toLocaleString("en-US", {
                  year: "2-digit",
                  month: "2-digit",
                  day: "2-digit",
                  hour: "numeric",
                  minute: "2-digit",
                  hour12: true,
                })}
              </span> */}
        </div>
      </td>

      {hovered && !editing && (
        <td className="bg-input absolute right-2 top-12 ml-auto flex -translate-y-1/2 transform items-center gap-x-1 rounded-full px-2 py-1 shadow-md">
          {isRemote ? (
            <HeaderButtonWithToolTip
              text="Open in browser"
              onClick={async (e) => {
                e.stopPropagation();
                await ideMessenger.request("controlPlane/openUrl", {
                  path: `/agents/${sessionMetadata.remoteId}`,
                });
              }}
            >
              <CloudIcon width="1em" height="1em" />
            </HeaderButtonWithToolTip>
          ) : (
            <>
              <HeaderButtonWithToolTip
                text="Edit"
                onClick={async (e) => {
                  e.stopPropagation();
                  setEditing(true);
                }}
              >
                <PencilSquareIcon width="1em" height="1em" />
              </HeaderButtonWithToolTip>
              {shareSessionSupported && (
                <HeaderButtonWithToolTip
                  text="Save Chat as Markdown"
                  onClick={async (e) => {
                    e.stopPropagation();
                    await shareSession(sessionMetadata.sessionId);
                  }}
                >
                  <ArrowDownOnSquareIcon width="1em" height="1em" />
                </HeaderButtonWithToolTip>
              )}
              <HeaderButtonWithToolTip
                text="Delete"
                onClick={async (e) => {
                  e.stopPropagation();
                  await dispatch(deleteSession(sessionMetadata.sessionId));
                }}
              >
                <TrashIcon width="1em" height="1em" />
              </HeaderButtonWithToolTip>
            </>
          )}
        </td>
      )}
    </tr>
  );
}
