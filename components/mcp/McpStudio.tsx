"use client";

import React, { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { useAdminUser } from "@/components/admin/AdminFrame";
import { useI18n } from "@/components/LanguageProvider";
import { Card, EmptyState, Notice, PageHeader, Spinner } from "@/components/admin/ui";

type Tab = "tokens" | "audit" | "connect";

interface TokenRow {
    id: number;
    user_id: number;
    name: string;
    scopes: string[];
    expires_at: string | null;
    revoked_at: string | null;
    last_used_at: string | null;
    created_at: string;
    username: string;
    role: string;
    revoked: boolean;
    expired: boolean;
}

interface ScopeDef { scope: string; title: string; title_fa: string; description: string; }
interface AuditRow {
    id: number; tool: string; scope: string; method: string; path: string; ok: boolean;
    status_code: number | null; duration_ms: number | null; error: string; args: unknown;
    created_at: string; username: string; token_name: string;
}

const STDIO_SNIPPET = `{
  "mcpServers": {
    "rayomand-cms": {
      "command": "node",
      "args": ["/opt/rayomand/mcp/dist/index.js", "stdio"],
      "env": {
        "RAYOMAND_URL": "https://cms.example.com",
        "RAYOMAND_TOKEN": "rma_paste_your_token_here"
      }
    }
  }
}`;

const HTTP_SNIPPET = `{
  "mcpServers": {
    "rayomand-cms": {
      "url": "https://cms.example.com/mcp",
      "headers": { "Authorization": "Bearer rma_paste_your_token_here" }
    }
  }
}`;

function time(value: string | null): string {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

export default function McpStudio() {
    const { t: tr } = useI18n();
    const user = useAdminUser();
    const isAdmin = user?.role === "administrator";

    const [tab, setTab] = useState<Tab>("tokens");
    const [tokens, setTokens] = useState<TokenRow[]>([]);
    const [catalog, setCatalog] = useState<ScopeDef[]>([]);
    const [audit, setAudit] = useState<{ items: AuditRow[]; total: number }>({ items: [], total: 0 });
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ type: "success" | "error" | "info"; text: string } | null>(null);
    const [name, setName] = useState("");
    const [ttl, setTtl] = useState(90);
    const [selected, setSelected] = useState<string[]>([]);
    const [issued, setIssued] = useState<{ token: string; name: string } | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const [tokenData, scopeData, auditData] = await Promise.all([
                api<{ items: TokenRow[] }>("/api/mcp/tokens"),
                api<{ scopes: ScopeDef[] }>("/api/mcp/scopes"),
                api<{ items: AuditRow[]; total: number }>("/api/mcp/audit?limit=60"),
            ]);
            setTokens(tokenData.items || []);
            setCatalog(scopeData.scopes || []);
            setAudit({ items: auditData.items || [], total: auditData.total || 0 });
            setMessage(null);
        } catch (error) {
            setMessage({ type: "error", text: error instanceof Error ? error.message : "Unable to load MCP settings." });
        } finally { setLoading(false); }
    }, []);

    useEffect(() => { if (isAdmin) void load(); }, [isAdmin, load]);

    async function createToken() {
        setBusy(true); setMessage(null); setIssued(null);
        try {
            const created = await api<TokenRow & { token: string }>("/api/mcp/tokens", {
                method: "POST", body: JSON.stringify({ name: name || "MCP agent", scopes: selected, ttlDays: ttl }),
            });
            setIssued({ token: created.token, name: created.name });
            setName(""); setSelected([]);
            await load();
            setMessage({ type: "success", text: "Token created. Copy it now — it is shown only once." });
        } catch (error) {
            setMessage({ type: "error", text: error instanceof Error ? error.message : "Unable to create the token." });
        } finally { setBusy(false); }
    }

    async function revoke(id: number) {
        if (!confirm(tr("Revoke this token? Agents using it will lose access immediately."))) return;
        setBusy(true);
        try {
            await api(`/api/mcp/tokens/${id}/revoke`, { method: "POST", body: "{}" });
            await load();
            setMessage({ type: "success", text: "Token revoked." });
        } catch (error) {
            setMessage({ type: "error", text: error instanceof Error ? error.message : "Unable to revoke the token." });
        } finally { setBusy(false); }
    }

    if (!isAdmin) {
        return <div className="rm-admin-page"><Notice type="error">{tr("Automation & MCP is available to administrators only.")}</Notice></div>;
    }

    return (
        <div className="rm-admin-page">
            <PageHeader title={tr("Automation & MCP")} action={
                <button className="rm-btn" onClick={() => void load()} disabled={busy || loading}>{tr("Refresh")}</button>
            }/>
            {message && <Notice type={message.type}>{message.text}</Notice>}

            {issued && <Card title={tr("Your new token")} className="mb-4">
                <p className="text-sm text-rm-muted mb-2">{tr("Copy this token now. It is stored hashed and cannot be shown again.")}</p>
                <pre className="rm-input font-mono text-xs whitespace-pre-wrap break-all" dir="ltr">{issued.token}</pre>
                <p className="text-xs text-rm-muted mt-2">{tr("Token for")}: {issued.name}</p>
            </Card>}

            <div className="flex gap-2 flex-wrap my-4" role="tablist">
                {([["tokens", "Agent tokens"], ["audit", "Activity log"], ["connect", "Connect an agent"]] as Array<[Tab, string]>).map(([id, label]) => (
                    <button key={id} role="tab" aria-selected={tab === id} className={`rm-btn ${tab === id ? "primary" : ""}`} onClick={() => setTab(id)}>{tr(label)}</button>
                ))}
            </div>

            {loading ? <Spinner /> : tab === "tokens" ? (
                <>
                    <Card title={tr("Issue a token")} className="mb-4">
                        <div className="grid gap-3 md:grid-cols-3">
                            <label className="flex flex-col gap-1"><span className="text-sm">{tr("Token name")}</span>
                                <input className="rm-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude, Codex, Qoder…" />
                            </label>
                            <label className="flex flex-col gap-1"><span className="text-sm">{tr("Expires after (days)")}</span>
                                <input className="rm-input" type="number" min={1} max={730} value={ttl} onChange={(e) => setTtl(Number(e.target.value))} />
                            </label>
                        </div>
                        <p className="text-sm mt-3 mb-1">{tr("Scopes")}</p>
                        <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                            {catalog.map((scope) => (
                                <label key={scope.scope} className="flex items-start gap-2 text-sm">
                                    <input type="checkbox" className="mt-1" checked={selected.includes(scope.scope)}
                                        onChange={(e) => setSelected((current) => e.target.checked ? [...current, scope.scope] : current.filter((item) => item !== scope.scope))} />
                                    <span><strong dir="ltr">{scope.scope}</strong> — {tr(scope.title)}<br /><span className="text-rm-muted">{scope.description}</span></span>
                                </label>
                            ))}
                        </div>
                        <button className="rm-btn primary mt-3" onClick={() => void createToken()} disabled={busy || !selected.length}>
                            {busy ? tr("Working…") : tr("Create token")}
                        </button>
                    </Card>

                    <Card title={tr("Agent tokens")}>
                        {!tokens.length ? <EmptyState>{tr("No tokens have been created yet.")}</EmptyState> : (
                            <div className="overflow-x-auto"><table className="rm-table w-full" data-testid="mcp-token-table">
                                <thead><tr><th>{tr("Name")}</th><th>{tr("Scopes")}</th><th>{tr("Created")}</th><th>{tr("Last used")}</th><th>{tr("Expires")}</th><th>{tr("State")}</th><th>{tr("Actions")}</th></tr></thead>
                                <tbody>{tokens.map((row) => (
                                    <tr key={row.id}>
                                        <td>{row.name}<br /><span className="text-xs text-rm-muted">{row.username}</span></td>
                                        <td><code dir="ltr" className="text-xs">{(row.scopes || []).join(" ") || "—"}</code></td>
                                        <td>{time(row.created_at)}</td>
                                        <td>{time(row.last_used_at)}</td>
                                        <td>{time(row.expires_at)}</td>
                                        <td>{row.revoked ? tr("Revoked") : row.expired ? tr("Expired") : tr("Active")}</td>
                                        <td>{!row.revoked && <button className="rm-btn small" onClick={() => void revoke(row.id)} disabled={busy}>{tr("Revoke")}</button>}</td>
                                    </tr>
                                ))}</tbody>
                            </table></div>
                        )}
                    </Card>
                </>
            ) : tab === "audit" ? (
                <Card title={tr("Automation activity")}>
                    <p className="text-sm text-rm-muted mb-3">{tr("Every tool call an agent made is recorded here with its arguments and result.")}</p>
                    {!audit.items.length ? <EmptyState>{tr("No automation activity yet.")}</EmptyState> : (
                        <div className="overflow-x-auto"><table className="rm-table w-full">
                            <thead><tr><th>{tr("When")}</th><th>{tr("Tool")}</th><th>{tr("Method")}</th><th>{tr("Path")}</th><th>{tr("Result")}</th><th>{tr("Duration")}</th><th>{tr("Agent")}</th></tr></thead>
                            <tbody>{audit.items.map((row) => (
                                <tr key={row.id}>
                                    <td>{time(row.created_at)}</td>
                                    <td dir="ltr">{row.tool}</td>
                                    <td>{row.method}</td>
                                    <td><code dir="ltr" className="text-xs">{row.path}</code></td>
                                    <td>{row.ok ? tr("ok") : `${row.status_code ?? "error"} ${row.error}`.slice(0, 60)}</td>
                                    <td>{row.duration_ms != null ? `${row.duration_ms} ms` : "—"}</td>
                                    <td>{row.token_name || row.username}</td>
                                </tr>
                            ))}</tbody>
                        </table></div>
                    )}
                </Card>
            ) : (
                <>
                    <Card title={tr("Local agent (stdio)")} className="mb-4">
                        <p className="text-sm text-rm-muted mb-2">{tr("Qoder, Claude Desktop, Codex and DeepSeek run this MCP on your machine and reach the CMS over its URL.")}</p>
                        <pre className="rm-input font-mono text-xs whitespace-pre-wrap break-all" dir="ltr">{STDIO_SNIPPET}</pre>
                    </Card>
                    <Card title={tr("Remote agent (Streamable HTTP)")}>
                        <p className="text-sm text-rm-muted mb-2">{tr("If you ran the bundled MCP service (install.sh or Docker) it listens on 127.0.0.1:8077. Put it behind Nginx/Caddy with TLS before exposing it.")}</p>
                        <pre className="rm-input font-mono text-xs whitespace-pre-wrap break-all" dir="ltr">{HTTP_SNIPPET}</pre>
                    </Card>
                </>
            )}
        </div>
    );
}