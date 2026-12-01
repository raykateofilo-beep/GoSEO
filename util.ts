export type Env = {
  DB: {
    query: (sql: string, params: unknown[]) => Promise<{ columns: string[]; rows: Record<string, any>[]; rowsRead: number }>;
    exec: (sql: string, params: unknown[]) => Promise<{ rowsWritten: number }>;
  };
  SHOPIFY_STORE_DOMAIN?: string;
  SHOPIFY_COLLECTION?: string;
  MARCA?: string;
  ADMIN_KEY?: string;
  AI_PROXY_KEY?: string;
  AI_PROXY_URL?: string;
  AI_MODEL?: string;
  PUBLIC_BASE_URL?: string;
};

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS produtos (
    variant_id TEXT PRIMARY KEY, product_id TEXT, handle TEXT, marca TEXT, nome TEXT,
    preco REAL, preco_de REAL, em_estoque INTEGER, url_produto TEXT, url_imagem TEXT,
    tipo_produto TEXT, tags TEXT, descricao TEXT,
    atributos TEXT, resumo TEXT, fonte_atributos TEXT, enriquecido INTEGER DEFAULT 0,
    atualizado_em TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS produtos_busca USING fts5(
    variant_id UNINDEXED, nome, resumo, atributos, tokenize='unicode61 remove_diacritics 2'
  )`,
  `CREATE TABLE IF NOT EXISTS chamadas (
    id INTEGER PRIMARY KEY AUTOINCREMENT, criado_em TEXT DEFAULT (datetime('now')),
    sessao_id TEXT, agente TEXT, ferramenta TEXT, entrada TEXT, saida TEXT, n_resultados INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS links (
    token TEXT PRIMARY KEY, sessao_id TEXT, agente TEXT, variant_id TEXT, url_destino TEXT,
    criado_em TEXT DEFAULT (datetime('now')), cliques INTEGER DEFAULT 0, primeiro_clique_em TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS cliques (
    id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT, criado_em TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS vendas (
    data TEXT, utm_source TEXT, utm_content TEXT, sessoes INTEGER, pedidos INTEGER, receita REAL,
    PRIMARY KEY (data, utm_source, utm_content)
  )`,
];

export const ensureSchema = async (env: Env) => {
  for (const sql of SCHEMA) await env.DB.exec(sql, []);
};

export const norm = (s: string) =>
  (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export const stripHtml = (html: string) =>
  (html || "")
    .replace(/<(br|\/p|\/li|\/h\d)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();

export const randomToken = (n = 7) => {
  const abc = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(bytes, (b) => abc[b % abc.length]).join("");
};

export const numericId = (id: unknown) => String(id ?? "").replace(/^gid:\/\/shopify\/ProductVariant\//, "").trim();
export const gid = (id: unknown) => `gid://shopify/ProductVariant/${numericId(id)}`;

export const storeDomain = (env: Env) =>
  (env.SHOPIFY_STORE_DOMAIN || "").replace(/^https?:\/\//, "").replace(/\/+$/, "");

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
