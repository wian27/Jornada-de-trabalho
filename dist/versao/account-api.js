export async function getConfig() {
  const config = await fetch("./config.json", { cache: "no-store" }).then((r) => r.json());
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(config.supabaseUrl) ||
      !/^sb_publishable_[a-zA-Z0-9_-]+$/.test(config.publishableKey)) return null;
  return config;
}

export function client(config) {
  return async (path, { method = "GET", body, token, prefer } = {}) => {
    const headers = { apikey: config.publishableKey };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (prefer) headers.Prefer = prefer;
    const response = await fetch(config.supabaseUrl + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000), redirect: "error"
    });
    const result = await response.json().catch(() => null);
    if (response.ok) return result;
    const code = result?.error_code || result?.code || result?.error;
    const errors = {
      invalid_credentials: "Confira o e-mail e a senha.",
      email_not_confirmed: "Confirme seu e-mail pelo link que você recebeu.",
      weak_password: "Escolha uma senha mais forte.",
      over_email_send_rate_limit: "Aguarde alguns minutos antes de pedir outro e-mail.",
      over_request_rate_limit: "Muitas tentativas. Aguarde alguns minutos.",
      user_already_exists: "Esse e-mail já está cadastrado. Entre ou recupere a senha."
    };
    const error = new Error(errors[code] ?? "Não foi possível concluir. Confira a conexão e a configuração do Supabase.");
    error.code = code;
    error.status = response.status;
    throw error;
  };
}
