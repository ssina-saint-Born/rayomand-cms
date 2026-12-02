"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Card, EmptyState, Notice } from "@/components/admin/ui";
import { useI18n } from "@/components/LanguageProvider";

type Save = (path: string, body: Record<string, unknown>, message: string) => Promise<any>;

export function LearningContentBankPanel({ save }: { save: Save }) {
  const { t: tr } = useI18n();
  const [collections, setCollections] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [collectionId, setCollectionId] = useState(0);
  const [collectionTitle, setCollectionTitle] = useState("");
  const [itemTitle, setItemTitle] = useState("");
  const [itemType, setItemType] = useState("lesson");
  const [message, setMessage] = useState("");

  async function load() {
    try { setCollections(await api<any[]>("/api/learning/addons?action=collections")); } catch { setCollections([]); }
  }
  async function loadItems(id: number) {
    setCollectionId(id);
    try { setItems(await api<any[]>(`/api/learning/addons?action=content-items&collectionId=${id}`)); } catch { setItems([]); }
  }
  useEffect(() => { void load(); }, []);

  return (
    <Card title="Content bank">
      {message && <Notice>{message}</Notice>}
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <div className="flex gap-2 mb-3">
            <input className="ry-input flex-1" placeholder={tr("Collection title")} value={collectionTitle} onChange={(e) => setCollectionTitle(e.target.value)} />
            <button className="rm-btn primary small" disabled={!collectionTitle} onClick={() => void save("/api/learning/addons", { action: "save-collection", title: collectionTitle }, "Collection saved.").then(() => { setCollectionTitle(""); void load(); })}>{tr("New collection")}</button>
          </div>
          {!collections.length ? <EmptyState>{tr("No collections yet.")}</EmptyState> : (
            <div className="flex flex-col gap-2">{collections.map((collection) => (
              <button key={collection.id} className={`rm-btn small ${collectionId === collection.id ? "primary" : ""}`} onClick={() => void loadItems(collection.id)}>{collection.title} ({collection.item_count})</button>
            ))}</div>
          )}
        </div>
        <div>
          {collectionId ? (
            <>
              <div className="flex gap-2 flex-wrap items-end mb-3">
                <select className="ry-input" value={itemType} onChange={(e) => setItemType(e.target.value)}>
                  <option value="lesson">{tr("Lesson")}</option><option value="quiz">{tr("Quiz")}</option><option value="assignment">{tr("Assignment")}</option><option value="question">{tr("Question")}</option>
                </select>
                <input className="ry-input flex-1" placeholder={tr("Item title")} value={itemTitle} onChange={(e) => setItemTitle(e.target.value)} />
                <button className="rm-btn primary small" disabled={!itemTitle} onClick={() => void save("/api/learning/addons", { action: "save-content-item", collectionId, itemType, title: itemTitle, payload: { content: "" } }, "Content item saved.").then(() => { setItemTitle(""); void loadItems(collectionId); void load(); })}>{tr("Add item")}</button>
              </div>
              {!items.length ? <EmptyState>{tr("No items yet.")}</EmptyState> : (
                <div className="flex flex-col gap-2">{items.map((item) => (
                  <div key={item.id} className="flex items-center justify-between border-b border-rm-border py-2 text-sm"><span>{item.title} <span className="text-xs text-rm-muted">({item.item_type})</span></span></div>
                ))}</div>
              )}
            </>
          ) : <EmptyState>{tr("Select a collection.")}</EmptyState>}
        </div>
      </div>
    </Card>
  );
}
