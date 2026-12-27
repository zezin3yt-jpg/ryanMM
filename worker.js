const PRODUCTS = {
  jordan: 62.99,
  adidas_big_logo: 59.99,
  zara_peruana: 79.99,
  nike_club: 54.99,
  puma: 54.99,
  nike_icon: 54.99,
  zara_polo: 94.50,
  nike_polo_red: 79.99,
  jordan_shorts_black: 109.99,
  jordan_shorts_white: 104.99,
  nike_dri_fit_club: 59.99,
  nike_dri_fit: 49.99,
  jordan_shorts_red: 104.99,
  puma_dri_fit: 49.99,
  adidas_dri_fit: 49.99,
  nike_fleece_shorts: 79.99,
  lacoste_slide_black: 85.99,
  lacoste_slide_off: 85.99,
  lacoste_cap: 62.99
};
const SHIPPING = 10;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }
    if (url.pathname === "/api/health" && request.method === "GET") {
      return new Response(JSON.stringify({ ok: true, paymentConfigured: Boolean(env.MP_ACCESS_TOKEN) }), {
        headers: { ...corsHeaders(request, env), "content-type": "application/json" }
      });
    }
    if (url.pathname !== "/api/process_payment") {
      if (!url.pathname.startsWith("/api/") && env.ASSETS) return env.ASSETS.fetch(request);
      return json({ error: "Não encontrado" }, 404);
    }
    if (request.method !== "POST") return json({ error: "Método não permitido" }, 405);
    if (!env.MP_ACCESS_TOKEN) return json({ error: "Pagamento ainda não configurado no servidor." }, 503);

    let body;
    try { body = await request.json(); } catch { return json({ error: "Dados inválidos." }, 400); }
    const { token, payment_method_id, installments, payer, items } = body || {};
    if (!token || !payment_method_id || !payer?.email || !Array.isArray(items) || !items.length) {
      return json({ error: "Preencha os dados do cartão, e-mail e produtos." }, 400);
    }
    let subtotal = 0;
    for (const item of items) {
      const price = PRODUCTS[item.id];
      const quantity = Number(item.quantity);
      if (!price || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
        return json({ error: "Produto ou quantidade inválida." }, 400);
      }
      subtotal += price * quantity;
    }
    const amount = Number((subtotal + SHIPPING).toFixed(2));
    const idempotencyKey = crypto.randomUUID();
    const paymentPayload = {
      token,
      transaction_amount: amount,
      installments: Number(installments) || 1,
      payment_method_id,
      payer: { email: String(payer.email).trim(), identification: payer.identification },
      description: "Pedido RYAN MM",
      external_reference: "RYAN-MM-" + idempotencyKey
    };
    try {
      const response = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + env.MP_ACCESS_TOKEN,
          "Content-Type": "application/json",
          "X-Idempotency-Key": idempotencyKey
        },
        body: JSON.stringify(paymentPayload)
      });
      const result = await response.json();
      if (!response.ok) {
        return json({ error: result.message || "O Mercado Pago não aprovou a solicitação.", details: result.cause?.[0]?.description }, response.status);
      }
      return json({
        id: result.id,
        status: result.status,
        status_detail: result.status_detail,
        message: result.status === "approved" ? "Pagamento aprovado." : "Pagamento enviado para análise."
      });
    } catch {
      return json({ error: "Não foi possível comunicar com o Mercado Pago." }, 502);
    }
  }
};

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = env.ALLOWED_ORIGIN || "";
  const headers = { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Vary": "Origin" };
  if (allowed && origin === allowed) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}
