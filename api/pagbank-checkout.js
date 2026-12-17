// Cria um checkout no PagBank (Pix e cartão) para o carrinho da Monark
// e devolve o link da página de pagamento do PagBank.
//
// Configuração (Vercel > Settings > Environment Variables):
//   PAGBANK_TOKEN         token da conta PagBank (obrigatório; nunca vai no código)
//   PAGBANK_AMBIENTE      "producao" ou "sandbox" (padrão: sandbox)
//   PAGBANK_PARCELAS_MAX  número máximo de parcelas no cartão (opcional)
//
// Os preços vêm sempre de js/products.json, nunca do navegador.

const crypto = require("crypto");
const PRODUCTS = require("../js/products.json");

const BASES = {
  sandbox: "https://sandbox.api.pagseguro.com",
  producao: "https://api.pagseguro.com",
};
const PAY_HOSTS = [/\.pagbank\.com\.br$/i, /\.pagseguro\.com$/i, /\.pagseguro\.com\.br$/i, /\.pagseguro\.uol\.com\.br$/i];

function findLine(slug, colorId) {
  const p = PRODUCTS.find((x) => x.slug === slug);
  if (!p) return null;
  const c = (p.colors || []).find((x) => x.id === colorId);
  if (!c) return null;
  return { name: p.name, colorName: c.name, price: typeof c.price === "number" && c.price > 0 ? c.price : null };
}

function siteBase(req) {
  const fixed = String(process.env.MONARK_SITE_URL || "").replace(/\/+$/, "");
  if (/^https:\/\/[a-z0-9.-]+$/i.test(fixed)) return fixed;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  if (!/^[a-z0-9.-]+(:\d+)?$/i.test(host)) return null;
  return "https://" + host;
}

function cut(s, n) {
  return String(s).replace(/[\u0000-\u001f]/g, " ").slice(0, n);
}

// Na produção da Vercel o PagBank só fica ativo com PAGBANK_AMBIENTE=producao,
// para nunca cobrar de cliente real usando o ambiente de testes.
function config() {
  const token = process.env.PAGBANK_TOKEN || "";
  const ambiente = String(process.env.PAGBANK_AMBIENTE || "sandbox").toLowerCase() === "producao" ? "producao" : "sandbox";
  const ativo = Boolean(token) && !(process.env.VERCEL_ENV === "production" && ambiente !== "producao");
  return { token, ambiente, ativo };
}

module.exports = async function handler(req, res) {
  const { token, ambiente, ativo } = config();
  if (req.method === "GET") {
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ativo });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ erro: "Método não permitido." });
  }

  if (!ativo) {
    return res.status(503).json({
      codigo: "sem_token",
      erro: "O pagamento online ainda não está ativo. Escolha combinar o pagamento pelo WhatsApp.",
    });
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = null; }
  }
  const itens = body && Array.isArray(body.itens) ? body.itens : null;
  if (!itens || !itens.length || itens.length > 30) {
    return res.status(400).json({ codigo: "carrinho_invalido", erro: "Seu carrinho está vazio ou inválido." });
  }

  const lines = [];
  for (const it of itens) {
    const slug = String((it && it.slug) || "");
    const color = String((it && it.color) || "");
    const size = String((it && it.size) || "");
    const qty = Number(it && it.qty);
    if (!/^[a-z0-9-]{1,80}$/.test(slug) || !/^[a-z0-9-]{1,80}$/.test(color) || !/^[0-9A-Za-z./-]{1,8}$/.test(size) ||
        !Number.isInteger(qty) || qty < 1 || qty > 10) {
      return res.status(400).json({ codigo: "item_invalido", erro: "Um item do carrinho é inválido. Atualize a página e tente de novo." });
    }
    const found = findLine(slug, color);
    if (!found) {
      return res.status(400).json({ codigo: "item_inexistente", erro: "Um item do carrinho não está mais no catálogo. Remova-o e tente de novo." });
    }
    if (!found.price) {
      return res.status(400).json({
        codigo: "item_sem_preco",
        erro: "Há itens com valor a consultar. Esses pedidos são fechados pelo WhatsApp.",
      });
    }
    lines.push({ slug, color, size, qty, ...found });
  }

  const base = siteBase(req);
  if (!base) return res.status(400).json({ codigo: "host_invalido", erro: "Endereço do site inválido." });

  const pedido = "MNK-" + Date.now().toString(36).toUpperCase() + "-" + crypto.randomBytes(3).toString("hex").toUpperCase();
  const totalCentavos = lines.reduce((s, l) => s + Math.round(l.price * 100) * l.qty, 0);
  const notifyUrl = base + "/api/pagbank-notificacao";

  const payload = {
    reference_id: pedido,
    items: lines.map((l) => ({
      reference_id: cut(l.slug + "|" + l.color + "|" + l.size, 100),
      name: cut(l.name + " - " + l.colorName + " - Tam. " + l.size, 100),
      quantity: l.qty,
      unit_amount: Math.round(l.price * 100),
    })),
    payment_methods: [{ type: "PIX" }, { type: "CREDIT_CARD" }],
    soft_descriptor: "MONARK",
    redirect_url: base + "/checkout/obrigado?pedido=" + encodeURIComponent(pedido),
    return_url: base + "/carrinho",
  };
  if (notifyUrl.length <= 100) {
    payload.notification_urls = [notifyUrl];
    payload.payment_notification_urls = [notifyUrl];
  }
  const parcelas = parseInt(process.env.PAGBANK_PARCELAS_MAX || "", 10);
  if (parcelas >= 1 && parcelas <= 18) {
    payload.payment_methods_configs = [
      { type: "CREDIT_CARD", config_options: [{ option: "INSTALLMENTS_LIMIT", value: String(parcelas) }] },
    ];
  }

  let r, data;
  try {
    r = await fetch(BASES[ambiente] + "/checkouts", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });
    data = await r.json().catch(() => ({}));
  } catch (e) {
    console.error("PagBank: falha de conexão", ambiente, e && e.name);
    return res.status(502).json({ codigo: "pagbank_indisponivel", erro: "Não conseguimos abrir o pagamento agora. Tente de novo ou finalize pelo WhatsApp." });
  }

  if (!r.ok) {
    console.error("PagBank recusou o checkout", ambiente, r.status, JSON.stringify((data && data.error_messages) || data).slice(0, 1500));
    return res.status(502).json({
      codigo: "pagbank_" + r.status,
      erro: "Não conseguimos abrir o pagamento agora. Tente de novo ou finalize pelo WhatsApp.",
    });
  }

  const pay = ((data && data.links) || []).find((l) => l && l.rel === "PAY");
  let href = null;
  try {
    const u = new URL(pay && pay.href);
    if (u.protocol === "https:" && PAY_HOSTS.some((re) => re.test("." + u.hostname))) href = u.toString();
  } catch (e) {}
  if (!href) {
    console.error("PagBank: resposta sem link de pagamento válido", ambiente, data && data.id);
    return res.status(502).json({ codigo: "sem_link", erro: "Não conseguimos abrir o pagamento agora. Tente de novo ou finalize pelo WhatsApp." });
  }

  console.log("PagBank: checkout criado", JSON.stringify({ pedido, checkout: data.id, ambiente, total: totalCentavos }));
  return res.status(200).json({ pedido, checkout: data.id || null, url: href, total: totalCentavos / 100, ambiente });
};
