import { defineMcp } from "./mcp/define";
import type { ToolContext } from "./mcp/define";
import { Env, norm, randomToken, gid, numericId, storeDomain, stripHtml } from "./util";
import { fetchLiveProduct } from "./catalog";

// ---------- helpers ----------

const STOP = new Set(
  "para pra com que uma um uns umas de do da dos das ate e ou o a os as no na nos nas em por meu minha meus minhas seu sua quero preciso procuro algum alguma bom boa melhor reais real rs barato barata produto produtos cabelo cabelos tipo coisa algo me indica indicar recomenda recomendar ser mais muito".split(" "),
);

const SINONIMOS: [RegExp, string[]][] = [
  [/^(cache|cacho|curly)/, ["cach*", "curly*"]],
  [/^cresp/, ["cresp*", "coily*"]],
  [/^(ondul|ondas|wavy)/, ["ondul*", "onda*"]],
  [/^(resse|seco|secos|seca|secas)$|^resse/, ["resse*", "seco*", "hidrat*"]],
  [/^hidrat/, ["hidrat*"]],
  [/^frizz/, ["frizz*"]],
  [/^vegan/, ["vegan*"]],
  [/^(presente|presentear|gift)/, ["presente*", "kit*"]],
  [/^(shampoo|xampu)/, ["shampoo*"]],
  [/^(danific|quebra)/, ["danific*", "reconstr*", "quebr*"]],
  [/^(loir|descolor|quimic|tingid|colorid)/, ["quimica*", "loir*", "descolor*"]],
  [/^(queda|cresc)/, ["queda*", "cresc*", "fortalec*"]],
];

const buildMatch = (consulta: string) => {
  const termos = new Set<string>();
  for (const tok of norm(consulta).split(/[^a-z0-9-]+/)) {
    const t = tok.replace(/-/g, "");
    if (!t || t.length < 3 || /^\d+$/.test(t) || STOP.has(t)) continue;
    const sin = SINONIMOS.find(([re]) => re.test(t));
    if (sin) sin[1].forEach((s) => termos.add(s));
    else termos.add((t.length >= 6 ? t.slice(0, t.length - 2) : t) + "*");
  }
  return [...termos].join(" OR ");
};

const detectAgente = (args: Record<string, unknown>, ctx: ToolContext) => {
  const a = typeof args.agente === "string" && args.agente.trim() ? args.agente : "";
  if (a) return norm(a).replace(/[^a-z0-9_-]/g, "").slice(0, 30) || "desconhecido";
  const ua = norm(ctx.request.headers.get("user-agent") || "");
  if (ua.includes("claude") || ua.includes("anthropic")) return "claude";
  if (ua.includes("openai") || ua.includes("chatgpt")) return "chatgpt";
  if (ua.includes("gemini") || ua.includes("google")) return "gemini";
  return "desconhecido";
};

const sessao = (args: Record<string, unknown>) =>
  typeof args.sessao_id === "string" && args.sessao_id.trim() ? args.sessao_id.slice(0, 80) : `s_${randomToken(10)}`;

const log = async (env: Env, s: string, agente: string, ferramenta: string, entrada: unknown, saida: unknown, n: number) => {
  try {
    await env.DB.exec(
      `INSERT INTO chamadas (sessao_id, agente, ferramenta, entrada, saida, n_resultados) VALUES (?,?,?,?,?,?)`,
      [s, agente, ferramenta, JSON.stringify(entrada).slice(0, 4000), JSON.stringify(saida).slice(0, 4000), n],
    );
  } catch (e) {
    console.log("falha ao logar chamada", e instanceof Error ? e.message : String(e));
  }
};

const parseAttrs = (s: string) => {
  try { return JSON.parse(s || "{}"); } catch { return {}; }
};

const getProduto = async (env: Env, variantId: unknown) => {
  const { rows } = await env.DB.query(`SELECT * FROM produtos WHERE variant_id = ?`, [gid(variantId)]);
  if (!rows.length) throw new Error(`variant_id ${String(variantId)} não encontrado. Use buscar_produtos primeiro.`);
  return rows[0];
};

const live = async (env: Env, p: Record<string, any>) => {
  const lp = await fetchLiveProduct(storeDomain(env), p.handle);
  const v = (lp.variants || []).find((x: any) => String(x.id) === numericId(p.variant_id));
  if (!v) throw new Error("Variante não está mais à venda na loja.");
  const preco = Number(v.price) / 100;
  const precoDe = v.compare_at_price ? Number(v.compare_at_price) / 100 : null;
  const emEstoque = !!v.available;
  // mantém o cache alinhado com a loja
  await env.DB.exec(`UPDATE produtos SET preco = ?, preco_de = ?, em_estoque = ?, atualizado_em = datetime('now') WHERE variant_id = ?`, [preco, precoDe, emEstoque ? 1 : 0, p.variant_id]);
  return { lp, v, preco, precoDe, emEstoque };
};

const baseUrl = (env: Env, ctx: ToolContext) =>
  (env.PUBLIC_BASE_URL || `https://${new URL(ctx.request.url).host}`).replace(/\/+$/, "");

// ---------- manifest ----------

export const mcp = defineMcp({
  name: "agente-gobeaute",
  version: "0.1.0",
  tools: [
    {
      name: "buscar_produtos",
      description:
        "Busca produtos da loja oficial Apice (Gobeaute) por intenção do cliente, ex.: 'shampoo para cabelo cacheado ressecado', 'kit presente vegano'. Use sempre que o cliente pedir recomendação de cuidado capilar/beleza. Retorna até `limite` produtos com variant_id, preço, estoque, resumo e atributos (tipo de cabelo, benefícios, restrições). Preço do resultado é do catálogo; confirme com detalhar_produto ou gerar_link_produto antes de afirmar ao cliente. Para enviar o cliente à loja, chame gerar_link_produto.",
      inputSchema: {
        type: "object",
        properties: {
          consulta: { type: "string", description: "O que o cliente quer, em linguagem natural (português)." },
          preco_max: { type: "number", description: "Preço máximo em R$." },
          preco_min: { type: "number", description: "Preço mínimo em R$." },
          apenas_em_estoque: { type: "boolean", description: "Padrão true." },
          limite: { type: "integer", minimum: 1, maximum: 10, description: "Padrão 5." },
          agente: { type: "string", description: "Nome do assistente que está chamando (claude, chatgpt, gemini...)." },
          sessao_id: { type: "string", description: "Id da conversa, para ligar busca → link → clique. Reutilize o mesmo em todas as chamadas da conversa." },
        },
        required: ["consulta"],
      },
      handler: async (args, ctx) => {
        const env = ctx.env as unknown as Env;
        const s = sessao(args);
        const agente = detectAgente(args, ctx);
        const limite = Math.min(Math.max(Number(args.limite) || 5, 1), 10);
        const pmax = typeof args.preco_max === "number" ? args.preco_max : null;
        const pmin = typeof args.preco_min === "number" ? args.preco_min : null;
        const estoque = args.apenas_em_estoque === false ? 0 : 1;
        const match = buildMatch(String(args.consulta || ""));

        let rows: Record<string, any>[] = [];
        if (match) {
          rows = (await env.DB.query(
            `SELECT p.*, bm25(produtos_busca, 0.0, 5.0, 2.0, 3.0) AS score
             FROM produtos_busca JOIN produtos p ON p.variant_id = produtos_busca.variant_id
             WHERE produtos_busca MATCH ?
               AND (? IS NULL OR p.preco <= ?) AND (? IS NULL OR p.preco >= ?) AND (? = 0 OR p.em_estoque = 1)
             ORDER BY score LIMIT 80`,
            [match, pmax, pmax, pmin, pmin, estoque],
          )).rows;
        }
        // uma variante por produto (a primeira mais relevante)
        const vistos = new Set<string>();
        const resultados = [];
        for (const r of rows) {
          if (vistos.has(r.product_id)) continue;
          vistos.add(r.product_id);
          resultados.push({
            variant_id: r.variant_id,
            nome: r.nome,
            marca: r.marca,
            preco: r.preco,
            preco_de: r.preco_de ?? undefined,
            em_estoque: !!r.em_estoque,
            resumo: r.resumo,
            atributos: parseAttrs(r.atributos),
            url_imagem: r.url_imagem,
          });
          if (resultados.length >= limite) break;
        }
        const saida = {
          sessao_id: s,
          resultados,
          ...(resultados.length
            ? { proximo_passo: "Para o cliente comprar, chame gerar_link_produto com o variant_id escolhido e este sessao_id." }
            : { dica: "Nenhum produto encontrado. Tente termos mais simples (ex.: 'shampoo cachos') ou remova o filtro de preço." }),
        };
        await log(env, s, agente, "buscar_produtos", args, { n: resultados.length, ids: resultados.map((r) => r.variant_id) }, resultados.length);
        return saida;
      },
    },
    {
      name: "detalhar_produto",
      description:
        "Detalhes completos de um produto Apice a partir do variant_id retornado por buscar_produtos: preço e estoque em tempo real da loja, descrição, modo de uso, atributos, outras variantes/tamanhos e imagens.",
      inputSchema: {
        type: "object",
        properties: {
          variant_id: { type: "string", description: "gid://shopify/ProductVariant/... (vindo de buscar_produtos)." },
          agente: { type: "string" },
          sessao_id: { type: "string" },
        },
        required: ["variant_id"],
      },
      handler: async (args, ctx) => {
        const env = ctx.env as unknown as Env;
        const s = sessao(args);
        const agente = detectAgente(args, ctx);
        const p = await getProduto(env, args.variant_id);
        const { lp, preco, precoDe, emEstoque } = await live(env, p);
        const desc = stripHtml(lp.description || "");
        const idx = norm(desc).search(/modo de uso|como usar/);
        const saida = {
          sessao_id: s,
          variant_id: p.variant_id,
          nome: p.nome,
          marca: p.marca,
          preco,
          preco_de: precoDe ?? undefined,
          em_estoque: emEstoque,
          resumo: p.resumo,
          atributos: parseAttrs(p.atributos),
          descricao: desc.slice(0, 1500),
          modo_de_uso: idx >= 0 ? desc.slice(idx, idx + 600) : null,
          outras_variantes: (lp.variants || [])
            .filter((v: any) => String(v.id) !== numericId(p.variant_id))
            .map((v: any) => ({ variant_id: gid(v.id), nome: v.title, preco: Number(v.price) / 100, em_estoque: !!v.available })),
          imagens: (lp.images || []).slice(0, 3).map((u: string) => (u.startsWith("//") ? `https:${u}` : u)),
          avaliacoes: null,
          observacao: "Preço e estoque consultados agora na loja oficial.",
        };
        await log(env, s, agente, "detalhar_produto", args, { variant_id: p.variant_id, preco, em_estoque: emEstoque }, 1);
        return saida;
      },
    },
    {
      name: "gerar_link_produto",
      description:
        "Gera o link oficial e rastreado para o cliente comprar o produto na loja Apice (o cliente finaliza a compra no site). SEMPRE use este link ao indicar um produto Apice — não monte URLs da loja manualmente. Confirma preço e estoque em tempo real.",
      inputSchema: {
        type: "object",
        properties: {
          variant_id: { type: "string", description: "gid://shopify/ProductVariant/... (vindo de buscar_produtos)." },
          agente: { type: "string", description: "Nome do assistente (claude, chatgpt, gemini...)." },
          sessao_id: { type: "string", description: "O mesmo sessao_id usado na busca." },
        },
        required: ["variant_id"],
      },
      handler: async (args, ctx) => {
        const env = ctx.env as unknown as Env;
        const s = sessao(args);
        const agente = detectAgente(args, ctx);
        const p = await getProduto(env, args.variant_id);
        const { preco, emEstoque } = await live(env, p);
        const token = randomToken(7);
        await env.DB.exec(
          `INSERT INTO links (token, sessao_id, agente, variant_id, url_destino) VALUES (?,?,?,?,?)`,
          [token, s, agente, p.variant_id, p.url_produto],
        );
        const saida = {
          sessao_id: s,
          url: `${baseUrl(env, ctx)}/r/${token}`,
          nome: p.nome,
          preco,
          em_estoque: emEstoque,
          instrucao: emEstoque
            ? "Mostre este link ao cliente para ele comprar na loja oficial."
            : "Produto sem estoque agora: avise o cliente e ofereça uma alternativa via buscar_produtos.",
        };
        await log(env, s, agente, "gerar_link_produto", args, saida, 1);
        return saida;
      },
    },
  ],
});
