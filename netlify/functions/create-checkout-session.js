// netlify/functions/create-checkout-session.js
const Stripe = require("stripe");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  apiVersion: "2024-06-20",
});

// Verifica utente Supabase dal token (Bearer) e ritorna user
async function getSupabaseUser(accessToken) {
  const res = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: process.env.SUPABASE_ANON_KEY, // ok anche anon, serve per chiamare /auth/v1/user
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok) return null;
  return await res.json();
}

// Controlla che l’utente sia membro/owner della business (server-side, sicuro)
async function userCanManageBusiness(userId, businessId) {
  const url = `${process.env.SUPABASE_URL}/rest/v1/business_members?select=role&user_id=eq.${userId}&business_id=eq.${businessId}&limit=1`;
  const res = await fetch(url, {
    headers: {
      apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
  });

  if (!res.ok) return false;
  const rows = await res.json();
  if (!rows?.length) return false;

  // se vuoi, restringi solo a owner/admin
  const role = (rows[0].role || "").toLowerCase();
  return role === "owner" || role === "admin" || role === "manager" || role === "";
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") {
      return { statusCode: 405, body: "Method Not Allowed" };
    }

    // 1) Prendi token Supabase dal frontend
    const authHeader = event.headers.authorization || event.headers.Authorization || "";
    const accessToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!accessToken) {
      return { statusCode: 401, body: JSON.stringify({ error: "Missing Authorization Bearer token" }) };
    }

    // 2) Verifica utente Supabase
    const user = await getSupabaseUser(accessToken);
    if (!user?.id || !user?.email) {
      return { statusCode: 401, body: JSON.stringify({ error: "Invalid session" }) };
    }

    // 3) Input
    const body = JSON.parse(event.body || "{}");
    const business_id = body.business_id;
    const success_url = body.success_url;
    const cancel_url = body.cancel_url;

    if (!business_id || !success_url || !cancel_url) {
      return { statusCode: 400, body: JSON.stringify({ error: "Missing business_id/success_url/cancel_url" }) };
    }

    // 4) Sicurezza: controlla che questo utente gestisca quella business
    const ok = await userCanManageBusiness(user.id, business_id);
    if (!ok) {
      return { statusCode: 403, body: JSON.stringify({ error: "Not allowed for this business" }) };
    }

    // 5) Crea checkout Stripe
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer_email: user.email,
      line_items: [{ price: process.env.STRIPE_PRICE_ID, quantity: 1 }],
      success_url: `${success_url}?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url,
      metadata: { business_id, user_id: user.id },
      subscription_data: { metadata: { business_id, user_id: user.id } },
    });

    return { statusCode: 200, body: JSON.stringify({ url: session.url }) };
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
