import { getDb, now } from "@/lib/db";
import { LEARNING_SETTINGS_DEFAULTS, type LearningSettings } from "./types";

interface LearningSettingsRow {
  value: LearningSettings;
}

export async function getLearningSettings(): Promise<LearningSettings> {
  const row = await getDb().one("SELECT value FROM ry_learning_settings WHERE key='general'") as LearningSettingsRow | undefined;
  return { ...LEARNING_SETTINGS_DEFAULTS, ...(row?.value || {}) };
}

export async function saveLearningSettings(value: LearningSettings): Promise<LearningSettings> {
  const merged = { ...LEARNING_SETTINGS_DEFAULTS, ...value };
  await getDb().execute(
    `INSERT INTO ry_learning_settings (key,value,updated_at) VALUES ('general',$1::jsonb,$2)
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at`,
    JSON.stringify(merged),
    now(),
  );
  return merged;
}

export async function ensureLearningDefaults(): Promise<void> {
  const settings = await getLearningSettings();
  await saveLearningSettings(settings);
  await getDb().execute(
    `INSERT INTO ry_learning_grade_scales (grade_name,grade_point,percent_from,percent_to,position)
     SELECT 'A+',4,97,100,1 WHERE NOT EXISTS (SELECT 1 FROM ry_learning_grade_scales)
     UNION ALL SELECT 'A',4,93,96.99,2 WHERE NOT EXISTS (SELECT 1 FROM ry_learning_grade_scales)
     UNION ALL SELECT 'A-',3.7,90,92.99,3 WHERE NOT EXISTS (SELECT 1 FROM ry_learning_grade_scales)
     UNION ALL SELECT 'B+',3.3,87,89.99,4 WHERE NOT EXISTS (SELECT 1 FROM ry_learning_grade_scales)
     UNION ALL SELECT 'B',3,83,86.99,5 WHERE NOT EXISTS (SELECT 1 FROM ry_learning_grade_scales)
     UNION ALL SELECT 'B-',2.7,80,82.99,6 WHERE NOT EXISTS (SELECT 1 FROM ry_learning_grade_scales)
     UNION ALL SELECT 'C+',2.3,77,79.99,7 WHERE NOT EXISTS (SELECT 1 FROM ry_learning_grade_scales)
     UNION ALL SELECT 'C',2,73,76.99,8 WHERE NOT EXISTS (SELECT 1 FROM ry_learning_grade_scales)
     UNION ALL SELECT 'D',1,60,72.99,9 WHERE NOT EXISTS (SELECT 1 FROM ry_learning_grade_scales)
     UNION ALL SELECT 'F',0,0,59.99,10 WHERE NOT EXISTS (SELECT 1 FROM ry_learning_grade_scales)`,
  );
  const templates: Array<[string, string, string]> = [
    ["enrollment", "Your course enrollment", "Hello {student_name},\n\nYou were enrolled in {course_name}.\n\n{site_name}"],
    ["course_completed", "Course completed", "Hello {student_name},\n\nYou completed {course_name} with {grade}.\n\n{site_name}"],
    ["quiz_graded", "Quiz result", "Hello {student_name},\n\nYou scored {earned_marks} on {quiz_name}.\n\n{site_name}"],
    ["assignment_submitted", "Assignment submitted", "Hello {instructor_name},\n\n{student_name} submitted an assignment for {course_name}.\n\n{site_name}"],
    ["assignment_graded", "Assignment graded", "Hello {student_name},\n\nYour assignment in {course_name} received {earned_marks}.\n\n{site_name}"],
    ["certificate_issued", "Certificate issued", "Hello {student_name},\n\nYour certificate for {course_name} is ready: {certificate_url}\n\n{site_name}"],
  ];
  for (const [trigger, subject, body] of templates) {
    await getDb().execute(
      `INSERT INTO ry_learning_email_templates (trigger_name,subject,body,enabled,updated_at)
       VALUES ($1,$2,$3,1,$4) ON CONFLICT (trigger_name) DO NOTHING`,
      trigger,
      subject,
      body,
      now(),
    );
  }
}

export function interpolateLearning(base: string, values: Record<string, string | number> = {}): string {
  return base.replace(/\{(\w+)\}/g, (token, key) => values[key] == null ? token : String(values[key]));
}
