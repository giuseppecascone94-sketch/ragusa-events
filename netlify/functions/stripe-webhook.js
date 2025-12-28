// netlify/functions/stripe-webhook.js
const Stripe = require("stripe");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  apiVersion: "2024-06-20",
});

// aggiorna/crea subscription su Supabase
async function upsertSubscription({
  business_id,
  status,
  current_period_end,
  stripe_customer_id,
  stripe_subscription_id
}) {
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/subscriptions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
      Prefer: "resolution=merge-duplicates"
    },
    body: JSON.stringify([{
      business_id,
      status,
      plan: "pro",
      current_period_end: current_period_end
        ? new Date(current_period_end * 1000).toISOString()
        : null,
      stripe_customer_id,
      stripe_subscription_id,
      updated_at: new Date().toISOString()
    }])
  });

  if (!res.ok) {
    const t = await res.text();
    throw new Error("Supabase error: " + t);
  }
}

exports.handler = async (event) => {
  const sig = event.headers["stripe-signature"];
  let stripeEvent;

  try {
    stripeEvent = stripe.webhooks.constructEvent(
      event.body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    return { statusCode: 400, body: `Webhook Error: ${err.message}` };
  }

  try {
    // 1) Pagamento completato (prima attivazione)
    if (stripeEvent.type === "checkout.session.completed") {
      const session = stripeEvent.data.object;
      const business_id = session?.metadata?.business_id;
      if (!business_id) throw new Error("Missing business_id metadata");

      const sub = await stripe.subscriptions.retrieve(session.subscription);

      await upsertSubscription({
        business_id,
        status: sub.status === "active" ? "active" : sub.status,
        current_period_end: sub.current_period_end,
        stripe_customer_id: sub.customer,
        stripe_subscription_id: sub.id
      });
    }

    // 2) Rinnovi / sospensioni / cancellazioni
    if (
      stripeEvent.type === "customer.subscription.updated" ||
      stripeEvent.type === "customer.subscription.deleted"
    ) {
      const sub = stripeEvent.data.object;
      const business_id = sub?.metadata?.business_id;
      if (!business_id) return { statusCode: 200, body: "No business_id, ignored" };

      await upsertSubscription({
        business_id,
        status: sub.status === "active" ? "active" : sub.status,
        current_period_end: sub.current_period_end,
        stripe_customer_id: sub.customer,
        stripe_subscription_id: sub.id
      });
    }

    return { statusCode: 200, body: "ok" };
  } catch (e) {
    return { statusCode: 500, body: e.message };
  }
};
