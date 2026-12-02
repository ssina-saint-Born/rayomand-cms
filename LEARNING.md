# Learning platform

The Learning module is a native course platform integrated into Rayomand CMS. It uses only Rayomand identifiers (`/learning`, `/learn`, `/api/learning/*`, `ry_learning_*`) and has no dependency on the source plugin's branding or code.

## Admin

- `/studio/learning` — overview, courses, enrollments, assessments, monetization, content bank, communication, settings.
- Course editor supports sections, lessons, quizzes, questions and assignments. Quizzes support single/multiple/short answer/essay/matching/ordering questions, points, negative and partial marking, attempt limits and manual review.
- Studio enrollments can enroll, activate/cancel, reset progress and delete enrollments.
- Monetization covers course bundles and subscription plans with trial periods.
- Communication covers per-trigger email templates and on-site notification preferences.

## Public

- `/learn` — published course catalog.
- `/learn/[slug]` — course landing and lesson player; enrollment gates non-preview lessons, quizzes and assignments.
- `/learning/my` — learner dashboard with progress, certificates and notifications.
- `/learning/certificates/[uid]` — public certificate verification page.
- `/learning/checkout` — payment verification callback; paid courses start checkout through the CMS payment providers and enroll automatically after verification.

## Behavior

- Progress completion is derived from published lessons, quizzes and assignments. Finishing everything sets the enrollment to `completed`, writes a gradebook row from the configurable grade scale, issues a certificate (when enabled) and queues on-site/email notification events.
- Drip rules support none, fixed date, days after enrollment, sequential unlock and prerequisites (`isDripUnlocked`).
- Quiz results compute percentage, passing status, manual review and gradebook updates.
- All writes validate input (`lib/learning/types.ts`) and enforce permissions (`lib/learning/api-guard.ts`); unauthenticated writes return 401 and non-managers cannot edit courses.

## Verification

```bash
npm run typecheck
npm run build
npm run test:learning                     # DB integration smoke (requires DATABASE_URL)
LEARNING_BASE=http://127.0.0.1:3000 npm run test:learning:http   # HTTP smoke (requires running server)
```
