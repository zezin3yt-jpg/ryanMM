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

async function validWebhookSignature(request, url, secret) {
  const signature = request.headers.get("x-signature") || "";
  const requestId = request.headers.get("x-request-id") || "";
  const parts = Object.fromEntries(signature.split(",").map(part => {
    const [key, ...value] = part.trim().split("=");
    return [key, value.join("=")];
  }));
  const ts = parts.ts;
  const received = parts.v1;
  const dataId = (url.searchParams.get("data.id") || url.searchParams.get("id") || "").toLowerCase();
  if (!ts || !received || !requestId || !dataId) return false;
  const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(manifest));
  const expected = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  if (expected.length !== received.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ received.charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }
    if (url.pathname === "/api/health" && request.method === "GET") {
      return new Response(JSON.stringify({
        ok: true,
        paymentConfigured: Boolean(env.MP_ACCESS_TOKEN),
        testPaymentConfigured: Boolean(env.MP_ACCESS_TOKEN_TEST),
        databaseConfigured: Boolean(env.DB),
        webhookConfigured: Boolean(env.MP_WEBHOOK_SECRET)
      }), {
        headers: { ...corsHeaders(request, env), "content-type": "application/json" }
      });
    }

    if (url.pathname === "/api/webhook" && request.method === "POST") {
      if (!env.MP_ACCESS_TOKEN || !env.DB || !env.MP_WEBHOOK_SECRET) {
        return json({ error: "Webhook ainda não configurado." }, 503);
      }
      const paymentId = url.searchParams.get("data.id") || url.searchParams.get("id");
      if (!paymentId) return json({ error: "Identificador do pagamento ausente." }, 400);
      if (!(await validWebhookSignature(request, url, env.MP_WEBHOOK_SECRET))) {
        return json({ error: "Assinatura inválida." }, 401);
      }
      try {
        let mpResponse = await fetch("https://api.mercadopago.com/v1/payments/" + encodeURIComponent(paymentId), {
          headers: { "Authorization": "Bearer " + env.MP_ACCESS_TOKEN }
        });
        // Pagamentos de teste pertencem ao ambiente TEST; tente a credencial de teste se a produção não localizar.
        if (!mpResponse.ok && env.MP_ACCESS_TOKEN_TEST) {
          mpResponse = await fetch("https://api.mercadopago.com/v1/payments/" + encodeURIComponent(paymentId), {
            headers: { "Authorization": "Bearer " + env.MP_ACCESS_TOKEN_TEST }
          });
        }
        if (!mpResponse.ok) return json({ error: "Não foi possível consultar o pagamento." }, 502);
        const payment = await mpResponse.json();
        await env.DB.prepare(
          "UPDATE pedidos SET status = ?, status_detail = ? WHERE pagamento_id = ?"
        ).bind(payment.status || "unknown", payment.status_detail || null, String(payment.id)).run();
        return json({ received: true });
      } catch {
        return json({ error: "Falha ao atualizar o pedido." }, 500);
      }
    }

    if (url.pathname === "/api/test_payment") {
      const testJson = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...corsHeaders(request, env), "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
      if (request.method !== "POST") return testJson({ error: "Método não permitido" }, 405);
      if (!env.MP_ACCESS_TOKEN_TEST) return testJson({ error: "Credencial de teste não configurada." }, 503);
      let body;
      try { body = await request.json(); } catch { return testJson({ error: "Dados inválidos." }, 400); }
      const { token, payment_method_id, installments, payer, items } = body || {};
      if (!token || !payment_method_id || !payer?.email || !Array.isArray(items) || !items.length) {
        return testJson({ error: "Preencha os dados do cartão de teste, e-mail e produtos." }, 400);
      }
      let subtotal = 0;
      for (const item of items) {
        const price = PRODUCTS[item.id];
        const quantity = Number(item.quantity);
        if (!price || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
          return testJson({ error: "Produto ou quantidade inválida." }, 400);
        }
        subtotal += price * quantity;
      }
      const amount = Number((subtotal + SHIPPING).toFixed(2));
      const idempotencyKey = crypto.randomUUID();
      const paymentPayload = {
        token, transaction_amount: amount, installments: Number(installments) || 1,
        payment_method_id,
        payer: { email: String(payer.email).trim(), identification: payer.identification },
        description: "Teste de pagamento RYAN MM",
        external_reference: "RYAN-MM-TEST-" + idempotencyKey
      };
      try {
        const response = await fetch("https://api.mercadopago.com/v1/payments", {
          method: "POST",
          headers: {
            "Authorization": "Bearer " + env.MP_ACCESS_TOKEN_TEST,
            "Content-Type": "application/json",
            "X-Idempotency-Key": idempotencyKey
          },
          body: JSON.stringify(paymentPayload)
        });
        const result = await response.json();
        if (!response.ok) return testJson({ error: result.message || "Falha no pagamento de teste.", details: result.cause?.[0]?.description }, response.status);
        return testJson({
          id: result.id, status: result.status, status_detail: result.status_detail,
          message: "Pagamento de TESTE enviado. Nenhuma cobrança real foi feita."
        });
      } catch {
        return testJson({ error: "Não foi possível comunicar com o ambiente de teste do Mercado Pago." }, 502);
      }
    }

    if (url.pathname !== "/api/process_payment") {
      if (!url.pathname.startsWith("/api/") && env.ASSETS) return env.ASSETS.fetch(request);
      return json({ error: "Não encontrado" }, 404);
    }
    if (request.method !== "POST") return json({ error: "Método não permitido" }, 405);
    if (!env.MP_ACCESS_TOKEN) return json({ error: "Pagamento ainda não configurado no servidor." }, 503);
    if (!env.DB) return json({ error: "Banco de pedidos não conectado." }, 503);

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
      let orderSaved = false;
      try {
        await env.DB.prepare(
          "INSERT INTO pedidos (pagamento_id, status, status_detail, valor, email, itens) VALUES (?, ?, ?, ?, ?, ?)"
        ).bind(
          String(result.id), result.status || "unknown", result.status_detail || null,
          amount, String(payer.email).trim(), JSON.stringify(items)
        ).run();
        orderSaved = true;
      } catch {
        // Não esconda o resultado do pagamento se a gravação do pedido falhar.
      }
      return json({
        id: result.id,
        status: result.status,
        status_detail: result.status_detail,
        orderSaved,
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
