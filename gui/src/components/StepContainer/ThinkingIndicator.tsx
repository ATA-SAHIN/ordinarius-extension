import { ChatHistoryItem } from "core";
import { useEffect, useState } from "react";
import { useAppSelector } from "../../redux/hooks";
import { ShimmerText } from "../AnimatedEllipsis";

interface ThinkingIndicatorProps {
  historyItem: ChatHistoryItem;
}

/**
 * ThinkingIndicator — premium "warming up" state.
 *
 * Shows a single, polished shimmering indicator ONLY while we are waiting for
 * the very first piece of content (and there is no streamed reasoning text yet).
 *
 * Once reasoning text starts streaming, `ThinkingBlockPeek` owns the thinking
 * UI (live + "Thought for X s" when done), so this component intentionally
 * stays out of the way to avoid the previous double-indicator jank.
 */
const ThinkingIndicator = ({ historyItem }: ThinkingIndicatorProps) => {
  const [elapsed, setElapsed] = useState(0);
  const isStreaming = useAppSelector((state) => state.session.isStreaming);
  // In agent mode the OrdinariusRunTracePanel ("🧠 Thinking… / Thought for Xs")
  // is the single source of truth for the thinking/activity state, so this
  // lightweight indicator must stay out of the way to avoid a double indicator.
  const mode = useAppSelector((state) => state.session.mode);

  const reasoning = historyItem.reasoning;

  const hasContent = Array.isArray(historyItem.message.content)
    ? !!historyItem.message.content.length
    : !!historyItem.message.content;
  const hasToolCalls = !!historyItem.toolCallStates?.length;
  const hasReasoningText = !!reasoning?.text;

  // Track elapsed time from the moment thinking/streaming began.
  const startAt = reasoning?.startAt;
  useEffect(() => {
    if (!isStreaming) {
      setElapsed(0);
      return;
    }
    const base = startAt ?? Date.now();
    const timer = setInterval(() => {
      setElapsed(Math.max(0, Math.round((Date.now() - base) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [isStreaming, startAt]);

  // Only show while genuinely "warming up": streaming, gathering nothing yet,
  // no content, no tool calls, and reasoning text hasn't started.
  const isWarmingUp =
    isStreaming &&
    mode !== "agent" &&
    !historyItem.isGatheringContext &&
    !hasContent &&
    !hasToolCalls &&
    !hasReasoningText;

  if (!isWarmingUp) {
    return null;
  }

  return (
    <div className="flex items-center gap-2 px-2 py-1.5">
      <span
        className="relative flex h-2 w-2 shrink-0"
        aria-hidden="true"
      >
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-60" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
      </span>
      <ShimmerText className="text-sm">Thinking</ShimmerText>
      {elapsed > 0 && (
        <span className="text-description text-xs tabular-nums opacity-70">
          {elapsed}s
        </span>
      )}
    </div>
  );
};

export default ThinkingIndicator;
