import { Env, norm, stripHtml, gid, numericId, storeDomain } from "./util";

const UA = { "User-Agent": "Gogroup-AgenteMCP/1.0", Accept: "application/json" };

// ---------- Shopify (catálogo público da loja: /products.json e /products/<handle>.js) ----------

export const fetchProductsPage = async (domain: string, page: number, collection?: string) => {
  const base = collection ? `https://${domain}/collections/${collection}/products.json` : `https://${domain}/products.json`;
  const r = await fetch(`${base}?limit=250&page=${page}`, { headers: UA });
  if (!r.ok) throw new Error(`Shopify ${r.status} em ${base}`);
  const data: any = await r.json();
  return (data.products || []) as any[];
};

/** Preço e estoque em tempo real (nunca confiar no cache). */
export const fetchLiveProduct = async (domain: string, handle: string) => {
  const r = await fetch(`https://${domain}/products/${handle}.js`, { headers: UA });
  if (!r.ok) throw new Error(`Produto ${handle} indisponível na loja (HTTP ${r.status})`);
  return (await r.json()) as any;
};

export const importCatalog = async (env: Env, maxProdutos: number) => {
  const domain = storeDomain(env);
  if (!domain) throw new Error("SHOPIFY_STORE_DOMAIN não configurado");
  const marca = env.MARCA || "Apice";
  const collection = env.SHOPIFY_COLLECTION || undefined;
  const produtos: any[] = [];
  for (let page = 1; page <= 10 && produtos.length < maxProdutos; page++) {
    const batch = await fetchProductsPage(domain, page, collection);
    if (!batch.length) break;
    produtos.push(...batch);
  }
  const selecionados = produtos.slice(0, maxProdutos);
  let variantes = 0;
  for (const p of selecionados) {
    const descricao = stripHtml(p.body_html || "").slice(0, 4000);
    const tags = Array.isArray(p.tags) ? p.tags.join(", ") : String(p.tags || "");
    const imgPadrao = p.images?.[0]?.src || "";
    for (const v of p.variants || []) {
      const nome = v.title && v.title !== "Default Title" ? `${p.title} – ${v.title}` : p.title;
      const img = v.featured_image?.src || imgPadrao;
      const preco = Number(v.price);
      const precoDe = v.compare_at_price ? Number(v.compare_at_price) : null;
      await env.DB.exec(
        `INSERT INTO produtos (variant_id, product_id, handle, marca, nome, preco, preco_de, em_estoque, url_produto, url_imagem, tipo_produto, tags, descricao)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(variant_id) DO UPDATE SET product_id=excluded.product_id, handle=excluded.handle, marca=excluded.marca,
           nome=excluded.nome, preco=excluded.preco, preco_de=excluded.preco_de, em_estoque=excluded.em_estoque,
           url_produto=excluded.url_produto, url_imagem=excluded.url_imagem, tipo_produto=excluded.tipo_produto,
           tags=excluded.tags, descricao=excluded.descricao, atualizado_em=datetime('now')`,
        [
          gid(v.id), String(p.id), p.handle, marca, nome, preco, precoDe, v.available === false ? 0 : 1,
          `https://${domain}/products/${p.handle}?variant=${v.id}`, img, p.product_type || "", tags, descricao,
        ],
      );
      variantes++;
    }
  }
  return { produtos: selecionados.length, variantes, total_na_loja_lido: produtos.length };
};

// ---------- Enriquecimento (AI Proxy, com fallback heurístico) ----------

type Atributos = {
  categoria: string[];
  tipo_cabelo: string[];
  tipo_pele: string[];
  beneficios: string[];
  ingredientes_chave: string[];
  restricoes: string[];
  ocasioes: string[];
  tamanho: string | null;
};

const DIC: Record<keyof Omit<Atributos, "tamanho">, Record<string, string[]>> = {
  categoria: {
    shampoo: ["shampoo", "xampu"], condicionador: ["condicionador"], mascara: ["mascara", "máscara"],
    "leave-in": ["leave-in", "leave in", "creme de pentear"], ativador: ["ativador"], gelatina: ["gelatina", "gel "],
    mousse: ["mousse"], oleo: ["oleo", "óleo", "oil"], serum: ["serum", "sérum"], spray: ["spray", "bruma"],
    "pre-poo": ["pre-poo", "pré-poo"], tonico: ["tonico", "tônico"], kit: ["kit", "combo"], finalizador: ["finalizador"],
    "protetor termico": ["protetor termico", "termoprotetor"], ampola: ["ampola"], sabonete: ["sabonete"], hidratante: ["hidratante", "body"],
  },
  tipo_cabelo: {
    cacheado: ["cacheado", "cachos", "cacho", "curly"], crespo: ["crespo", "coily", "4abc"], ondulado: ["ondulado", "ondas", "wavy"],
    liso: ["liso"], ressecado: ["ressecad", "seco", "secos"], danificado: ["danificad", "quebradiç", "elastic"],
    "com quimica": ["quimica", "progressiva", "descolor", "loiro", "loira", "coloridos", "tingid"], oleoso: ["oleos", "raiz oleosa"],
    "em transicao": ["transicao capilar"], "com queda": ["queda", "crescimento"], todos: ["todos os tipos"],
  },
  tipo_pele: {
    oleosa: ["pele oleosa"], seca: ["pele seca"], mista: ["pele mista"], sensivel: ["sensivel", "sensível"], todas: ["todos os tipos de pele"],
  },
  beneficios: {
    hidratacao: ["hidrat"], nutricao: ["nutri"], reconstrucao: ["reconstr", "reparac", "repara"], definicao: ["defini"],
    "anti-frizz": ["frizz"], brilho: ["brilho"], maciez: ["macie", "sedos"], crescimento: ["crescimento", "fortalec"],
    "anti-queda": ["queda"], "limpeza suave": ["limpeza suave", "low poo", "sem sulfato"], "limpeza profunda": ["antirresiduo", "anti-residuo", "limpeza profunda", "detox"],
    volume: ["volume"], "controle de volume": ["controle de volume", "reduz volume"], "protecao termica": ["termic"], fixacao: ["fixa"],
    "fitagem": ["fitagem"], perfume: ["perfum", "fragranc"],
  },
  ingredientes_chave: {
    "oleo de coco": ["coco"], "manteiga de karite": ["karite"], "babosa/aloe vera": ["babosa", "aloe"], argan: ["argan"],
    queratina: ["queratina", "keratin"], colageno: ["colageno"], "acido hialuronico": ["hialuron"], pantenol: ["pantenol"],
    "proteina vegetal": ["proteina"], biotina: ["biotina"], "acido glicolico": ["glicolic"], ricino: ["ricino"], cacau: ["cacau"],
    "oleo de abacate": ["abacate"], "mel": [" mel "], "aminoacidos": ["aminoacido"], "vitamina e": ["vitamina e"], "ceramidas": ["ceramida"],
    "pre/probioticos": ["probiotic", "prebiotic"], "acido citrico": ["citric"], "jaborandi": ["jaborandi"], "alecrim": ["alecrim"],
  },
  restricoes: {
    vegano: ["vegan"], "cruelty free": ["cruelty", "nao testado em animais", "não testado em animais"], "sem sulfato": ["sem sulfato", "sulfate free", "low poo"],
    "sem parabenos": ["parabeno"], "sem silicone": ["sem silicone", "silicone free"], "sem petrolatos": ["petrolato"],
    "liberado no poo": ["no poo", "liberado"], "sem fragrancia": ["sem fragrancia", "sem perfume"],
  },
  ocasioes: {
    presente: ["presente", "kit", "gift"], "rotina diaria": ["uso diario", "diariamente"], "cronograma capilar": ["cronograma"],
    viagem: ["viagem", "travel", "mini"],
  },
};

const heuristica = (texto: string): Atributos => {
  const t = ` ${norm(texto)} `;
  const out: any = {};
  for (const [campo, mapa] of Object.entries(DIC)) {
    out[campo] = Object.entries(mapa)
      .filter(([, gatilhos]) => gatilhos.some((g) => t.includes(norm(g))))
      .map(([valor]) => valor);
  }
  const tam = t.match(/(\d{2,4})\s?(ml|g|gr)\b/);
  out.tamanho = tam ? `${tam[1]}${tam[2] === "gr" ? "g" : tam[2]}` : null;
  return out as Atributos;
};

const asList = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).toLowerCase().trim()).filter(Boolean).slice(0, 12) : []);

const viaAiProxy = async (env: Env, p: { nome: string; tipo: string; tags: string; descricao: string; variantes: string }) => {
  if (!env.AI_PROXY_KEY) return null;
  const url = `${(env.AI_PROXY_URL || "https://ai-proxy.gogroupbr.com").replace(/\/+$/, "")}/v1/chat/completions`;
  const prompt = `Você padroniza o catálogo de uma marca brasileira de beleza para agentes de IA.
Leia o produto e responda SOMENTE um objeto JSON (sem markdown) com as chaves:
categoria (lista), tipo_cabelo (lista), tipo_pele (lista), beneficios (lista), ingredientes_chave (lista),
restricoes (lista: ex. vegano, sem sulfato, sem parabenos, liberado no poo), ocasioes (lista: ex. presente, cronograma capilar),
tamanho (string ou null), resumo_para_agente (string em português, até 300 caracteres, factual, para quem vai recomendar).
Use termos curtos em minúsculas. Não invente: se não estiver no texto, deixe a lista vazia.

PRODUTO: ${p.nome}
TIPO: ${p.tipo}
TAGS: ${p.tags}
VARIANTES: ${p.variantes}
DESCRIÇÃO: ${p.descricao.slice(0, 2500)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const r = await fetch(url, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.AI_PROXY_KEY}` },
      body: JSON.stringify({
        model: env.AI_MODEL || "gpt-4o-mini",
        temperature: 0,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!r.ok) {
      console.log("AI Proxy HTTP", r.status, (await r.text()).slice(0, 300));
      return null;
    }
    const data: any = await r.json();
    const content: string = data?.choices?.[0]?.message?.content ?? data?.content?.[0]?.text ?? "";
    const ini = content.indexOf("{");
    const fim = content.lastIndexOf("}");
    if (ini < 0 || fim <= ini) return null;
    const obj = JSON.parse(content.slice(ini, fim + 1)); // o proxy pode responder prosa: validamos aqui
    const atributos: Atributos = {
      categoria: asList(obj.categoria), tipo_cabelo: asList(obj.tipo_cabelo), tipo_pele: asList(obj.tipo_pele),
      beneficios: asList(obj.beneficios), ingredientes_chave: asList(obj.ingredientes_chave),
      restricoes: asList(obj.restricoes), ocasioes: asList(obj.ocasioes),
      tamanho: typeof obj.tamanho === "string" ? obj.tamanho : null,
    };
    const resumo = typeof obj.resumo_para_agente === "string" ? obj.resumo_para_agente.slice(0, 300) : "";
    return { atributos, resumo };
  } catch (e) {
    console.log("AI Proxy falhou:", e instanceof Error ? e.message : String(e));
    return null;
  } finally {
    clearTimeout(timer);
  }
};

const flatten = (a: Atributos) =>
  Object.values(a).flat().filter(Boolean).join(" ");

export const reindex = async (env: Env, productId: string) => {
  const { rows } = await env.DB.query(`SELECT variant_id, nome, resumo, atributos FROM produtos WHERE product_id = ?`, [productId]);
  for (const r of rows) {
    await env.DB.exec(`DELETE FROM produtos_busca WHERE variant_id = ?`, [r.variant_id]);
    let attrs = "";
    try { attrs = flatten(JSON.parse(r.atributos || "{}")); } catch { attrs = ""; }
    await env.DB.exec(`INSERT INTO produtos_busca (variant_id, nome, resumo, atributos) VALUES (?,?,?,?)`, [r.variant_id, r.nome, r.resumo || "", attrs]);
  }
};

export const enrichPending = async (env: Env, maxProdutos: number) => {
  const { rows } = await env.DB.query(
    `SELECT product_id, MIN(nome) AS nome, MAX(tipo_produto) AS tipo, MAX(tags) AS tags, MAX(descricao) AS descricao,
            GROUP_CONCAT(nome, ' | ') AS variantes
     FROM produtos WHERE enriquecido = 0 GROUP BY product_id LIMIT ?`,
    [maxProdutos],
  );
  const resultados = await Promise.all(
    rows.map(async (p) => {
      const ai = await viaAiProxy(env, { nome: p.nome, tipo: p.tipo || "", tags: p.tags || "", descricao: p.descricao || "", variantes: p.variantes || "" });
      const atributos = ai?.atributos ?? heuristica(`${p.nome} ${p.tipo} ${p.tags} ${p.descricao}`);
      const resumo = ai?.resumo || (p.descricao || p.nome).replace(/\s+/g, " ").slice(0, 300);
      return { product_id: p.product_id, atributos, resumo, fonte: ai ? "ai_proxy" : "heuristica" };
    }),
  );
  for (const r of resultados) {
    await env.DB.exec(
      `UPDATE produtos SET atributos = ?, resumo = ?, fonte_atributos = ?, enriquecido = 1 WHERE product_id = ?`,
      [JSON.stringify(r.atributos), r.resumo, r.fonte, r.product_id],
    );
    await reindex(env, r.product_id);
  }
  const pend = await env.DB.query(`SELECT COUNT(DISTINCT product_id) AS n FROM produtos WHERE enriquecido = 0`, []);
  return {
    enriquecidos: resultados.length,
    via_ai_proxy: resultados.filter((r) => r.fonte === "ai_proxy").length,
    via_heuristica: resultados.filter((r) => r.fonte === "heuristica").length,
    pendentes: Number(pend.rows[0]?.n ?? 0),
  };
};

export { numericId };
