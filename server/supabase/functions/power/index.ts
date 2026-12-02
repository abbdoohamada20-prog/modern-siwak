// Power Express — سحب حالات الشحنات وأرقام J&T (JEG) تلقائي
// Secrets:
//   POWER_EMAIL + POWER_PASSWORD   (حساب التاجر على power-xpress.com)
//   أو POWER_TOKEN                 (توكن مؤقت — بيخلص، الأفضل الإيميل والباسورد)
//   POWER_BASE = https://www.power-xpress.com   (اختياري)
import { handler, json, requireUser } from "../_shared/auth.ts";

import { powerLogin as login, powerCreate, pickPlace, powerShipments } from "../_shared/power.ts";

Deno.serve(handler(async (req) => {
  await requireUser(req, ["admin", "manager"]);
  const body = await req.json().catch(() => ({}));
  const { action = "sync", since, refs = [] } = body;

  if (action === "ping") { await login(true); return json({ ok: true }); }
  if (action === "place") return json(await pickPlace(body.gov, body.address));
  if (action === "create") return json(await powerCreate(body.shipment));

  const ships = await powerShipments(since, refs);
  return json({ count: ships.length, ships });
}));
