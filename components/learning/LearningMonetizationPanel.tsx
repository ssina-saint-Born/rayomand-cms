"use client";

import { useState } from "react";
import { Card, EmptyState } from "@/components/admin/ui";
import { useI18n } from "@/components/LanguageProvider";
import type { LearningData } from "./useLearningData";

type Save = (path: string, body: Record<string, unknown>, message: string) => Promise<any>;

export function LearningMonetizationPanel({ data, save }: { data: LearningData; save: Save }) {
  const { t: tr } = useI18n();
  const [bundleTitle, setBundleTitle] = useState("");
  const [planTitle, setPlanTitle] = useState("");

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="Course bundles">
        <div className="flex gap-2 mb-3">
          <input className="ry-input flex-1" placeholder={tr("Bundle title")} value={bundleTitle} onChange={(e) => setBundleTitle(e.target.value)} />
          <button className="rm-btn primary small" disabled={!bundleTitle} onClick={() => void save("/api/learning/addons", { action: "save-bundle", title: bundleTitle, status: "published", price: 0, courseIds: [] }, "Bundle saved.").then(() => setBundleTitle(""))}>{tr("Add bundle")}</button>
        </div>
        {!data.bundles.length ? <EmptyState>{tr("No bundles yet.")}</EmptyState> : (
          <table className="rm-table"><thead><tr><th>{tr("Title")}</th><th>{tr("Courses")}</th><th>{tr("Price")}</th><th>{tr("Status")}</th><th></th></tr></thead>
          <tbody>{data.bundles.map((bundle) => (
            <tr key={bundle.id}><td>{bundle.title}</td><td>{(bundle.course_ids || []).length}</td><td>{bundle.price}</td><td>{bundle.status}</td>
              <td><button className="rm-btn small" onClick={() => void save("/api/learning/addons", { action: "delete-bundle", id: bundle.id }, "Bundle deleted.")}>{tr("Delete")}</button></td>
            </tr>
          ))}</tbody></table>
        )}
      </Card>
      <Card title="Subscription plans">
        <div className="flex gap-2 mb-3">
          <input className="ry-input flex-1" placeholder={tr("Plan title")} value={planTitle} onChange={(e) => setPlanTitle(e.target.value)} />
          <button className="rm-btn primary small" disabled={!planTitle} onClick={() => void save("/api/learning/addons", { action: "save-plan", title: planTitle, status: "active", paymentType: "recurring", recurringInterval: "month", regularPrice: 0, items: [] }, "Plan saved.").then(() => setPlanTitle(""))}>{tr("Add plan")}</button>
        </div>
        {!data.plans.length ? <EmptyState>{tr("No plans yet.")}</EmptyState> : (
          <table className="rm-table"><thead><tr><th>{tr("Title")}</th><th>{tr("Interval")}</th><th>{tr("Price")}</th><th>{tr("Trial")}</th><th></th></tr></thead>
          <tbody>{data.plans.map((plan) => (
            <tr key={plan.id}><td>{plan.title}</td><td>{plan.recurring_interval}</td><td>{plan.regular_price}</td><td>{plan.trial_duration} {plan.trial_unit}</td>
              <td><button className="rm-btn small" onClick={() => void save("/api/learning/addons", { action: "delete-plan", id: plan.id }, "Plan deleted.")}>{tr("Delete")}</button></td>
            </tr>
          ))}</tbody></table>
        )}
      </Card>
    </div>
  );
}
