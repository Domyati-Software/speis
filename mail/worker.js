// Cloudflare Email Worker: posts every mail to Speis as it came. Speis parses it.
const MAX_BYTES = 5 * 1024 * 1024;

export default {
  async email(message, env) {
    // The catch-all covers the whole zone; other domains keep their bounce.
    if (!message.to.toLowerCase().endsWith(`@${env.EMAIL_INGEST_MAIL_DOMAIN}`)) {
      message.setReject("Address does not exist");
      return;
    }
    if (message.rawSize > MAX_BYTES) {
      message.setReject("Message too large");
      return;
    }
    const response = await fetch(`${env.SPEIS_URL}/api/inbound/receipts`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.EMAIL_INGEST_SECRET}`,
        "content-type": "message/rfc822",
        "x-speis-to": message.to,
        "x-speis-from": message.from,
      },
      body: await new Response(message.raw).arrayBuffer(),
    });
    if (!response.ok) {
      throw new Error(`Speis answered ${response.status}`);
    }
  },
};
