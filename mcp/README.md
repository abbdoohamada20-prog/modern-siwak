# Modern Siwak — Egypt · read-only MCP server

- MCP endpoint: `https://<site>/mcp` (Streamable HTTP, JSON responses)
- OAuth 2.1: discovery at `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource`, dynamic client registration `/register`, `/authorize` (login with a management-system account: admin / manager / viewer), `/token` (PKCE S256, refresh tokens).
- Data is read with the signed-in user's own Supabase session, so the database's row-level security applies. No tool writes anything; Shopify is read through the system's `shopify` function with queries only.
- Netlify env var required: `MCP_SECRET` (random, ≥32 chars) — encrypts client ids, codes and tokens. Changing it signs everyone out.

Tools: list_orders, get_order, shipping_report, courier_collections, cash_box, expenses, profit_and_loss, products_sold, shopify_reconciliation, audit_log.
