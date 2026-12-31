import { fail, ok, auth } from "@/lib/api";
import { PackageError } from "@/lib/theme/package";
import { prepareUploadPackage } from "@/lib/theme/auto-package";
import { installPackage } from "@/lib/theme/install";
import type { ContractWarning } from "@/lib/theme/public-api-contract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Manual install path, for an operator who has the ZIP in hand (offline, or the
// vendor emailed the file). Same validation and install engine as the serial
// flow; the difference is only where the bytes come from.
export async function POST(req: Request) {
    const { res } = await auth("administrator");
    if (res)
        return res;

    const form = await req.formData().catch(() => null);
    if (!form)
        return fail("Upload the package as multipart form data.");
    const file = form.get("file");
    if (!(file instanceof File))
        return fail("Attach the package ZIP.");
    if (file.size > 256 * 1024 * 1024)
        return fail("The package is larger than the 256 MB limit.");

    const buffer = Buffer.from(await file.arrayBuffer());
    const confirmServerCode = String(form.get("confirm_server_code") || "") === "true";
    const confirmSourceBuild = String(form.get("confirm_source_build") || "") === "true";
    let pkg;
    let warnings: ContractWarning[] = [];
    try {
        const auto = await prepareUploadPackage(buffer, file.name || "upload.zip", confirmSourceBuild);
        if ("rejected" in auto && auto.rejected)
            return ok({ ok: false, error: auto.message, code: auto.code, warnings: auto.warnings, fix_prompt: auto.fix_prompt, stack: auto.stack }, 422);
        if (auto.needs_confirmation)
            return ok({ needs_confirmation: true, kind: auto.reason, message: auto.message, warnings: auto.warnings }, 202);
        pkg = auto.pkg;
        warnings = auto.warnings;
    }
    catch (error) {
        const message = error instanceof PackageError ? error.message : `Invalid package: ${String(error)}`;
        return fail(message);
    }

    const result = await installPackage(pkg, { confirmServerCode });
    if (result.status === "pending_confirmation")
        return ok({ ...result, needs_confirmation: true, warnings }, 202);
    if (!result.ok)
        return fail(result.message);
    return ok({ ...result, warnings });
}
