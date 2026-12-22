import ProfileForm from "@/components/admin/ProfileForm";
import TwoFactorCard from "@/components/security/TwoFactorCard";
import { currentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { hasPasswordMarker } from "@/lib/access/messages";
import { getMobile } from "@/lib/access/users";

export const dynamic = "force-dynamic";

// The shared 2FA manager sits below the profile form so staff can run both
// TOTP and the optional SMS second factor without leaving Studio.
export default async function ProfilePage() {
  const user = await currentUser();
  const mobile = user ? await getMobile(user.id) : null;
  let hasPassword = false;
  if (user) {
    const row = (await getDb().one("SELECT password_hash FROM users WHERE id=$1", user.id)) as { password_hash?: string } | undefined;
    // Boolean only — the hash/marker string never reaches the client.
    hasPassword = hasPasswordMarker(row?.password_hash);
  }
  return (<div className="space-y-4">
    <ProfileForm />
    <div className="max-w-2xl">
      <TwoFactorCard variant="admin" userRole={user?.role} hasPassword={hasPassword} defaultPhone={mobile || undefined} />
    </div>
  </div>);
}
