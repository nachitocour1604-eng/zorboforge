// ATRIO CRM · Edge Function "extraer": lee una conversación pegada y devuelve la ficha
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const FIELDS = {
  type: "object",
  properties: {
    name: { type: "string", description: "Nombre y apellidos del CLIENTE (nunca Carmen ni la agente). Vacío si no aparece." },
    phone: { type: "string", description: "Teléfono del cliente, solo dígitos y +, sin espacios. Vacío si no aparece." },
    email: { type: "string" },
    promo: { type: "string", description: "Una de las promociones de la lista, escrita igual. Vacío si no está clara." },
    status: { type: "string", description: "Uno de los estados de la lista." },
    budget: { type: "number", description: "Presupuesto máximo en euros como número entero. 0 si no aparece. '250k' = 250000." },
    beds: { type: "string", description: "'1','2','3','4' o '5 o más'. Vacío si no aparece." },
    location: { type: "string" },
    deadline: { type: "string", description: "Plazo de compra en pocas palabras, ej. '3-6 meses'." },
    finance: { type: "string", description: "Hipoteca, Fondos propios, Mixta, Necesita estudiar, Sin financiación, o vacío." },
    next_date: { type: "string", description: "Fecha del próximo paso en formato AAAA-MM-DD (cita acordada o seguimiento razonable). Vacío si no procede." },
    next_time: { type: "string", description: "Hora HH:MM si se acordó una cita. Vacío si no." },
    next_action: { type: "string", description: "Siguiente acción concreta para Carmen, máximo 12 palabras." },
    tags: { type: "string", description: "3-5 etiquetas cortas separadas por comas." },
    notes: { type: "string", description: "Resumen útil para Carmen: qué busca, objeciones, datos pendientes. Máximo 5 líneas, en español." },
    reply: { type: "string", description: "Respuesta corta y amable que Carmen podría enviar ahora por WhatsApp, en el idioma del cliente, firmada como Carmen." },
  },
  required: ["name", "phone", "email", "promo", "status", "budget", "beds", "location", "deadline", "finance", "next_date", "next_time", "next_action", "tags", "notes", "reply"],
};

// Gemini usa tipos en mayúsculas (OBJECT, STRING...)
const upperTypes = (o: any): any => Array.isArray(o) ? o.map(upperTypes) : o && typeof o === "object"
  ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === "type" && typeof v === "string" ? v.toUpperCase() : upperTypes(v)]))
  : o;
const GEMINI_SCHEMA = upperTypes(FIELDS);

function buildPrompt(text: string, ctx: { promos: string[]; statuses: string[]; today: string }) {
  return `Eres el asistente del CRM de Carmen, comercial de ATRIO Inmobiliaria (obra nueva en Mallorca).
Hoy es ${ctx.today} (zona Europe/Madrid). Lee la conversación y rellena la ficha del cliente.
Promociones válidas: ${ctx.promos.join(" | ") || "(ninguna)"}.
Estados válidos: ${ctx.statuses.join(" | ")}.
Reglas: no inventes datos; si algo no aparece deja el campo vacío (o 0 en budget). Las fechas relativas ("el jueves", "mañana") conviértelas a AAAA-MM-DD a partir de hoy. Si hay cita acordada, status = "Citado". Si es el primer mensaje del cliente, status = "Nuevo". Si Carmen preguntó y el cliente no ha respondido, "Pendiente de respuesta".
Devuelve SOLO un JSON con estos campos: ${Object.keys(FIELDS.properties).join(", ")}.

CONVERSACIÓN:
"""
${text.slice(0, 20000)}
"""`;
}

async function askGemini(key: string, prompt: string) {
  const models = ["gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest"];
  let last = "";
  for (const m of models) {
    for (const withSchema of [true, false]) {
      const generationConfig: Record<string, unknown> = { temperature: 0.1, responseMimeType: "application/json" };
      if (withSchema) generationConfig.responseSchema = GEMINI_SCHEMA;
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig }),
      });
      const body = await r.text();
      if (r.ok) {
        const d = JSON.parse(body);
        const t = d?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || "").join("") || "";
        return JSON.parse(t.replace(/^```(?:json)?\s*|\s*```$/g, ""));
      }
      last = `${m} ${r.status} ${body.slice(0, 300)}`;
      if (/API key|API_KEY|PERMISSION_DENIED/i.test(body) || r.status === 401 || r.status === 403) throw new Error("clave: " + last);
      if (r.status !== 400) break; // 404/429/5xx: probar el siguiente modelo
    }
  }
  throw new Error("Gemini: " + last);
}

async function askClaude(key: string, prompt: string) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: "claude-haiku-5-5",
      max_tokens: 1500,
      tools: [{ name: "ficha", description: "Ficha del cliente", input_schema: FIELDS }],
      tool_choice: { type: "tool", name: "ficha" },
      messages: [{ role: "user", content: prompt }],
    }),
  });
  const body = await r.text();
  if (!r.ok) throw new Error(`Claude: ${r.status} ${body.slice(0, 300)}`);
  const d = JSON.parse(body);
  const tu = d.content?.find((c: { type: string }) => c.type === "tool_use");
  if (!tu) throw new Error("Claude: respuesta sin ficha");
  return tu.input;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  try {
    const auth = req.headers.get("Authorization") || "";
    const url = Deno.env.get("SUPABASE_URL")!;
    const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data: u, error: ue } = await userClient.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
    if (ue || !u?.user) return json({ error: "Sesión no válida. Vuelve a entrar." }, 401);
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: acc } = await admin.from("crm_access").select("user_id").eq("user_id", u.user.id).maybeSingle();
    if (!acc) return json({ error: "Esta cuenta no tiene acceso al CRM." }, 403);

    const { text, promos = [], statuses = [], today } = await req.json();
    if (!text || String(text).trim().length < 3) return json({ error: "Pega primero la conversación." }, 400);

    let key = Deno.env.get("AI_KEY") || Deno.env.get("GEMINI_API_KEY") || Deno.env.get("ANTHROPIC_API_KEY") || "";
    if (!key) {
      const { data: s } = await admin.from("app_secrets").select("ai_key").eq("user_id", u.user.id).maybeSingle();
      key = s?.ai_key || "";
    }
    if (!key) return json({ error: "Falta la clave de IA. Ponla en Ajustes.", code: "no_key" }, 400);

    const prompt = buildPrompt(String(text), {
      promos: promos.map(String).slice(0, 60),
      statuses: statuses.map(String).slice(0, 30),
      today: String(today || new Date().toISOString().slice(0, 10)),
    });
    let out;
    try {
      out = key.startsWith("sk-ant-") ? await askClaude(key, prompt) : await askGemini(key, prompt);
    } catch (e) {
      const msg = String((e as Error).message || e);
      console.error(msg);
      if (msg.startsWith("clave:") || /\b40[13]\b|invalid x-api-key|authentication/i.test(msg))
        return json({ error: "La clave de IA no es válida. Revísala en Ajustes.", code: "bad_key", detail: msg.slice(0, 300) }, 400);
      if (/\b429\b|quota|RESOURCE_EXHAUSTED|rate/i.test(msg))
        return json({ error: "La IA está saturada o has llegado al límite gratuito de hoy. Prueba en un rato.", code: "quota", detail: msg.slice(0, 300) }, 429);
      throw e;
    }
    return json({ ok: true, ficha: out, motor: key.startsWith("sk-ant-") ? "claude" : "gemini" });
  } catch (e) {
    console.error(e);
    return json({ error: "La IA no ha podido leer el texto ahora. Prueba otra vez en un momento.", detail: String((e as Error).message || e).slice(0, 400) }, 502);
  }
});
