const AUTH = "https://identitytoolkit.googleapis.com/v1";
const TOKEN = "https://securetoken.googleapis.com/v1/token";
const FIRESTORE = "https://firestore.googleapis.com/v1";

export async function getConfig(path = "./config.json") {
  const config = await fetch(path, { cache: "no-store" }).then((r) => r.json());
  if (!/^AIza[\w-]{20,}$/.test(config.firebaseApiKey ?? "") ||
      !/^[a-z0-9-]+$/.test(config.firebaseProjectId ?? "")) return null;
  return config;
}

async function request(url, { method = "POST", body, token, apiKey, form = false } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = form ? "application/x-www-form-urlencoded" : "application/json";
  const target = apiKey ? `${url}?key=${encodeURIComponent(apiKey)}` : url;
  const response = await fetch(target, {
    method,
    headers,
    body: body === undefined ? undefined : form ? new URLSearchParams(body) : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
    redirect: "error"
  });
  const result = await response.json().catch(() => null);
  if (response.ok) return result;
  const code = String(result?.error?.message ?? "").split(":")[0];
  const messages = {
    EMAIL_EXISTS: "Esse e-mail já está cadastrado. Entre ou recupere a senha.",
    INVALID_EMAIL: "Confira o endereço de e-mail.",
    INVALID_PASSWORD: "E-mail ou senha incorretos.",
    EMAIL_NOT_FOUND: "E-mail ou senha incorretos.",
    INVALID_LOGIN_CREDENTIALS: "E-mail ou senha incorretos.",
    WEAK_PASSWORD: "Escolha uma senha com pelo menos 8 caracteres.",
    USER_DISABLED: "Esta conta está desativada.",
    OPERATION_NOT_ALLOWED: "O login por e-mail e senha ainda não está ativado no Firebase.",
    TOO_MANY_ATTEMPTS_TRY_LATER: "Muitas tentativas. Aguarde alguns minutos e tente novamente.",
    TOKEN_EXPIRED: "A sessão expirou. Entre novamente.",
    INVALID_REFRESH_TOKEN: "A sessão expirou. Entre novamente.",
    USER_NOT_FOUND: "A conta não foi encontrada. Entre novamente."
  };
  const error = new Error(messages[code] ?? "Não foi possível concluir. Confira a conexão e a configuração do Firebase.");
  error.code = code;
  error.status = response.status;
  throw error;
}

function sessionFrom(data) {
  return {
    access_token: data.idToken,
    refresh_token: data.refreshToken,
    expires_at: Date.now() / 1000 + Number(data.expiresIn ?? 3600),
    user: { id: data.localId ?? data.user_id, email: data.email }
  };
}

export async function signIn(config, email, password) {
  return sessionFrom(await request(`${AUTH}/accounts:signInWithPassword`, {
    apiKey: config.firebaseApiKey,
    body: { email, password, returnSecureToken: true }
  }));
}

export async function signUp(config, email, password) {
  return sessionFrom(await request(`${AUTH}/accounts:signUp`, {
    apiKey: config.firebaseApiKey,
    body: { email, password, returnSecureToken: true }
  }));
}

export async function refreshSession(config, refreshToken) {
  const data = await request(TOKEN, {
    apiKey: config.firebaseApiKey,
    body: { grant_type: "refresh_token", refresh_token: refreshToken },
    form: true
  });
  return sessionFrom({
    idToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: data.expires_in,
    user_id: data.user_id
  });
}

export async function resetPassword(config, email) {
  await request(`${AUTH}/accounts:sendOobCode`, {
    apiKey: config.firebaseApiKey,
    body: { requestType: "PASSWORD_RESET", email }
  });
}

function encodeValue(value) {
  if (value === null || value === undefined) return { nullValue: "NULL_VALUE" };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, encodeValue(entry)])) } };
}

function decodeValue(value = {}) {
  if ("nullValue" in value) return null;
  if ("stringValue" in value) return value.stringValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("timestampValue" in value) return value.timestampValue;
  if ("arrayValue" in value) return (value.arrayValue.values ?? []).map(decodeValue);
  if ("mapValue" in value) return decodeFields(value.mapValue.fields);
  return null;
}

function decodeFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]));
}

function collectionUrl(config, userId) {
  const uid = encodeURIComponent(userId);
  return `${FIRESTORE}/projects/${config.firebaseProjectId}/databases/(default)/documents/users/${uid}/jornada_registros`;
}

async function listDocuments(config, userId, idToken) {
  const documents = [];
  let nextPageToken = "";
  do {
    const query = new URLSearchParams({ pageSize: "250" });
    if (nextPageToken) query.set("pageToken", nextPageToken);
    const page = await request(`${collectionUrl(config, userId)}?${query}`, { method: "GET", token: idToken });
    documents.push(...(page.documents ?? []));
    nextPageToken = page.nextPageToken ?? "";
  } while (nextPageToken);
  return documents;
}

export async function saveShift(config, userId, idToken, shift) {
  const name = `${collectionUrl(config, userId)}/${encodeURIComponent(shift.id)}`;
  const fields = {
    id: shift.id,
    user_id: userId,
    started_at: new Date(shift.start).toISOString(),
    ended_at: new Date(shift.end).toISOString(),
    segments: shift.segments ?? [],
    events: shift.events ?? [],
    metrics: shift.metrics ?? {}
  };
  await request(name, { method: "PATCH", token: idToken, body: { fields: encodeValue(fields).mapValue.fields } });
}

export async function listShifts(config, userId, idToken) {
  const documents = await listDocuments(config, userId, idToken);
  return documents.map((document) => {
    const row = decodeFields(document.fields);
    return { ...row, start: Date.parse(row.started_at), end: Date.parse(row.ended_at) };
  }).sort((a, b) => b.start - a.start);
}

export async function deleteAccount(config, userId, idToken) {
  const documents = await listDocuments(config, userId, idToken);
  for (const document of documents) await request(`${FIRESTORE}/${document.name}`, { method: "DELETE", token: idToken });
  await request(`${AUTH}/accounts:delete`, { apiKey: config.firebaseApiKey, body: { idToken } });
}
