import { BaseSessionMetadata } from "core";
import type { RemoteSessionMetadata } from "core/control-plane/client";

export const parseDate = (date: string): Date => {
  let dateObj = new Date(date);
  if (isNaN(dateObj.getTime())) {
    dateObj = new Date(parseInt(date));
  }
  return dateObj;
};

export interface SessionGroup {
  label: string;
  sessions: (BaseSessionMetadata | RemoteSessionMetadata)[];
}

export const groupSessionsByDate = (
  sessions: (BaseSessionMetadata | RemoteSessionMetadata)[],
): SessionGroup[] => {
  const yesterday = new Date(Date.now() - 1000 * 60 * 60 * 24);
  const lastWeek = new Date(Date.now() - 1000 * 60 * 60 * 24 * 7);
  const lastMonth = new Date(Date.now() - 1000 * 60 * 60 * 24 * 30);

  const groups: SessionGroup[] = [];

  // Group by active status
  const activeSessions = sessions.filter((session) => (session as any).isActive);
  const inactiveSessions = sessions.filter((session) => !(session as any).isActive);

  const todaySessions = inactiveSessions.filter(
    (session) => parseDate(session.dateCreated) > yesterday,
  );
  const weekSessions = inactiveSessions.filter((session) => {
    const date = parseDate(session.dateCreated);
    return date <= yesterday && date > lastWeek;
  });
  const monthSessions = inactiveSessions.filter((session) => {
    const date = parseDate(session.dateCreated);
    return date <= lastWeek && date > lastMonth;
  });
  const olderSessions = inactiveSessions.filter(
    (session) => parseDate(session.dateCreated) <= lastMonth,
  );

  if (activeSessions.length > 0)
    groups.push({ label: "Active Tasks", sessions: activeSessions });
  if (todaySessions.length > 0)
    groups.push({ label: "Today", sessions: todaySessions });
  if (weekSessions.length > 0)
    groups.push({ label: "This Week", sessions: weekSessions });
  if (monthSessions.length > 0)
    groups.push({ label: "This Month", sessions: monthSessions });
  if (olderSessions.length > 0)
    groups.push({ label: "Older", sessions: olderSessions });

  return groups;
};
