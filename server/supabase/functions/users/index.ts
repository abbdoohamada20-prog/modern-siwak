// إدارة مستخدمين السيستم وصلاحياتهم — للأدمن بس
// list: كل الحسابات · create: حساب جديد (الأدمن بيكتب الباسورد بنفسه) · update: الدور/الصفحات/التفعيل · password: تغيير باسورد
import { admin, handler, json, requireUser } from "../_shared/auth.ts";

const DOMAIN = "modernsiwak.com";
const ROLES = ["admin", "manager", "viewer"];

Deno.serve(handler(async (req) => {
  const me = await requireUser(req, ["admin"]);
  const sb = admin();
  const b = await req.json().catch(() => ({}));
  const act = b.action || "list";

  if (act === "list") {
    const { data, error } = await sb.from("profiles").select("id,username,name,role,active,ms_pages").order("created_at");
    if (error) throw error;
    return json({ users: data });
  }

  if (act === "create") {
    const username = String(b.username || "").trim().toLowerCase();
    const name = String(b.name || username).trim();
    const password = String(b.password || "");
    const role = ROLES.includes(b.role) ? b.role : "manager";
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) return json({ message: "اسم الدخول لازم يبقى حروف إنجليزي وأرقام بس (٣ حروف على الأقل)" }, 400);
    if (password.length < 8) return json({ message: "الباسورد لازم ٨ حروف على الأقل" }, 400);
    const { data: ex } = await sb.from("profiles").select("id").eq("username", username).maybeSingle();
    if (ex) return json({ message: "اسم الدخول ده موجود قبل كده" }, 400);
    const { data: u, error } = await sb.auth.admin.createUser({ email: `${username}@${DOMAIN}`, password, email_confirm: true, user_metadata: { name } });
    if (error) return json({ message: error.message }, 400);
    const row = { id: u.user!.id, username, name, role, active: true, ms_pages: Array.isArray(b.pages) ? b.pages : [] };
    const { error: e2 } = await sb.from("profiles").upsert(row);
    if (e2) { await sb.auth.admin.deleteUser(u.user!.id); throw e2; }
    return json({ ok: true, user: row });
  }

  if (act === "update") {
    if (!b.id) return json({ message: "مفيش حساب" }, 400);
    if (b.id === me.id && (b.role !== undefined || b.active !== undefined)) return json({ message: "ما تقدرش تغيّر دور حسابك أو توقفه" }, 400);
    const patch: Record<string, unknown> = {};
    if (b.role !== undefined) { if (!ROLES.includes(b.role)) return json({ message: "دور مش معروف" }, 400); patch.role = b.role; }
    if (Array.isArray(b.pages)) patch.ms_pages = b.pages.map(String);
    if (typeof b.active === "boolean") patch.active = b.active;
    const { error } = await sb.from("profiles").update(patch).eq("id", b.id);
    if (error) throw error;
    return json({ ok: true });
  }

  if (act === "password") {
    if (!b.id || String(b.password || "").length < 8) return json({ message: "الباسورد لازم ٨ حروف على الأقل" }, 400);
    const { error } = await sb.auth.admin.updateUserById(b.id, { password: String(b.password) });
    if (error) return json({ message: error.message }, 400);
    return json({ ok: true });
  }

  return json({ message: "عملية مش معروفة" }, 400);
}));
