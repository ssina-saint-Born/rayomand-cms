"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";

export interface LearningData {
  courses: any[];
  analytics: any;
  enrollments: any[];
  bundles: any[];
  plans: any[];
  collections: any[];
  gradebook: any[];
  templates: any[];
  settings: any;
}

const EMPTY: LearningData = {
  courses: [], analytics: {}, enrollments: [], bundles: [], plans: [],
  collections: [], gradebook: [], templates: [], settings: {},
};

export function useLearningData() {
  const [data, setData] = useState<LearningData>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [courses, analytics, enrollments, bundles, plans, collections, gradebook, templates, settings] = await Promise.all([
        api<any>("/api/learning/courses"),
        api<any>("/api/learning/addons?action=analytics"),
        api<any>("/api/learning/progress?action=enrollments"),
        api<any>("/api/learning/addons?action=bundles"),
        api<any>("/api/learning/addons?action=plans"),
        api<any>("/api/learning/addons?action=collections"),
        api<any>("/api/learning/addons?action=gradebook"),
        api<any>("/api/learning/addons?action=email-templates"),
        api<any>("/api/learning/addons?action=settings"),
      ]);
      setData({
        courses: courses.items || [],
        analytics: analytics || {},
        enrollments: enrollments.items || [],
        bundles: Array.isArray(bundles) ? bundles : [],
        plans: Array.isArray(plans) ? plans : [],
        collections: Array.isArray(collections) ? collections : [],
        gradebook: Array.isArray(gradebook) ? gradebook : [],
        templates: Array.isArray(templates) ? templates : [],
        settings: settings || {},
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load learning data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const mutate = useCallback(async (path: string, body: Record<string, unknown>, successMessage: string) => {
    const result = await api<any>(path, { method: "POST", body: JSON.stringify(body) });
    await refresh();
    return { result, message: successMessage };
  }, [refresh]);

  return { data, loading, error, refresh, mutate };
}
