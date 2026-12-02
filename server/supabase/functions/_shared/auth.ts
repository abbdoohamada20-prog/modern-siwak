// مشترك بين كل الفانكشنز: CORS + التحقق من المستخدم ودوره
import { createClient } from "npm:@supabase/supabase-js@2.119.2";

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

export const admin = () =>
  createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

/** يرجّع {id, role, name} أو يرمي Response 401/403 */
export async function requireUser(req: Request, roles: string[]) {
  const auth = req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) throw json({ code: "unauthenticated", message: "سجّل دخول الأول" }, 401);
  const sb = admin();
  const { data: u, error } = await sb.auth.getUser(token);
  if (error || !u?.user) throw json({ code: "unauthenticated", message: "الجلسة انتهت — سجّل دخول تاني" }, 401);
  const { data: p } = await sb.from("profiles").select("role,name,active").eq("id", u.user.id).maybeSingle();
  const role = p && p.active !== false ? p.role : null;
  if (!role || !roles.includes(role)) throw json({ code: "permission_denied", message: "صلاحيتك ما تسمحش بالعملية دي" }, 403);
  return { id: u.user.id, role, name: p?.name || u.user.email };
}

export function handler(fn: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    try { return await fn(req); }
    catch (e) {
      if (e instanceof Response) return e;
      console.error(e);
      return json({ code: "internal", message: String((e as Error)?.message || e) }, 500);
    }
  };
}
