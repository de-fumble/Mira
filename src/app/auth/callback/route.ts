import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/server";

/**
 * GET /auth/callback
 * Where Supabase's confirmation email sends people. Handles both link styles:
 * ?code=…            (PKCE — the default for @supabase/ssr)
 * ?token_hash=…&type=… (if you customise the email template)
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;

  const supabase = await createClient();
  let ok = false;

  if (code) {
    ok = !(await supabase.auth.exchangeCodeForSession(code)).error;
  } else if (tokenHash && type) {
    ok = !(await supabase.auth.verifyOtp({ type, token_hash: tokenHash })).error;
  }

  const next = safeNext(url.searchParams.get("next"));
  return NextResponse.redirect(new URL(ok ? next : "/login?error=link", url.origin));
}
