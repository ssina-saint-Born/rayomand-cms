"use client";

import { useEffect, useState } from "react";

function buildHref(agent: any, mode: string) {
  const raw = String(agent.channel_value || "").trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  const digits = raw.replace(/\D/g, "");
  const text = encodeURIComponent(String(agent.default_message || "").trim());
  if (mode === "web") return `https://web.whatsapp.com/send?phone=${digits}&text=${text}`;
  if (mode === "app") return `https://wa.me/${digits}?text=${text}`;
  return digits ? `https://wa.me/${digits}?text=${text}` : raw;
}

export default function ChatDeskWidget({ path }: { path: string }) {
  const [data, setData] = useState<any>(null);
  const [open, setOpen] = useState(false);
  const [consented, setConsented] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`/api/chatdesk/public?path=${encodeURIComponent(path || "/")}`)
      .then((r) => r.json())
      .then((payload) => { if (alive) setData(payload); })
      .catch(() => { if (alive) setData({ hidden: true, agents: [], settings: {} }); });
    return () => { alive = false; };
  }, [path]);

  useEffect(() => {
    if (!data?.settings?.style?.showConsent) { setConsented(true); return; }
    try { setConsented(document.cookie.split("; ").some((line) => line.startsWith("rm_chat_consent=accept"))); } catch { setConsented(false); }
  }, [data]);

  if (!data || data.hidden || !Array.isArray(data.agents) || !data.agents.length) return null;
  const style = data.settings?.style || {};
  const links = data.settings?.links || {};
  const analytics = data.settings?.analytics || {};

  function acceptConsent() {
    setConsented(true);
    try { document.cookie = "rm_chat_consent=accept; path=/; max-age=2592000; SameSite=Lax"; } catch { /* no-op */ }
  }

  function track(agent: any) {
    try {
      const payload = { agentId: agent.id, eventType: "click", pageUrl: window.location.href, pageTitle: document.title, channelValue: agent.channel_value };
      fetch("/api/chatdesk/public", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "event", ...payload }) }).catch(() => undefined);
      if (analytics.enabledGoogle && typeof (window as any).gtag === "function") (window as any).gtag("event", "chatdesk_click", { agent: agent.name });
      if (analytics.enabledFacebook && typeof (window as any).fbq === "function") (window as any).fbq("trackCustom", "ChatDeskClick", { agent: agent.name });
      if (analytics.enabledGa4 && Array.isArray((window as any).dataLayer)) (window as any).dataLayer.push({ event: "chatdesk_click", agent: agent.name });
    } catch { /* analytics optional */ }
  }

  const positionRight = style.position !== "left";
  return (
    <div className={`rm-chatdesk ${positionRight ? "right" : "left"}`} style={{ ["--chatdesk-bg" as any]: style.backgroundColor || "#2db742", ["--chatdesk-color" as any]: style.textColor || "#ffffff", bottom: `${Number(style.bottomDistance || 30)}px`, [positionRight ? "right" : "left"]: `${Number(style.sideDistance || 30)}px` }}>
      {open && (
        <div className="rm-chatdesk-panel" role="dialog" aria-label="Chat desk">
          <div className="rm-chatdesk-head"><strong>{style.title}</strong><p>{style.responseText}</p></div>
          {!consented && style.showConsent ? (
            <div className="rm-chatdesk-consent"><p>{style.consentText}</p><button className="rm-btn small primary" onClick={acceptConsent}>Accept</button></div>
          ) : (
            <div className="rm-chatdesk-agents">
              {data.agents.map((agent: any) => (
                <a key={agent.id} className="rm-chatdesk-agent" href={buildHref(agent, links.desktopMode || "web")} target={links.openInNewTab !== false ? "_blank" : undefined} rel="nofollow noopener noreferrer" onClick={() => track(agent)}>
                  <span className="rm-chatdesk-avatar" style={{ backgroundImage: agent.avatar_url ? `url("${agent.avatar_url}")` : undefined }} aria-hidden="true">{agent.avatar_url ? "" : (agent.name || "?").slice(0, 1)}</span>
                  <span className="rm-chatdesk-meta"><strong>{agent.name}</strong><small>{agent.role_title || ""}</small><em className={agent.availability?.online ? "online" : "offline"}>{agent.availability?.message || (agent.availability?.online ? "Online" : "Offline")}</em></span>
                </a>
              ))}
            </div>
          )}
          {style.showPoweredBy && <div className="rm-chatdesk-powered">Powered by Chat Desk</div>}
        </div>
      )}
      <button type="button" className="rm-chatdesk-launch" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="rm-chatdesk-launch-icon" aria-hidden="true">💬</span>
        {style.showLauncherLabel !== false && style.launcherLabel && <span className="rm-chatdesk-launch-label">{style.launcherLabel}</span>}
      </button>
    </div>
  );
}
