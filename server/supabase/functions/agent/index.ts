// الـ Agent: بيتشغل كل ٥ دقايق (pg_cron) + بعد أي ويب هوك من شوبيفاي + يدوي من السيستم
import { handler, json, requireUser } from "../_shared/auth.ts";
import { tick, agentConfig, assignPayment, trackDeliveries, dailyReport, approveReceipt } from "../_shared/agent.ts";

Deno.serve(handler(async (req) => {
  const auth = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const cronKey = Deno.env.get("CRON_KEY");
  const isService = (auth && auth === Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) || (!!cronKey && req.headers.get("x-cron-key") === cronKey);
  const me = isService ? { name: "cron" } : await requireUser(req, ["admin", "manager"]);
  const body = await req.json().catch(() => ({}));
  if (body.action === "config") return json(await agentConfig());
  if (body.action === "approve") return json(await approveReceipt(body.orderId, body.amount, me.name));
  if (body.action === "track") return json(await trackDeliveries());
  if (body.action === "report") return json(await dailyReport(body.date));
  if (body.action === "assign") return json(await assignPayment(body.payId, body.num, me.name));
  return json(await tick({ sync: body.sync !== false }));
}));
