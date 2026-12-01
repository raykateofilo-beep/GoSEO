import { handleMcp } from "./mcp/shim";
import { mcp } from "./tools";
import { Env, ensureSchema, json, storeDomain } from "./util";
import { importCatalog, enrichPending } from "./catalog";

const isAdmin = (req: Request, env: Env) => {
  const k = req.headers.get("x-admin-key") || new URL(req.url).searchParams.get("key") || "";
  return !!env.ADMIN_KEY && k === env.ADMIN_KEY;
};

const sanitize = (s: string) => (s || "desconhecido").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30) || "desconhecido";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // MCP primeiro (o gateway exige autenticação em /_mcp)
    if (url.pathname === "/_mcp") {
      await ensureSchema(env);
      return handleMcp(request, env as unknown as Record<string, unknown>, mcp);
    }

    // Link rastreado: registra o clique e redireciona com UTMs
    const m = url.pathname.match(/^\/r\/([a-z0-9]{4,16})$/);
    if (m) {
      await ensureSchema(env);
      const { rows } = await env.DB.query(`SELECT * FROM links WHERE token = ?`, [m[1]]);
      const domain = storeDomain(env);
      if (!rows.length) return Response.redirect(domain ? `https://${domain}/` : "https://www.google.com/", 302);
      const l = rows[0];
      await env.DB.exec(
        `UPDATE links SET cliques = cliques + 1, primeiro_clique_em = COALESCE(primeiro_clique_em, datetime('now')) WHERE token = ?`,
        [l.token],
      );
      await env.DB.exec(`INSERT INTO cliques (token) VALUES (?)`, [l.token]);
      const dest = new URL(l.url_destino);
      dest.searchParams.set("utm_source", sanitize(l.agente));
      dest.searchParams.set("utm_medium", "ai_agent");
      dest.searchParams.set("utm_campaign", "mcp");
      dest.searchParams.set("utm_content", l.token);
      return new Response(null, { status: 302, headers: { Location: dest.toString(), "Cache-Control": "no-store" } });
    }

    if (url.pathname === "/" || url.pathname === "/healthz") {
      return json({ app: "agente-gobeaute", marca: env.MARCA || "Apice", loja: storeDomain(env) || null, mcp: "/_mcp", status: "ok" });
    }

    // ---------- Admin (ADMIN_KEY) ----------
    if (url.pathname.startsWith("/admin/")) {
      if (!isAdmin(request, env)) return json({ erro: "não autorizado" }, 401);
      await ensureSchema(env);

      // Testa quais domínios respondem com catálogo Shopify público
      if (url.pathname === "/admin/probe") {
        const dominios = (url.searchParams.get("d") || "").split(",").map((s) => s.trim()).filter(Boolean);
        const out = await Promise.all(
          dominios.map(async (d) => {
            try {
              const r = await fetch(`https://${d}/products.json?limit=3`, { headers: { Accept: "application/json" }, redirect: "follow" });
              const txt = await r.text();
              let n = null, titulos: string[] = [];
              try { const j = JSON.parse(txt); n = j.products?.length ?? null; titulos = (j.products || []).map((p: any) => p.title); } catch {}
              return { dominio: d, status: r.status, url_final: r.url, produtos_amostra: n, titulos };
            } catch (e) {
              return { dominio: d, erro: e instanceof Error ? e.message : String(e) };
            }
          }),
        );
        return json(out);
      }

      if (url.pathname === "/admin/sync" && request.method === "POST") {
        const max = Math.min(Number(url.searchParams.get("max")) || 50, 250);
        if (url.searchParams.get("forcar") === "1") await env.DB.exec(`UPDATE produtos SET enriquecido = 0`, []);
        const imp = url.searchParams.get("so_enriquecer") === "1" ? null : await importCatalog(env, max);
        const lote = Math.min(Number(url.searchParams.get("lote")) || 8, 15);
        const enr = await enrichPending(env, lote);
        return json({ importacao: imp, enriquecimento: enr, dica: enr.pendentes ? "Chame de novo com ?so_enriquecer=1 até pendentes = 0" : "Catálogo pronto" });
      }

      if (url.pathname === "/admin/status") {
        const q = async (sql: string) => (await env.DB.query(sql, [])).rows;
        return json({
          produtos: (await q(`SELECT COUNT(*) n, COUNT(DISTINCT product_id) p, SUM(enriquecido) enriquecidos, SUM(em_estoque) em_estoque FROM produtos`))[0],
          fontes: await q(`SELECT fonte_atributos, COUNT(DISTINCT product_id) n FROM produtos GROUP BY 1`),
          chamadas: await q(`SELECT ferramenta, agente, COUNT(*) n, SUM(n_resultados = 0) sem_resultado FROM chamadas GROUP BY 1, 2`),
          links: (await q(`SELECT COUNT(*) gerados, SUM(cliques > 0) clicados, SUM(cliques) cliques FROM links`))[0],
          ultimas_chamadas: await q(`SELECT criado_em, agente, ferramenta, n_resultados, substr(entrada, 1, 200) entrada FROM chamadas ORDER BY id DESC LIMIT 10`),
        });
      }

      // Executa uma ferramenta MCP direto (teste interno, sem cliente MCP)
      if (url.pathname === "/admin/tool" && request.method === "POST") {
        const body: any = await request.json().catch(() => ({}));
        const tool = mcp.tools.find((t) => t.name === body.name);
        if (!tool) return json({ erro: "ferramenta desconhecida" }, 400);
        try {
          const res = await tool.handler(body.arguments || {}, { env: env as unknown as Record<string, unknown>, userEmail: "admin-teste", request });
          return json(res);
        } catch (e) {
          return json({ erro: e instanceof Error ? e.message : String(e) }, 500);
        }
      }

      return json({ erro: "rota admin desconhecida" }, 404);
    }

    return json({ erro: "não encontrado" }, 404);
  },
};
