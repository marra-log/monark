// Recebe as notificações do PagBank (status do checkout e do pagamento).
// Confere a assinatura x-authenticity-token = SHA-256 de "{PAGBANK_TOKEN}-{corpo recebido}"
// e registra o status no log da Vercel. Os pedidos e pagamentos ficam no painel do PagBank.

const crypto = require("crypto");

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 1024 * 1024) { reject(new Error("too_large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false });
  }
  const token = process.env.PAGBANK_TOKEN;
  if (!token) return res.status(503).json({ ok: false });

  let raw;
  try { raw = await readRaw(req); } catch (e) { return res.status(413).json({ ok: false }); }

  const got = String(req.headers["x-authenticity-token"] || "").trim().toLowerCase();
  const want = crypto.createHash("sha256").update(token + "-" + raw, "utf8").digest("hex");
  if (got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    console.warn("PagBank: notificação recusada (assinatura não confere)");
    return res.status(401).json({ ok: false });
  }

  let ev = {};
  try { ev = JSON.parse(raw); } catch (e) {}
  const cobrancas = Array.isArray(ev.charges)
    ? ev.charges.map((c) => ({
        status: c && c.status,
        metodo: c && c.payment_method && c.payment_method.type,
        valor: c && c.amount && c.amount.value,
      }))
    : [];
  console.log("PagBank: notificação", JSON.stringify({ pedido: ev.reference_id, id: ev.id, status: ev.status, cobrancas }));
  return res.status(200).json({ ok: true });
};
