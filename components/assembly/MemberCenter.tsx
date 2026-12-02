"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { useI18n } from "@/components/LanguageProvider";

export type MemberCenterTab = "activity" | "bookmarks" | "subscriptions" | "followers" | "following";

export interface CenterViewer {
  userId: number;
  username: string;
  displayName: string;
}

export interface CenterPerson {
  user_id: number;
  username: string;
  display_name: string;
  title?: string;
}

export interface CenterSubscription {
  id: number;
  itemType: "topic" | "forum";
  itemId: number;
  active: boolean;
  createdAt: string;
  title: string | null;
  slug: string | null;
  accessible: boolean;
}

const EVENT_LABELS: Record<string, string> = {
  new_topic: "New discussion",
  new_reply: "New reply",
  mention: "You were mentioned",
  best_answer: "Best answer",
  new_reaction: "New reaction",
  follow: "New follower",
  new_follower: "New follower",
};

export function MemberCenter({
  viewer,
  initialTab = "activity",
  followers,
  following,
}: {
  viewer: CenterViewer;
  initialTab?: MemberCenterTab;
  followers: CenterPerson[];
  following: CenterPerson[];
}) {
  const { t: tr } = useI18n();
  const [tab, setTab] = useState<MemberCenterTab>(initialTab);
  const [activity, setActivity] = useState<any[] | null>(null);
  const [bookmarks, setBookmarks] = useState<any[] | null>(null);
  const [subscriptions, setSubscriptions] = useState<CenterSubscription[] | null>(null);
  const [followingPeople, setFollowingPeople] = useState<CenterPerson[]>(following);
  const followingIds = followingPeople.map((person) => Number(person.user_id));
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  const loadTab = useCallback(async (selected: MemberCenterTab, signal: AbortSignal) => {
    if (selected === "followers" || selected === "following") {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      if (selected === "activity") {
        const result = await api<{ activity: any[]; bookmarks: any[] }>("/api/assembly/members?view=me", { signal });
        if (!signal.aborted) {
          setActivity(result.activity || []);
          setBookmarks(result.bookmarks || []);
        }
      } else if (selected === "bookmarks") {
        const result = await api<any[]>("/api/assembly/members?view=bookmarks", { signal });
        if (!signal.aborted) setBookmarks(result);
      } else {
        const result = await api<{ items: CenterSubscription[] }>("/api/assembly/subscriptions", { signal });
        if (!signal.aborted) setSubscriptions(result.items || []);
      }
    } catch (reason) {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadTab(tab, controller.signal);
    return () => controller.abort();
  }, [tab, reload, loadTab]);

  async function activityAction(body: unknown) {
    setBusy("activity");
    setError("");
    try {
      await api("/api/assembly/members", { method: "POST", body: JSON.stringify(body) });
      if (body && typeof body === "object" && "action" in body) {
        const action = String((body as any).action);
        if (action === "activity-read") {
          const ids = Array.isArray((body as any).ids) ? (body as any).ids.map(Number) : null;
          setActivity((items) => (items || []).map((item) => !ids || ids.includes(Number(item.id)) ? { ...item, is_new: 0 } : item));
        }
        if (action === "activity-delete") {
          const id = Number((body as any).id);
          setActivity((items) => (items || []).filter((item) => Number(item.id) !== id));
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy("");
    }
  }

  async function removeBookmark(postId: number) {
    setBusy(`bookmark-${postId}`);
    setError("");
    try {
      const result = await api<{ active: boolean }>("/api/assembly/topics", {
        method: "POST",
        body: JSON.stringify({ action: "bookmark", postId }),
      });
      if (!result.active) setBookmarks((items) => (items || []).filter((item) => Number(item.id) !== postId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy("");
    }
  }

  async function removeSubscription(id: number) {
    setBusy(`subscription-${id}`);
    setError("");
    try {
      await api("/api/assembly/subscriptions", { method: "POST", body: JSON.stringify({ action: "remove", id }) });
      setSubscriptions((items) => (items || []).map((item) => item.id === id ? { ...item, active: false } : item));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy("");
    }
  }

  async function togglePerson(person: CenterPerson) {
    setBusy(`person-${person.user_id}`);
    setError("");
    try {
      const result = await api<{ active: boolean }>("/api/assembly/members", {
        method: "POST",
        body: JSON.stringify({ action: "follow", userId: person.user_id }),
      });
      setFollowingPeople((people) => result.active
        ? people.some((item) => Number(item.user_id) === Number(person.user_id)) ? people : [...people, person]
        : people.filter((item) => Number(item.user_id) !== Number(person.user_id)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy("");
    }
  }

  const tabs: Array<{ key: MemberCenterTab; label: string; count?: number }> = [
    { key: "activity", label: tr("Activity") },
    { key: "bookmarks", label: tr("Bookmarks"), count: bookmarks?.length },
    { key: "subscriptions", label: tr("Subscriptions"), count: subscriptions?.filter((item) => item.active).length },
    { key: "followers", label: tr("Followers"), count: followers.length },
    { key: "following", label: tr("Following"), count: followingIds.length },
  ];

  return (
    <div data-testid="assembly-member-center">
      <div className="ry-assembly-intro">
        <h1>{tr("Account center")}</h1>
        <p>{viewer.displayName || viewer.username} · {tr("Manage your community activity and preferences.")}</p>
      </div>
      <div className="ry-assembly-subforums" role="tablist" aria-label={tr("Account sections")}>
        {tabs.map((item) => (
          <button
            key={item.key}
            id={`assembly-center-tab-${item.key}`}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            aria-controls="assembly-center-panel"
            className="ry-assembly-reaction-btn"
            onClick={() => setTab(item.key)}
          >
            {item.label}{item.count === undefined ? null : ` (${item.count})`}
          </button>
        ))}
      </div>
      {error ? <p className="ry-assembly-error" role="alert">{error}</p> : null}
      {loading ? <p role="status">{tr("Loading…")}</p> : null}
      <section
        id="assembly-center-panel"
        role="tabpanel"
        aria-labelledby={`assembly-center-tab-${tab}`}
        className="ry-assembly-section"
      >
        {tab === "activity" ? (
          <div className="ry-assembly-card" data-testid="assembly-center-activity">
            <div className="ry-assembly-activity-tools">
              <button type="button" className="rm-btn small" disabled={!!busy || !activity?.length} onClick={() => activityAction({ action: "activity-read" })}>{tr("Mark all read")}</button>
            </div>
            <ul className="ry-assembly-thread-list">
              {(activity || []).map((item) => (
                <li key={item.id} className={item.is_new ? "is-new" : ""}>
                  <div>
                    <strong>{tr(EVENT_LABELS[item.type] || item.type)}</strong>
                    {item.permalink ? <Link href={item.permalink}>{item.content || tr("View")}</Link> : <span>{item.content}</span>}
                    <span>{displayDate(item.date)}</span>
                  </div>
                  <div className="ry-assembly-activity-actions">
                    {item.is_new ? <button type="button" disabled={!!busy} onClick={() => activityAction({ action: "activity-read", ids: [item.id] })}>{tr("Mark read")}</button> : null}
                    <button type="button" disabled={!!busy} onClick={() => activityAction({ action: "activity-delete", id: item.id })}>{tr("Delete")}</button>
                  </div>
                </li>
              ))}
              {!loading && !(activity?.length) ? <li>{tr("No activity yet.")}</li> : null}
            </ul>
          </div>
        ) : null}

        {tab === "bookmarks" ? (
          <div className="ry-assembly-card" data-testid="assembly-center-bookmarks">
            <h2>{tr("Bookmarks")}</h2>
            <ul className="ry-assembly-thread-list">
              {(bookmarks || []).map((item) => (
                <li key={item.id}>
                  <div>
                    <Link href={`/assembly/t/${item.topic_slug}`}>{item.topic_title}</Link>
                    <p>{plainText(item.body)}</p>
                    <span>{displayDate(item.created_at)}</span>
                  </div>
                  <button type="button" className="ry-assembly-reaction-btn" disabled={!!busy} onClick={() => removeBookmark(Number(item.id))}>{tr("Remove")}</button>
                </li>
              ))}
              {!loading && !(bookmarks?.length) ? <li>{tr("No bookmarks yet.")}</li> : null}
            </ul>
          </div>
        ) : null}

        {tab === "subscriptions" ? (
          <div className="ry-assembly-card" data-testid="assembly-center-subscriptions">
            <h2>{tr("Subscriptions")}</h2>
            <ul className="ry-assembly-thread-list">
              {(subscriptions || []).map((item) => (
                <li key={item.id}>
                  <div>
                    {item.accessible && item.slug ? (
                      <Link href={item.itemType === "topic" ? `/assembly/t/${item.slug}` : `/assembly/f/${item.slug}`}>{item.title}</Link>
                    ) : <strong>{tr("Unavailable item")}</strong>}
                    <span>{item.itemType === "topic" ? tr("Topic") : tr("Forum")} · {item.active ? tr("Active") : tr("Inactive")}</span>
                  </div>
                  <button type="button" className="ry-assembly-reaction-btn" disabled={!!busy || !item.active} onClick={() => removeSubscription(item.id)}>
                    {item.active ? tr("Remove") : tr("Removed")}
                  </button>
                </li>
              ))}
              {!loading && !(subscriptions?.length) ? <li>{tr("No subscriptions yet.")}</li> : null}
            </ul>
          </div>
        ) : null}

        {tab === "followers" ? (
          <div className="ry-assembly-card">
            <h2>{tr("Followers")}</h2>
            {peopleList(followers, "followers", followingIds, busy, tr, togglePerson)}
          </div>
        ) : null}

        {tab === "following" ? (
          <div className="ry-assembly-card">
            <h2>{tr("Following")}</h2>
            {peopleList(followingPeople, "following", followingIds, busy, tr, togglePerson)}
          </div>
        ) : null}
      </section>
      {error ? <button type="button" className="ry-assembly-reaction-btn" onClick={() => setReload((value) => value + 1)}>{tr("Try again")}</button> : null}
    </div>
  );
}

export function SubscriptionTokenActions({
  confirmKey,
  initialActive,
  canConfirm,
}: {
  confirmKey: string;
  initialActive: boolean;
  canConfirm: boolean;
}) {
  const { t: tr } = useI18n();
  const router = useRouter();
  const [active, setActive] = useState(initialActive);
  const [needsConfirmation, setNeedsConfirmation] = useState(canConfirm);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function run(action: "confirm" | "unsubscribe") {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const result = await api<{ active: boolean; canConfirm: boolean }>("/api/assembly/subscriptions", {
        method: "POST",
        body: JSON.stringify({ action, confirm_key: confirmKey }),
      });
      setActive(result.active);
      setNeedsConfirmation(result.canConfirm);
      setMessage(action === "confirm" ? tr("Subscription confirmed.") : tr("You have been unsubscribed."));
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ry-assembly-subscription" data-testid="assembly-subscription-token-actions">
      {needsConfirmation ? <button type="button" className="rm-btn primary small" disabled={busy} onClick={() => run("confirm")}>{tr("Confirm subscription")}</button> : null}
      {active ? <button type="button" className="ry-assembly-reaction-btn" disabled={busy} onClick={() => run("unsubscribe")}>{tr("Unsubscribe")}</button> : null}
      {!active && !needsConfirmation ? <span>{tr("This subscription is inactive.")}</span> : null}
      {message ? <span className="ry-assembly-success" role="status">{message}</span> : null}
      {error ? <span className="ry-assembly-error" role="alert">{error}</span> : null}
    </div>
  );
}

function peopleList(
  people: CenterPerson[],
  mode: "followers" | "following",
  followingIds: number[],
  busy: string,
  tr: (text: string) => string,
  toggle: (person: CenterPerson) => Promise<void>,
) {
  if (!people.length) return <p>{mode === "followers" ? tr("No followers yet.") : tr("You are not following anyone yet.")}</p>;
  return (
    <ul className="ry-assembly-thread-list">
      {people.map((person) => {
        const isFollowing = followingIds.includes(Number(person.user_id));
        return (
          <li key={person.user_id}>
            <div>
              <Link href={`/assembly/members/${encodeURIComponent(person.username)}`}>{person.display_name || person.username}</Link>
              <span>@{person.username}</span>
            </div>
            <button type="button" className="ry-assembly-reaction-btn" disabled={!!busy} onClick={() => toggle(person)}>
              {isFollowing ? tr("Unfollow") : tr("Follow")}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function displayDate(value: unknown): string {
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(String(value || ""));
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : "";
}

function plainText(value: unknown): string {
  return String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}
