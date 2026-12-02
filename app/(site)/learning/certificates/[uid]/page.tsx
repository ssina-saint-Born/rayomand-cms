import { verifyCertificate } from "@/lib/learning/progress";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function CertificatePage({ params }: { params: { uid: string } }) {
  const cert: any = await verifyCertificate(params.uid);
  if (!cert) notFound();
  return (
    <main className="rm-public-page mx-auto max-w-3xl px-4 py-10">
      <div className="rm-admin-card">
        <div className="ry-card-content text-center py-12">
          <p className="ry-eyebrow">Certificate of completion</p>
          <h1 className="text-3xl font-semibold text-rm-dark mt-2">{cert.learner_name}</h1>
          <p className="text-rm-muted mt-4">has successfully completed</p>
          <h2 className="text-2xl font-semibold text-rm-dark mt-2">{cert.course_title}</h2>
          <p className="text-rm-muted mt-4">Grade: {cert.grade || "—"}</p>
          <p className="text-xs text-rm-muted mt-8">Verification ID: {cert.certificate_uid}</p>
          <p className="text-xs text-rm-muted">Issued: {new Date(cert.issued_at).toLocaleDateString()}</p>
        </div>
      </div>
    </main>
  );
}
