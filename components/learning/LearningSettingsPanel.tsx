"use client";

import { Card } from "@/components/admin/ui";
import { useI18n } from "@/components/LanguageProvider";
import type { LearningData } from "./useLearningData";

type Save = (path: string, body: Record<string, unknown>, message: string) => Promise<any>;

export function LearningSettingsPanel({ data, save }: { data: LearningData; save: Save }) {
  const { t: tr } = useI18n();
  const settings = data.settings || {};
  const toggles: Array<{ key: string; label: string }> = [
    { key: "enabled", label: "Learning platform enabled" },
    { key: "instructorCanPublish", label: "Instructors can publish" },
    { key: "instructorCanChangeAuthor", label: "Instructors can change author" },
    { key: "guestCheckout", label: "Guest checkout" },
    { key: "enableReviews", label: "Reviews" },
    { key: "enableQuestions", label: "Questions & answers" },
    { key: "enableWishlist", label: "Wishlist" },
    { key: "enableCertificates", label: "Certificates" },
    { key: "enableSubscriptions", label: "Subscriptions" },
    { key: "enableBundles", label: "Bundles" },
    { key: "enableContentBank", label: "Content bank" },
    { key: "enableNotifications", label: "Notifications" },
    { key: "enableEmailQueue", label: "Email queue" },
    { key: "enableAnalytics", label: "Analytics" },
    { key: "enableGradebook", label: "Gradebook" },
    { key: "enablePrerequisites", label: "Prerequisites" },
    { key: "enableMultiInstructor", label: "Multiple instructors" },
    { key: "enableGiftCourses", label: "Gift courses" },
    { key: "coursePreview", label: "Course preview" },
    { key: "comingSoon", label: "Coming soon" },
    { key: "hideAdminBar", label: "Hide admin bar for instructors" },
  ];

  return (
    <Card title="Learning settings">
      <div className="grid gap-3 md:grid-cols-2">
        {toggles.map((toggle) => (
          <label key={toggle.key} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!settings[toggle.key]} onChange={(e) => {
              const next = { ...settings, [toggle.key]: e.target.checked };
              void save("/api/learning/addons", { action: "save-settings", settings: next }, "Settings saved.");
            }} />
            {tr(toggle.label)}
          </label>
        ))}
        <label className="flex flex-col gap-1"><span className="text-sm">{tr("Courses per page")}</span>
          <input className="ry-input" type="number" defaultValue={settings.coursesPerPage ?? 12} onBlur={(e) => void save("/api/learning/addons", { action: "save-settings", settings: { ...settings, coursesPerPage: Number(e.target.value) } }, "Settings saved.")} />
        </label>
        <label className="flex flex-col gap-1"><span className="text-sm">{tr("Video completion percent")}</span>
          <input className="ry-input" type="number" defaultValue={settings.completionVideoPercent ?? 90} onBlur={(e) => void save("/api/learning/addons", { action: "save-settings", settings: { ...settings, completionVideoPercent: Number(e.target.value) } }, "Settings saved.")} />
        </label>
        <label className="flex flex-col gap-1"><span className="text-sm">{tr("Email from address")}</span>
          <input className="ry-input" defaultValue={settings.emailFromAddress || ""} onBlur={(e) => void save("/api/learning/addons", { action: "save-settings", settings: { ...settings, emailFromAddress: e.target.value } }, "Settings saved.")} />
        </label>
      </div>
    </Card>
  );
}
